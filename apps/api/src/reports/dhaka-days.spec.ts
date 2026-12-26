import {
  businessDays,
  dhakaDateString,
  fillPerDay,
  fillRefundDays,
  isValidDateString,
} from "./dhaka-days";

describe("dhakaDateString", () => {
  it("buckets by Dhaka time, not UTC", () => {
    // 23:30 UTC on 10 Nov is already 05:30 on 11 Nov in Dhaka.
    expect(dhakaDateString(new Date("2026-11-10T23:30:00.000Z"))).toBe("2026-11-11");
    expect(dhakaDateString(new Date("2026-11-10T17:59:59.000Z"))).toBe("2026-11-10");
    expect(dhakaDateString(new Date("2026-11-10T18:00:00.000Z"))).toBe("2026-11-11");
  });
});

describe("businessDays", () => {
  it("lists every day in the range, inclusive", () => {
    expect(businessDays("2026-11-01", "2026-11-03")).toEqual([
      "2026-11-01",
      "2026-11-02",
      "2026-11-03",
    ]);
    expect(businessDays("2026-11-05", "2026-11-05")).toEqual(["2026-11-05"]);
  });

  it("rejects bad dates, a reversed range and a range over a year", () => {
    expect(() => businessDays("2026-13-01", "2026-11-02")).toThrow();
    expect(() => businessDays("2026-11-02", "2026-11-01")).toThrow();
    expect(() => businessDays("2026-11-30", "2026-11-30")).not.toThrow();
    expect(() => businessDays("2025-01-01", "2026-01-02")).toThrow();
    expect(() => businessDays("2026-02-30", "2026-03-01")).toThrow();
    expect(isValidDateString("2026-02-29")).toBe(false);
    expect(isValidDateString("2026-11-30")).toBe(true);
  });
});

describe("fillPerDay", () => {
  it("keeps empty days with zeros, in order", () => {
    const days = ["2026-11-01", "2026-11-02", "2026-11-03"];
    expect(
      fillPerDay(days, [{ date: "2026-11-02", bookings: 3, revenuePoisha: 450000 }]),
    ).toEqual([
      { date: "2026-11-01", bookings: 0, revenuePoisha: 0 },
      { date: "2026-11-02", bookings: 3, revenuePoisha: 450000 },
      { date: "2026-11-03", bookings: 0, revenuePoisha: 0 },
    ]);
  });
});

describe("fillRefundDays", () => {
  it("keeps empty days with zeros", () => {
    expect(
      fillRefundDays(["2026-11-01", "2026-11-02"], [
        { date: "2026-11-01", count: 2, totalPoisha: 100000 },
      ]),
    ).toEqual([
      { date: "2026-11-01", count: 2, totalPoisha: 100000 },
      { date: "2026-11-02", count: 0, totalPoisha: 0 },
    ]);
  });
});
