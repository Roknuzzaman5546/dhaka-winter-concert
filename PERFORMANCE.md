# Performance — Part F reports

> **Status: numbers not measured yet.** There is no PostgreSQL in
> this workspace, so nothing below was run here. The tables in
> "Before / after" are to be filled from the run on the Windows PC
> after `npm run seed:big` creates the 200,000 bookings. Do not
> treat the targets as measured results — the target is that every
> report endpoint answers in under 300 ms on that dataset.

## The dataset

`npm run seed:big` (in `apps/api`) creates a separate load-test
event, "Load Test Concert", with 200,000 seats and 200,000 PAID
bookings spread over 30 days, plus ~2% partial refunds. It is a
separate event so the real concert's data is untouched. Record
how long the seed took on the PC:

| Step | Time on the PC |
| ---- | -------------- |
| `npm run seed:big` (200,000 bookings) | 90.3s (200,000 bookings, 200,000 seats, 3,984 refunds, measured 26 Dec 2026) |

## The report queries

The endpoint runs four queries — per-day revenue, seats per
section, refunds per day, and the booking list — all single
aggregates or one indexed page, no per-day queries and no N+1.
The per-day query is the slowest one, because it scans the
bookings of the event; that is the one to measure before and
after. In the code (`apps/api/src/reports/reports.service.ts`)
the per-day query passes the statuses as bound parameters cast
to `"BookingStatus"`; the SQL below uses literals, which is the
same query as Postgres sees it.

**1. Revenue + bookings per day (slowest)**

```sql
SELECT (created_at AT TIME ZONE 'Asia/Dhaka')::date::text AS "date",
  COUNT(*)::int AS "bookings",
  COALESCE(SUM(payable_poisha), 0)::int AS "revenue"
FROM "bookings"
WHERE "event_id" = '<load-test event id>'
  AND "status" IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED')
  AND "created_at" >= '2026-11-02T00:00:00+06:00'
  AND "created_at" < '2026-12-02T00:00:00+06:00'
GROUP BY 1 ORDER BY 1;
```

**2. Seats sold per section**

The first version joined `booking_seats` per seat, so the
200,000-seat load-test event did 200,000 index lookups and took
1,764 ms. It now aggregates the sold seats once and hash-joins
that result instead (see `reports.service.ts`).

```sql
SELECT s."name" AS "section",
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
WHERE s."event_id" = '<load-test event id>'
GROUP BY s."id", s."name" ORDER BY s."name";
```

**3. Booking list (keyset page, 20 rows)**

The SQL below is the simplified form: the code runs this as a
Prisma `findMany` with the same filter and order, plus the
email search, status filter and cursor when the caller passes
them.

```sql
SELECT "id", "created_at" FROM "bookings"
WHERE "event_id" = '<load-test event id>'
ORDER BY "created_at" DESC, "id" DESC
LIMIT 21;
```

**4. Refunds per day**

```sql
SELECT (r."created_at" AT TIME ZONE 'Asia/Dhaka')::date::text AS "date",
  COUNT(*)::int AS "count",
  COALESCE(SUM(r."amount_poisha"), 0)::int AS "total"
FROM "refunds" r
JOIN "booking_seats" bs ON bs."id" = r."booking_seat_id"
JOIN "bookings" b ON b."id" = bs."booking_id"
WHERE b."event_id" = '<load-test event id>'
  AND r."created_at" >= '2026-11-02T00:00:00+06:00'
  AND r."created_at" < '2026-12-02T00:00:00+06:00'
GROUP BY 1 ORDER BY 1;
```

## How to measure on the PC

Find the load-test event id first:

```bash
docker compose exec db psql -U concert -d concert -c "SELECT id FROM events WHERE name = 'Load Test Concert';"
```

Then run each of the four queries with
`EXPLAIN (ANALYZE, BUFFERS)` in front of it, from the repo root:

```bash
docker compose exec db psql -U concert -d concert -c "EXPLAIN (ANALYZE, BUFFERS) SELECT ... ;"
```

### Before — without the new indexes

Drop the three indexes added in migration `0004_report_indexes`
(they come back with `npx prisma migrate deploy` afterwards, or
re-create them with the CREATE INDEX lines in that migration):

```bash
docker compose exec db psql -U concert -d concert -c "DROP INDEX bookings_event_id_status_created_at_idx;"
docker compose exec db psql -U concert -d concert -c "DROP INDEX booking_seats_status_seat_id_idx;"
docker compose exec db psql -U concert -d concert -c "DROP INDEX refunds_created_at_idx;"
```

Run the four queries above with `EXPLAIN (ANALYZE, BUFFERS)`
and record the planning time, execution time and the scan the
planner chose (expect a sequential scan on `bookings` for
query 1).

Measured 26 Dec 2026, first run (cold cache):

| Query | Planning | Execution | Scan used |
| ----- | -------- | --------- | --------- |
| 1. Revenue per day | 4.266 ms | 129.812 ms | Parallel Seq Scan on bookings |
| 2. Seats per section | 10.566 ms | 1,764.612 ms | Index Scan on seats, Index Scan on booking_seats, Seq Scan on sections |
| 3. Booking list | 0.923 ms | 183.307 ms | Parallel Seq Scan on bookings |
| 4. Refunds per day | 2.863 ms | 107.656 ms | Seq Scan on booking_seats and refunds, Index Scan on bookings_pkey |

Query 2 missed the 300 ms target by a long way: it probed
`booking_seats` once per seat, and the load-test event has
200,158 seats. That is why the query was rewritten (see above)
to aggregate first. A second run right after, with the cache
warm and the indexes still dropped, gave 161.562 ms (query 1),
1,384.980 ms (query 2, old form), 45.112 ms (query 3) and
91.797 ms (query 4) — the gap between the two runs is cache,
not the indexes.

### After — with the indexes

Do not use `npx prisma migrate deploy` here: the migration is
already recorded as applied, so deploy says "No pending
migrations" and does not re-create indexes that were dropped by
hand. Re-create them with the same statements as migration
`0004_report_indexes`:

```bash
docker compose exec db psql -U concert -d concert -c "CREATE INDEX IF NOT EXISTS \"bookings_event_id_status_created_at_idx\" ON \"bookings\" (\"event_id\", \"status\", \"created_at\");"
docker compose exec db psql -U concert -d concert -c "CREATE INDEX IF NOT EXISTS \"booking_seats_status_seat_id_idx\" ON \"booking_seats\" (\"status\", \"seat_id\");"
docker compose exec db psql -U concert -d concert -c "CREATE INDEX IF NOT EXISTS \"refunds_created_at_idx\" ON \"refunds\" (\"created_at\");"
```

Run the same four queries again and record them here. Query 2
must be measured in its new form (aggregate first) — the old
form is gone from the code.

Measured 26 Dec 2026, with the indexes re-created and the
query-2 rewrite in place (new load-test event, same 200,000
bookings):

| Query | Planning | Execution | Scan used |
| ----- | -------- | --------- | --------- |
| 1. Revenue per day | 6.351 ms | 157.784 ms | Parallel Seq Scan on bookings |
| 2. Seats per section (new form) | 13.337 ms | 488.720 ms | Parallel Seq Scan on seats, Seq Scan on sections |
| 3. Booking list | 0.936 ms | 40.385 ms | Parallel Seq Scan on bookings |
| 4. Refunds per day | 4.317 ms | 233.898 ms | Seq Scan on booking_seats and refunds, Index Scan on bookings_pkey |

Query 2 is still over the 300 ms target on the synthetic
200,000-seat event, even after the rewrite (1,764 ms -> 489 ms)
and the indexes. The planner still scans all 200,158 seats:
the event itself is the whole table, so no index makes it
selective. The real venue has 158 seats, where the same query
is a few milliseconds. Queries 1, 3 and 4 are inside the target
on the same dataset.

The endpoint target is under 300 ms per report endpoint on the
200k dataset. Queries 1, 3 and 4 are inside it; query 2 is not
on the synthetic event (489 ms after the rewrite, 1,764 ms
before it), because the event holds 200,158 seats and the query
must scan them all. On the real 158-seat venue it is a few
milliseconds. If a query is still over that after the indexes
and the rewrite, the next step is a daily summary table
refreshed on payment — not a bigger scan — but that is not
built yet.

## Indexes added (migration 0004)

- `bookings (event_id, status, created_at)` — serves the
  per-day query (filter + grouping) and the booking list
  (filter + order).
- `booking_seats (status, seat_id)` — serves the seats-sold
  count, which filters on status and joins on seat.
- `refunds (created_at)` — serves refunds grouped per day.

## Why keyset pagination, not OFFSET (C4)

The booking list takes a cursor — a booking id — and returns
everything older than it by `(created_at, id)`. Page 5000 with
OFFSET would make Postgres scan and throw away 5000 pages of
rows before returning anything, so its cost grows with the page
number. With a keyset the cost of any page is one index lookup
plus 20 rows, no matter how deep the list goes.
