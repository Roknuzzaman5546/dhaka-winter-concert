"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import type { EventItem, Me } from "@/lib/types";

function formatEventDate(startsAt: string): string {
  return new Date(startsAt).toLocaleString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Dhaka",
  });
}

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
        <p role="alert" className="mt-4 alert alert-error">
          {error}
        </p>
      </div>
    );
  }

  if (events === null) {
    return (
      <div>
        <div className="hero">
          <div className="skeleton h-8 w-2/3" />
          <div className="skeleton mt-3 h-4 w-1/2" />
        </div>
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
      <div className="hero">
        <h1 className="text-2xl font-bold sm:text-3xl">Dhaka Winter Concert</h1>
        <p className="hero-sub mt-2">One night only — pick your seats, pay, and get your tickets.</p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href="/bookings" className="btn-header">
            My bookings
          </Link>
          {me?.role === "ORGANIZER" && (
            <Link href="/dashboard" className="btn-header">
              Organizer dashboard
            </Link>
          )}
        </div>
      </div>
      <ul className="mt-6 space-y-4">
        {events.map((event) => (
          <li key={event.id} className="card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">{event.name}</h2>
                <p className="mt-1 text-slate-700">{formatEventDate(event.startsAt)} (Dhaka time)</p>
                <p className="text-sm text-slate-600">{event.venueName}</p>
              </div>
              <Link href={`/events/${event.id}`} className="btn-primary">
                View seats
              </Link>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
