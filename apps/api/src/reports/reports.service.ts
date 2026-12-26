import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { BookingStatus, Prisma } from "@prisma/client";
import { ClockService } from "../common/clock.service";
import { PrismaService } from "../prisma/prisma.service";
import { businessDays, dhakaDateString, fillPerDay, fillRefundDays, isValidDateString, type PerDayRow, type RefundDayRow } from "./dhaka-days";

// Reports for one event, organizer-only.
//
// Definitions, so the numbers mean one thing everywhere:
// - A booking counts as a sale on the day it was created (Dhaka
//   date) when its status is PAID, PARTIALLY_REFUNDED or REFUNDED —
//   all three were paid for. Revenue is the sum of those bookings'
//   payable amounts. Money given back is NOT netted off revenue;
//   it is listed separately, per day, in `refunds`.
// - A seat counts as sold when it has a PAID booking seat. A seat
//   refunded later has status REFUNDED, so it stops counting.
// - The booking list uses keyset pagination (C4): the cursor is a
//   booking id, and the next page is everything older than it, by
//   (createdAt, id). OFFSET is never used — on page 5000 OFFSET
//   would scan and throw away 5000 pages of rows first.
const PAID_STATUSES: BookingStatus[] = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"];
const REPORT_PAGE_SIZE = 20;
const DEFAULT_RANGE_DAYS = 30;

export interface ReportBooking {
  bookingId: string;
  customerEmail: string;
  seats: string[];
  status: string;
  payablePoisha: number;
  createdAt: Date;
}

export interface SectionReport {
  section: string;
  seatsSold: number;
  totalSeats: number;
  occupancyPercent: number;
}

export interface ReportView {
  eventId: string;
  from: string;
  to: string;
  perDay: PerDayRow[];
  perSection: SectionReport[];
  refunds: { count: number; totalPoisha: number; perDay: RefundDayRow[] };
  bookings: ReportBooking[];
  nextCursor: string | null;
}

export interface ReportQuery {
  from?: string;
  to?: string;
  q?: string;
  status?: string;
  cursor?: string;
}

function labelOf(row: string, number: number): string {
  return `${row}-${number}`;
}

// Midnight at the start of a Dhaka date, as a UTC timestamp.
function dhakaDayStartUtc(date: string): Date {
  return new Date(`${date}T00:00:00+06:00`);
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  async getReport(eventId: string, userId: string, query: ReportQuery): Promise<ReportView> {
    const owns = await this.prisma.organizerEvent.findUnique({
      where: { organizerId_eventId: { organizerId: userId, eventId } },
    });
    if (!owns) throw new ForbiddenException("This event is not yours");
    const event = await this.prisma.event.findUnique({ where: { id: eventId } });
    if (!event) throw new NotFoundException("Event not found");

    const to = query.to ?? dhakaDateString(this.clock.now());
    const from = query.from ?? dhakaDateString(new Date(this.clock.now().getTime() - (DEFAULT_RANGE_DAYS - 1) * 24 * 60 * 60 * 1000));
    if (!isValidDateString(from) || !isValidDateString(to)) {
      throw new BadRequestException("from and to must be YYYY-MM-DD");
    }
    const days = businessDays(from, to);
    const rangeStart = dhakaDayStartUtc(from);
    const rangeEnd = new Date(dhakaDayStartUtc(to).getTime() + 24 * 60 * 60 * 1000);

    const status = query.status ? this.parseStatus(query.status) : undefined;

    const perDayRows = await this.perDay(eventId, rangeStart, rangeEnd);
    const perSection = await this.perSection(eventId);
    const refundRows = await this.refundsPerDay(eventId, rangeStart, rangeEnd);
    const list = await this.bookingList(eventId, query.q, status, query.cursor);

    return {
      eventId,
      from,
      to,
      perDay: fillPerDay(days, perDayRows),
      perSection,
      refunds: {
        count: refundRows.reduce((sum, row) => sum + row.count, 0),
        totalPoisha: refundRows.reduce((sum, row) => sum + row.totalPoisha, 0),
        perDay: fillRefundDays(days, refundRows),
      },
      bookings: list.bookings,
      nextCursor: list.nextCursor,
    };
  }

  private parseStatus(value: string): BookingStatus {
    if ((Object.values(BookingStatus) as string[]).includes(value)) {
      return value as BookingStatus;
    }
    throw new BadRequestException(`Unknown booking status: ${value}`);
  }

  // One aggregate query over the bookings of the event: no per-day
  // queries, no loading bookings into memory. The (event_id, status,
  // created_at) index serves the filter and the grouping.
  // The status values are cast to "BookingStatus" explicitly:
  // Postgres has no enum = text operator, so bound text parameters
  // are rejected without the cast.
  private async perDay(eventId: string, start: Date, end: Date): Promise<PerDayRow[]> {
    const rows = await this.prisma.$queryRaw<{ date: string; bookings: number; revenue: number }[]>(
      Prisma.sql`SELECT (created_at AT TIME ZONE 'Asia/Dhaka')::date::text AS "date",
        COUNT(*)::int AS "bookings",
        COALESCE(SUM(payable_poisha), 0)::int AS "revenue"
        FROM "bookings"
        WHERE "event_id" = ${eventId}
          AND "status" IN (${Prisma.join(PAID_STATUSES.map((status) => Prisma.sql`${status}::"BookingStatus"`))})
          AND "created_at" >= ${start} AND "created_at" < ${end}
        GROUP BY 1 ORDER BY 1`,
    );
    return rows.map((row) => ({ date: row.date, bookings: row.bookings, revenuePoisha: row.revenue }));
  }

  // One aggregate query: every section with its seats, and how many
  // of them have a PAID booking seat.
  private async perSection(eventId: string): Promise<SectionReport[]> {
    // Aggregate the sold seats once, then join: the first version
    // joined booking_seats per seat, so an event with 200,000 seats
    // did 200,000 index lookups (~1.8s). One pass over the PAID
    // booking seats and a hash join does the same count in one scan.
    const rows = await this.prisma.$queryRaw<{ section: string; seatsSold: number; totalSeats: number }[]>(
      Prisma.sql`SELECT s."name" AS "section",
        COALESCE(SUM(sold."sold"), 0)::int AS "seatsSold",
        COUNT(seat."id")::int AS "totalSeats"
        FROM "sections" s
        JOIN "seats" seat ON seat."section_id" = s."id"
        LEFT JOIN (
          SELECT bs."seat_id", COUNT(*)::int AS "sold"
          FROM "booking_seats" bs
          WHERE bs."status" = 'PAID'
          GROUP BY bs."seat_id"
        ) sold ON sold."seat_id" = seat."id"
        WHERE s."event_id" = ${eventId}
        GROUP BY s."id", s."name" ORDER BY s."name"`,
    );
    return rows.map((row) => ({
      section: row.section,
      seatsSold: row.seatsSold,
      totalSeats: row.totalSeats,
      occupancyPercent:
        row.totalSeats === 0 ? 0 : Math.round((row.seatsSold / row.totalSeats) * 1000) / 10,
    }));
  }

  private async refundsPerDay(eventId: string, start: Date, end: Date): Promise<RefundDayRow[]> {
    const rows = await this.prisma.$queryRaw<{ date: string; count: number; total: number }[]>(
      Prisma.sql`SELECT (r."created_at" AT TIME ZONE 'Asia/Dhaka')::date::text AS "date",
        COUNT(*)::int AS "count",
        COALESCE(SUM(r."amount_poisha"), 0)::int AS "total"
        FROM "refunds" r
        JOIN "booking_seats" bs ON bs."id" = r."booking_seat_id"
        JOIN "bookings" b ON b."id" = bs."booking_id"
        WHERE b."event_id" = ${eventId}
          AND r."created_at" >= ${start} AND r."created_at" < ${end}
        GROUP BY 1 ORDER BY 1`,
    );
    return rows.map((row) => ({ date: row.date, count: row.count, totalPoisha: row.total }));
  }

  private async bookingList(
    eventId: string,
    query: string | undefined,
    status: BookingStatus | undefined,
    cursor: string | undefined,
  ): Promise<{ bookings: ReportBooking[]; nextCursor: string | null }> {
    let cursorFilter: Prisma.BookingWhereInput = {};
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
        ...(status ? { status } : {}),
        ...(query ? { user: { email: { contains: query, mode: "insensitive" } } } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: REPORT_PAGE_SIZE + 1,
      include: {
        user: true,
        seats: { include: { seat: { include: { row: true } } } },
      },
    });
    const page = bookings.slice(0, REPORT_PAGE_SIZE);
    return {
      bookings: page.map((booking) => ({
        bookingId: booking.id,
        customerEmail: booking.user.email,
        seats: booking.seats.map((bs) => labelOf(bs.seat.row.name, bs.seat.number)).sort(),
        status: booking.status,
        payablePoisha: booking.payablePoisha,
        createdAt: booking.createdAt,
      })),
      nextCursor: bookings.length > REPORT_PAGE_SIZE ? page[page.length - 1].id : null,
    };
  }
}
