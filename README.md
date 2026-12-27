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

Set `JWT_SECRET` and `WEBHOOK_SECRET` in `.env` to long random
values before running anything shared. The code falls back to
`dev-secret` / `dev-webhook-secret` when they are missing —
that is only for local development, and it is listed in
REVIEW.md 3 because a deployment without them would sign
tokens and webhooks with secrets anyone can read in this repo.

## Architecture

```
browser (Next.js, :3000)
  |  /api proxy (server-side, API_URL=http://api:3001)
  |  Socket.io (browser-side, NEXT_PUBLIC_API_URL=http://localhost:3001)
API (NestJS, :3001) ── Postgres :5432 (host :5433)
  |                    Redis :6379 (host :6380)
  +-- worker (same image, node dist/worker.js)
```

The API owns holds, pricing, payments, tickets and reports.
The worker only issues tickets from the BullMQ `tickets`
queue. The web app is a thin client: it never talks to the
database, and the JWT lives in an httpOnly cookie, never in
localStorage. All time rules read the server clock
(`ClockService`); the browser clock is never trusted.

Trade-offs, in short: correctness before scale. Holds lock the
whole row and re-check inside the transaction (D1) instead of
relying on `SERIALIZABLE` retries; the webhook is idempotent
instead of at-most-once; reports are aggregate queries with
keyset pagination instead of cached summaries. The price is
that live updates are in-process (one API instance) and the
report endpoint does four sequential queries — both are listed
in REVIEW.md with the fix for each.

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

## Step 5 — payments

`POST /payments` (JWT, only the booking owner) creates a PENDING
payment for a HELD booking and returns a fake-gateway URL:

```bash
curl -X POST http://localhost:3001/payments \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"bookingId": "<booking id>"}'
# -> {"paymentRef": "PAY-...", "amountPoisha": 722000, "gatewayUrl": "/gateway/PAY-..."}
```

Open the gateway URL in a browser. It is a plain page with four
buttons: Succeed, Fail, Succeed + webhook twice, and Succeed +
webhook after 9 minutes. Each button makes the server send the
matching signed webhook to itself, as a real gateway would.

`POST /webhooks/payment` verifies the webhook before touching any
state: headers `X-Timestamp` and `X-Signature`, where the signature
is hex HMAC-SHA256 of `{timestamp}.{raw body}` with the secret from
`WEBHOOK_SECRET`. A bad signature or a timestamp more than 5 minutes
from server time is rejected with 401 and changes nothing — not even
a stored event, because an untrusted payload must not be able to
block the real event with its event_id. Every verified event is
stored in `webhook_events` under its unique `event_id` and never
deleted; a repeat of the same event returns 200 without
re-processing anything.

On a successful webhook, in one transaction, the booking goes
HELD -> PAID, its seats HELD -> PAID, the payment goes
PENDING -> SUCCEEDED, and a ticket job is queued on BullMQ (queue
`tickets`). Ticket creation is idempotent — one ticket per booking
seat, enforced by the UNIQUE on `tickets.booking_seat_id` — so a
job can safely run twice. If the webhook amount does not match the
booking's payable, the payment is marked FAILED with the reason
`AMOUNT_MISMATCH` and the booking stays HELD, so an organizer can
see why it did not confirm on `GET /bookings/:id`.

Two decisions, in short. D3: if the webhook arrives after the hold
expired (more than 8 minutes), and the seats are still free, the
customer is confirmed on a new booking for the same seats and the
old booking expires; if someone else bought any of the seats, the
payment is marked `REFUND_PENDING` and nothing is confirmed. D4:
payment and booking states are guarded in the service layer
(`src/payments/payment-state.ts`) — a database CHECK constraint
cannot enforce transitions, because it only sees the new row and
not the old status.

`POST /bookings/:id/cancel` (JWT, owner only) cancels some seats
(body: `{"seats": ["H-1"]}`) or all of them (no body). Each seat
refunds its net price at the tier for the time left until the event
(90% at 72 hours or more, 50% at 24 hours or more, otherwise 0%),
the service fee and VAT are not refunded, the seat goes back on
sale at once, and the booking becomes PARTIALLY_REFUNDED or
REFUNDED. A refunded seat's ticket is void. `GET /bookings/:id`
(owner, or the organizer of the event — anyone else gets 404)
shows the booking, its payments with failure reasons, its refunds,
and, after a late payment, the new booking id.

Tickets need Redis. The ticket worker runs inside the API process
and also as its own process: `npm run start:worker`, or the
`worker` service in `docker-compose.yml`. If `REDIS_URL` is not
set, the API still starts — enqueueing is a no-op that logs a
warning — but no tickets are issued until Redis is back.

Run the tests from `apps/api`:

```bash
npm test                          # unit tests only (no database needed)
DATABASE_URL=postgres://concert:concert@localhost:5433/concert \
REDIS_URL=redis://localhost:6380 \
WEBHOOK_SECRET=test-webhook-secret \
npm test -- payments.integration
```

The payments integration tests need a live Postgres with the seed
applied and Redis running (TC-16 to TC-19). Without `DATABASE_URL`
they are skipped. Migration `0003_payment_refund_pending` adds the
`REFUND_PENDING` payment status and a `failure_reason` column on
payments.

## Step 6 — live seat map and UI

Run everything with `docker compose up --build` and open
http://localhost:3000. The web app is Next.js with Tailwind.

Four screens: login, seat map, checkout / my bookings, and the
organizer dashboard. Sign in as `customer@example.com` /
`changeme` or `organizer@example.com` / `changeme`. The JWT lives
in an httpOnly cookie set by the login route handler — never in
localStorage. The access token lasts 15 minutes; a second
httpOnly cookie holds the rotating refresh token, and the app
refreshes silently every 14 minutes (or once, on a 401) so a
long session is never interrupted. Only the active hold
(`bookingId`, `holdExpiresAt`) is kept in localStorage, so the
countdown survives a refresh.

The seat map is mobile-first (360px, 44px tap targets, section
filter first then row filter — D5), works with keyboard only, and
shows each seat's state by letter as well as colour (free = number,
held = H, sold = X, selected = check). Selecting up to 6 seats
shows the full price breakdown from the price-preview endpoint
(gross, early bird, discount, fee, VAT, payable). If a selected
seat is taken by someone else, the map names that seat, drops it,
and keeps the rest. The hold countdown runs on server time, and
on expiry it says plainly the hold expired and the seats are free
again.

Live updates run over Socket.io. The browser joins the event's
room with its JWT, and every seat change arrives as
`seats-changed` with a sequence number and the changed seats.
D6: if the browser sees a gap in the sequence numbers, or when
it reconnects, it fetches the full snapshot again (with the
current version) instead of trusting the partial updates.

Manual checklist: sign in; hold 2 seats and check the countdown
survives a refresh; open the same event in a second browser as
the other account and take a seat there — it must show on the
first map within about a second; pay through the gateway and
check the ticket codes; cancel a booking and check the refund
and that the seats go back on sale; as the organizer, check the
dashboard (seats sold, revenue, email search, pagination).

## Step 7 — reports (200,000 bookings)

`npm run seed:big` (in `apps/api`) creates a separate load-test
event, "Load Test Concert", with 200,000 seats and 200,000 PAID
bookings spread over 30 days, plus ~2% partial refunds. It is a
separate event, so the real concert is untouched. It deletes any
earlier load-test event first, so re-running it is safe.
`BIG_COUNT=1000 BIG_DAYS=7 npm run seed:big` seeds a smaller run
with the same code. The full seed took 90.3s on the PC
(200,000 bookings, 200,000 seats, 3,984 refunds, 26 Dec 2026);
see `PERFORMANCE.md`.

Report endpoint (organizer only — anyone else gets 403, including
another organizer):

```
GET /events/:eventId/reports?from=2026-11-01&to=2026-11-30&q=&status=PAID&cursor=
```

It returns revenue + bookings per business day in Asia/Dhaka
(empty days included with zeros), seats sold + occupancy per
section, refunds (count and total, per day), and the booking list
with email search, status filter and keyset pagination (cursor,
never OFFSET — see C4 in `PERFORMANCE.md`). A booking counts as
a sale on its creation day when it was paid for (PAID,
PARTIALLY_REFUNDED or REFUNDED); money given back is listed
under refunds, not netted off revenue. The organizer dashboard
page has a Reports section with a date range, the per-day and
per-section tables, and the booking list.

Every report endpoint must answer in under 300 ms on the 200k
dataset. The queries are single aggregates (see
`PERFORMANCE.md` for the SQL and the `EXPLAIN ANALYZE` commands
to run on the PC). Indexes added in migration
`0004_report_indexes`: `bookings (event_id, status, created_at)`,
`booking_seats (status, seat_id)`, `refunds (created_at)`.

`npm install` in `apps/api` regenerates the Prisma client
automatically (a `postinstall` script runs `prisma generate`),
so a schema change can no longer leave a stale client behind
after install.

Verify on the PC, from `apps/api`:

```bash
npm install
npx prisma generate
docker compose up --build -d
docker compose exec api npx prisma migrate deploy
docker compose exec api npm run db:seed
docker compose exec api npm run seed:big
DATABASE_URL=postgres://concert:concert@localhost:5433/concert npm test -- reports.integration
```

The integration tests need a live Postgres with the seed applied
(and the seedBig small-count run inside them). Without
`DATABASE_URL` they are skipped. Fill the before/after
`EXPLAIN ANALYZE` numbers in `PERFORMANCE.md` from that PC run.

## Step 8 — docs and CI

`DECISIONS.md` (D1–D8, C1–C4), `ANSWERS.md` (Q1–Q7, Appendix B
bookings B1–B6), `REVIEW.md` (19 problems found by reading the
code, serious first), `PERFORMANCE.md` (seed time measured,
EXPLAIN tables to be filled from the PC run). GitHub Actions
runs on every push and pull request (`.github/workflows/ci.yml`):
install, Prisma generate, API build, API unit tests, web type
check and web build. The integration suites skip in CI without
`DATABASE_URL` — that is expected; they run on the PC with a
live database (see "How to verify").

Part E, closed in this step: `POST /holds` is rate-limited to
30 attempts a minute per account
(`apps/api/src/holds/hold-rate-limit.guard.ts`, unit-tested),
returning 429 past the limit. The limit is in-memory per API
instance; with several instances it would have to live in
Redis. Access tokens now last 15 minutes, with a rotating
refresh token (7 days, stored only as a SHA-256 hash in the
`refresh_tokens` table, migration `0005_refresh_tokens`):
`POST /auth/refresh` swaps it for a new pair and revokes the
old one, reusing a rotated token revokes the whole family, and
`POST /auth/logout` revokes it. The web app keeps both tokens
in httpOnly cookies, refreshes silently every 14 minutes, and
retries a 401 once after a refresh (see DECISIONS.md D8 and
REVIEW.md 2).

## How to verify

On the PC, from the repo root (Git Bash), one command is enough —
the API container applies migrations and seeds the venue, event,
seats and test accounts on start
(`apps/api/docker-entrypoint.sh`; the seed is all upserts, so
re-running it on restart changes nothing):

```bash
docker compose up --build -d
```

Then open http://localhost:3000 and sign in as
`customer@example.com` / `changeme` or `organizer@example.com` /
`changeme`. The two steps above can also be run by hand if ever
needed:

```bash
docker compose exec api npx prisma migrate deploy
docker compose exec api npm run db:seed
```

Unit tests plus the production builds (no database needed):

```bash
cd apps/api && npm test
cd ../web && npx tsc --noEmit && npm run build
```

Integration tests (live Postgres; `seed:big` first for the
reports suite, so the load-test event exists):

```bash
cd apps/api
DATABASE_URL=postgres://concert:concert@localhost:5433/concert npm test -- holds.integration
DATABASE_URL=postgres://concert:concert@localhost:5433/concert REDIS_URL=redis://localhost:6380 WEBHOOK_SECRET=test-webhook-secret npm test -- payments.integration
docker compose exec api npm run seed:big
DATABASE_URL=postgres://concert:concert@localhost:5433/concert npm test -- reports.integration
```

Live browser checks (http://localhost:3000): sign in as
`customer@example.com` / `changeme`; hold seats and check the
countdown survives a refresh; pay through the gateway and check
the ticket codes; open the same event in a second browser as
the other account and take a seat there — it must show on the
first map within about a second; drop the connection briefly
and check the "Reconnecting…" notice and snapshot refresh; as
`organizer@example.com` / `changeme`, check the dashboard and
its Reports section (date range, per-day table, occupancy,
email search, pagination); cancel a booking and check the
refund and that the seats go back on sale.

## Still to check / known gaps

- The `EXPLAIN ANALYZE` before/after tables in
  `PERFORMANCE.md` are still blank — fill them from the PC run
  (the commands are in that file). The under-300 ms target for
  the report endpoints is unverified until then.
- The reports integration re-run after the Dhaka-local-time
  seed fix (Step 7) — `seed:big`, then the reports command
  above.
- Live browser checks still open: second-browser live update,
  reconnect, organizer dashboard reports, cancel/refund.
- Known gaps, with the fix for each, are in REVIEW.md. The
  biggest two left: refunds are recorded but never executed
  (item 4), and a ticket job is lost if Redis is down when the
  payment confirms (item 5). The 7-day access token (item 2)
  is fixed — see "Step 8" above.
- Build time was not logged during the work, so no hours
  figure is given here rather than an invented one.

## Project layout

- `apps/api` — NestJS API and worker
- `apps/web` — Next.js frontend
- `DECISIONS.md`, `ANSWERS.md`, `REVIEW.md`, `PERFORMANCE.md` — docs

## Status

Done: skeleton, database and seed, pricing engine, auth and
seat holds, payments and tickets, live seat map and UI, reports
(200k bookings), docs and CI. Submission deadline: 28 Dec 2026,
12:00 PM Asia/Dhaka.
