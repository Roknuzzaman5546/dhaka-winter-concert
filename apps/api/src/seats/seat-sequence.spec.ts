import { hasSequenceGap, nextSequence } from "./seat-sequence";

describe("seat sequence (D6)", () => {
  it("counts up from zero", () => {
    expect(nextSequence(0)).toBe(1);
    expect(nextSequence(41)).toBe(42);
  });

  it("the first message after connecting is never a gap", () => {
    expect(hasSequenceGap(null, 1)).toBe(false);
    expect(hasSequenceGap(null, 9)).toBe(false);
  });

  it("the next number in order is not a gap", () => {
    expect(hasSequenceGap(3, 4)).toBe(false);
  });

  it("a skipped number is a gap", () => {
    expect(hasSequenceGap(3, 5)).toBe(true);
    expect(hasSequenceGap(3, 3)).toBe(true);
  });
});
