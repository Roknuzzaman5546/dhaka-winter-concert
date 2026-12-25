import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { ClockService } from "../common/clock.service";
import { priceBooking, type PriceResult } from "../pricing/pricing";
import { PrismaService } from "../prisma/prisma.service";
import { SeatEventsService } from "./seat-events.service";
import type { SeatStatus } from "./seat-sequence";

export interface SeatView {
  label: string;
  number: number;
  status: SeatStatus;
  heldByMe: boolean;
}

export interface RowView {
  name: string;
  seats: SeatView[];
}

export interface SectionView {
  name: string;
  pricePoisha: number;
  rows: RowView[];
}

export interface SeatSnapshot {
  eventId: string;
  eventName: string;
  startsAt: Date;
  version: number;
  serverTime: Date;
  sections: SectionView[];
}

export interface EventSummary {
  id: string;
  name: string;
  startsAt: Date;
  venueName: string;
}

export interface DashboardBooking {
  bookingId: string;
  customerEmail: string;
  seats: string[];
  status: string;
  payablePoisha: number;
  createdAt: Date;
}

export interface DashboardView {
  eventId: string;
  seatsSold: number;
  totalSeats: number;
  revenuePoisha: number;
  bookings: DashboardBooking[];
  nextCursor: string | null;
}

function labelOf(row: string, number: number): string {
  return `${row}-${number}`;
}

function parseLabel(label: string): { row: string; number: number } | null {
  const match = /^([A-Z]+)-(\d+)$/.exec(label.trim().toUpperCase());
  if (!match) return null;
  return { row: match[1], number: Number(match[2]) };
}

const DASHBOARD_PAGE_SIZE = 20;

// The public view of an event: its seat map, a price preview, and
// the organizer's dashboard. Seat status is computed from the active
// booking seats each time, so an expired hold shows as free without
// waiting for a worker to clean it up.
@Injectable()
export class EventsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly seatEvents: SeatEventsService,
  ) {}

  async listEvents(): Promise<EventSummary[]> {
    const events = await this.prisma.event.findMany({
      orderBy: { startsAt: "asc" },
      include: { venue: true },
    });
    return events.map((event) => ({
      id: event.id,
      name: event.name,
      startsAt: event.startsAt,
      venueName: event.venue.name,
    }));
  }

  async seatSnapshot(eventId: string, userId: string): Promise<SeatSnapshot> {
    const now = this.clock.now();
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      include: {
        sections: {
          orderBy: { sortOrder: "asc" },
          include: {
            rows: {
              orderBy: { sortOrder: "asc" },
              include: {
                seats: {
                  orderBy: { number: "asc" },
                  include: {
                    bookingSeats: {
                      where: { status: { in: ["HELD", "PAID"] } },
                      include: { booking: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!event) throw new NotFoundException("Event not found");
    const sections: SectionView[] = event.sections.map((section) => ({
      name: section.name,
      pricePoisha: section.pricePoisha,
      rows: section.rows.map((row) => ({
        name: row.name,
        seats: row.seats.map((seat) => {
          let status: SeatStatus = "FREE";
          let heldByMe = false;
          for (const bs of seat.bookingSeats) {
            if (bs.status === "PAID") {
              status = "PAID";
              heldByMe = bs.booking.userId === userId;
              break;
            }
            if (
              bs.status === "HELD" &&
              bs.booking.status === "HELD" &&
              bs.booking.holdExpiresAt &&
              bs.booking.holdExpiresAt.getTime() > now.getTime()
            ) {
              status = "HELD";
              heldByMe = bs.booking.userId === userId;
            }
          }
          return { label: labelOf(row.name, seat.number), number: seat.number, status, heldByMe };
        }),
      })),
    }));
    return {
      eventId: event.id,
      eventName: event.name,
      startsAt: event.startsAt,
      version: this.seatEvents.sequenceFor(eventId),
      serverTime: now,
      sections,
    };
  }

  async pricePreview(
    eventId: string,
    seatLabels: string[],
    coupon?: string,
  ): Promise<PriceResult> {
    const now = this.clock.now();
    const parsed = seatLabels.map(parseLabel);
    if (parsed.some((p) => p === null)) {
      throw new NotFoundException("One of the seats does not exist");
    }
    const seats = await this.prisma.seat.findMany({
      where: {
        OR: parsed.map((p) => ({ row: { name: p!.row }, number: p!.number })),
      },
      include: { row: true, section: true },
    });
    if (seats.length !== seatLabels.length) {
      throw new NotFoundException("One of the seats does not exist");
    }
    const promotions = await this.prisma.promotion.findMany({ where: { eventId } });
    const sorted = [...seats].sort((a, b) =>
      a.row.name === b.row.name ? a.number - b.number : a.row.name < b.row.name ? -1 : 1,
    );
    return priceBooking(
      sorted.map((seat) => ({
        row: seat.row.name,
        number: seat.number,
        section: seat.section.name,
        pricePoisha: seat.section.pricePoisha,
      })),
      promotions.map((p) => ({
        key: p.key,
        code: p.code,
        type: p.type,
        percent: p.percent,
        capPoisha: p.capPoisha,
        minSubtotalPoisha: p.minSubtotalPoisha,
        minSeats: p.minSeats,
        validTo: p.validTo,
        appliesToSections: p.appliesToSections,
      })),
      coupon ?? null,
      now,
    );
  }

  async dashboard(
    eventId: string,
    userId: string,
    query?: string,
    cursor?: string,
  ): Promise<DashboardView> {
    const owns = await this.prisma.organizerEvent.findUnique({
      where: { organizerId_eventId: { organizerId: userId, eventId } },
    });
    if (!owns) throw new ForbiddenException("This event is not yours");
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException("Event not found");

    const totalSeats = await this.prisma.seat.count({
      where: { section: { eventId } },
    });
    const seatsSold = await this.prisma.bookingSeat.count({
      where: { status: "PAID", booking: { eventId } },
    });
    const revenue = await this.prisma.booking.aggregate({
      where: { eventId, status: "PAID" },
      _sum: { payablePoisha: true },
    });

    // Keyset pagination (newest first): a cursor is a booking id,
    // and the page after it is everything older than it.
    let cursorFilter = {};
    if (cursor) {
      const cursorBooking = await this.prisma.booking.findUnique({ where: { id: cursor } });
      if (cursorBooking) {
        cursorFilter = {
          OR: [
            { createdAt: { lt: cursorBooking.createdAt } },
            { createdAt: cursorBooking.createdAt, id: { lt: cursorBooking.id } },
          ],
        };
      }
    }
    const bookings = await this.prisma.booking.findMany({
      where: {
        eventId,
        ...cursorFilter,
        ...(query ? { user: { email: { contains: query, mode: "insensitive" } } } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: DASHBOARD_PAGE_SIZE + 1,
      include: {
        user: true,
        seats: { include: { seat: { include: { row: true } } } },
      },
    });
    const page = bookings.slice(0, DASHBOARD_PAGE_SIZE);
    return {
      eventId,
      seatsSold,
      totalSeats,
      revenuePoisha: revenue._sum.payablePoisha ?? 0,
      bookings: page.map((booking) => ({
        bookingId: booking.id,
        customerEmail: booking.user.email,
        seats: booking.seats
          .map((bs) => labelOf(bs.seat.row.name, bs.seat.number))
          .sort(),
        status: booking.status,
        payablePoisha: booking.payablePoisha,
        createdAt: booking.createdAt,
      })),
      nextCursor: bookings.length > DASHBOARD_PAGE_SIZE ? page[page.length - 1].id : null,
    };
  }
}
