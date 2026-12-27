"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, apiGet } from "@/lib/api";
import { formatBdt } from "@/lib/money";
import { bookingStatusPill, failureReasonText, type Booking } from "@/lib/types";

export default function MyBookingsPage() {
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    apiGet<Booking[]>("/api/bookings")
      .then(setBookings)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load your bookings."));
  }, []);

  if (error) {
    return (
      <div>
        <h1 className="text-2xl font-bold">My bookings</h1>
        <p role="alert" className="mt-4 alert alert-error">
          {error}
        </p>
      </div>
    );
  }

  if (bookings === null) {
    return (
      <div>
        <h1 className="text-2xl font-bold">My bookings</h1>
        <p className="mt-4 text-slate-600">Loading your bookings…</p>
      </div>
    );
  }

  if (bookings.length === 0) {
    return (
      <div>
        <h1 className="text-2xl font-bold">My bookings</h1>
        <p className="mt-4 text-slate-600">You have no bookings yet.</p>
        <Link href="/" className="mt-4 inline-block">
          Browse events
        </Link>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-bold">My bookings</h1>
      <ul className="mt-6 space-y-4">
        {bookings.map((booking) => {
          const failed = booking.payments.find((p) => p.status === "FAILED");
          return (
            <li key={booking.bookingId} className="card">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-slate-900">
                  <Link href={`/bookings/${booking.bookingId}`}>{booking.eventName}</Link>
                </h2>
                <span className={bookingStatusPill(booking.status)}>{booking.status}</span>
              </div>
              <p className="mt-1 text-slate-700">{formatBdt(booking.payablePoisha)}</p>
              <p className="mt-1 text-slate-700">
                Seats: {booking.seats.map((s) => s.label).join(", ")}
              </p>
              {booking.seats.some((s) => s.ticketCode) && (
                <p className="mt-1 text-slate-700">
                  Tickets: {booking.seats.filter((s) => s.ticketCode).map((s) => `${s.label}: ${s.ticketCode}`).join(", ")}
                </p>
              )}
              {booking.refunds.length > 0 && (
                <p className="mt-1 text-slate-700">
                  Refunds: {booking.refunds.map((r) => `${r.seat} — ${formatBdt(r.amountPoisha)}`).join(", ")}
                </p>
              )}
              {failed?.failureReason && (
                <p className="mt-1 text-red-800">
                  Payment failed because {failureReasonText(failed.failureReason)}.
                </p>
              )}
              {booking.rebookedAsBookingId && (
                <p className="mt-1 text-slate-700">
                  Rebooked as{" "}
                  <Link href={`/bookings/${booking.rebookedAsBookingId}`}>{booking.rebookedAsBookingId}</Link>
                </p>
              )}
              <Link href={`/bookings/${booking.bookingId}`} className="mt-3 inline-block font-medium">
                View booking and cancel
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
