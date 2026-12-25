import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ClockService } from "../common/clock.service";
import { PrismaService } from "../prisma/prisma.service";
import { SeatEventsService } from "../seats/seat-events.service";
import { TicketQueueService } from "../tickets/ticket-queue.service";
import { classifyWebhook, type WebhookAction } from "./payment-state";
import { verifyWebhookSignature } from "./webhook-signature";

export interface WebhookPayload {
  eventId: string;
  paymentRef: string;
  status: "SUCCEEDED" | "FAILED";
  amountPoisha: number;
}

export interface WebhookResult {
  received: boolean;
  duplicate: boolean;
  action: WebhookAction;
  bookingId: string | null;
}

function parsePayload(rawBody: string): WebhookPayload {
  let data: unknown;
  try {
    data = JSON.parse(rawBody) as unknown;
  } catch {
    throw new BadRequestException("Webhook body is not valid JSON");
  }
  const payload = data as Partial<WebhookPayload>;
  if (
    typeof payload.eventId !== "string" ||
    typeof payload.paymentRef !== "string" ||
    (payload.status !== "SUCCEEDED" && payload.status !== "FAILED") ||
    typeof payload.amountPoisha !== "number"
  ) {
    throw new BadRequestException("Webhook body is missing eventId, paymentRef, status or amountPoisha");
  }
  return payload as WebhookPayload;
}

// Handles POST /webhooks/payment. The gateway signs the raw body, so
// this service verifies the signature before touching any state, and
// stores every verified event in webhook_events — never deleted —
// under its unique event_id, so a retry of the same event is a 200
// with no re-processing. A rejected signature or stale timestamp
// stores nothing: the payload is untrusted, and its event_id must
// not be able to block the real event that follows.
@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly ticketQueue: TicketQueueService,
    private readonly seatEvents: SeatEventsService,
  ) {}

  private secret(): string {
    // Set WEBHOOK_SECRET in the environment. The fallback only exists
    // so local development works before .env is filled in.
    return process.env.WEBHOOK_SECRET || "dev-webhook-secret";
  }

  async handleWebhook(rawBody: string, timestamp: string, signature: string): Promise<WebhookResult> {
    const now = this.clock.now();
    const check = verifyWebhookSignature({
      secret: this.secret(),
      timestamp,
      rawBody,
      signature,
      now,
    });
    if (!check.ok) {
      throw new UnauthorizedException(`Invalid webhook: ${check.reason}`);
    }
    const payload = parsePayload(rawBody);

    let result: WebhookResult;
    try {
      result = await this.prisma.$transaction(async (tx) => {
        // Storing the event first, inside the same transaction as the
        // state change, means a failed processing attempt leaves no
        // stored event behind — the gateway retry can still be
        // processed, instead of being mistaken for a duplicate.
        await tx.webhookEvent.create({
          data: { eventId: payload.eventId, type: "payment", payload: payload as unknown as Prisma.InputJsonValue },
        });
        return this.processVerified(tx, payload, now);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.prisma.webhookEvent.findUnique({ where: { eventId: payload.eventId } });
        if (existing) {
          return { received: true, duplicate: true, action: "NOOP", bookingId: null };
        }
      }
      throw error;
    }

    // Ticket creation runs after the payment is committed, on the
    // queue. If Redis is down the payment still stands — the job is
    // not queued and the worker cannot pick it up, which the queue
    // service logs. The job itself is idempotent, so a retry after
    // Redis comes back issues nothing twice.
    if (result.action === "CONFIRM" || result.action === "CONFIRM_REBOOK") {
      if (result.bookingId) await this.ticketQueue.enqueue(result.bookingId);
    }
    // After the commit, tell the live maps what happened to the seats.
    if (result.bookingId && result.action !== "NOOP") {
      const confirmed = await this.prisma.booking.findUnique({
        where: { id: result.bookingId },
        include: { seats: { include: { seat: { include: { row: true } } } } },
      });
      if (confirmed) {
        const status = result.action === "REFUND_PENDING" ? "FREE" : "PAID";
        this.seatEvents.publish(
          confirmed.eventId,
          confirmed.seats.map((bs) => ({
            label: `${bs.seat.row.name}-${bs.seat.number}`,
            status,
          })),
          this.clock.now(),
        );
      }
    }
    return result;
  }

  private async processVerified(
    tx: Prisma.TransactionClient,
    payload: WebhookPayload,
    now: Date,
  ): Promise<WebhookResult> {
    const payment = await tx.payment.findUnique({
      where: { paymentRef: payload.paymentRef },
      include: { booking: { include: { seats: { include: { seat: { include: { row: true } } } } } } },
    });
    if (!payment) {
      throw new NotFoundException(`No payment with ref ${payload.paymentRef}`);
    }
    const booking = payment.booking;

    const holdExpired =
      booking.status === "EXPIRED" ||
      (booking.holdExpiresAt ? booking.holdExpiresAt.getTime() <= now.getTime() : false);
    const action = classifyWebhook({
      gatewayStatus: payload.status,
      paymentStatus: payment.status,
      bookingStatus: booking.status,
      amountMatches: payload.amountPoisha === booking.payablePoisha,
      holdExpired,
      seatsTaken: false,
    });

    if (action === "NOOP") {
      return { received: true, duplicate: false, action, bookingId: booking.id };
    }
    if (action === "FAIL_GATEWAY") {
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: "FAILED", failureReason: "GATEWAY_FAILED", gatewayPayload: payload as unknown as Prisma.InputJsonValue },
      });
      return { received: true, duplicate: false, action, bookingId: booking.id };
    }
    if (action === "FAIL_AMOUNT_MISMATCH") {
      // The money does not match the booking: do not confirm it, so
      // an organizer can see the booking still HELD and the payment
      // failed with the reason attached.
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: "FAILED", failureReason: "AMOUNT_MISMATCH", gatewayPayload: payload as unknown as Prisma.InputJsonValue },
      });
      return { received: true, duplicate: false, action, bookingId: booking.id };
    }

    // CONFIRM, CONFIRM_REBOOK and REFUND_PENDING all need to know
    // whether the seats are still free, read under a row lock.
    const seatIds = booking.seats.map((bs) => bs.seatId);
    const rowIds = [...new Set(booking.seats.map((bs) => bs.seat.rowId))].sort();
    await tx.$queryRaw<{ id: string }[]>(
      Prisma.sql`SELECT "id" FROM "seats" WHERE "row_id" IN (${Prisma.join(rowIds)}) ORDER BY "row_id", "number" FOR UPDATE`,
    );
    // An expired hold is free at once, even with the worker stopped:
    // flip expired holds in these rows before checking who owns what.
    await tx.bookingSeat.updateMany({
      where: {
        seatId: { in: seatIds },
        status: "HELD",
        booking: { status: "HELD", holdExpiresAt: { lte: now } },
      },
      data: { status: "CANCELLED" },
    });
    await tx.booking.updateMany({
      where: {
        status: "HELD",
        holdExpiresAt: { lte: now },
        seats: { some: { seatId: { in: seatIds } } },
      },
      data: { status: "EXPIRED" },
    });
    const takenByOthers = await tx.bookingSeat.findMany({
      where: {
        seatId: { in: seatIds },
        bookingId: { not: booking.id },
        status: { in: ["HELD", "PAID"] },
        booking: {
          OR: [{ status: "PAID" }, { status: "HELD", holdExpiresAt: { gt: now } }],
        },
      },
    });
    const seatsTaken = takenByOthers.length > 0;
    const decided = classifyWebhook({
      gatewayStatus: payload.status,
      paymentStatus: payment.status,
      bookingStatus: booking.status,
      amountMatches: payload.amountPoisha === booking.payablePoisha,
      holdExpired,
      seatsTaken,
    });

    if (decided === "CONFIRM") {
      await tx.booking.update({ where: { id: booking.id }, data: { status: "PAID" } });
      await tx.bookingSeat.updateMany({ where: { bookingId: booking.id, status: "HELD" }, data: { status: "PAID" } });
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: "SUCCEEDED", gatewayPayload: payload as unknown as Prisma.InputJsonValue },
      });
      return { received: true, duplicate: false, action: "CONFIRM", bookingId: booking.id };
    }

    if (decided === "CONFIRM_REBOOK") {
      // D3: the hold expired, but nobody took the seats. The money is
      // good, so confirm the customer on a new booking for the same
      // seats, and expire the old one — the old hold is gone, and
      // reusing its row would pretend a hold that expired was paid.
      await tx.bookingSeat.updateMany({ where: { bookingId: booking.id }, data: { status: "CANCELLED" } });
      await tx.booking.update({ where: { id: booking.id }, data: { status: "EXPIRED" } });
      const fresh = await tx.booking.create({
        data: {
          eventId: booking.eventId,
          userId: booking.userId,
          status: "PAID",
          payablePoisha: booking.payablePoisha,
          holdExpiresAt: null,
          idempotencyKey: `${booking.idempotencyKey}:late`,
          couponCode: booking.couponCode,
          priceBreakdown: booking.priceBreakdown ?? Prisma.JsonNull,
          paymentRef: payment.paymentRef,
          seats: {
            create: booking.seats.map((bs) => ({ seatId: bs.seatId, netPricePoisha: bs.netPricePoisha, status: "PAID" })),
          },
        },
      });
      // The payment was made for the old hold, so point it at the
      // new booking — otherwise it would stay linked to a booking
      // that now reads EXPIRED.
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: "SUCCEEDED", bookingId: fresh.id, gatewayPayload: payload as unknown as Prisma.InputJsonValue },
      });
      return { received: true, duplicate: false, action: "CONFIRM_REBOOK", bookingId: fresh.id };
    }

    // REFUND_PENDING: the money arrived but the seats are gone (or the
    // booking was cancelled first). Do not confirm anything; the
    // payment waits for a refund, which an organizer can see on the
    // booking. A booking that was already cancelled keeps its status.
    if (booking.status === "HELD" || booking.status === "EXPIRED") {
      await tx.bookingSeat.updateMany({ where: { bookingId: booking.id }, data: { status: "CANCELLED" } });
      await tx.booking.update({ where: { id: booking.id }, data: { status: "EXPIRED" } });
    }
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: "REFUND_PENDING",
        failureReason:
          booking.status === "HELD" || booking.status === "EXPIRED"
            ? "SEATS_TAKEN_AFTER_EXPIRY"
            : "BOOKING_CANCELLED",
        gatewayPayload: payload as unknown as Prisma.InputJsonValue,
      },
    });
    this.logger.warn(`Payment ${payment.paymentRef} is waiting for a refund: seats taken after the hold expired`);
    return { received: true, duplicate: false, action: "REFUND_PENDING", bookingId: booking.id };
  }
}
