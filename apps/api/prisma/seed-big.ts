// Big seed runner: creates the load-test event with many PAID
// bookings, for the Part F reports. Run with:
//   npm run seed:big
//   BIG_COUNT=1000 BIG_DAYS=7 npm run seed:big
// Needs DATABASE_URL and the normal seed run first (for the
// organizer account). Re-running deletes the old load-test event
// and its data first.
import { PrismaClient } from "@prisma/client";
import { LOAD_SEAT_COUNT, seedBig } from "../src/reports/seed-big";

async function main() {
  const prisma = new PrismaClient();
  const count = Number(process.env.BIG_COUNT || 200000);
  const days = Number(process.env.BIG_DAYS || 30);
  try {
    console.log(`Seeding ${count} bookings over ${days} days (max ${LOAD_SEAT_COUNT} seats)...`);
    const result = await seedBig(prisma, { count, days });
    console.log(
      `Seeded ${result.bookings} bookings, ${result.seats} seats, ${result.refunds} refunds in ${(result.ms / 1000).toFixed(1)}s`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
