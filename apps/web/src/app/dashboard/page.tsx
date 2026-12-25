"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import { formatBdt } from "@/lib/money";
import type { DashboardData, EventItem, Me } from "@/lib/types";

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
        </>
      )}
    </div>
  );
}
