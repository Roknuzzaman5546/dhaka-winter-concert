export type PriceBreakdown = {
  grossPoisha: number;
  earlyBirdPoisha: number;
  subtotalPoisha: number;
  discountPoisha: number;
  discountKey: string | null;
  serviceFeePoisha: number;
  vatPoisha: number;
  payablePoisha: number;
  payableBdt: number;
  netPricesPoisha: Record<string, number>;
};

export type SeatStatus = "FREE" | "HELD" | "PAID";

export type SeatInfo = {
  label: string;
  number: number;
  status: SeatStatus;
  heldByMe: boolean;
};

export type SeatRow = { name: string; seats: SeatInfo[] };
export type SeatSection = { name: string; pricePoisha: number; rows: SeatRow[] };

export type SeatSnapshot = {
  eventId: string;
  eventName: string;
  startsAt: string;
  version: number;
  serverTime: string;
  sections: SeatSection[];
};

export type EventItem = {
  id: string;
  name: string;
  startsAt: string;
  venueName: string;
};

export type Me = { id: string; email: string; role: string };

export type BookingSeat = {
  label: string;
  netPricePoisha: number;
  status: string;
  ticketCode: string | null;
};

export type BookingPayment = {
  paymentRef: string;
  status: string;
  amountPoisha: number;
  failureReason: string | null;
};

export type BookingRefund = { seat: string; amountPoisha: number; tier: number };

export type Booking = {
  bookingId: string;
  eventId: string;
  eventName: string;
  status: string;
  seats: BookingSeat[];
  payablePoisha: number;
  holdExpiresAt: string | null;
  payments: BookingPayment[];
  refunds: BookingRefund[];
  rebookedAsBookingId: string | null;
};

export type DashboardBooking = {
  bookingId: string;
  customerEmail: string;
  seats: string[];
  status: string;
  payablePoisha: number;
  createdAt: string;
};

export type DashboardData = {
  eventId: string;
  seatsSold: number;
  totalSeats: number;
  revenuePoisha: number;
  bookings: DashboardBooking[];
  nextCursor: string | null;
};

export type ReportDay = { date: string; bookings: number; revenuePoisha: number };
export type ReportSection = {
  section: string;
  seatsSold: number;
  totalSeats: number;
  occupancyPercent: number;
};
export type ReportRefunds = {
  count: number;
  totalPoisha: number;
  perDay: { date: string; count: number; totalPoisha: number }[];
};
export type ReportData = {
  eventId: string;
  from: string;
  to: string;
  perDay: ReportDay[];
  perSection: ReportSection[];
  refunds: ReportRefunds;
  bookings: DashboardBooking[];
  nextCursor: string | null;
};

export function bookingStatusPill(status: string): string {
  switch (status) {
    case "PAID":
      return "pill pill-paid";
    case "HELD":
      return "pill pill-held";
    case "CANCELLED":
      return "pill pill-cancelled";
    case "EXPIRED":
      return "pill pill-expired";
    case "REFUNDED":
      return "pill pill-refunded";
    case "PARTIALLY_REFUNDED":
      return "pill pill-partially-refunded";
    default:
      return "pill pill-cancelled";
  }
}

export function failureReasonText(reason: string | null | undefined): string {
  switch (reason) {
    case "AMOUNT_MISMATCH":
      return "the amount did not match";
    case "SEATS_TAKEN_AFTER_EXPIRY":
      return "the seats were taken after the hold expired";
    case "GATEWAY_FAILED":
      return "the payment failed at the gateway";
    case "BOOKING_CANCELLED":
      return "the booking was cancelled";
    default:
      return reason ? reason : "the payment failed";
  }
}
