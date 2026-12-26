# Decisions

The decisions that shaped this system, in the order the brief
numbers them. Each one says what was chosen, what the alternatives
were, why this one won, and what would make it change. File paths
point at the code that implements the decision; the test named
after each one is the proof it holds.

## D1 — Stop a double sale with a row lock plus a partial unique index

**Decision.** A hold runs in one transaction that locks every seat
of every row it touches (`SELECT ... FOR UPDATE`, rows in a fixed
order), re-checks which seats are taken inside that transaction,
and only then inserts. The last defence is a partial unique index
in the database: one active hold or paid booking per seat
(`apps/api/prisma/migrations/0001_init/migration.sql`).

**Alternatives.** (a) Check in code only, then insert. (b) Use
`SERIALIZABLE` isolation and let the database abort one of the two
transactions. (c) Lock only the seats the customer asked for.

**Why this one.** (a) fails under race: two requests can both pass
the check before either inserts, and both sell the same seat. (b)
works, but every conflict becomes a transaction abort the client
has to retry, and the abort rate grows with contention on popular
rows; the lock is deterministic instead — the second request waits,
then sees the first one's seats. (c) fails for the reason in C1:
it cannot see the lonely seat it creates. The index matters
because it is the only guard that holds even if the application
code is wrong: a double insert is rejected by Postgres itself.

**What would change it.** If holds ever span rows that cannot be
locked together cheaply (for example, a booking across two
venues), the lock would have to become an explicit
advisory-lock-per-seat scheme, and the index would stay as the
last defence. If Postgres offered a real exclusion constraint on
the seat range, that could replace the index, but it would not
replace the lock.

**Code.** `apps/api/src/holds/holds.service.ts` (`createHold`).
**Proof.** `apps/api/src/holds/holds.integration.spec.ts` TC-05
(50 parallel requests for C-1, C-2 — exactly one hold), TC-07
(same seats in opposite order, 20 rounds — exactly one wins, no
deadlock). Both need a live Postgres; run
`DATABASE_URL=postgres://concert:concert@localhost:5433/concert npm test -- holds.integration`
from `apps/api`.

## D2 — Let a customer buy one of the last two free seats in a row

**Decision.** If a row has exactly two free seats left, side by
side, taking one of them is allowed, even though it leaves the
other one alone. Every other case still follows the lonely-seat
rule.

**Alternatives.** (a) Enforce the rule with no exception. (b)
Drop the lonely-seat rule entirely and let the venue fill up
with single seats.

**Why this one.** (a) leaves a seat that can never be sold: the
moment one of the pair is taken, the other becomes lonely, so no
later booking can take it either, and it sits empty forever. The
sale of one seat is worth more than the rule in that one case,
and the rule's purpose — not stranding seats — is served better
by selling than by blocking. (b) would strand seats all over the
venue whenever two neighbours are bought around a single seat.

**What would change it.** If the venue wanted a strict no-single
policy (for example, seats sold only in pairs for a show), the
exception would go and the rule would be absolute — but then the
last two seats of a row would need a different treatment, such as
being sold only together.

**Code.** `apps/api/src/holds/lonely-seat.ts`
(`findNewlyLonelySeats`); the rule itself is
`apps/api/src/holds/lonely-seat.spec.ts`.
**Proof.** `apps/api/src/holds/holds.integration.spec.ts` TC-06
(E-1, E-2 against E-4, E-5 — exactly one wins, E-3 is never left
alone); the lonely-seat unit tests cover the two-free-seats case
directly.

## D3 — A late payment confirms on a new booking, or waits for a refund

**Decision.** When a successful webhook arrives after the hold
expired: if the seats are still free, confirm the customer on a
new booking for the same seats (the old booking becomes
EXPIRED), and point the payment at the new booking. If someone
else bought any of the seats, confirm nothing and mark the
payment `REFUND_PENDING`, so the money is visibly waiting to go
back.

**Alternatives.** (a) Refuse the late payment outright and tell
the customer to pay again. (b) Confirm on the expired booking
anyway, pretending the hold had not expired. (c) Confirm only if
all the seats are free, and fail the whole payment if any one is
taken.

**Why this one.** (a) punishes a customer for the gateway being
slow: the money has already left their account, and making them
pay twice is worse than rebooking. (b) lies about the state —
the hold expired, the seats were free, and another customer
could have taken them in between. (c) is what (a) does in
practice for a partial overlap, and it throws away a sale the
seats could still honour. The rebook keeps the money and the
seats together, and `REFUND_PENDING` keeps the failure visible
instead of silent.

**What would change it.** If refunds were executed automatically
(see REVIEW.md 3), the `REFUND_PENDING` state would become a
short stop on the way to `REFUNDED` instead of a state that
waits for a person. If the business decided a late payment
should never confirm, the rebook branch would be deleted and
every late payment would go to `REFUND_PENDING`.

**Code.** `apps/api/src/payments/webhook.service.ts`
(`processVerified`, `CONFIRM_REBOOK` branch) and
`apps/api/src/payments/payment-state.ts` (`classifyWebhook`).
**Proof.** `apps/api/src/payments/payments.integration.spec.ts`
TC-17 (9 minutes late: seats free, rebooked; seats taken,
refund pending). Verified on the PC, 25 Dec 2026.

## D4 — Guard state transitions in the service layer, not with a CHECK

**Decision.** Booking and payment status transitions are guarded
by a pure function (`canTransitionBooking`,
`canTransitionPayment`) that the service layer calls inside the
same transaction that writes the new status. No database CHECK
constraint tries to enforce the transitions.

**Alternatives.** (a) A CHECK constraint on the status column.
(b) A trigger that compares old and new rows. (c) No guard at
all, trusting every caller.

**Why this one.** A CHECK constraint only sees the new row, not
the old status, so it cannot tell `PENDING -> SUCCEEDED` (legal)
from `FAILED -> SUCCEEDED` (illegal). A trigger can see both,
but the rule would then live in SQL, untestable without a
database, and invisible to anyone reading the service. The
service guard is a pure function with unit tests, and it runs
inside the transaction, so a bad transition fails with the
write instead of after it. (c) was never an option: the webhook
can arrive twice, late, or for a cancelled booking, and the
transition table is what makes those cases deterministic.

**What would change it.** If another writer ever touches these
tables directly (a second service, a manual fix), the service
guard would not see it, and a trigger would have to be added as
a second line of defence.

**Code.** `apps/api/src/payments/payment-state.ts`.
**Proof.** `apps/api/src/payments/payment-state.spec.ts`; the
webhook integration tests (TC-16, TC-18) exercise the NOOP and
failure paths. The one place the guard is not applied is noted
in REVIEW.md 9.

## D5 — On mobile, pick the section first, then the row

**Decision.** The seat map on a small screen shows a section
filter first, then a row filter inside it, with 44px tap
targets and seat state shown by letter as well as colour (free
= number, held = H, sold = X, selected = check). The desktop
view shows the full map with a side summary.

**Alternatives.** (a) One zoomable full map on every screen,
pinch to zoom, tap to pick. (b) A list of rows with no map at
all. (c) Section filter and row filter side by side.

**Why this one.** (a) was considered and dropped before
building: on a 360px screen a 158-seat map is unreadable
without zooming, and zoomed-in tap targets are small enough to
miss, which is exactly how a customer selects the wrong seat.
Filtering by section first cuts the map to a dozen seats at a
time, each big enough to tap, and the state letter means the
map still works for someone who cannot tell the colours apart.
(b) loses the shape of the room, which is what people use to
decide where to sit. (c) does not fit a 360px width without
shrinking the targets.

**What would change it.** If the venue were much larger, the
section list itself would need grouping (by price band, for
example). If the map ever has to show real seat availability
for a whole arena at once, the zoomable map would come back —
but with a minimum tap target enforced after zoom.

**Code.** `apps/web/src/app/events/[id]/page.tsx`.
**Proof.** Live browser check on the PC, 26 Dec 2026: events
page, login, seat hold and gateway payment verified; the
360px/keyboard checks are still open (see README, "Still to
check").

## D6 — Every live message carries a sequence number; a gap means re-fetch

**Decision.** Every `seats-changed` message carries a sequence
number that only goes up, per event. The browser keeps the last
sequence it saw; if the next message is not exactly one more,
or when the socket reconnects, it fetches the full snapshot
again instead of trusting the partial updates.

**Alternatives.** (a) Trust every message and apply it in
order. (b) Poll the snapshot every second instead of pushing.
(c) Send the full snapshot with every change.

**Why this one.** (a) leaves a stale map whenever a message is
dropped: a seat someone else took would still look free, and
the customer would only find out at hold time. (b) is simple
but wastes a full snapshot per second per open map, and still
shows changes up to a second late. (c) is correct but sends
the whole map for every single seat change. The sequence
number costs one integer per message and catches exactly the
failure it guards against.

**What would change it.** If updates ever come from more than
one API instance, the in-process counter has to move to Redis
(see REVIEW.md 10) — otherwise two instances number their
messages from zero and the client sees false gaps.

**Code.** `apps/api/src/seats/seat-sequence.ts`
(`hasSequenceGap`), `apps/api/src/seats/seat-events.service.ts`,
`apps/web/src/app/events/[id]/page.tsx`.
**Proof.** `apps/api/src/seats/seat-sequence.spec.ts`; the live
reconnect check on the PC is still open (see README).

## D7 — What breaks first at 20,000 concurrent seat-map viewers (not built)

**Decision (a plan, not code).** At 20,000 open maps, the first
thing to break is the live-update path, not the database. The
order of failure, and the fix for each, is:

1. **The in-process event emitter.** `SeatEventsService` keeps
   one Node `EventEmitter` and one sequence counter per event
   in the API process. With one instance it is fine; with two,
   a client connected to instance A never hears about a hold
   made on instance B. Fix first: move publish/subscribe to
   Redis (the Socket.io Redis adapter), and move the sequence
   counter to Redis (`INCR` per event).
2. **The snapshot query.** Every reconnect fetches the whole
   event with nested includes. At 20,000 reconnects after a
   deploy, that is 20,000 full-event reads. Fix second: cache
   the snapshot per event and invalidate it on publish, or
   serve it from a read replica.
3. **Socket connections per process.** One Node process holds
   roughly ten thousand sockets comfortably; past that, memory
   and file descriptors bind. Fix third: run more API instances
   behind sticky sessions (a socket must keep landing on the
   instance that holds it), after step 1 is done — scaling
   before step 1 would make the missed-update problem worse.
4. **The hold transaction itself.** Row locks serialise holds
   on the same row, which is correct, but a flash sale on one
   row becomes a queue. That is last, because it only binds
   when thousands of people hold the same row at once, and the
   fix (finer-grained locking or a queue in front of holds)
   trades away the simplicity that makes D1 safe.

**Why this order.** Each step fixes the failure that the
previous step exposes. Scaling instances before fixing the
emitter makes the system wrong faster, not better; caching the
snapshot before fixing the emitter caches a stale map.

**What would change it.** Real load-test numbers would reorder
this list — that is why it is a plan, not a claim. The load
test to run first is 20,000 socket connections against one
instance with a hold every second, watching memory, socket
count, and how many clients miss an update.

## C1 — Why lock the whole row, not just the requested seats

**Answer.** Locking only the seats a customer asked for cannot
see the seat between two selections. Two customers holding
E-1, E-2 and E-4, E-5 at the same time would each check only
their own seats, both pass, and E-3 would be left alone between
two taken blocks — a seat nobody can ever book afterwards,
because taking either neighbour would strand it and taking E-3
itself is allowed only if it was already lonely. Locking the
whole row makes the second request wait, then see the first
request's seats, so it is rejected for the lonely seat instead
of creating one. See D1 for the decision and
`apps/api/src/holds/holds.service.ts` for the lock.

## C3 — The server commits the payment, then crashes

**Answer.** The gateway retries the webhook (up to 5 times).
The retry is safe because the webhook is idempotent: the event
is stored under its unique `event_id` in the same transaction
as the state change, so a retry of the same event returns 200
and changes nothing (TC-16). If the crash happens after the
commit but before the ticket job is queued, the booking is
still PAID and the payment SUCCEEDED — the tickets are the
only thing missing, and that gap is real: see REVIEW.md 4,
because there is no outbox or reconciler that re-queues the
job. The payment itself is never lost and never double-applied.

## C4 — Why page 5000 is slow, and what is used instead

**Answer.** With `OFFSET`, page 5000 makes Postgres scan and
throw away the first 5000 pages of rows before returning
anything, so the cost grows with the page number. The booking
lists (dashboard and reports) use keyset pagination instead:
the cursor is a booking id, and the next page is everything
older than it by `(createdAt, id)`. Any page costs one index
lookup plus 20 rows, no matter how deep the list goes. See
`apps/api/src/seats/events.service.ts` (`dashboard`) and
`apps/api/src/reports/reports.service.ts` (`bookingList`), and
PERFORMANCE.md for the measured before/after numbers.

## D8 — Short-lived access tokens with a rotating refresh token

**Decision.** Access tokens last 15 minutes. Login also issues
a refresh token (32 random bytes, hex) valid 7 days, stored in
`refresh_tokens` only as a SHA-256 hash — never the raw token.
`POST /auth/refresh` swaps a valid refresh token for a new
pair and revokes the old row, recording the replacement in
`replaced_by_id`. Presenting a token that was already replaced
by rotation is treated as theft: every refresh token of that
user is revoked and the call returns 401. `POST /auth/logout`
revokes one session by its refresh token, and needs no access
token, so signing out works even after the 15-minute token has
expired. The web app keeps both tokens in httpOnly cookies, never
in JavaScript: it refreshes silently every 14 minutes, and on a
401 it refreshes once and retries the request once. See
`apps/api/src/auth/auth.service.ts` and
`apps/api/prisma/migrations/0005_refresh_tokens/migration.sql`.

**Alternatives.** Keep the 7-day access token (simple, but a
stolen token works for a week with no way to revoke it short of
changing `JWT_SECRET` for everyone — that was REVIEW.md 2).
Store refresh tokens in the database unhashed (a database read
would then be enough to sign in as anyone). Store them in
localStorage (any script on the page could read them). Use a
refresh token without rotation (a stolen one could be replayed
forever, with no signal that it was copied).

**Why this shape.** The hash means the database alone cannot
mint a session. Rotation means a replay is visible: the first
use of a copied token after the real owner rotated it trips
the family revoke. The 14-minute silent refresh stays inside
the 15-minute access lifetime, so a session that is open never
notices the rotation, and a session that is idle simply gets a
401 on its next request and signs in again.

**What would change it.** A mobile app or a third-party client
would need the refresh token outside a cookie, which would mean
a different storage rule and a client id per token. A
single-sign-on setup would replace this whole flow with the
provider's tokens instead.
