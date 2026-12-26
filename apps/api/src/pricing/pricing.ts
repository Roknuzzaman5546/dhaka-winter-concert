// Pure pricing engine for the Dhaka Winter Concert.
//
// price_booking(seats, promotions, coupon, at) has no database and no
// clock inside: `at` is the server time when the hold was created and
// the price is fixed at that moment. All money is integer poisha
// (1 BDT = 100 poisha). Every percentage step rounds half-up to the
// nearest poisha; only the payable is rounded half-up to whole BDT.
//
// Order: gross -> early bird -> one booking discount -> service fee
// -> VAT -> payable. See DECISIONS.md / the assignment, Part B.

export interface PricedSeat {
  row: string;
  number: number;
  section: string;
  pricePoisha: number;
}

export interface PromotionInput {
  key: string;
  code: string | null;
  type: "EARLY_BIRD" | "GROUP" | "COUPON";
  percent: number;
  capPoisha: number | null;
  minSubtotalPoisha: number | null;
  minSeats: number | null;
  validTo: Date | null;
  appliesToSections: string[];
}

export interface PriceResult {
  grossPoisha: number;
  earlyBirdPoisha: number;
  subtotalPoisha: number;
  discountPoisha: number;
  discountKey: string | null;
  serviceFeePoisha: number;
  vatPoisha: number;
  payablePoisha: number;
  payableBdt: number;
  netPricesPoisha: number[];
}

// 1 Jan 2027, 00:00 Asia/Dhaka = 31 Dec 2026, 18:00 UTC.
export const EARLY_BIRD_END = new Date("2026-12-31T18:00:00.000Z");
// 10 Jan 2027, 00:00 Asia/Dhaka = 9 Jan 2027, 18:00 UTC.
export const COUPON_END = new Date("2027-01-09T18:00:00.000Z");

// Round half-up: 2.5 rounds to 3, -2.5 is not used here (amounts are
// never negative). Works on integers, so there is no float error.
export function roundHalfUpPoisha(numerator: number, denominator: number): number {
  return Math.floor((numerator * 2 + denominator) / (denominator * 2));
}

function percentOf(amountPoisha: number, percent: number): number {
  return roundHalfUpPoisha(amountPoisha * percent, 100);
}

export function priceBooking(
  seats: PricedSeat[],
  promotions: PromotionInput[],
  coupon: string | null,
  at: Date,
): PriceResult {
  const grossPoisha = seats.reduce((sum, seat) => sum + seat.pricePoisha, 0);

  // Step 2: early bird, 12% off each GOLD and SILVER seat.
  const earlyBird = promotions.find((p) => p.type === "EARLY_BIRD");
  let earlyBirdPoisha = 0;
  const afterEarlyBird: number[] = seats.map((seat) => {
    if (
      earlyBird &&
      at < (earlyBird.validTo ?? EARLY_BIRD_END) &&
      earlyBird.appliesToSections.includes(seat.section)
    ) {
      const off = percentOf(seat.pricePoisha, earlyBird.percent);
      earlyBirdPoisha += off;
      return seat.pricePoisha - off;
    }
    return seat.pricePoisha;
  });
  const subtotalPoisha = grossPoisha - earlyBirdPoisha;

  // Step 3: one booking discount, the larger one; on a tie pick P2.
  const group = promotions.find((p) => p.type === "GROUP");
  let groupPoisha = 0;
  // A null minimum means no minimum: the promotion applies to any
  // booking. (Requiring a non-null minimum here meant a promotion
  // with no minimum set could never apply at all.)
  if (group && (group.minSeats === null || seats.length >= group.minSeats)) {
    groupPoisha = percentOf(subtotalPoisha, group.percent);
  }

  let couponPoisha = 0;
  if (coupon) {
    const couponPromo = promotions.find(
      (p) => p.type === "COUPON" && p.code === coupon,
    );
    if (
      couponPromo &&
      (couponPromo.minSubtotalPoisha === null ||
        subtotalPoisha >= couponPromo.minSubtotalPoisha) &&
      at < (couponPromo.validTo ?? COUPON_END)
    ) {
      couponPoisha = percentOf(subtotalPoisha, couponPromo.percent);
      if (couponPromo.capPoisha !== null) {
        couponPoisha = Math.min(couponPoisha, couponPromo.capPoisha);
      }
    }
  }

  let discountPoisha = 0;
  let discountKey: string | null = null;
  if (groupPoisha > couponPoisha) {
    discountPoisha = groupPoisha;
    discountKey = group ? group.key : null;
  } else if (couponPoisha > groupPoisha) {
    discountPoisha = couponPoisha;
    discountKey = "P3";
  } else if (groupPoisha > 0) {
    // Tie: pick P2.
    discountPoisha = groupPoisha;
    discountKey = group ? group.key : null;
  }

  const afterDiscount = subtotalPoisha - discountPoisha;

  // Step 4: service fee, 2.5%, at least 40 BDT and at most 150 BDT.
  let serviceFeePoisha = percentOf(afterDiscount, 2.5);
  serviceFeePoisha = Math.max(4000, Math.min(15000, serviceFeePoisha));

  // Step 5: VAT, 5% of (subtotal - discount + service fee).
  const vatPoisha = percentOf(afterDiscount + serviceFeePoisha, 5);

  // Step 6: payable, rounded half-up to whole BDT.
  const totalPoisha = afterDiscount + serviceFeePoisha + vatPoisha;
  const payablePoisha = Math.floor((totalPoisha + 50) / 100) * 100;

  // Net price per seat: split the discount in proportion to each
  // seat's price after early bird. Round every share down, then give
  // the poisha left over, one each, to the seats with the largest
  // remainders (tie: the earlier seat, by row then number).
  const netPricesPoisha = splitDiscount(afterEarlyBird, seats, discountPoisha);

  return {
    grossPoisha,
    earlyBirdPoisha,
    subtotalPoisha,
    discountPoisha,
    discountKey,
    serviceFeePoisha,
    vatPoisha,
    payablePoisha,
    payableBdt: payablePoisha / 100,
    netPricesPoisha,
  };
}

function splitDiscount(
  afterEarlyBird: number[],
  seats: PricedSeat[],
  discountPoisha: number,
): number[] {
  const total = afterEarlyBird.reduce((sum, price) => sum + price, 0);
  if (total === 0 || discountPoisha === 0) {
    return [...afterEarlyBird];
  }
  const shares = afterEarlyBird.map((price, index) => {
    const numerator = discountPoisha * price;
    return {
      index,
      floor: Math.floor(numerator / total),
      remainder: numerator % total,
      row: seats[index].row,
      number: seats[index].number,
    };
  });
  const flooredTotal = shares.reduce((sum, share) => sum + share.floor, 0);
  let leftover = discountPoisha - flooredTotal;
  const order = [...shares].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    if (a.row !== b.row) return a.row < b.row ? -1 : 1;
    return a.number - b.number;
  });
  const extra = new Set<number>();
  for (let i = 0; i < leftover && i < order.length; i++) {
    extra.add(order[i].index);
  }
  return shares.map((share) =>
    afterEarlyBird[share.index] - share.floor - (extra.has(share.index) ? 1 : 0),
  );
}

export type RefundTier = "90%" | "50%" | "0%";

export interface RefundResult {
  amountPoisha: number;
  tier: RefundTier;
}

// Refund per seat: its net price x 90% if the event starts in 72
// hours or more, 50% if in 24 hours or more, otherwise 0%. The
// service fee and VAT are not refunded.
export function refundForSeat(
  netPricePoisha: number,
  eventStartsAt: Date,
  cancelAt: Date,
): RefundResult {
  const msLeft = eventStartsAt.getTime() - cancelAt.getTime();
  const hoursLeft = msLeft / (1000 * 60 * 60);
  if (hoursLeft >= 72) {
    return { amountPoisha: percentOf(netPricePoisha, 90), tier: "90%" };
  }
  if (hoursLeft >= 24) {
    return { amountPoisha: percentOf(netPricePoisha, 50), tier: "50%" };
  }
  return { amountPoisha: 0, tier: "0%" };
}
