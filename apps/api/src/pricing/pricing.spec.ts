import { priceBooking, refundForSeat, type PricedSeat, type PromotionInput } from "./pricing";

const PROMOTIONS: PromotionInput[] = [
  {
    key: "P1",
    code: null,
    type: "EARLY_BIRD",
    percent: 12,
    capPoisha: null,
    minSubtotalPoisha: null,
    minSeats: null,
    validTo: new Date("2027-01-01T00:00:00+06:00"),
    appliesToSections: ["GOLD", "SILVER"],
  },
  {
    key: "P2",
    code: null,
    type: "GROUP",
    percent: 8,
    capPoisha: null,
    minSubtotalPoisha: null,
    minSeats: 4,
    validTo: null,
    appliesToSections: [],
  },
  {
    key: "P3",
    code: "STAGE15",
    type: "COUPON",
    percent: 15,
    capPoisha: 60000,
    minSubtotalPoisha: 500000,
    minSeats: null,
    validTo: new Date("2027-01-10T00:00:00+06:00"),
    appliesToSections: [],
  },
];

function seat(row: string, number: number, section: string, priceBdt: number): PricedSeat {
  return { row, number, section, pricePoisha: priceBdt * 100 };
}

// X = C-1, C-2, G-1, G-2, G-3
const X = [
  seat("C", 1, "GOLD", 2250),
  seat("C", 2, "GOLD", 2250),
  seat("G", 1, "SILVER", 1275),
  seat("G", 2, "SILVER", 1275),
  seat("G", 3, "SILVER", 1275),
];

// Y = A-1 to A-6
const Y = [1, 2, 3, 4, 5, 6].map((n) => seat("A", n, "VIP", 3500));

// Z = H-1, H-2, H-3, H-4
const Z = [1, 2, 3, 4].map((n) => seat("H", n, "SILVER", 1275));

describe("priceBooking", () => {
  it("TC-08: X at 31 Dec 2026 23:59:59, coupon STAGE15", () => {
    const r = priceBooking(X, PROMOTIONS, "STAGE15", new Date("2026-12-31T23:59:59+06:00"));
    expect(r.earlyBirdPoisha).toBe(99900);
    expect(r.subtotalPoisha).toBe(732600);
    expect(r.discountPoisha).toBe(60000);
    expect(r.discountKey).toBe("P3");
    expect(r.serviceFeePoisha).toBe(15000);
    expect(r.vatPoisha).toBe(34380);
    expect(r.payableBdt).toBe(7220);
  });

  it("TC-09: X at 1 Jan 2027 00:00:00, coupon STAGE15", () => {
    const r = priceBooking(X, PROMOTIONS, "STAGE15", new Date("2027-01-01T00:00:00+06:00"));
    expect(r.earlyBirdPoisha).toBe(0);
    expect(r.subtotalPoisha).toBe(832500);
    expect(r.discountPoisha).toBe(66600);
    expect(r.discountKey).toBe("P2");
    expect(r.serviceFeePoisha).toBe(15000);
    expect(r.vatPoisha).toBe(39045);
    expect(r.payableBdt).toBe(8199);
  });

  it("TC-10: Y at 1 Jan 2027 00:00:00, coupon STAGE15", () => {
    const r = priceBooking(Y, PROMOTIONS, "STAGE15", new Date("2027-01-01T00:00:00+06:00"));
    expect(r.discountPoisha).toBe(168000);
    expect(r.vatPoisha).toBe(97350);
    expect(r.payableBdt).toBe(20444);
  });

  it("TC-11: Z at 31 Dec 2026 23:59:59, coupon STAGE15", () => {
    const r = priceBooking(Z, PROMOTIONS, "STAGE15", new Date("2026-12-31T23:59:59+06:00"));
    expect(r.subtotalPoisha).toBe(448800);
    expect(r.discountPoisha).toBe(35904);
    expect(r.serviceFeePoisha).toBe(10322);
    expect(r.vatPoisha).toBe(21161);
    expect(r.payableBdt).toBe(4444);
  });

  it("coupon with no minimum subtotal still applies", () => {
    const noMinimum = PROMOTIONS.map((p) =>
      p.key === "P3" ? { ...p, minSubtotalPoisha: null } : p,
    );
    const r = priceBooking(Z, noMinimum, "STAGE15", new Date("2026-12-31T23:59:59+06:00"));
    expect(r.discountPoisha).toBe(60000);
    expect(r.discountKey).toBe("P3");
    expect(r.payableBdt).toBe(4184);
  });

  it("group discount with no minimum seats still applies", () => {
    const noMinimum = PROMOTIONS.map((p) =>
      p.key === "P2" ? { ...p, minSeats: null } : p,
    );
    const r = priceBooking(Z, noMinimum, null, new Date("2027-01-01T00:00:00+06:00"));
    expect(r.discountPoisha).toBe(40800);
    expect(r.discountKey).toBe("P2");
    expect(r.payableBdt).toBe(5050);
  });

  it("TC-12: net prices of the TC-08 booking", () => {
    const r = priceBooking(X, PROMOTIONS, "STAGE15", new Date("2026-12-31T23:59:59+06:00"));
    expect(r.netPricesPoisha).toEqual([181783, 181784, 103011, 103011, 103011]);
    expect(r.netPricesPoisha.reduce((a, b) => a + b, 0)).toBe(672600);
  });
});

describe("refundForSeat", () => {
  it("TC-13: cancel C-1 and G-3 at 12 Jan 2027 19:00:00 and one second later", () => {
    const eventStartsAt = new Date("2027-01-15T19:00:00+06:00");
    const at72h = new Date("2027-01-12T19:00:00+06:00");
    const at72hMinus1s = new Date("2027-01-12T19:00:01+06:00");
    expect(refundForSeat(181783, eventStartsAt, at72h).amountPoisha).toBe(163605);
    expect(refundForSeat(103011, eventStartsAt, at72h).amountPoisha).toBe(92710);
    expect(refundForSeat(181783, eventStartsAt, at72hMinus1s).amountPoisha).toBe(90892);
    expect(refundForSeat(103011, eventStartsAt, at72hMinus1s).amountPoisha).toBe(51506);
  });
});
