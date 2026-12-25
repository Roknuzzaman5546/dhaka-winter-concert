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

Seeded by `npm run db:seed` (see "Step 2 — database" below).
The password is `changeme`, stored as a bcrypt hash.

- Customer: `customer@example.com` / `changeme`
- Organizer: `organizer@example.com` / `changeme`

Sign in with `POST /auth/login` and send the returned token as
`Authorization: Bearer <token>`.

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
npx prisma migrate deploy  # applies all migrations; needs a live database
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

## Step 4 — seat holds

`POST /holds` (JWT required, `Idempotency-Key` header required)
holds up to 6 seats from one event for 8 minutes. The body takes
seat labels, as in the assignment (`"C-1"`, `"G-2"`), plus an
optional coupon:

```bash
curl -X POST http://localhost:3001/holds \
  -H "Authorization: Bearer <token>" \
  -H "Idempotency-Key: my-key-1" \
  -H "Content-Type: application/json" \
  -d '{"eventId": "<event id>", "seats": ["C-1", "C-2"], "coupon": "STAGE15"}'
```

Validation failures return 422 with every violation at once
(`MAX_SEATS`, `LONELY_SEAT`, `SEAT_NOT_FOUND`, `MIXED_EVENT`),
each naming the seats and a readable message. Seats that are
already sold or held return 409 listing exactly those seats.
A repeat with the same `Idempotency-Key` returns the same hold.

Two decisions, in short. D1: a double sale is stopped by locking
the whole row (`SELECT ... FOR UPDATE`, rows in a fixed order so
opposite orders cannot deadlock) inside one transaction and
re-checking inside it, with the partial unique index on active
booking seats as the last defence; a check in code alone was
rejected because two requests can both pass it at the same time.
D2: if a row has only two free seats left, side by side, taking
one of them is allowed — blocking it would leave a seat that can
never be sold.

All time rules use the server clock (`ClockService`); an expired
hold is free at once, even with the worker stopped, because the
hold transaction flips expired holds in the locked rows to
EXPIRED before checking.

Run the tests from `apps/api`:

```bash
npm test                          # unit tests only (no database needed)
DATABASE_URL=postgres://concert:concert@localhost:5433/concert npm test -- holds.integration
```

The integration tests need a live Postgres with the seed applied
(TC-05 to TC-07, TC-14, TC-15). Without `DATABASE_URL` they are
skipped. Migration `0002_hold_pricing` adds `coupon_code` and
`price_breakdown` to bookings, so a repeated idempotent request
returns the same price.

## Project layout

- `apps/api` — NestJS API and worker
- `apps/web` — Next.js frontend

## Status

Work in progress. Steps 1–4 done: skeleton, database and seed,
pricing engine, auth and seat holds. Next: payments.
