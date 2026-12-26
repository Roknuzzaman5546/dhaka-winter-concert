// Live-Postgres tests for reports (Part F).
//
// These need a real database with the seed applied (see README, Step 2):
//   docker compose up -d db
//   cd apps/api && npx prisma migrate deploy && npm run db:seed
//   DATABASE_URL=<redacted>
//
// If DATABASE_URL is not set the whole file is skipped, so plain
// `npm test` still passes on a machine without a database.
import { Test, type TestingModule } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { ClockService } from "../common/clock.service";
import { PrismaModule } from "../prisma/prisma.module";
import { CommonModule } from "../common/common.module";
import { ReportsModule } from "./reports.module";
import { ReportsService } from "./reports.service";
import { LOAD_EVENT_NAME, LOAD_VENUE_NAME, seedBig } from "./seed-big";

jest.setTimeout(180000);

const hasDb = !!process.env.DATABASE_URL;
const describeDb = hasDb ? describe : describe.skip;

const TEST_VENUE = "Report Test Arena";
const TEST_EVENT = "Report Test Concert";

describeDb("reports integration (live Postgres)", () => {
  let moduleRef: TestingModule;
  let service: ReportsService;
  let clock: ClockService;
  let prisma: PrismaClient;
  let eventId: string;
  let organizerId: string;
  let customerAId: string;
  let customerBId: string;

  async function deleteTestEvent() {
    const venue = await prisma.venue.findUnique({ where: { name: TEST_VENUE } });
    if (!venue) return;
    const event = await prisma.event.findFirst({ where: { venueId: venue.id } });
    if (event) {
      await prisma.payment.deleteMany({ where: { booking: { eventId: event.id } } });
      await prisma.refund.deleteMany({ where: { bookingSeat: { booking: { eventId: event.id } } } });
      await prisma.ticket.deleteMany({ where: { bookingSeat: { booking: { eventId: event.id } } } });
      await prisma.bookingSeat.deleteMany({ where: { booking: { eventId: event.id } } });
      await prisma.booking.deleteMany({ where: { eventId: event.id } });
      await prisma.organizerEvent.deleteMany({ where: { eventId: event.id } });
      await prisma.seat.deleteMany({ where: { section: { eventId: event.id } } });
      await prisma.row.deleteMany({ where: { section: { eventId: event.id } } });
      await prisma.section.deleteMany({ where: { eventId: event.id } });
      await prisma.event.delete({ where: { id: event.id } });
    }
    await prisma.venue.delete({ where: { id: venue.id } });
  }

  async function deleteLoadEvent() {
    const venue = await prisma.venue.findUnique({ where: { name: LOAD_VENUE_NAME } });
    if (!venue) return;
    const event = await prisma.event.findFirst({ where: { venueId: venue.id } });
    if (event) {
      await prisma.payment.deleteMany({ where: { booking: { eventId: event.id } } });
      await prisma.refund.deleteMany({ where: { bookingSeat: { booking: { eventId: event.id } } } });
      await prisma.ticket.deleteMany({ where: { bookingSeat: { booking: { eventId: event.id } } } });
      await prisma.bookingSeat.deleteMany({ where: { booking: { eventId: event.id } } });
      await prisma.booking.deleteMany({ where: { eventId: event.id } });
      await prisma.organizerEvent.deleteMany({ where: { eventId: event.id } });
      await prisma.seat.deleteMany({ where: { section: { eventId: event.id } } });
      await prisma.row.deleteMany({ where: { section: { eventId: event.id } } });
      await prisma.section.deleteMany({ where: { eventId: event.id } });
      await prisma.event.delete({ where: { id: event.id } });
    }
    await prisma.venue.delete({ where: { id: venue.id } });
    await prisma.user.deleteMany({ where: { email: { startsWith: "load-" } } });
  }

  beforeAll(async () => {
    prisma = new PrismaClient();
    const organizer = await prisma.user.findUnique({ where: { email: "organizer@example.com" } });
    if (!organizer) throw new Error("Seed organizer not found — run the seed first (README, Step 2)");
    organizerId = organizer.id;
    moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, ReportsModule],
    }).compile();
    service = moduleRef.get(ReportsService);
    clock = moduleRef.get(ClockService);
    clock.setNow(new Date("2026-11-10T00:00:00.000Z"));

    await deleteTestEvent();
    await prisma.user.deleteMany({
      where: { email: { in: ["report-a@example.com", "report-b@example.com", "report-other-org@example.com"] } },
    });
    const customerA = await prisma.user.create({
      data: { email: "report-a@example.com", name: "Report A", passwordHash: "test", role: "CUSTOMER" },
    });
    const customerB = await prisma.user.create({
      data: { email: "report-b@example.com", name: "Report B", passwordHash: "test", role: "CUSTOMER" },
    });
    customerAId = customerA.id;
    customerBId = customerB.id;

    const venue = await prisma.venue.create({ data: { name: TEST_VENUE } });
    const event = await prisma.event.create({
      data: { venueId: venue.id, name: TEST_EVENT, startsAt: new Date("2027-01-15T13:00:00.000Z") },
    });
    eventId = event.id;
    await prisma.organizerEvent.create({ data: { organizerId, eventId } });

    const vip = await prisma.section.create({ data: { eventId, name: "VIP", pricePoisha: 350000, sortOrder: 0 } });
    const gold = await prisma.section.create({ data: { eventId, name: "GOLD", pricePoisha: 225000, sortOrder: 1 } });
    const vipRow = await prisma.row.create({ data: { sectionId: vip.id, name: "A", sortOrder: 0 } });
    const goldRow = await prisma.row.create({ data: { sectionId: gold.id, name: "C", sortOrder: 0 } });
    const seats: { id: string; sectionId: string }[] = [];
    for (let n = 1; n <= 5; n++) {
      seats.push(await prisma.seat.create({ data: { rowId: vipRow.id, sectionId: vip.id, number: n } }));
      seats.push(await prisma.seat.create({ data: { rowId: goldRow.id, sectionId: gold.id, number: n } }));
    }
    const seatByLabel = new Map<string, string>();
    for (let n = 1; n <= 5; n++) {
      seatByLabel.set(`A-${n}`, seats[(n - 1) * 2].id);
      seatByLabel.set(`C-${n}`, seats[(n - 1) * 2 + 1].id);
    }

    async function makeBooking(opts: {
      userId: string;
      seatLabel?: string;
      seatStatus?: "PAID" | "REFUNDED" | "HELD";
      status: "PAID" | "PARTIALLY_REFUNDED" | "HELD";
      payable: number;
      createdAt: string;
      key: string;
      refund?: number;
    }) {
      const booking = await prisma.booking.create({
        data: {
          eventId,
          userId: opts.userId,
          status: opts.status,
          payablePoisha: opts.payable,
          holdExpiresAt: null,
          idempotencyKey: opts.key,
          createdAt: new Date(opts.createdAt),
        },
      });
      if (opts.seatLabel) {
        const bookingSeat = await prisma.bookingSeat.create({
          data: {
            bookingId: booking.id,
            seatId: seatByLabel.get(opts.seatLabel)!,
            netPricePoisha: opts.payable,
            status: opts.seatStatus ?? "PAID",
          },
        });
        if (opts.refund) {
          await prisma.refund.create({
            data: { bookingSeatId: bookingSeat.id, amountPoisha: opts.refund, tier: "50%", createdAt: new Date("2026-11-05T06:00:00.000Z") },
          });
        }
      }
      return booking;
    }

    // All times are midday in Dhaka, so the Dhaka date is unambiguous.
    await makeBooking({ userId: customerAId, seatLabel: "A-1", status: "PAID", payable: 350000, createdAt: "2026-11-02T06:00:00.000Z", key: "rep-1" });
    await makeBooking({ userId: customerAId, seatLabel: "A-2", status: "PAID", payable: 350000, createdAt: "2026-11-02T07:00:00.000Z", key: "rep-2" });
    await makeBooking({ userId: customerBId, seatLabel: "C-1", status: "PAID", payable: 225000, createdAt: "2026-11-04T06:00:00.000Z", key: "rep-3" });
    await makeBooking({
      userId: customerBId,
      seatLabel: "C-2",
      seatStatus: "REFUNDED",
      status: "PARTIALLY_REFUNDED",
      payable: 225000,
      createdAt: "2026-11-04T07:00:00.000Z",
      key: "rep-4",
      refund: 112500,
    });
    // A hold is not a sale and must not appear in revenue.
    await makeBooking({ userId: customerAId, seatLabel: "C-3", seatStatus: "HELD", status: "HELD", payable: 225000, createdAt: "2026-11-02T08:00:00.000Z", key: "rep-5" });

    // 25 more PAID bookings (no seats) for the pagination test.
    for (let i = 0; i < 25; i++) {
      await prisma.booking.create({
        data: {
          eventId,
          userId: i % 2 === 0 ? customerAId : customerBId,
          status: "PAID",
          payablePoisha: 100000,
          holdExpiresAt: null,
          idempotencyKey: `rep-page-${i}`,
          createdAt: new Date(Date.UTC(2026, 10, 3, 6, i, 0)),
        },
      });
    }
  });

  afterAll(async () => {
    await deleteTestEvent();
    await deleteLoadEvent();
    await prisma.user.deleteMany({
      where: { email: { in: ["report-a@example.com", "report-b@example.com", "report-other-org@example.com"] } },
    });
    await prisma.$disconnect();
    await moduleRef.close();
  });

  it("per-day revenue and bookings, with empty days included", async () => {
    const report = await service.getReport(eventId, organizerId, { from: "2026-11-01", to: "2026-11-05" });
    expect(report.perDay).toEqual([
      { date: "2026-11-01", bookings: 0, revenuePoisha: 0 },
      { date: "2026-11-02", bookings: 2, revenuePoisha: 700000 },
      { date: "2026-11-03", bookings: 25, revenuePoisha: 2500000 },
      { date: "2026-11-04", bookings: 2, revenuePoisha: 450000 },
      { date: "2026-11-05", bookings: 0, revenuePoisha: 0 },
    ]);
  });

  it("seats sold and occupancy per section; a refunded seat stops counting", async () => {
    const report = await service.getReport(eventId, organizerId, { from: "2026-11-01", to: "2026-11-05" });
    expect(report.perSection).toEqual([
      { section: "GOLD", seatsSold: 1, totalSeats: 5, occupancyPercent: 20 },
      { section: "VIP", seatsSold: 2, totalSeats: 5, occupancyPercent: 40 },
    ]);
  });

  it("refunds per day and in total", async () => {
    const report = await service.getReport(eventId, organizerId, { from: "2026-11-01", to: "2026-11-05" });
    expect(report.refunds.count).toBe(1);
    expect(report.refunds.totalPoisha).toBe(112500);
    expect(report.refunds.perDay.find((d) => d.date === "2026-11-05")).toEqual({
      date: "2026-11-05",
      count: 1,
      totalPoisha: 112500,
    });
    expect(report.refunds.perDay.find((d) => d.date === "2026-11-01")).toEqual({
      date: "2026-11-01",
      count: 0,
      totalPoisha: 0,
    });
  });

  it("booking list: email search, status filter, keyset pagination without overlap", async () => {
    const byEmail = await service.getReport(eventId, organizerId, {
      from: "2026-11-01",
      to: "2026-11-05",
      q: "report-a@example.com",
    });
    expect(byEmail.bookings).toHaveLength(16);
    expect(byEmail.bookings.every((b) => b.customerEmail === "report-a@example.com")).toBe(true);

    const paid = await service.getReport(eventId, organizerId, {
      from: "2026-11-01",
      to: "2026-11-05",
      status: "PAID",
    });
    expect(paid.bookings).toHaveLength(20);
    expect(paid.nextCursor).not.toBeNull();

    const page1 = await service.getReport(eventId, organizerId, { from: "2026-11-01", to: "2026-11-05" });
    expect(page1.bookings).toHaveLength(20);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await service.getReport(eventId, organizerId, {
      from: "2026-11-01",
      to: "2026-11-05",
      cursor: page1.nextCursor!,
    });
    expect(page2.bookings).toHaveLength(10);
    const ids = [...page1.bookings, ...page2.bookings].map((b) => b.bookingId);
    expect(new Set(ids).size).toBe(30);
  });

  it("rejects bad dates and unknown statuses, and 403 for non-owners", async () => {
    await expect(
      service.getReport(eventId, organizerId, { from: "2026-11-05", to: "2026-11-01" }),
    ).rejects.toThrow();
    await expect(
      service.getReport(eventId, organizerId, { from: "2026-11-01", to: "2026-11-05", status: "NOPE" }),
    ).rejects.toThrow();
    await expect(
      service.getReport(eventId, customerAId, { from: "2026-11-01", to: "2026-11-05" }),
    ).rejects.toThrow("This event is not yours");
    const otherOrg = await prisma.user.create({
      data: { email: "report-other-org@example.com", name: "Other", passwordHash: "test", role: "ORGANIZER" },
    });
    await expect(
      service.getReport(eventId, otherOrg.id, { from: "2026-11-01", to: "2026-11-05" }),
    ).rejects.toThrow("This event is not yours");
  });

  it("seedBig on a small count uses the same code path and the report adds up", async () => {
    const result = await seedBig(prisma, { count: 100, days: 7 });
    expect(result.bookings).toBe(100);
    const loadEvent = await prisma.event.findFirst({ where: { name: LOAD_EVENT_NAME } });
    expect(loadEvent).not.toBeNull();
    const report = await service.getReport(loadEvent!.id, organizerId, {
      from: "2026-11-02",
      to: "2026-11-08",
    });
    const booked = report.perDay.reduce((sum, day) => sum + day.bookings, 0);
    expect(booked).toBe(100);
    // All 100 seats are in the first section at 500 BDT each.
    const revenue = report.perDay.reduce((sum, day) => sum + day.revenuePoisha, 0);
    expect(revenue).toBe(100 * 50000);
    // Every refund is half of one 500 BDT seat.
    expect(report.refunds.totalPoisha).toBe(report.refunds.count * 25000);
    // Refunded seats stop counting as sold (their status is
    // REFUNDED, not PAID), so the sold count is 100 minus the
    // refunds in this run.
    expect(report.perSection[0]).toEqual({
      section: "S01",
      seatsSold: 100 - report.refunds.count,
      totalSeats: 10000,
      occupancyPercent: 1,
    });
  });
});
