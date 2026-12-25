// Live-Postgres tests for payments (TC-16, TC-17, TC-18, TC-19).
//
// These need a real database with the seed applied and Redis running:
//   docker compose up -d
//   docker compose exec api npx prisma migrate deploy
//   docker compose exec api npm run db:seed
//   DATABASE_URL=postgres://concert:concert@localhost:5433/concert \
//   REDIS_URL=redis://localhost:6380 \
//   WEBHOOK_SECRET=test-webhook-secret \
//   npm test -- payments.integration
//
// If DATABASE_URL is not set the whole file is skipped, so plain
// `npm test` still passes on a machine without a database. Ticket
// assertions need Redis: without REDIS_URL the worker never starts
// and the ticket wait times out with a message saying so.
import { Test, type TestingModule } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { BookingsService } from "../bookings/bookings.service";
import { BookingsModule } from "../bookings/bookings.module";
import { ClockService } from "../common/clock.service";
import { CommonModule } from "../common/common.module";
import { HoldsModule } from "../holds/holds.module";
import { HoldsService } from "../holds/holds.service";
import { refundForSeat } from "../pricing/pricing";
import { PrismaModule } from "../prisma/prisma.module";
import { TicketsModule } from "../tickets/tickets.module";
import { PaymentsModule } from "./payments.module";
import { PaymentsService } from "./payments.service";
import { signWebhook } from "./webhook-signature";
import { WebhookService } from "./webhook.service";

jest.setTimeout(120000);

const WEBHOOK_SECRET = "test-webhook-secret";
process.env.WEBHOOK_SECRET = WEBHOOK_SECRET;

const hasDb = !!process.env.DATABASE_URL;
const describeDb = hasDb ? describe : describe.skip;

describeDb("payments integration (live Postgres)", () => {
  let moduleRef: TestingModule;
  let holds: HoldsService;
  let payments: PaymentsService;
  let webhooks: WebhookService;
  let bookings: BookingsService;
  let clock: ClockService;
  let prisma: PrismaClient;
  let eventId: string;
  let eventStartsAt: Date;
  const userIds: string[] = [];
  let counter = 0;
  let now = new Date("2026-12-20T00:00:00.000Z");

  async function makeUser(): Promise<string> {
    counter += 1;
    const user = await prisma.user.create({
      data: {
        email: `pay-test-${Date.now()}-${counter}@example.com`,
        name: "Payment Test",
        passwordHash: "test",
        role: "CUSTOMER",
      },
    });
    userIds.push(user.id);
    return user.id;
  }

  function advanceMinutes(minutes: number) {
    now = new Date(now.getTime() + minutes * 60 * 1000);
    clock.setNow(now);
  }

  async function cleanup() {
    const byUser = { booking: { userId: { in: userIds } } };
    await prisma.ticket.deleteMany({ where: { bookingSeat: byUser } });
    await prisma.refund.deleteMany({ where: { bookingSeat: byUser } });
    await prisma.bookingSeat.deleteMany({ where: byUser });
    await prisma.payment.deleteMany({ where: { booking: { userId: { in: userIds } } } });
    await prisma.booking.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.webhookEvent.deleteMany({ where: { eventId: { startsWith: "evt-tc" } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    userIds.length = 0;
  }

  async function sendWebhook(
    payload: { eventId: string; paymentRef: string; status: "SUCCEEDED" | "FAILED"; amountPoisha: number },
    options?: { badSignature?: boolean; timestampOffsetSeconds?: number },
  ) {
    const rawBody = JSON.stringify(payload);
    const timestamp = String(Math.floor(clock.now().getTime() / 1000) + (options?.timestampOffsetSeconds ?? 0));
    const signature = options?.badSignature ? "0".repeat(64) : signWebhook(WEBHOOK_SECRET, timestamp, rawBody);
    return webhooks.handleWebhook(rawBody, timestamp, signature);
  }

  async function waitForTickets(bookingId: string, count: number, timeoutMs = 15000): Promise<void> {
    const start = Date.now();
    for (;;) {
      const found = await prisma.ticket.count({ where: { bookingSeat: { bookingId } } });
      if (found >= count) return;
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `Only ${found}/${count} tickets issued for ${bookingId} after ${timeoutMs}ms — is Redis up and REDIS_URL set?`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  async function holdAndPay(userId: string, seats: string[], key: string) {
    const hold = await holds.createHold(userId, { eventId, seats }, key);
    const payment = await payments.createPayment(userId, hold.bookingId);
    return { hold, payment };
  }

  beforeAll(async () => {
    prisma = new PrismaClient();
    const event = await prisma.event.findFirst({ where: { name: "Dhaka Winter Concert" } });
    if (!event) throw new Error("Seed event not found — run the seed first (README, Step 2)");
    eventId = event.id;
    eventStartsAt = event.startsAt;
    moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, HoldsModule, PaymentsModule, BookingsModule, TicketsModule],
    }).compile();
    holds = moduleRef.get(HoldsService);
    payments = moduleRef.get(PaymentsService);
    webhooks = moduleRef.get(WebhookService);
    bookings = moduleRef.get(BookingsService);
    clock = moduleRef.get(ClockService);
    clock.setNow(now);
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
    await moduleRef.close();
  });

  afterEach(async () => {
    await cleanup();
    now = new Date("2026-12-20T00:00:00.000Z");
    clock.setNow(now);
  });

  it("TC-16: duplicate webhook — one PAID booking, one ticket set, second webhook changes nothing", async () => {
    const user = await makeUser();
    const { hold, payment } = await holdAndPay(user, ["C-1", "C-2"], "tc16-hold");
    const payload = { eventId: "evt-tc16-1", paymentRef: payment.paymentRef, status: "SUCCEEDED" as const, amountPoisha: hold.price.payablePoisha };
    const first = await sendWebhook(payload);
    expect(first.action).toBe("CONFIRM");
    expect((await prisma.booking.findUnique({ where: { id: hold.bookingId } }))?.status).toBe("PAID");
    expect((await prisma.payment.findUnique({ where: { paymentRef: payment.paymentRef } }))?.status).toBe("SUCCEEDED");
    await waitForTickets(hold.bookingId, 2);

    const duplicate = await sendWebhook(payload);
    expect(duplicate.duplicate).toBe(true);
    expect(await prisma.ticket.count({ where: { bookingSeat: { bookingId: hold.bookingId } } })).toBe(2);

    const secondEvent = await sendWebhook({ ...payload, eventId: "evt-tc16-2" });
    expect(secondEvent.action).toBe("NOOP");
    expect(await prisma.ticket.count({ where: { bookingSeat: { bookingId: hold.bookingId } } })).toBe(2);
    expect(await prisma.booking.count({ where: { userId: user, status: "PAID" } })).toBe(1);
  });

  it("TC-17: webhook 9 minutes after the hold expired — seats free, the customer is confirmed on a new booking", async () => {
    const user = await makeUser();
    const { hold, payment } = await holdAndPay(user, ["F-1", "F-2"], "tc17-free-hold");
    advanceMinutes(9);
    const result = await sendWebhook({
      eventId: "evt-tc17-free",
      paymentRef: payment.paymentRef,
      status: "SUCCEEDED",
      amountPoisha: hold.price.payablePoisha,
    });
    expect(result.action).toBe("CONFIRM_REBOOK");
    expect(result.bookingId).not.toBe(hold.bookingId);
    expect((await prisma.booking.findUnique({ where: { id: hold.bookingId } }))?.status).toBe("EXPIRED");
    expect((await prisma.booking.findUnique({ where: { id: result.bookingId! } }))?.status).toBe("PAID");
    expect((await prisma.payment.findUnique({ where: { paymentRef: payment.paymentRef } }))?.status).toBe("SUCCEEDED");
    await waitForTickets(result.bookingId!, 2);
  });

  it("TC-17: webhook 9 minutes after the hold expired — seats taken, the payment waits for a refund", async () => {
    const userA = await makeUser();
    const { hold, payment } = await holdAndPay(userA, ["G-1", "G-2"], "tc17-taken-hold");
    advanceMinutes(9);
    const userB = await makeUser();
    const holdB = await holds.createHold(userB, { eventId, seats: ["G-1", "G-2"] }, "tc17-taken-hold-b");
    expect(holdB.seats).toEqual(["G-1", "G-2"]);
    const result = await sendWebhook({
      eventId: "evt-tc17-taken",
      paymentRef: payment.paymentRef,
      status: "SUCCEEDED",
      amountPoisha: hold.price.payablePoisha,
    });
    expect(result.action).toBe("REFUND_PENDING");
    expect((await prisma.payment.findUnique({ where: { paymentRef: payment.paymentRef } }))?.status).toBe("REFUND_PENDING");
    expect((await prisma.booking.findUnique({ where: { id: hold.bookingId } }))?.status).toBe("EXPIRED");
    expect((await prisma.booking.findUnique({ where: { id: holdB.bookingId } }))?.status).toBe("HELD");
    expect(await prisma.ticket.count({ where: { bookingSeat: { bookingId: hold.bookingId } } })).toBe(0);
  });

  it("TC-18: bad signature, stale timestamp and amount mismatch change nothing", async () => {
    const user = await makeUser();
    const { hold, payment } = await holdAndPay(user, ["D-1", "D-2"], "tc18-hold");
    const payload = { eventId: "evt-tc18-1", paymentRef: payment.paymentRef, status: "SUCCEEDED" as const, amountPoisha: hold.price.payablePoisha };

    await expect(sendWebhook(payload, { badSignature: true })).rejects.toThrow("Invalid webhook");
    await expect(sendWebhook({ ...payload, eventId: "evt-tc18-2" }, { timestampOffsetSeconds: -600 })).rejects.toThrow("Invalid webhook");
    expect((await prisma.booking.findUnique({ where: { id: hold.bookingId } }))?.status).toBe("HELD");
    expect((await prisma.payment.findUnique({ where: { paymentRef: payment.paymentRef } }))?.status).toBe("PENDING");
    expect(await prisma.webhookEvent.count({ where: { eventId: { startsWith: "evt-tc18" } } })).toBe(0);

    const mismatch = await sendWebhook({ ...payload, eventId: "evt-tc18-3", amountPoisha: hold.price.payablePoisha - 100 });
    expect(mismatch.action).toBe("FAIL_AMOUNT_MISMATCH");
    const failed = await prisma.payment.findUnique({ where: { paymentRef: payment.paymentRef } });
    expect(failed?.status).toBe("FAILED");
    expect(failed?.failureReason).toBe("AMOUNT_MISMATCH");
    expect((await prisma.booking.findUnique({ where: { id: hold.bookingId } }))?.status).toBe("HELD");
    expect(await prisma.ticket.count({ where: { bookingSeat: { bookingId: hold.bookingId } } })).toBe(0);

    const gatewayFailed = await sendWebhook({ ...payload, eventId: "evt-tc18-4", status: "FAILED" });
    expect(gatewayFailed.action).toBe("NOOP");
  });

  it("TC-19: cancel — refund per tier, seats back on sale", async () => {
    const user = await makeUser();
    const { hold, payment } = await holdAndPay(user, ["H-1", "H-2", "H-3"], "tc19-hold");
    await sendWebhook({
      eventId: "evt-tc19-1",
      paymentRef: payment.paymentRef,
      status: "SUCCEEDED",
      amountPoisha: hold.price.payablePoisha,
    });
    expect((await prisma.booking.findUnique({ where: { id: hold.bookingId } }))?.status).toBe("PAID");
    await waitForTickets(hold.bookingId, 3);

    const seats = await prisma.bookingSeat.findMany({
      where: { bookingId: hold.bookingId },
      include: { seat: { include: { row: true } } },
      orderBy: { seat: { number: "asc" } },
    });
    const netH1 = seats.find((bs) => bs.seat.number === 1)!.netPricePoisha;
    const expected = refundForSeat(netH1, eventStartsAt, now);
    expect(expected.tier).toBe("90%");

    const partial = await bookings.cancelBooking(user, hold.bookingId, ["H-1"]);
    expect(partial.status).toBe("PARTIALLY_REFUNDED");
    expect(partial.refunds).toEqual([{ seat: "H-1", amountPoisha: expected.amountPoisha, tier: "90%" }]);
    expect(await prisma.ticket.count({ where: { bookingSeat: { bookingId: hold.bookingId } } })).toBe(2);

    // The cancelled seat is on sale again at once.
    const userB = await makeUser();
    const holdB = await holds.createHold(userB, { eventId, seats: ["H-1"] }, "tc19-hold-b");
    expect(holdB.seats).toEqual(["H-1"]);

    const rest = await bookings.cancelBooking(user, hold.bookingId);
    expect(rest.status).toBe("REFUNDED");
    expect(rest.refunds).toHaveLength(2);
    expect(await prisma.ticket.count({ where: { bookingSeat: { bookingId: hold.bookingId } } })).toBe(0);
    await expect(bookings.cancelBooking(user, hold.bookingId)).rejects.toThrow("Cannot cancel");

    // 0% tier: one hour before the event starts.
    now = new Date("2027-01-15T12:00:00.000Z");
    clock.setNow(now);
    const userC = await makeUser();
    const late = await holdAndPay(userC, ["J-1", "J-2"], "tc19-late-hold");
    await sendWebhook({
      eventId: "evt-tc19-2",
      paymentRef: late.payment.paymentRef,
      status: "SUCCEEDED",
      amountPoisha: late.hold.price.payablePoisha,
    });
    const lateCancel = await bookings.cancelBooking(userC, late.hold.bookingId);
    expect(lateCancel.status).toBe("REFUNDED");
    expect(lateCancel.refunds).toEqual([
      { seat: "J-1", amountPoisha: 0, tier: "0%" },
      { seat: "J-2", amountPoisha: 0, tier: "0%" },
    ]);
  });

  it("GET /bookings hides another customer's booking and shows why a payment did not confirm", async () => {
    const user = await makeUser();
    const other = await makeUser();
    const { hold, payment } = await holdAndPay(user, ["K-1", "K-2"], "tc19-view-hold");
    await sendWebhook({
      eventId: "evt-tc19-view",
      paymentRef: payment.paymentRef,
      status: "SUCCEEDED",
      amountPoisha: hold.price.payablePoisha - 100,
    });
    await expect(bookings.getBooking(other, "CUSTOMER", hold.bookingId)).rejects.toThrow("Booking not found");
    const view = await bookings.getBooking(user, "CUSTOMER", hold.bookingId);
    expect(view.status).toBe("HELD");
    expect(view.payments[0].status).toBe("FAILED");
    expect(view.payments[0].failureReason).toBe("AMOUNT_MISMATCH");
  });
});
