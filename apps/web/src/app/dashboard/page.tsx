"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import { formatBdt } from "@/lib/money";
import type { DashboardData, EventItem, Me, ReportData } from "@/lib/types";

function defaultRange(): { from: string; to: string } {
  const to = new Date();
  const from = new Date(to.getTime() - 29 * 24 * 60 * 60 * 1000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

export default function DashboardPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [meChecked, setMeChecked] = useState(false);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [eventId, setEventId] = useState("");
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);

  const [reportRange, setReportRange] = useState(defaultRange);
  const [report, setReport] = useState<ReportData | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState("");
  const [reportQuery, setReportQuery] = useState("");
  const [reportSearch, setReportSearch] = useState("");
  const [reportStatus, setReportStatus] = useState("");
  const [reportCursor, setReportCursor] = useState<string | null>(null);
  const [reportCursors, setReportCursors] = useState<(string | null)[]>([null]);

  useEffect(() => {
    apiGet<Me>("/api/auth/me")
      .then((user) => {
        setMe(user);
        if (user.role !== "ORGANIZER") router.replace("/");
      })
      .catch(() => router.replace("/login"))
      .finally(() => setMeChecked(true));
  }, [router]);

  useEffect(() => {
    if (me?.role !== "ORGANIZER") return;
    apiGet<EventItem[]>("/api/events")
      .then((list) => {
        setEvents(list);
        if (list.length > 0) setEventId(list[0].id);
      })
      .catch(() => setError("Could not load events."));
  }, [me]);

  const load = useCallback(
    async (cursorValue: string | null, q: string) => {
      if (!eventId) return;
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams();
        if (q) params.set("q", q);
        if (cursorValue) params.set("cursor", cursorValue);
        const queryString = params.toString();
        const result = await apiGet<DashboardData>(
          `/api/events/${eventId}/dashboard${queryString ? `?${queryString}` : ""}`,
        );
        setData(result);
        setCursor(result.nextCursor);
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) {
          setError("Only organizers can see this dashboard.");
        } else {
          setError(err instanceof ApiError ? err.message : "Could not load the dashboard.");
        }
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [eventId],
  );

  useEffect(() => {
    if (!eventId) return;
    setCursors([null]);
    load(null, search);
  }, [eventId, search, load]);

  const loadReport = useCallback(
    async (cursorValue: string | null, q: string, status: string, range: { from: string; to: string }) => {
      if (!eventId) return;
      setReportLoading(true);
      setReportError("");
      try {
        const params = new URLSearchParams();
        params.set("from", range.from);
        params.set("to", range.to);
        if (q) params.set("q", q);
        if (status) params.set("status", status);
        if (cursorValue) params.set("cursor", cursorValue);
        const result = await apiGet<ReportData>(`/api/events/${eventId}/reports?${params.toString()}`);
        setReport(result);
        setReportCursor(result.nextCursor);
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) {
          setReportError("Only organizers can see this report.");
        } else {
          setReportError(err instanceof ApiError ? err.message : "Could not load the report.");
        }
        setReport(null);
      } finally {
        setReportLoading(false);
      }
    },
    [eventId],
  );

  useEffect(() => {
    if (!eventId) return;
    setReportCursors([null]);
    loadReport(null, reportSearch, reportStatus, reportRange);
  }, [eventId, reportSearch, reportStatus, reportRange, loadReport]);

  function nextReportPage() {
    if (!reportCursor) return;
    const next = [...reportCursors, reportCursor];
    setReportCursors(next);
    loadReport(reportCursor, reportSearch, reportStatus, reportRange);
  }

  function previousReportPage() {
    if (reportCursors.length <= 1) return;
    const prev = reportCursors.slice(0, -1);
    setReportCursors(prev);
    loadReport(prev[prev.length - 1], reportSearch, reportStatus, reportRange);
  }

  function nextPage() {
    if (!cursor) return;
    const next = [...cursors, cursor];
    setCursors(next);
    load(cursor, search);
  }

  function previousPage() {
    if (cursors.length <= 1) return;
    const prev = cursors.slice(0, -1);
    setCursors(prev);
    load(prev[prev.length - 1], search);
  }

  if (!meChecked) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Organizer dashboard</h1>
        <p className="mt-4 text-slate-600">Loading…</p>
      </div>
    );
  }

  if (!me || me.role !== "ORGANIZER") {
    return (
      <div>
        <h1 className="text-2xl font-bold">Organizer dashboard</h1>
        <p className="mt-4 text-slate-600">Only organizers can see this page.</p>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-bold">Organizer dashboard</h1>

      <div className="mt-6 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="event-select" className="block text-sm font-medium">
            Event
          </label>
          <select
            id="event-select"
            value={eventId}
            onChange={(e) => setEventId(e.target.value)}
            className="mt-1 min-h-[44px] rounded border border-slate-400 bg-white px-3 py-2"
          >
            {events.map((event) => (
              <option key={event.id} value={event.id}>
                {event.name}
              </option>
            ))}
          </select>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSearch(query.trim());
          }}
          className="flex items-end gap-2"
        >
          <div>
            <label htmlFor="email-search" className="block text-sm font-medium">
              Search by customer email
            </label>
            <input
              id="email-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="customer@example.com"
              className="mt-1 min-h-[44px] rounded border border-slate-400 bg-white px-3 py-2"
            />
          </div>
          <button
            type="submit"
            className="min-h-[44px] rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
          >
            Search
          </button>
        </form>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-red-800">
          {error}
        </p>
      )}

      {loading && !data && <p className="mt-4 text-slate-600">Loading the dashboard…</p>}

      {data && (
        <>
          <div className="mt-6 grid gap-4 sm:grid-cols-3">
            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm text-slate-600">Seats sold</p>
              <p className="text-2xl font-bold">
                {data.seatsSold} / {data.totalSeats}
              </p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm text-slate-600">Revenue</p>
              <p className="text-2xl font-bold">{formatBdt(data.revenuePoisha)}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-sm text-slate-600">Bookings on this page</p>
              <p className="text-2xl font-bold">{data.bookings.length}</p>
            </div>
          </div>

          <h2 className="mt-8 text-lg font-semibold">Bookings</h2>
          {loading && <p className="mt-2 text-slate-600">Loading bookings…</p>}
          {!loading && data.bookings.length === 0 && (
            <p className="mt-2 text-slate-600">
              {search ? "No bookings match that email." : "No bookings yet."}
            </p>
          )}
          {data.bookings.length > 0 && (
            <ul className="mt-4 space-y-3">
              {data.bookings.map((booking) => (
                <li key={booking.bookingId} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                  <p className="font-medium text-slate-900">{booking.customerEmail}</p>
                  <p className="mt-1 text-slate-700">
                    {booking.seats.join(", ")} — {booking.status} — {formatBdt(booking.payablePoisha)}
                  </p>
                  <p className="text-sm text-slate-600">
                    {new Date(booking.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={previousPage}
              disabled={cursors.length <= 1}
              className="rounded border border-slate-300 bg-white px-4 py-2 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              Previous page
            </button>
            <button
              type="button"
              onClick={nextPage}
              disabled={!cursor}
              className="rounded border border-slate-300 bg-white px-4 py-2 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              Next page
            </button>
          </div>

          <h2 className="mt-10 text-lg font-semibold">Reports</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setReportCursors([null]);
              // The search takes effect through reportSearch, which
              // the report loader watches — no direct load here, or
              // the old search text would be sent.
              setReportSearch(reportQuery.trim());
            }}
            className="mt-4 flex flex-wrap items-end gap-4"
          >
            <div>
              <label htmlFor="report-from" className="block text-sm font-medium">
                From
              </label>
              <input
                id="report-from"
                type="date"
                value={reportRange.from}
                onChange={(e) => setReportRange({ ...reportRange, from: e.target.value })}
                className="mt-1 min-h-[44px] rounded border border-slate-400 bg-white px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor="report-to" className="block text-sm font-medium">
                To
              </label>
              <input
                id="report-to"
                type="date"
                value={reportRange.to}
                onChange={(e) => setReportRange({ ...reportRange, to: e.target.value })}
                className="mt-1 min-h-[44px] rounded border border-slate-400 bg-white px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor="report-status" className="block text-sm font-medium">
                Booking status
              </label>
              <select
                id="report-status"
                value={reportStatus}
                onChange={(e) => setReportStatus(e.target.value)}
                className="mt-1 min-h-[44px] rounded border border-slate-400 bg-white px-3 py-2"
              >
                <option value="">All statuses</option>
                <option value="PAID">Paid</option>
                <option value="PARTIALLY_REFUNDED">Partially refunded</option>
                <option value="REFUNDED">Refunded</option>
                <option value="HELD">Held</option>
                <option value="EXPIRED">Expired</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>
            <div>
              <label htmlFor="report-email" className="block text-sm font-medium">
                Search by customer email
              </label>
              <input
                id="report-email"
                type="search"
                value={reportQuery}
                onChange={(e) => setReportQuery(e.target.value)}
                placeholder="customer@example.com"
                className="mt-1 min-h-[44px] rounded border border-slate-400 bg-white px-3 py-2"
              />
            </div>
            <button
              type="submit"
              className="min-h-[44px] rounded bg-blue-700 px-4 py-2 font-medium text-white hover:bg-blue-800"
            >
              Load report
            </button>
          </form>

          {reportError && (
            <p role="alert" className="mt-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-red-800">
              {reportError}
            </p>
          )}
          {reportLoading && !report && <p className="mt-4 text-slate-600">Loading the report…</p>}
          {report && (
            <>
              <div className="mt-6 grid gap-4 sm:grid-cols-3">
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                  <p className="text-sm text-slate-600">Revenue in range</p>
                  <p className="text-2xl font-bold">
                    {formatBdt(report.perDay.reduce((sum, day) => sum + day.revenuePoisha, 0))}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                  <p className="text-sm text-slate-600">Bookings in range</p>
                  <p className="text-2xl font-bold">
                    {report.perDay.reduce((sum, day) => sum + day.bookings, 0)}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                  <p className="text-sm text-slate-600">Refunds in range</p>
                  <p className="text-2xl font-bold">
                    {report.refunds.count} — {formatBdt(report.refunds.totalPoisha)}
                  </p>
                </div>
              </div>

              <h3 className="mt-8 text-base font-semibold">Revenue per day (Asia/Dhaka)</h3>
              <table className="mt-3 w-full border-collapse rounded-lg bg-white text-left shadow-sm">
                <thead>
                  <tr className="border-b border-slate-200">
                    <th className="px-3 py-2">Day</th>
                    <th className="px-3 py-2">Bookings</th>
                    <th className="px-3 py-2">Revenue</th>
                    <th className="px-3 py-2">Refunds</th>
                  </tr>
                </thead>
                <tbody>
                  {report.perDay.map((day) => {
                    const refund = report.refunds.perDay.find((d) => d.date === day.date);
                    return (
                      <tr key={day.date} className="border-b border-slate-100">
                        <td className="px-3 py-2">{day.date}</td>
                        <td className="px-3 py-2">{day.bookings}</td>
                        <td className="px-3 py-2">{formatBdt(day.revenuePoisha)}</td>
                        <td className="px-3 py-2">
                          {refund && refund.count > 0
                            ? `${refund.count} — ${formatBdt(refund.totalPoisha)}`
                            : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <h3 className="mt-8 text-base font-semibold">Seats sold per section</h3>
              <table className="mt-3 w-full border-collapse rounded-lg bg-white text-left shadow-sm">
                <thead>
                  <tr className="border-b border-slate-200">
                    <th className="px-3 py-2">Section</th>
                    <th className="px-3 py-2">Sold</th>
                    <th className="px-3 py-2">Total</th>
                    <th className="px-3 py-2">Occupancy</th>
                  </tr>
                </thead>
                <tbody>
                  {report.perSection.map((section) => (
                    <tr key={section.section} className="border-b border-slate-100">
                      <td className="px-3 py-2">{section.section}</td>
                      <td className="px-3 py-2">{section.seatsSold}</td>
                      <td className="px-3 py-2">{section.totalSeats}</td>
                      <td className="px-3 py-2">{section.occupancyPercent}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <h3 className="mt-8 text-base font-semibold">Report bookings</h3>
              {report.bookings.length === 0 && (
                <p className="mt-2 text-slate-600">No bookings match this report.</p>
              )}
              {report.bookings.length > 0 && (
                <ul className="mt-4 space-y-3">
                  {report.bookings.map((booking) => (
                    <li key={booking.bookingId} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                      <p className="font-medium text-slate-900">{booking.customerEmail}</p>
                      <p className="mt-1 text-slate-700">
                        {booking.seats.join(", ")} — {booking.status} — {formatBdt(booking.payablePoisha)}
                      </p>
                      <p className="text-sm text-slate-600">
                        {new Date(booking.createdAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-6 flex gap-3">
                <button
                  type="button"
                  onClick={previousReportPage}
                  disabled={reportCursors.length <= 1}
                  className="rounded border border-slate-300 bg-white px-4 py-2 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                >
                  Previous page
                </button>
                <button
                  type="button"
                  onClick={nextReportPage}
                  disabled={!reportCursor}
                  className="rounded border border-slate-300 bg-white px-4 py-2 font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                >
                  Next page
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
