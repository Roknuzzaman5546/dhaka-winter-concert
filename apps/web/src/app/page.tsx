"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import type { EventItem, Me } from "@/lib/types";

export default function HomePage() {
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    apiGet<EventItem[]>("/api/events")
      .then(setEvents)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load events."));
    apiGet<Me>("/api/auth/me")
      .then(setMe)
      .catch(() => setMe(null));
  }, []);

  if (error) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Events</h1>
        <p role="alert" className="mt-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-red-800">
          {error}
        </p>
      </div>
    );
  }

  if (events === null) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Events</h1>
        <p className="mt-4 text-slate-600">Loading events…</p>
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Events</h1>
        <p className="mt-4 text-slate-600">There are no events yet. Please check back later.</p>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-bold">Events</h1>
      <div className="mt-4 flex flex-wrap gap-3">
        <Link
          href="/bookings"
          className="rounded border border-slate-300 bg-white px-4 py-2 font-medium text-slate-800 hover:bg-slate-100"
        >
          My bookings
        </Link>
        {me?.role === "ORGANIZER" && (
          <Link
            href="/dashboard"
            className="rounded border border-slate-300 bg-white px-4 py-2 font-medium text-slate-800 hover:bg-slate-100"
          >
            Organizer dashboard
          </Link>
        )}
      </div>
      <ul className="mt-6 space-y-4">
        {events.map((event) => (
          <li key={event.id} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">{event.name}</h2>
            <p className="mt-1 text-slate-700">
              {event.venueName} — {new Date(event.startsAt).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })}
            </p>
            <Link href={`/events/${event.id}`} className="mt-3 inline-block font-medium">
              View seats and book
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
