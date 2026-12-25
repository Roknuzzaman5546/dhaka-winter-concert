// Live-Postgres tests for holds (TC-05, TC-06, TC-07, TC-14, TC-15).
//
// These need a real database with the seed applied (see README, Step 2):
//   docker compose up -d db
//   cd apps/api && npx prisma migrate deploy && npm run db:seed
//   DATABASE_URL=postgres://concert:concert@localhost:5433/concert npm test -- holds.integration
//
// If DATABASE_URL is not set the whole file is skipped, so plain
// `npm test` still passes on a machine without a database.
import { Test, type TestingModule } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import { ClockService } from "../common/clock.service";
import { PrismaModule } from "../prisma/prisma.module";
import { HoldsService, HoldConflictException, HoldValidationException } from "./holds.service";
import { HoldsModule } from "./holds.module";

jest.setTimeout(120000);

const hasDb = !!process.env.DATABASE_URL;
const describeDb = hasDb ? describe : describe.skip;

function violationsOf(error: unknown): { ruleId: string; seats: string[] }[] {
  if (error instanceof HoldConflictException || error instanceof HoldValidationException) {
    return (error.getResponse() as { violations: { ruleId: string; seats: string[] }[] }).violations;
  }
  throw error;
}

describeDb("holds integration (live Postgres)", () => {
  let moduleRef: TestingModule;
  let service: HoldsService;
  let clock: ClockService;
  let prisma: PrismaClient;
  let eventId: string;
  const userIds: string[] = [];
  let counter = 0;
  let now = new Date("2026-12-20T00:00:00.000Z");

  async function makeUser(): Promise<string> {
    counter += 1;
    const user = await prisma.user.create({
      data: {
        email: `hold-test-${Date.now()}-${counter}@example.com`,
        name: "Hold Test",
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
    await prisma.bookingSeat.deleteMany({ where: { booking: { userId: { in: userIds } } } });
    await prisma.booking.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    userIds.length = 0;
  }

  beforeAll(async () => {
    prisma = new PrismaClient();
    const event = await prisma.event.findFirst({ where: { name: "Dhaka Winter Concert" } });
    if (!event) throw new Error("Seed event not found — run the seed first (README, Step 2)");
    eventId = event.id;
    moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, HoldsModule],
    }).compile();
    service = moduleRef.get(HoldsService);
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

  it("TC-05: 50 parallel requests for C-1, C-2 — exactly one hold", async () => {
    const users = await Promise.all(Array.from({ length: 50 }, () => makeUser()));
    const results = await Promise.allSettled(
      users.map((userId, i) =>
        service.createHold(userId, { eventId, seats: ["C-1", "C-2"] }, `tc05-${i}`),
      ),
    );
    const succeeded = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(succeeded).toHaveLength(1);
    expect(rejected).toHaveLength(49);
    for (const r of rejected) {
      if (r.status === "rejected") {
        const violations = violationsOf(r.reason);
        expect(violations[0].ruleId).toBe("SEAT_TAKEN");
        expect([...violations[0].seats].sort()).toEqual(["C-1", "C-2"]);
      }
    }
  });

  it("TC-06: E-1,E-2 vs E-4,E-5 in parallel, 20 times — exactly one wins, E-3 never left alone", async () => {
    for (let round = 0; round < 20; round++) {
      const [userA, userB] = await Promise.all([makeUser(), makeUser()]);
      const results = await Promise.allSettled([
        service.createHold(userA, { eventId, seats: ["E-1", "E-2"] }, `tc06-${round}-a`),
        service.createHold(userB, { eventId, seats: ["E-4", "E-5"] }, `tc06-${round}-b`),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      // The loser is rejected for the lonely seat E-3 (its own seats
      // are still free), never with a server error.
      for (const r of results) {
        if (r.status === "rejected") {
          expect(
            r.reason instanceof HoldConflictException || r.reason instanceof HoldValidationException,
          ).toBe(true);
          if (r.reason instanceof HoldValidationException) {
            expect(violationsOf(r.reason)[0].ruleId).toBe("LONELY_SEAT");
          }
        }
      }
      advanceMinutes(9);
    }
  });

  it("TC-07: same seats in opposite order, 20 times — exactly one wins, no deadlock", async () => {
    for (let round = 0; round < 20; round++) {
      const [userA, userB] = await Promise.all([makeUser(), makeUser()]);
      const results = await Promise.allSettled([
        service.createHold(userA, { eventId, seats: ["C-1", "C-2", "C-3"] }, `tc07-${round}-a`),
        service.createHold(userB, { eventId, seats: ["C-3", "C-2", "C-1"] }, `tc07-${round}-b`),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results) {
        if (r.status === "rejected") {
          expect(r.reason).toBeInstanceOf(HoldConflictException);
        }
      }
      advanceMinutes(9);
    }
  });

  it("TC-14: a hold past 8 minutes is free at once, worker or not", async () => {
    const userA = await makeUser();
    const userB = await makeUser();
    await service.createHold(userA, { eventId, seats: ["F-1", "F-2"] }, "tc14-a");
    advanceMinutes(9);
    const second = await service.createHold(userB, { eventId, seats: ["F-1", "F-2"] }, "tc14-b");
    expect(second.seats).toEqual(["F-1", "F-2"]);
  });

  it("TC-15: the same Idempotency-Key twice returns the same hold", async () => {
    const user = await makeUser();
    const first = await service.createHold(user, { eventId, seats: ["G-1", "G-2"] }, "tc15-same");
    const second = await service.createHold(user, { eventId, seats: ["G-1", "G-2"] }, "tc15-same");
    expect(second.bookingId).toBe(first.bookingId);
    expect(second.holdExpiresAt).toEqual(first.holdExpiresAt);
    expect(second.price.payablePoisha).toBe(first.price.payablePoisha);
    const count = await prisma.booking.count({ where: { userId: user, idempotencyKey: "tc15-same" } });
    expect(count).toBe(1);
  });
});
