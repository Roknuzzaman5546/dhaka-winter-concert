// State machines for payments and bookings (D4).
//
// A database CHECK constraint cannot enforce these: it only sees the
// new row, not the old status, so it cannot tell PENDING -> SUCCEEDED
// from FAILED -> SUCCEEDED. The guard below runs in the service layer,
// inside the same transaction that writes the new status.

export type PaymentStatusValue = "PENDING" | "SUCCEEDED" | "FAILED" | "REFUND_PENDING" | "REFUNDED";

export type BookingStatusValue =
  | "HELD"
  | "PAID"
  | "EXPIRED"
  | "CANCELLED"
  | "FAILED"
  | "PARTIALLY_REFUNDED"
  | "REFUNDED";

const PAYMENT_TRANSITIONS: Record<PaymentStatusValue, PaymentStatusValue[]> = {
  PENDING: ["SUCCEEDED", "FAILED", "REFUND_PENDING"],
  SUCCEEDED: ["REFUNDED", "REFUND_PENDING"],
  FAILED: [],
  REFUND_PENDING: ["REFUNDED"],
  REFUNDED: [],
};

const BOOKING_TRANSITIONS: Record<BookingStatusValue, BookingStatusValue[]> = {
  HELD: ["PAID", "EXPIRED", "CANCELLED"],
  PAID: ["PARTIALLY_REFUNDED", "REFUNDED"],
  PARTIALLY_REFUNDED: ["REFUNDED"],
  EXPIRED: [],
  CANCELLED: [],
  FAILED: [],
  REFUNDED: [],
};

export function canTransitionPayment(from: PaymentStatusValue, to: PaymentStatusValue): boolean {
  return PAYMENT_TRANSITIONS[from].includes(to);
}

export function canTransitionBooking(from: BookingStatusValue, to: BookingStatusValue): boolean {
  return BOOKING_TRANSITIONS[from].includes(to);
}

// What a verified SUCCEEDED/FAILED webhook should do. Pure, so it is
// unit-testable without a database; the webhook service applies the
// answer inside one transaction.
export type WebhookAction =
  | "CONFIRM"
  | "CONFIRM_REBOOK"
  | "REFUND_PENDING"
  | "FAIL_AMOUNT_MISMATCH"
  | "FAIL_GATEWAY"
  | "NOOP";

export interface ClassifyWebhookInput {
  gatewayStatus: "SUCCEEDED" | "FAILED";
  paymentStatus: PaymentStatusValue;
  bookingStatus: BookingStatusValue;
  amountMatches: boolean;
  holdExpired: boolean;
  seatsTaken: boolean;
}

export function classifyWebhook(input: ClassifyWebhookInput): WebhookAction {
  // The payment is already in a final state: a second webhook for the
  // same payment changes nothing, whatever it says.
  if (input.paymentStatus !== "PENDING") return "NOOP";
  if (input.gatewayStatus === "FAILED") return "FAIL_GATEWAY";
  if (!input.amountMatches) return "FAIL_AMOUNT_MISMATCH";
  if (input.bookingStatus === "PAID") return "NOOP";
  if (input.bookingStatus === "HELD" || input.bookingStatus === "EXPIRED") {
    if (!input.holdExpired) return "CONFIRM";
    // D3: the hold is gone, but the money arrived. If the seats are
    // still free, confirm the customer on a new booking for the same
    // seats; if someone else bought any of them, the money has to go
    // back instead of confirming a booking that cannot be honoured.
    return input.seatsTaken ? "REFUND_PENDING" : "CONFIRM_REBOOK";
  }
  // The booking was cancelled or refunded before the money arrived.
  return "REFUND_PENDING";
}
