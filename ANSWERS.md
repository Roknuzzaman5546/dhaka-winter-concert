# Answers

The seven questions from the brief, answered by running the
code. The brief's question list is recorded in the PRD as its
numbered discussion points (C1–C4, D1–D7); the wording below
follows those points, since the literal question text is not in
this repo. Every number in this file was produced by the pricing
engine, a unit test, or a run on the PC — nothing here is
estimated. Where a number still needs the PC run, the file says
so and gives the exact command.

## Q1 — Two customers buy the same seat at the same time. What stops the double sale?

Three things, in order. First, the hold runs in one transaction
that locks the whole row (`SELECT ... FOR UPDATE`, rows in a
fixed order) and re-checks taken seats inside the transaction
(`apps/api/src/holds/holds.service.ts`). Second, a partial
unique index in Postgres allows only one active hold or paid
booking per seat
(`apps/api/prisma/migrations/0001_init/migration.sql`). Third,
the same request twice (double click, retry) returns the same
hold because of the `(user_id, idempotency_key)` unique
constraint — it never creates a second booking.

Test, on the PC with a live Postgres (25 Dec 2026):

```
TC-05: 50 parallel requests for C-1, C-2 — exactly one hold
TC-07: same seats in opposite order, 20 times — exactly one wins, no deadlock
```

Both passed. The command that runs them:

```bash
cd apps/api
DATABASE_URL=postgres://concert:concert@localhost:5433/concert npm test -- holds.integration
```

## Q2 — Why does locking only the requested seats leave E-3 lonely, and what do you do instead?

Two customers hold E-1, E-2 and E-4, E-5 at the same time.
Each one checks only its own seats, both checks pass, and E-3
sits alone between two taken blocks. After that, E-3 can never
be sold: taking a neighbour would strand it, and the
lonely-seat rule rejects any selection that creates a new lonely
seat. So the hold locks the whole row instead — the second
request waits for the lock, then sees the first request's seats
and is rejected for the lonely seat, not for a taken seat.

Test, on the PC with a live Postgres (25 Dec 2026):

```
TC-06: E-1,E-2 vs E-4,E-5 in parallel, 20 times — exactly one wins, E-3 never left alone
```

The loser gets 422 `LONELY_SEAT`, not 409, because its own
seats are still free. See DECISIONS.md C1 and D2.

## Q3 — The last two free seats in a row are side by side. Can a customer buy just one?

Yes. If a row has exactly two free seats left, side by side,
taking one of them is allowed even though it leaves the other
one alone (`apps/api/src/holds/lonely-seat.ts`,
`findNewlyLonelySeats`). Blocking it would leave a seat that
can never be sold: the moment one of the pair is taken, the
other becomes lonely, so no later booking could take it either.
The sale of one seat is worth more than the rule in that one
case.

Unit test, run in this workspace:

```
PASS src/holds/lonely-seat.spec.ts
```

The D2 exception is also what keeps TC-02/TC-03 passing: those
cases have many free seats, so the exception does not apply to
them.

## Q4 — How is the price worked out, and why does one second change the total?

The order is fixed: gross, then early bird 12% off GOLD/SILVER
seats (before 1 Jan 2027 00:00 Dhaka), then one booking
discount — the larger of group 8% (4+ seats) and coupon STAGE15
15% capped at 600 BDT with a 5,000 BDT minimum subtotal (before
10 Jan 2027), tie goes to the group discount — then a service
fee of 2.5% (at least 40 BDT, at most 150 BDT), then VAT 5%,
then the payable rounded half-up to whole BDT. Every
percentage step rounds half-up to the nearest poisha; only the
payable is rounded to whole BDT. The price is fixed at hold
time, from the promotions stored in the database.

One second matters because the early-bird window ends at
1 Jan 2027 00:00:00 Dhaka. Booking X (C-1, C-2, G-1, G-2, G-3)
at 31 Dec 2026 23:59:59 pays 7,220 BDT; the same booking one
second later, at 1 Jan 2027 00:00:00, pays 8,199 BDT — the 999
BDT early-bird discount is gone, and the discount that wins
changes from the coupon (600 BDT, capped) to the group discount
(666 BDT). Full breakdowns are in Appendix B below.

Unit tests, run in this workspace:

```
PASS src/pricing/pricing.spec.ts
Tests: 45 passed, 45 total
```

The pricing tests are TC-08 to TC-13 in
`apps/api/src/pricing/pricing.spec.ts`. Run them with
`npm test` from `apps/api` — no database needed.

## Q5 — The payment succeeds, but the webhook arrives twice, late, or after the hold expired. What happens?

Twice: the second webhook is a duplicate. The event is stored
under its unique `event_id` in the same transaction as the
state change, so the retry returns 200 and changes nothing
(TC-16, verified on the PC 25 Dec 2026).

Late (after the 8-minute hold expired): the webhook is still
processed, because the money has already left the customer's
account. If the seats are still free, the customer is confirmed
on a new booking for the same seats and the old booking
expires (D3, `CONFIRM_REBOOK`). If someone else bought any of
the seats, nothing is confirmed and the payment is marked
`REFUND_PENDING` (TC-17, verified on the PC 25 Dec 2026).

Wrong amount: the payment is marked FAILED with
`AMOUNT_MISMATCH` and the booking stays HELD, so an organizer
can see why it did not confirm on `GET /bookings/:id` (TC-18).

Bad signature or a timestamp more than 5 minutes from server
time: rejected with 401, no state change at all — not even a
stored event, so an untrusted payload cannot block the real
event with its `event_id` (TC-18).

A related gap, stated plainly: `REFUND_PENDING` is where the
money waits. Nothing in the system actually sends the refund
back — see REVIEW.md 3.

## Q6 — Why is page 5000 of the booking list slow, and what do you use instead?

With `OFFSET`, page 5000 makes Postgres scan and throw away the
first 5000 pages of rows before returning anything, so the cost
grows with the page number. The dashboard and report booking
lists use keyset pagination instead: the cursor is a booking
id, and the next page is everything older than it by
`(createdAt, id)`. Any page costs one index lookup plus 20
rows, no matter how deep the list goes.

Code: `apps/api/src/seats/events.service.ts` (`dashboard`) and
`apps/api/src/reports/reports.service.ts` (`bookingList`).
Test: the reports integration test checks that two pages cover
30 bookings with no overlap and no gap
(`apps/api/src/reports/reports.integration.spec.ts`).
PERFORMANCE.md has the before/after `EXPLAIN ANALYZE` tables —
still to be filled from the PC run:

```bash
docker compose exec db psql -U concert -d concert -c "EXPLAIN (ANALYZE, BUFFERS) SELECT ... ;"
```

See PERFORMANCE.md for the exact queries.

## Q7 — What breaks first with 20,000 people on the seat map, and in what order would you fix it?

The live-update path breaks first, not the database:

1. The in-process event emitter. `SeatEventsService` keeps one
   Node `EventEmitter` and one sequence counter per event in the
   API process. With two instances, a client on instance A
   never hears about a hold made on instance B. Fix: Redis
   pub/sub (the Socket.io Redis adapter) and a Redis `INCR`
   counter per event.
2. The snapshot query. Every reconnect fetches the whole event
   with nested includes. Fix: cache the snapshot per event and
   invalidate it on publish.
3. Socket connections per process. Fix: more API instances
   behind sticky sessions — only after step 1, or scaling makes
   the missed-update problem worse.
4. The hold transaction itself, which serialises holds on the
   same row. That only binds when thousands of people hold the
   same row at once.

This is a plan, not a measured result: no load test at 20,000
connections has been run. See DECISIONS.md D7.

## Appendix B — Bookings B1–B6

Six bookings, priced by running the pricing engine
(`apps/api/src/pricing/pricing.ts`, `priceBooking`). Seats use
the Appendix A prices: VIP 3,500 BDT, GOLD 2,250 BDT, SILVER
1,275 BDT. Promotions are the seeded ones: P1 early bird 12%
off GOLD/SILVER before 1 Jan 2027 00:00 Dhaka, P2 group 8% for
4+ seats, P3 coupon STAGE15 15% capped at 600 BDT with a 5,000
BDT minimum subtotal before 10 Jan 2027. All amounts are in
BDT unless marked poisha. These six are the worked examples
from the pricing tests (TC-08–TC-13).

### B1 — X at 31 Dec 2026 23:59:59, coupon STAGE15

Seats: C-1, C-2 (GOLD), G-1, G-2, G-3 (SILVER).

| Step | Amount |
| ---- | ------ |
| Gross (2 × 2,250 + 3 × 1,275) | 8,325.00 |
| Early bird 12% (all five seats) | −999.00 |
| Subtotal | 7,326.00 |
| Discount — P3 coupon (15% = 1,098.90, capped at 600; group 8% = 586.08, so the coupon wins) | −600.00 |
| Service fee 2.5% of 6,726 (capped at 150) | 150.00 |
| VAT 5% of 6,876 | 343.80 |
| **Payable** | **7,220.00** |

Net per seat (discount split by largest remainder):
C-1 1,817.83, C-2 1,817.84, G-1 1,030.11, G-2 1,030.11,
G-3 1,030.11. They add up to 6,726.00, the subtotal minus the
discount.

Refunds on this booking (event starts 15 Jan 2027 19:00
Dhaka): cancelling C-1 and G-3 at exactly 72 hours before
(12 Jan 19:00) returns 1,636.05 and 927.10 (90%). One second
later the tier drops to 50%: 908.92 and 515.06. The service
fee and VAT are not refunded.

### B2 — X at 1 Jan 2027 00:00:00, coupon STAGE15

Same seats as B1, one second later — the early-bird window has
closed.

| Step | Amount |
| ---- | ------ |
| Gross | 8,325.00 |
| Early bird (window closed) | 0.00 |
| Subtotal | 8,325.00 |
| Discount — P2 group (8% = 666.00; coupon 15% = 1,248.75, capped at 600, so the group wins) | −666.00 |
| Service fee (capped at 150) | 150.00 |
| VAT 5% of 7,809 | 390.45 |
| **Payable** | **8,199.00** |

B2 costs 979.00 more than B1 for the same seats, one second
later: 999.00 of early bird gone, partly offset by the larger
group discount (666.00 instead of 600.00).

### B3 — Y at 1 Jan 2027 00:00:00, coupon STAGE15

Seats: A-1 to A-6 (VIP, 3,500 each).

| Step | Amount |
| ---- | ------ |
| Gross (6 × 3,500) | 21,000.00 |
| Early bird (VIP never qualifies) | 0.00 |
| Subtotal | 21,000.00 |
| Discount — P2 group (8% = 1,680.00; coupon capped at 600, so the group wins) | −1,680.00 |
| Service fee (capped at 150) | 150.00 |
| VAT 5% of 19,470 | 973.50 |
| **Payable** | **20,444.00** |

Net per seat: 3,220.00 each.

### B4 — Z at 31 Dec 2026 23:59:59, coupon STAGE15

Seats: H-1 to H-4 (SILVER, 1,275 each).

| Step | Amount |
| ---- | ------ |
| Gross (4 × 1,275) | 5,100.00 |
| Early bird 12% (4 × 153) | −612.00 |
| Subtotal | 4,488.00 |
| Discount — P2 group (8% = 359.04; the coupon does not apply: the 4,488 subtotal is below its 5,000 minimum) | −359.04 |
| Service fee 2.5% of 4,128.96 | 103.22 |
| VAT 5% of 4,232.18 | 211.61 |
| **Payable** | **4,444.00** |

Net per seat: 1,032.24 each. This is the booking where the
coupon's minimum subtotal matters: if the coupon had no
minimum, it would have been 600.00 and the payable 4,184.00
(checked by running the engine with a zero minimum).

### B5 — X at 31 Dec 2026 23:59:59, no coupon

Same seats and time as B1, without the coupon code.

| Step | Amount |
| ---- | ------ |
| Gross | 8,325.00 |
| Early bird 12% | −999.00 |
| Subtotal | 7,326.00 |
| Discount — P2 group (8% = 586.08; no coupon given) | −586.08 |
| Service fee (capped at 150) | 150.00 |
| VAT 5% of 6,889.92 | 344.50 |
| **Payable** | **7,234.00** |

The coupon in B1 is worth only 14.00 here: it replaces the
586.08 group discount with the 600.00 capped coupon discount.
Net per seat: C-1 1,821.60, C-2 1,821.60, G-1 1,032.24,
G-2 1,032.24, G-3 1,032.24.

### B6 — X at 9 Jan 2027 23:59:59, coupon STAGE15

Same seats as B1, nine days later — after the early bird, still
inside the coupon window (ends 10 Jan 2027 00:00).

| Step | Amount |
| ---- | ------ |
| Gross | 8,325.00 |
| Early bird (window closed) | 0.00 |
| Subtotal | 8,325.00 |
| Discount — P2 group (8% = 666.00; coupon 15% = 1,248.75, capped at 600, so the group wins) | −666.00 |
| Service fee (capped at 150) | 150.00 |
| VAT 5% of 7,809 | 390.45 |
| **Payable** | **8,199.00** |

Same as B2. The coupon is still valid on 9 Jan, but its 600
BDT cap makes it lose to the group discount, so the coupon
changes nothing for this booking.

### How these numbers were produced

By running the engine, not by hand:

```bash
cd apps/api
npx ts-node --transpile-only price-check.tmp.ts   # temporary script, not committed
```

The script calls `priceBooking` with the six inputs above and
prints every field. The same values are asserted in
`apps/api/src/pricing/pricing.spec.ts` (TC-08–TC-13), which
passes with `npm test` — no database needed.
