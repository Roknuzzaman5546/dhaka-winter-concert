-- Keep the coupon and the price breakdown on the booking, so a
-- repeated request with the same Idempotency-Key can return exactly
-- the same hold without recomputing the price.
ALTER TABLE "bookings" ADD COLUMN "coupon_code" TEXT;
ALTER TABLE "bookings" ADD COLUMN "price_breakdown" JSONB;
