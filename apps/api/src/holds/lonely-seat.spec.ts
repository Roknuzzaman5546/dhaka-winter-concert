import { exceedsMaxSeats, findNewlyLonelySeats } from "./lonely-seat";

// Row sizes come from Appendix A: GOLD rows have 12 seats.
const ROW = 12;

describe("lonely-seat rule", () => {
  it("TC-01: 7 seats is more than the 6-seat limit", () => {
    expect(exceedsMaxSeats(7)).toBe(true);
    expect(exceedsMaxSeats(6)).toBe(false);
  });

  it("TC-02: C-1 to C-4 sold, selecting C-6 and C-7 leaves C-5 alone", () => {
    expect(findNewlyLonelySeats(ROW, new Set([1, 2, 3, 4]), new Set([6, 7]))).toEqual([5]);
  });

  it("TC-02: selecting C-5 and C-6 instead is allowed", () => {
    expect(findNewlyLonelySeats(ROW, new Set([1, 2, 3, 4]), new Set([5, 6]))).toEqual([]);
  });

  it("TC-03: selecting D-2, D-3 and D-5 leaves both D-1 and D-4 alone", () => {
    expect(findNewlyLonelySeats(ROW, new Set(), new Set([2, 3, 5]))).toEqual([1, 4]);
  });

  it("TC-04: F-1 and F-3 sold, F-2 was already lonely, so it can be booked", () => {
    expect(findNewlyLonelySeats(ROW, new Set([1, 3]), new Set([2]))).toEqual([]);
  });

  it("D2: a row with only two free seats side by side — taking one is allowed", () => {
    // Row E is full except E-3 and E-4.
    const taken = new Set([1, 2, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(findNewlyLonelySeats(ROW, taken, new Set([3]))).toEqual([]);
    expect(findNewlyLonelySeats(ROW, taken, new Set([4]))).toEqual([]);
  });

  it("selecting the last free seat in a row is allowed", () => {
    const taken = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(findNewlyLonelySeats(ROW, taken, new Set([12]))).toEqual([]);
  });

  it("a selection that leaves a seat alone in the middle is blocked", () => {
    expect(findNewlyLonelySeats(ROW, new Set(), new Set([3, 5]))).toEqual([4]);
  });
});
