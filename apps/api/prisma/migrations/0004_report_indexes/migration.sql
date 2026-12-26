-- Indexes for the Part F reports. The per-day revenue query filters
-- bookings by event + status and groups by created_at; the booking
-- list filters the same way and orders by (created_at, id); the
-- seats-sold query filters booking_seats by status and joins on
-- seat_id; refunds per day groups by created_at.
-- Index names match what Prisma generates from the schema, so
-- `prisma migrate diff` stays clean.
CREATE INDEX IF NOT EXISTS "bookings_event_id_status_created_at_idx" ON "bookings" ("event_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "booking_seats_status_seat_id_idx" ON "booking_seats" ("status", "seat_id");
CREATE INDEX IF NOT EXISTS "refunds_created_at_idx" ON "refunds" ("created_at");
