import { PrismaClient } from "@prisma/client";

// Seed for Appendix A: the Dhaka Winter Concert venue, event, sections,
// rows, seats and promotions. Safe to run more than once — every write is
// an upsert keyed on a unique field.
//
// Run with: npm run db:seed   (needs DATABASE_URL, see .env.example)
//
// Test accounts (placeholder password hash, not a real credential —
// proper auth and password hashing land with the auth step):
//   customer:  customer@example.com  / changeme
//   organizer: organizer@example.com / changeme

const prisma = new PrismaClient();

const VENUE_NAME = "Dhaka Winter Concert Hall";
const EVENT_NAME = "Dhaka Winter Concert";
// 15 January 2027, 7:00 PM Asia/Dhaka.
const EVENT_STARTS_AT = new Date("2027-01-15T19:00:00+06:00");

const SECTIONS = [
  { name: "VIP", pricePoisha: 350000, rows: ["A", "B"], seatsPerRow: 10 },
  { name: "GOLD", pricePoisha: 225000, rows: ["C", "D", "E", "F"], seatsPerRow: 12 },
  {
    name: "SILVER",
    pricePoisha: 127500,
    rows: ["G", "H", "J", "K", "L", "M"],
    seatsPerRow: 15,
  },
];

const PROMOTIONS = [
  {
    key: "P1",
    code: null,
    type: "EARLY_BIRD" as const,
    percent: 12,
    capPoisha: null,
    minSubtotalPoisha: null,
    minSeats: null,
    validFrom: null,
    validTo: new Date("2027-01-01T00:00:00+06:00"),
    appliesToSections: ["GOLD", "SILVER"],
  },
  {
    key: "P2",
    code: null,
    type: "GROUP" as const,
    percent: 8,
    capPoisha: null,
    minSubtotalPoisha: null,
    minSeats: 4,
    validFrom: null,
    validTo: null,
    appliesToSections: [],
  },
  {
    key: "P3",
    code: "STAGE15",
    type: "COUPON" as const,
    percent: 15,
    capPoisha: 60000,
    minSubtotalPoisha: 500000,
    minSeats: null,
    validFrom: null,
    validTo: new Date("2027-01-10T00:00:00+06:00"),
    appliesToSections: [],
  },
];

async function main() {
  const venue = await prisma.venue.upsert({
    where: { name: VENUE_NAME },
    update: {},
    create: { name: VENUE_NAME, address: "Dhaka, Bangladesh" },
  });

  const event = await prisma.event.upsert({
    where: { venueId_name: { venueId: venue.id, name: EVENT_NAME } },
    update: { startsAt: EVENT_STARTS_AT },
    create: { venueId: venue.id, name: EVENT_NAME, startsAt: EVENT_STARTS_AT },
  });

  let seatCount = 0;
  for (const [index, section] of SECTIONS.entries()) {
    const savedSection = await prisma.section.upsert({
      where: { eventId_name: { eventId: event.id, name: section.name } },
      update: { pricePoisha: section.pricePoisha, sortOrder: index },
      create: {
        eventId: event.id,
        name: section.name,
        pricePoisha: section.pricePoisha,
        sortOrder: index,
      },
    });

    for (const [rowIndex, rowName] of section.rows.entries()) {
      const row = await prisma.row.upsert({
        where: { sectionId_name: { sectionId: savedSection.id, name: rowName } },
        update: { sortOrder: rowIndex },
        create: { sectionId: savedSection.id, name: rowName, sortOrder: rowIndex },
      });

      for (let number = 1; number <= section.seatsPerRow; number++) {
        await prisma.seat.upsert({
          where: { rowId_number: { rowId: row.id, number } },
          update: {},
          create: { rowId: row.id, sectionId: savedSection.id, number },
        });
        seatCount++;
      }
    }
  }

  for (const promotion of PROMOTIONS) {
    await prisma.promotion.upsert({
      where: { key: promotion.key },
      update: { ...promotion, eventId: event.id },
      create: { ...promotion, eventId: event.id },
    });
  }

  const customer = await prisma.user.upsert({
    where: { email: "customer@example.com" },
    update: {},
    create: {
      email: "customer@example.com",
      name: "Test Customer",
      passwordHash: "placeholder-change-before-use",
      role: "CUSTOMER",
    },
  });

  const organizer = await prisma.user.upsert({
    where: { email: "organizer@example.com" },
    update: {},
    create: {
      email: "organizer@example.com",
      name: "Test Organizer",
      passwordHash: "placeholder-change-before-use",
      role: "ORGANIZER",
    },
  });

  await prisma.organizerEvent.upsert({
    where: {
      organizerId_eventId: { organizerId: organizer.id, eventId: event.id },
    },
    update: {},
    create: { organizerId: organizer.id, eventId: event.id },
  });

  console.log(`Seeded event "${event.name}" (${event.startsAt.toISOString()})`);
  console.log(`Sections: ${SECTIONS.length}, seats: ${seatCount}`);
  console.log(`Promotions: ${PROMOTIONS.map((p) => p.key).join(", ")}`);
  console.log(`Customer: ${customer.email}, organizer: ${organizer.email}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
