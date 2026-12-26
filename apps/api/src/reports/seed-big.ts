// Big seed: a separate load-test event with a large number of PAID
// bookings, for the reports in Part F.
//
// The event is "Load Test Concert" at the venue "Load Test Arena".
// It is deliberately separate from the Dhaka Winter Concert, so the
// load data never pollutes the real event. The venue is synthetic:
// 20 sections of 100 rows of 100 seats, 200,000 seats in all, and
// each booking buys exactly one seat, so a booking count up to
// 200,000 never sells the same seat twice. The venue grows with
// the count — one section holds 10,000 seats — so a small test run
// does not have to build the full 200,000-seat arena. Bookings are spread
// evenly over the given days, 2% of them are partially refunded,
// and everything is deterministic (same input, same data), so a
// report run twice gives the same numbers.
//
// Writes are batched with createMany in chunks of 5,000 — one row
// at a time would take far too long at this size. Re-running the
// seed deletes the load-test event and its data first, so it is
// safe to run again.

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export const LOAD_EVENT_NAME = "Load Test Concert";
export const LOAD_VENUE_NAME = "Load Test Arena";
export const LOAD_SECTIONS = 20;
export const LOAD_ROWS_PER_SECTION = 100;
export const LOAD_SEATS_PER_ROW = 100;
export const LOAD_SEAT_COUNT = LOAD_SECTIONS * LOAD_ROWS_PER_SECTION * LOAD_SEATS_PER_ROW;
export const LOAD_USER_COUNT = 500;
export const LOAD_BASE_YEAR = 2026;
export const LOAD_BASE_MONTH = 10; // November (0-based)
export const LOAD_BASE_DAY = 2;

const CHUNK = 5000;

// Small deterministic generator, so the seed is reproducible.
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function chunkOf<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

export interface SeedBigOptions {
  count: number;
  days: number;
}

export interface SeedBigResult {
  bookings: number;
  seats: number;
  refunds: number;
  ms: number;
}

export async function seedBig(prisma: PrismaClient, options: SeedBigOptions): Promise<SeedBigResult> {
  const { count, days } = options;
  if (!Number.isInteger(count) || count < 0) throw new Error("count must be a non-negative integer");
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error("days must be between 1 and 366");
  if (count > LOAD_SEAT_COUNT) throw new Error(`count must be at most ${LOAD_SEAT_COUNT} (one seat per booking)`);

  const started = Date.now();
  const random = mulberry32(42);

  // Clear any earlier load-test data first, so re-running is safe.
  const venue = await prisma.venue.findUnique({ where: { name: LOAD_VENUE_NAME } });
  if (venue) {
    const event = await prisma.event.findFirst({ where: { venueId: venue.id } });
    if (event) {
      await prisma.payment.deleteMany({ where: { booking: { eventId: event.id } } });
      await prisma.refund.deleteMany({ where: { bookingSeat: { booking: { eventId: event.id } } } });
      await prisma.ticket.deleteMany({ where: { bookingSeat: { booking: { eventId: event.id } } } });
      await prisma.bookingSeat.deleteMany({ where: { booking: { eventId: event.id } } });
      await prisma.booking.deleteMany({ where: { eventId: event.id } });
      await prisma.promotion.deleteMany({ where: { eventId: event.id } });
      await prisma.organizerEvent.deleteMany({ where: { eventId: event.id } });
      await prisma.seat.deleteMany({ where: { section: { eventId: event.id } } });
      await prisma.row.deleteMany({ where: { section: { eventId: event.id } } });
      await prisma.section.deleteMany({ where: { eventId: event.id } });
      await prisma.event.delete({ where: { id: event.id } });
    }
    await prisma.venue.delete({ where: { id: venue.id } });
  }
  await prisma.user.deleteMany({ where: { email: { startsWith: "load-" } } });

  const organizer = await prisma.user.findUnique({ where: { email: "organizer@example.com" } });
  if (!organizer) throw new Error("organizer@example.com not found — run the normal seed first (npm run db:seed)");

  const venueRow = await prisma.venue.create({ data: { name: LOAD_VENUE_NAME, address: "Load test only" } });
  const event = await prisma.event.create({
    data: {
      venueId: venueRow.id,
      name: LOAD_EVENT_NAME,
      startsAt: new Date(Date.UTC(2027, 1, 1, 13, 0, 0)),
    },
  });
  await prisma.organizerEvent.create({ data: { organizerId: organizer.id, eventId: event.id } });

  // 500 load-test customers, so email search in the reports has
  // something to find.
  const userIds: string[] = [];
  for (const chunk of chunkOf(Array.from({ length: LOAD_USER_COUNT }, (_, i) => i), CHUNK)) {
    const created = await prisma.user.createMany({
      data: chunk.map((i) => ({
        id: randomUUID(),
        email: `load-${String(i + 1).padStart(4, "0")}@example.com`,
        name: `Load Customer ${i + 1}`,
        passwordHash: "load-test",
        role: "CUSTOMER" as const,
      })),
    });
    void created;
  }
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "load-" } },
    orderBy: { email: "asc" },
    select: { id: true },
  });
  for (const user of users) userIds.push(user.id);

  // Sections, rows and seats. Section prices step up by 100 BDT so
  // revenue differs per section.
  const sections = Math.max(1, Math.ceil(count / (LOAD_ROWS_PER_SECTION * LOAD_SEATS_PER_ROW)));
  const sectionIds: string[] = [];
  const sectionPrices: number[] = [];
  for (let s = 0; s < sections; s++) {
    const pricePoisha = (500 + s * 100) * 100;
    sectionPrices.push(pricePoisha);
    const section = await prisma.section.create({
      data: { eventId: event.id, name: `S${String(s + 1).padStart(2, "0")}`, pricePoisha, sortOrder: s },
    });
    sectionIds.push(section.id);
  }

  const seatIds: string[] = [];
  const seatSection: number[] = [];
  for (let s = 0; s < sections; s++) {
    await prisma.row.createMany({
      data: Array.from({ length: LOAD_ROWS_PER_SECTION }, (_, r) => ({
        id: randomUUID(),
        sectionId: sectionIds[s],
        name: `R${String(r + 1).padStart(3, "0")}`,
        sortOrder: r,
      })),
    });
    const rowRows = await prisma.row.findMany({
      where: { sectionId: sectionIds[s] },
      orderBy: { sortOrder: "asc" },
      select: { id: true },
    });
    // All seats of one section at once, in 5,000-row chunks — one
    // insert per row would be 2,000 round trips.
    const seats = rowRows.flatMap((row) =>
      Array.from({ length: LOAD_SEATS_PER_ROW }, (_, n) => ({
        id: randomUUID(),
        rowId: row.id,
        sectionId: sectionIds[s],
        number: n + 1,
      })),
    );
    for (const chunk of chunkOf(seats, CHUNK)) {
      await prisma.seat.createMany({ data: chunk });
    }
    for (const seat of seats) {
      seatIds.push(seat.id);
      seatSection.push(s);
    }
  }

  // Bookings: one seat each, spread evenly over the days. 2% are
  // partially refunded (half the seat price back).
  let refunds = 0;
  for (let start = 0; start < count; start += CHUNK) {
    const end = Math.min(start + CHUNK, count);
    const bookings: {
      id: string;
      eventId: string;
      userId: string;
      status: "PAID" | "PARTIALLY_REFUNDED";
      payablePoisha: number;
      holdExpiresAt: null;
      idempotencyKey: string;
      createdAt: Date;
    }[] = [];
    const bookingSeats: { id: string; bookingId: string; seatId: string; netPricePoisha: number; status: "PAID" | "REFUNDED" }[] = [];
    const payments: { id: string; bookingId: string; paymentRef: string; amountPoisha: number; status: "SUCCEEDED" }[] = [];
    const refundRows: { id: string; bookingSeatId: string; amountPoisha: number; tier: string; createdAt: Date }[] = [];
    for (let i = start; i < end; i++) {
      const bookingId = randomUUID();
      const bookingSeatId = randomUUID();
      const day = i % days;
      // The time of day is picked in Dhaka local time, then shifted
      // back to UTC (Dhaka is UTC+6). A plain UTC time would spill
      // past midnight Dhaka time on the last day: a booking made at
      // 18:00 UTC on the last day is already the next day in Dhaka,
      // so it would fall outside the report range for those days.
      const createdAt = new Date(
        Date.UTC(LOAD_BASE_YEAR, LOAD_BASE_MONTH, LOAD_BASE_DAY + day, (i * 7) % 24, (i * 13) % 60, 0) -
          6 * 60 * 60 * 1000,
      );
      const price = sectionPrices[seatSection[i]];
      const refunded = random() < 0.02;
      if (refunded) refunds += 1;
      bookings.push({
        id: bookingId,
        eventId: event.id,
        userId: userIds[i % userIds.length],
        status: refunded ? "PARTIALLY_REFUNDED" : "PAID",
        payablePoisha: price,
        holdExpiresAt: null,
        idempotencyKey: `load-${i}`,
        createdAt,
      });
      bookingSeats.push({
        id: bookingSeatId,
        bookingId,
        seatId: seatIds[i],
        netPricePoisha: price,
        status: refunded ? "REFUNDED" : "PAID",
      });
      payments.push({
        id: randomUUID(),
        bookingId,
        paymentRef: `LOADPAY-${i}`,
        amountPoisha: price,
        status: "SUCCEEDED",
      });
      if (refunded) {
        refundRows.push({
          id: randomUUID(),
          bookingSeatId,
          amountPoisha: Math.round(price / 2),
          tier: "50%",
          createdAt,
        });
      }
    }
    await prisma.booking.createMany({ data: bookings });
    await prisma.bookingSeat.createMany({ data: bookingSeats });
    await prisma.payment.createMany({ data: payments });
    if (refundRows.length > 0) await prisma.refund.createMany({ data: refundRows });
  }

  return { bookings: count, seats: sections * LOAD_ROWS_PER_SECTION * LOAD_SEATS_PER_ROW, refunds, ms: Date.now() - started };
}
