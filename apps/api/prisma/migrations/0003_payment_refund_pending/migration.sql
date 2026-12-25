-- Late payments need a state of their own: the money arrived but the
-- seats are gone, so the payment waits for a refund instead of
-- confirming a booking that no longer exists.
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'REFUND_PENDING';
ALTER TABLE "payments" ADD COLUMN "failure_reason" TEXT;

-- No CHECK constraint on status transitions here, on purpose: a CHECK
-- only sees the new row, not the old status, so it cannot tell a legal
-- transition (PENDING -> SUCCEEDED) from an illegal one (FAILED ->
-- SUCCEEDED). Transitions are enforced by the service-layer guard in
-- src/payments/payment-state.ts, inside the same transaction that
-- writes the new status.
