// Business days for reports, in Asia/Dhaka.
//
// A "business day" here is a calendar date in Dhaka time, not UTC:
// a booking made at 23:30 UTC on 10 Nov is already 11 Nov in Dhaka
// (UTC+6, no daylight saving), so grouping by the UTC date would
// put it on the wrong day. Every report bucket is a YYYY-MM-DD
// string in Asia/Dhaka, and days with no bookings are listed with
// zeros instead of being left out.

const DHAKA_TIME_ZONE = "Asia/Dhaka";
const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

const dhakaFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: DHAKA_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

// The date of a timestamp in Dhaka, as YYYY-MM-DD.
export function dhakaDateString(date: Date): string {
  return dhakaFormatter.format(date);
}

export function isValidDateString(value: string): boolean {
  if (!DATE_FORMAT.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Every date from `from` to `to`, inclusive. A range longer than a
// year is refused: the report would be a wall of empty days and the
// per-day query would scan far more than any organizer reads.
export function businessDays(from: string, to: string): string[] {
  if (!isValidDateString(from) || !isValidDateString(to)) {
    throw new Error("Dates must be YYYY-MM-DD");
  }
  if (from > to) throw new Error("from must not be after to");
  const days: string[] = [];
  const current = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  while (current <= end) {
    days.push(current.toISOString().slice(0, 10));
    if (days.length > 366) throw new Error("Date range must be at most 366 days");
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return days;
}

export interface PerDayRow {
  date: string;
  bookings: number;
  revenuePoisha: number;
}

// Merge the database's per-day rows into the full day list, so days
// with no bookings still appear with zeros.
export function fillPerDay(days: string[], rows: PerDayRow[]): PerDayRow[] {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  return days.map(
    (date) =>
      byDate.get(date) ?? { date, bookings: 0, revenuePoisha: 0 },
  );
}

export interface RefundDayRow {
  date: string;
  count: number;
  totalPoisha: number;
}

export function fillRefundDays(days: string[], rows: RefundDayRow[]): RefundDayRow[] {
  const byDate = new Map(rows.map((row) => [row.date, row]));
  return days.map(
    (date) => byDate.get(date) ?? { date, count: 0, totalPoisha: 0 },
  );
}
