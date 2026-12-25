# Dhaka Winter Concert

Ticketing system for the Dhaka Winter Concert. Customers hold seats,
pay through a fake gateway, and get tickets. Organizers manage their
events and see reports.

## Setup

```bash
cp .env.example .env
docker compose up --build
```

- Web: http://localhost:3000
- API: http://localhost:3001
- API health: http://localhost:3001/health

## Test accounts

Seeded by `npm run db:seed` (see "Step 2 — database" below). The
password hash is a placeholder, not a real credential — proper auth
and password hashing land with the auth step.

- Customer: `customer@example.com` / `changeme`
- Organizer: `organizer@example.com` / `changeme`

## Step 2 — database

Prisma schema in `apps/api/prisma/schema.prisma`, hand-written
migration in `apps/api/prisma/migrations/0001_init/migration.sql`
(hand-written; it matches the schema exactly). Money is integer
poisha everywhere (1 BDT = 100 poisha).

Tables: venues, events, organizer_events, sections, rows, seats,
users, bookings, booking_seats, payments, webhook_events, tickets,
promotions, refunds. The seat double-sale guard is a partial unique
index — one active hold/paid booking per seat:

```sql
CREATE UNIQUE INDEX booking_seats_one_active_per_seat
  ON booking_seats (seat_id) WHERE status IN ('HELD', 'PAID');
```

On the Windows PC, with Docker running:

```bash
docker compose up -d db
cd apps/api
npx prisma migrate deploy  # applies 0001_init; needs a live database
                         # (use `prisma migrate dev` when changing the schema later)
npm run db:seed          # or: docker compose exec api npm run db:seed
npm run db:generate      # regenerate the client after schema changes
```

The seed creates the Appendix A data: event "Dhaka Winter Concert"
on 15 January 2027, 7:00 PM Asia/Dhaka — VIP rows A–B, 10 seats/row,
3500 BDT; GOLD rows C–F, 12 seats/row, 2250 BDT; SILVER rows
G–H, J–M (no row I), 15 seats/row, 1275 BDT — plus promotions P1
early bird 12% off GOLD/SILVER before 1 Jan 2027, P2 group 8% for
4+ seats, and P3 coupon STAGE15 (15%, capped at 600 BDT, min
subtotal 5000 BDT, before 10 Jan 2027). Re-running the seed is safe.

## Project layout

- `apps/api` — NestJS API and worker
- `apps/web` — Next.js frontend

## Status

Work in progress. Step 1 only: project skeleton and docker setup.
