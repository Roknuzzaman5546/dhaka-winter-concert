# Review

A code review of this repo as it stands, serious problems first.
Every item was checked in the code — file and context are given,
with a concrete example of what can go wrong and a concrete fix.
Style nits are not listed. Items that are design decisions rather
than bugs (D1–D7, C1–C4) are in DECISIONS.md, not here.

## 1. A coupon with no minimum subtotal never applies (silent wrong price)

**Where.** `apps/api/src/pricing/pricing.ts`, the coupon branch of
`priceBooking`:

```ts
if (
  couponPromo &&
  couponPromo.minSubtotalPoisha !== null &&
  subtotalPoisha >= couponPromo.minSubtotalPoisha &&
  ...
```

**What happens.** `minSubtotalPoisha: null` is meant to mean "no
minimum", but the condition requires it to be non-null, so a
coupon with no minimum is silently ignored — the customer pays
full price and nothing says why.

**Proof.** Run the engine with the B4 booking (Z, 31 Dec, coupon
STAGE15): with the seeded minimum of 5,000 BDT the coupon
correctly does not apply (subtotal 4,488). With the minimum set
to `null` it still does not apply — discount stays P2 359.04,
payable 4,444. With the minimum set to `0` it applies — discount
P3 600.00, payable 4,184. Same coupon, same booking; `null`
behaves like "never valid" instead of "no minimum".

**Fix.** Treat null as no minimum:

```ts
(couponPromo.minSubtotalPoisha === null ||
  subtotalPoisha >= couponPromo.minSubtotalPoisha)
```

and add a unit test: a coupon with `minSubtotalPoisha: null`
applies. The seeded P3 has a minimum of 500,000 poisha, so this
changes no price today — which is exactly why it went unnoticed.

**Status: fixed.** The coupon branch and the same-pattern group
branch (`minSeats: null` meant a group discount could never
apply either) now both treat null as no minimum, in
`apps/api/src/pricing/pricing.ts`. Tests in
`apps/api/src/pricing/pricing.spec.ts`: "coupon with no minimum
subtotal still applies" (discount P3 600.00, payable 4,184) and
"group discount with no minimum seats still applies" (discount
P2 408.00, payable 5,050). All 8 pricing tests pass.

## 2. Access tokens are valid for 7 days, with no refresh and no revocation

**Where.** `apps/api/src/auth/auth.module.ts`:
`signOptions: { expiresIn: "7d" }`. Part E of the brief says the
access token is short-lived.

**What happens.** A stolen token — from a log, a proxy, a
borrowed laptop — works for a week, and there is no way to
revoke it short of changing `JWT_SECRET` for everyone. The
cookie is httpOnly, which helps, but it does not make a
7-day bearer token short-lived.

**Fix.** Short-lived access tokens (15 minutes) plus a rotating
refresh token stored hashed in the database, with a refresh
endpoint and a logout that deletes it. That is a real change —
the web app would need to refresh silently — so it is listed
here instead of done in this step. At minimum, shorten the
expiry and say so in the README.

**Status: fixed.** Access tokens now last 15 minutes
(`apps/api/src/auth/auth.module.ts`, `signOptions:
{ expiresIn: "15m" }`). Login issues a refresh token (32
random bytes, hex) valid 7 days, stored only as a SHA-256 hash
in `refresh_tokens` (migration `0005_refresh_tokens`). `POST
/auth/refresh` rotates it — the old row is revoked with
`replaced_by_id` pointing at the new row — and reusing a
rotated token revokes every token of that user. `POST
/auth/logout` revokes that one session by its refresh token
and needs no access token, so signing out works even after the
15-minute token has expired. The web app keeps both tokens in
httpOnly cookies, refreshes silently every 14 minutes, and
retries a 401 once after a refresh. See DECISIONS.md D8.
Tests in `apps/api/src/auth/refresh-token.spec.ts` (7 tests:
login issues a 15-minute token and stores only the hash,
rotation, reuse revoking the family, expired and unknown
tokens, logout of one session, logout with an unknown token).

## 3. Secrets fall back to publicly known defaults

**Where.** `apps/api/src/auth/auth.module.ts`
(`process.env.JWT_SECRET || "dev-secret"`),
`apps/api/src/payments/webhook.service.ts` and
`apps/api/src/payments/gateway.controller.ts`
(`process.env.WEBHOOK_SECRET || "dev-webhook-secret"`).

**What happens.** Deploy the app without setting the
environment variables and it starts, signs tokens with
`dev-secret`, and accepts webhooks signed with
`dev-webhook-secret` — both strings are readable in this repo.
Anyone who knows them can forge a token for any user or a
webhook confirming any payment.

**Fix.** Throw at startup when `JWT_SECRET` or
`WEBHOOK_SECRET` is missing (or at least when `NODE_ENV` is
`production`). The `.env.example` already lists the names; the
code should refuse to run without the values.

## 4. `REFUND_PENDING` is a dead end — refunds are never actually sent

**Where.** `apps/api/src/payments/webhook.service.ts`
(`REFUND_PENDING` branch); there is no refund endpoint, no
refund job, and no refund button in the UI.

**What happens.** D3 says a late payment whose seats are gone
waits for a refund. Cancelling a paid booking also creates
`refunds` rows. But nothing in the system ever sends the money
back: the payment sits at `REFUND_PENDING` forever, and the
organizer has no API to execute it or even to mark it done.
The customer is told to wait for a refund that no code path
performs.

**Fix.** A refund job (or an organizer endpoint) that calls the
gateway's refund, marks the payment `REFUNDED`, and records the
result — or, if refunds are genuinely manual, an organizer
endpoint to mark a payment refunded, so the state can ever
leave `REFUND_PENDING`.

## 5. A ticket job lost to a Redis outage is never retried

**Where.** `apps/api/src/tickets/ticket-queue.service.ts`
(`enqueue` returns `false` and logs when Redis is down) and
`apps/api/src/payments/webhook.service.ts` (the payment is
committed, then the enqueue is attempted; a `false` result is
ignored).

**What happens.** Confirm a payment while Redis is down and the
booking is PAID, the payment SUCCEEDED, and no ticket job
exists. Nothing re-queues it later: there is no outbox table
and no sweep for PAID bookings without tickets. The customer
paid and has no ticket, and the only recovery is someone
noticing and re-running the job by hand.

**Fix.** An outbox: insert the ticket job row in the same
transaction as the payment confirmation, and let a small
reconciler pick up unprocessed rows. A cheaper stopgap is a
periodic job that finds PAID bookings with no tickets and
enqueues them.

## 6. Two concurrent `POST /payments` can create two PENDING payments

**Where.** `apps/api/src/payments/payments.service.ts`
(`createPayment`): it reads the booking with its payments,
finds no PENDING one, and creates one — with no transaction and
no constraint stopping a second request from doing the same
thing at the same moment.

**What happens.** Two PENDING payments for one booking, each
with its own gateway URL. The customer can pay on either; the
webhook confirms one, and the other stays PENDING forever.
There is a unique index on `paymentRef`, but each row gets a
fresh random ref, so it does not help.

**Fix.** A partial unique index on `payments (booking_id)
WHERE status = 'PENDING'`, or do the check-and-create inside a
transaction that locks the booking row. The P2002 case then
returns the existing PENDING payment, as the code already does
for the happy path.

## 7. The gateway's "after 9 minutes" button moves the server clock for everyone

**Where.** `apps/api/src/payments/gateway.controller.ts`
(`complete`, mode `late`): `this.clock.setNow(now + 9min)`,
sends the webhook, then `this.clock.reset()` in a `finally`.
`apps/api/src/common/clock.service.ts` holds one override
shared by every request.

**What happens.** Between the `setNow` and the `reset`, any
other request — another customer creating a hold, a refund
tier check, a promotion window check — sees a clock 9 minutes
in the future. A hold created in that window gets an expiry 9
minutes later than it should, and a booking at the early-bird
boundary can price differently. Two "late" clicks at once race
on the same override: the first `reset()` clears the second
click's shift while its webhook is still in flight.

**Fix.** Do not mutate the shared clock. Pass the simulated
time into the webhook call (or into a per-request clock), so
only that webhook sees +9 minutes. The demo hook is the only
caller that needs it.

## 8. The dashboard and the reports disagree about revenue

**Where.** `apps/api/src/seats/events.service.ts` (`dashboard`):
revenue sums bookings with `status: "PAID"` only.
`apps/api/src/reports/reports.service.ts` (`perDay`): revenue
sums `PAID`, `PARTIALLY_REFUNDED` and `REFUNDED`.

**What happens.** A booking that was paid and then partly
refunded counts its full payable in the report, but zero in the
dashboard. An organizer looking at both screens sees two
different revenues for the same event, with no explanation.
One of them is wrong by the other's definition.

**Fix.** Pick one definition — "bookings that were paid for",
as the reports use it — and use it in both places. The
dashboard's `seatsSold` already matches the reports (PAID
booking seats only); only the revenue diverges.

## 9. `pricePreview` does not check that the seats belong to the event

**Where.** `apps/api/src/seats/events.service.ts`
(`pricePreview`): seats are looked up by row name and number
with no `eventId` filter.

**What happens.** Today nothing collides — the load-test event
uses rows `R001…` and the concert uses rows A–M — but two
events sharing a row name would price the wrong event's seats.
The hold path does this right: it fetches the seats, then
rejects any from another event (`MIXED_EVENT`). The preview
skips that check, so it can show a price for seats the customer
cannot hold.

**Fix.** Add `section: { eventId }` to the seat lookup, and
return the same `MIXED_EVENT`-style error when a seat belongs
to another event.

## 10. Expired holds stay `HELD` in the database until another request touches their rows

**Where.** `apps/api/src/holds/holds.service.ts` (expired holds
are flipped only in the rows a new hold locks) and
`apps/api/src/payments/webhook.service.ts` (same, for the rows
a webhook touches).

**What happens.** A hold nobody ever touches again keeps
status `HELD` with a `holdExpiresAt` in the past. The seat map
is correct — the snapshot computes expiry live — but
`GET /bookings` shows the booking as HELD, and
`listMyBookings` shows it as a live hold with an expired
countdown. The stored status and the real status disagree
until something happens to touch those rows.

**Fix.** Either compute "effectively expired" in the booking
view the way the snapshot does, or run a periodic sweeper
that flips expired holds. The sweeper is the smaller change;
the view computation is the one that can never go stale.

## 11. Live updates are in-process only, and the sequence restarts at zero

**Where.** `apps/api/src/seats/seat-events.service.ts`: one
Node `EventEmitter` and one `Map` of per-event sequences, in
the API process.

**What happens.** With two API instances, a client connected
to instance A never hears about a hold made on instance B —
the map silently stops updating for half the viewers. After a
restart the sequence restarts at 0, so a client that compares
its stored version across the restart sees the counter go
backwards. Both are fine with one instance (the docker compose
setup), and both are exactly what D7 says will break first at
scale.

**Fix.** Redis pub/sub (the Socket.io Redis adapter) and a
Redis `INCR` counter per event, as planned in DECISIONS.md D7.

## 12. "My bookings" shows only the latest 20, with no way to see the rest

**Where.** `apps/api/src/bookings/bookings.service.ts`
(`listMyBookings`): `take: 20`, no cursor, no page parameter.

**What happens.** A customer with more than 20 bookings
cannot see the older ones at all — there is no next page to
ask for. The dashboard and the reports both have keyset
pagination; this list was left without it.

**Fix.** The same cursor pagination (`(createdAt, id)`) as the
dashboard list, and a Next/Previous pair in the web page.

## 13. A report runs its four queries one after another

**Where.** `apps/api/src/reports/reports.service.ts`
(`getReport`): `perDay`, `perSection`, `refundsPerDay` and
`bookingList` are awaited in sequence.

**What happens.** The four queries are independent, so the
endpoint waits for the sum of their times instead of the
slowest one. On the 200k dataset that is the difference
between one slow query and four — enough to matter against
the 300 ms target.

**Fix.** `Promise.all` over the four calls. The per-day query
is still the one to measure (see PERFORMANCE.md).

## 14. A hold can be created for an event that already started

**Where.** `apps/api/src/holds/holds.service.ts` (`createHold`):
the event is looked up, but `event.startsAt` is never compared
with `now`.

**What happens.** A customer can hold — and then pay for —
seats to a concert that already happened. The payment would
confirm normally, tickets would be issued, and nobody involved
has a seat to sit in.

**Fix.** Reject the hold with 422 when `event.startsAt` is in
the past.

## 15. CORS origins are hardcoded to localhost

**Where.** `apps/api/src/main.ts` and
`apps/api/src/seats/seats.gateway.ts`: `origin:
"http://localhost:3000"`.

**What happens.** Deploy the API anywhere else and the browser
cannot call it, until someone edits the code — the same class
of problem the `API_URL` fix in Step 6 already solved for the
server side. It is a deployment change hiding in source code.

**Fix.** Read the allowed origin from an environment variable
(with `http://localhost:3000` as the default for local work).

## 16. A giant seat list builds a giant query before the size check fires

**Where.** `apps/api/src/holds/holds.service.ts` (`createHold`):
the `MAX_SEATS` violation is collected early, but it is only
thrown after the seat lookup — a `findMany` with one `OR`
branch per label.

**What happens.** A request with 100,000 seat labels makes the
server build and run a 100,000-branch query before the 422 for
"at most 6 seats" is returned. The rate limit (30 attempts a
minute per account) bounds how often this can happen, not how
big one request can be.

**Fix.** Throw as soon as the size violation is known, before
any database lookup.

## 17. The double-sale fallback lookup is not scoped to the event

**Where.** `apps/api/src/holds/holds.service.ts`
(`findTakenSeats`): seats are looked up by row name and number
with no event filter.

**What happens.** This runs only after the partial unique index
rejects a double sale, so it is a rare path — but with two
events sharing row names it can name the wrong seats as taken,
and the 409 response would list seats from another event.

**Fix.** Filter the lookup by the requested event, the way the
main hold path already does with its `MIXED_EVENT` check.

## 18. Booking status `FAILED` exists but nothing can ever set it

**Where.** `apps/api/src/payments/payment-state.ts`
(`BOOKING_TRANSITIONS` includes `FAILED: []`) and the Prisma
schema's `BookingStatus` enum.

**What happens.** Nothing in the codebase transitions a booking
to `FAILED`, and the transition table gives it no outgoing
edges either. A reader cannot tell whether it is a real state
that some path forgot, or a leftover. Dead states in a state
machine are how the next bug gets written: someone will
assume it is reachable and build on it.

**Fix.** Remove it from the enum and the table, or document
where it is meant to be used and add the transition that sets
it.

## 19. If the snapshot fetch fails, the countdown falls back to the device clock

**Where.** `apps/web/src/app/bookings/[id]/page.tsx`: the
server-clock offset is learned from the seat snapshot, and a
failed fetch is swallowed (`.catch(() => undefined)`), leaving
the offset at zero.

**What happens.** The countdown then runs on the device clock
— the one clock the brief says never to trust. If the device
clock is minutes off, the countdown shows the wrong time left,
and a hold can look live after it expired (or expired while it
is still live).

**Fix.** If the snapshot cannot be fetched, say so on the page
instead of starting the countdown, and retry the fetch. The
countdown should never start without a server time to anchor
it.

---

## What was checked and not listed

- `POST /payments` validates `bookingId` and returns 400 when
  it is missing (`apps/api/src/payments/payments.controller.ts`)
  — not a problem.
- The webhook signature check uses `timingSafeEqual` and a
  5-minute window (`apps/api/src/payments/webhook-signature.ts`);
  a replayed webhook inside the window is a no-op because of
  the unique `event_id` — not a problem.
- Ticket creation is safe to run twice: `createMany` with
  `skipDuplicates` plus the unique index on
  `tickets.booking_seat_id`
  (`apps/api/src/tickets/tickets.service.ts`) — not a problem.
- The idempotency pre-check in `createHold` runs outside the
  transaction, but the `P2002` catch re-fetches and returns the
  existing hold — a parallel retry with the same key is handled,
  not a problem.
