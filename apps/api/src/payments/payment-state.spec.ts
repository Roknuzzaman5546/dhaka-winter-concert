import { canTransitionBooking, canTransitionPayment, classifyWebhook } from "./payment-state";

describe("payment transitions (D4)", () => {
  it("allows PENDING -> SUCCEEDED, FAILED and REFUND_PENDING, nothing else", () => {
    expect(canTransitionPayment("PENDING", "SUCCEEDED")).toBe(true);
    expect(canTransitionPayment("PENDING", "FAILED")).toBe(true);
    expect(canTransitionPayment("PENDING", "REFUND_PENDING")).toBe(true);
    expect(canTransitionPayment("PENDING", "REFUNDED")).toBe(false);
    expect(canTransitionPayment("PENDING", "PENDING")).toBe(false);
  });

  it("treats FAILED and REFUNDED as terminal", () => {
    expect(canTransitionPayment("FAILED", "SUCCEEDED")).toBe(false);
    expect(canTransitionPayment("REFUNDED", "SUCCEEDED")).toBe(false);
    expect(canTransitionPayment("REFUND_PENDING", "REFUNDED")).toBe(true);
  });

  it("allows HELD -> PAID / EXPIRED / CANCELLED and PAID -> PARTIALLY_REFUNDED / REFUNDED", () => {
    expect(canTransitionBooking("HELD", "PAID")).toBe(true);
    expect(canTransitionBooking("HELD", "EXPIRED")).toBe(true);
    expect(canTransitionBooking("HELD", "CANCELLED")).toBe(true);
    expect(canTransitionBooking("HELD", "REFUNDED")).toBe(false);
    expect(canTransitionBooking("PAID", "PARTIALLY_REFUNDED")).toBe(true);
    expect(canTransitionBooking("PAID", "REFUNDED")).toBe(true);
    expect(canTransitionBooking("PAID", "CANCELLED")).toBe(false);
    expect(canTransitionBooking("PARTIALLY_REFUNDED", "REFUNDED")).toBe(true);
    expect(canTransitionBooking("EXPIRED", "PAID")).toBe(false);
  });
});

describe("classifyWebhook", () => {
  const base = {
    gatewayStatus: "SUCCEEDED" as const,
    paymentStatus: "PENDING" as const,
    bookingStatus: "HELD" as const,
    amountMatches: true,
    holdExpired: false,
    seatsTaken: false,
  };

  it("confirms a live hold with the right amount", () => {
    expect(classifyWebhook(base)).toBe("CONFIRM");
  });

  it("does nothing once the payment is already terminal", () => {
    expect(classifyWebhook({ ...base, paymentStatus: "SUCCEEDED" })).toBe("NOOP");
    expect(classifyWebhook({ ...base, paymentStatus: "FAILED" })).toBe("NOOP");
    expect(classifyWebhook({ ...base, paymentStatus: "REFUND_PENDING" })).toBe("NOOP");
  });

  it("fails the payment when the gateway says so, without touching the booking", () => {
    expect(classifyWebhook({ ...base, gatewayStatus: "FAILED" })).toBe("FAIL_GATEWAY");
  });

  it("fails the payment on an amount mismatch and does not confirm the booking", () => {
    expect(classifyWebhook({ ...base, amountMatches: false })).toBe("FAIL_AMOUNT_MISMATCH");
  });

  it("rebooks when the hold expired but the seats are still free (D3)", () => {
    expect(classifyWebhook({ ...base, holdExpired: true, seatsTaken: false })).toBe("CONFIRM_REBOOK");
  });

  it("marks the payment for refund when the hold expired and the seats are taken (D3)", () => {
    expect(classifyWebhook({ ...base, holdExpired: true, seatsTaken: true })).toBe("REFUND_PENDING");
  });

  it("marks the payment for refund when the booking was cancelled first", () => {
    expect(classifyWebhook({ ...base, bookingStatus: "CANCELLED" })).toBe("REFUND_PENDING");
    expect(classifyWebhook({ ...base, bookingStatus: "REFUNDED" })).toBe("REFUND_PENDING");
  });
});
