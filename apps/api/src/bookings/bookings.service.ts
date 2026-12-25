import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import type { BookingStatus } from "@prisma/client";
import { ClockService } from "../common/clock.service";
import { refundForSeat } from "../pricing/pricing";
import { PrismaService } from "../prisma/prisma.service";
import { SeatEventsService } from "../seats/seat-events.service";

export interface BookingSeatView {
  label: string;
  netPricePoisha: number;
  status: string;
  ticketCode: string | null;
}

export interface BookingView {
  bookingId: string;
  eventId: string;
  eventName: string;
  status: string;
  seats: BookingSeatView[];
  payablePoisha: number;
  holdExpiresAt: Date | null;
  payments: { paymentRef: string; status: string; amountPoisha: number; failureReason: string | null }[];
  refunds: { seat: string; amountPoisha: number; tier: string }[];
  rebookedAsBookingId: string | null;
}

export interface CancelResult {
  bookingId: string;
  status: string;
  refunds: { seat: string; amountPoisha: number; tier: string }[];
  cancelledSeats: string[];
}

function labelOf(row: string, number: number): string {
  return `${row}-${number}`;
}

// Bookings a customer can see and cancel. Another customer's booking
// is a 404, not a 403: the caller cannot tell it exists at all. An
// organizer can see bookings for their own events, but cannot cancel
// someone else's booking.
@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly seatEvents: SeatEventsService,
  ) {}

  async listMyBookings(userId: string): Promise<BookingView[]> {
    const bookings = await this.prisma.booking.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 20,
      include: {
        event: true,
        seats: { include: { seat: { include: { row: true } }, tickets: true, refunds: true } },
        payments: true,
      },
    });
    return Promise.all(bookings.map((booking) => this.formatBooking(booking)));
  }

  async getBooking(userId: string, role: string, bookingId: string): Promise<BookingView> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        event: true,
        seats: { include: { seat: { include: { row: true } }, tickets: true, refunds: true } },
        payments: true,
      },
    });
    if (!booking) throw new NotFoundException("Booking not found");
    if (booking.userId !== userId) {
      if (role !== "ORGANIZER") throw new NotFoundException("Booking not found");
      const owns = await this.prisma.organizerEvent.findUnique({
        where: { organizerId_eventId: { organizerId: userId, eventId: booking.eventId } },
      });
      if (!owns) throw new NotFoundException("Booking not found");
    }
    return this.formatBooking(booking);
  }

  async cancelBooking(userId: string, bookingId: string, seatLabels?: string[]): Promise<CancelResult> {
    const now = this.clock.now();
    const result = await this.prisma.$transaction(async (tx) => {
      const booking = await tx.booking.findUnique({
        where: { id: bookingId },
        include: {
          event: true,
          seats: { include: { seat: { include: { row: true } }, tickets: true } },
        },
      });
      if (!booking || booking.userId !== userId) {
        throw new NotFoundException("Booking not found");
      }
      if (booking.status === "CANCELLED" || booking.status === "EXPIRED" || booking.status === "REFUNDED") {
        throw new ConflictException(`Cannot cancel a booking that is ${booking.status}`);
      }

      const byLabel = new Map(booking.seats.map((bs) => [labelOf(bs.seat.row.name, bs.seat.number), bs]));
      const wanted = seatLabels && seatLabels.length > 0 ? [...new Set(seatLabels.map((s) => s.trim().toUpperCase()))] : null;
      const activeStatus = booking.status === "PAID" || booking.status === "PARTIALLY_REFUNDED" ? "PAID" : "HELD";
      // No seats given means "cancel what is left": seats already
      // refunded or cancelled in an earlier call are not an error.
      // Named seats, on the other hand, must be in the booking and
      // still active, or the request is rejected.
      const targets = wanted
        ? wanted.map((label) => byLabel.get(label)).filter((bs): bs is NonNullable<typeof bs> => bs !== undefined)
        : booking.seats.filter((bs) => bs.status === activeStatus);
      const unknown = wanted ? wanted.filter((label) => !byLabel.has(label)) : [];
      if (unknown.length > 0) {
        throw new UnprocessableEntityException(`These seats are not in this booking: ${unknown.join(", ")}`);
      }
      const cancellable = targets.filter((bs) => bs.status === activeStatus);
      const alreadyDone = wanted
        ? targets.filter((bs) => bs.status !== activeStatus).map((bs) => labelOf(bs.seat.row.name, bs.seat.number))
        : [];
      if (alreadyDone.length > 0) {
        throw new UnprocessableEntityException(`These seats are already ${booking.status === "PAID" ? "refunded" : "cancelled"}: ${alreadyDone.join(", ")}`);
      }
      if (cancellable.length === 0) {
        throw new UnprocessableEntityException("No seats left to cancel in this booking");
      }

      const refunds: CancelResult["refunds"] = [];
      const cancelledSeats: string[] = [];
      for (const bs of cancellable) {
        const label = labelOf(bs.seat.row.name, bs.seat.number);
        cancelledSeats.push(label);
        if (booking.status === "PAID" || booking.status === "PARTIALLY_REFUNDED") {
          // Only the seat's net price comes back, at the tier for the
          // time left until the event. The service fee and VAT do not.
          const refund = refundForSeat(bs.netPricePoisha, booking.event.startsAt, now);
          await tx.refund.create({
            data: { bookingSeatId: bs.id, amountPoisha: refund.amountPoisha, tier: refund.tier },
          });
          refunds.push({ seat: label, amountPoisha: refund.amountPoisha, tier: refund.tier });
          // A refunded seat's ticket is void: it must not stay valid.
          await tx.ticket.deleteMany({ where: { bookingSeatId: bs.id } });
          await tx.bookingSeat.update({ where: { id: bs.id }, data: { status: "REFUNDED" } });
        } else {
          await tx.bookingSeat.update({ where: { id: bs.id }, data: { status: "CANCELLED" } });
        }
      }

      const remaining = await tx.bookingSeat.count({
        where: { bookingId: booking.id, status: activeStatus },
      });
      let status: BookingStatus = booking.status;
      if (booking.status === "PAID" || booking.status === "PARTIALLY_REFUNDED") {
        status = remaining === 0 ? "REFUNDED" : "PARTIALLY_REFUNDED";
      } else if (remaining === 0) {
        status = "CANCELLED";
      }
      await tx.booking.update({ where: { id: booking.id }, data: { status } });
      return { bookingId: booking.id, status, refunds, cancelledSeats };
    });
    // After the commit, tell the live maps the seats are free again.
    if (result.cancelledSeats.length > 0) {
      const eventId = (await this.prisma.booking.findUnique({ where: { id: bookingId } }))?.eventId;
      if (eventId) {
        this.seatEvents.publish(
          eventId,
          result.cancelledSeats.map((label) => ({ label, status: "FREE" as const })),
          this.clock.now(),
        );
      }
    }
    return result;
  }

  private async formatBooking(
    booking: {
      id: string;
      eventId: string;
      event: { name: string };
      status: string;
      payablePoisha: number;
      holdExpiresAt: Date | null;
      seats: {
        netPricePoisha: number;
        status: string;
        seat: { row: { name: string }; number: number };
        tickets: { code: string }[];
        refunds: { amountPoisha: number; tier: string }[];
      }[];
      payments: { paymentRef: string; status: string; amountPoisha: number; failureReason: string | null }[];
    },
  ): Promise<BookingView> {
    const seats: BookingSeatView[] = booking.seats
      .map((bs) => ({
        label: labelOf(bs.seat.row.name, bs.seat.number),
        netPricePoisha: bs.netPricePoisha,
        status: bs.status,
        ticketCode: bs.tickets[0]?.code ?? null,
      }))
      .sort((a, b) => (a.label < b.label ? -1 : 1));
    const refunds = booking.seats.flatMap((bs) =>
      bs.refunds.map((refund) => ({
        seat: labelOf(bs.seat.row.name, bs.seat.number),
        amountPoisha: refund.amountPoisha,
        tier: refund.tier,
      })),
    );
    // A late payment that found the seats free confirms a new booking
    // instead of the expired one; point the customer at it.
    let rebookedAsBookingId: string | null = null;
    if (booking.status === "EXPIRED") {
      const succeeded = booking.payments.find((payment) => payment.status === "SUCCEEDED");
      if (succeeded) {
        const fresh = await this.prisma.booking.findFirst({
          where: { paymentRef: succeeded.paymentRef, status: "PAID" },
        });
        rebookedAsBookingId = fresh?.id ?? null;
      }
    }
    return {
      bookingId: booking.id,
      eventId: booking.eventId,
      eventName: booking.event.name,
      status: booking.status,
      seats,
      payablePoisha: booking.payablePoisha,
      holdExpiresAt: booking.holdExpiresAt,
      payments: booking.payments.map((payment) => ({
        paymentRef: payment.paymentRef,
        status: payment.status,
        amountPoisha: payment.amountPoisha,
        failureReason: payment.failureReason,
      })),
      refunds,
      rebookedAsBookingId,
    };
  }
}
