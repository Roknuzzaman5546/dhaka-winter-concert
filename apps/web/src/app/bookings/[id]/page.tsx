"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, apiGet, apiPost } from "@/lib/api";
import { formatBdt } from "@/lib/money";
import { failureReasonText, type Booking } from "@/lib/types";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

type ActiveHold = { bookingId: string; eventId: string; holdExpiresAt: string };

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export default function BookingDetailPage({ params }: { params: { id: string } }) {
  const bookingId = params.id;
  const router = useRouter();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [paying, setPaying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [gatewayUrl, setGatewayUrl] = useState("");
  // Offset between the server clock and this device's clock, in ms.
  const serverOffsetRef = useRef(0);

  const load = useCallback(async () => {
    try {
      const data = await apiGet<Booking>(`/api/bookings/${bookingId}`);
      setBooking(data);
      setError("");
      return data;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load this booking.");
      return null;
    } finally {
      setLoading(false);
    }
  }, [bookingId]);

  useEffect(() => {
    // Restore the saved hold and learn the server clock offset from the
    // seat snapshot, so the countdown does not restart on refresh.
    load();
    try {
      const saved = localStorage.getItem("activeHold");
      if (saved) {
        const hold = JSON.parse(saved) as ActiveHold;
        if (hold.bookingId === bookingId) {
          apiGet<{ serverTime: string }>(`/api/events/${hold.eventId}/seats`)
            .then((snap) => {
              serverOffsetRef.current = new Date(snap.serverTime).getTime() - Date.now();
            })
            .catch(() => undefined);
        }
      }
    } catch {
      // No saved hold; the booking itself still has holdExpiresAt.
    }
    // If there is no saved hold, fall back to the latest HELD booking.
    apiGet<Booking[]>("/api/bookings")
      .then((list) => {
        const held = list.find((b) => b.status === "HELD");
        if (held && held.bookingId === bookingId) {
          try {
            localStorage.setItem(
              "activeHold",
              JSON.stringify({ bookingId: held.bookingId, eventId: held.eventId, holdExpiresAt: held.holdExpiresAt }),
            );
          } catch {
            // Ignore storage errors.
          }
        }
      })
      .catch(() => undefined);
  }, [bookingId, load]);

  // Countdown, computed from the server clock.
  useEffect(() => {
    if (!booking || booking.status !== "HELD" || !booking.holdExpiresAt) {
      setRemainingMs(null);
      return;
    }
    const expiresAt = new Date(booking.holdExpiresAt).getTime();
    const tick = () => {
      const nowOnServerClock = Date.now() + serverOffsetRef.current;
      const remaining = expiresAt - nowOnServerClock;
      setRemainingMs(remaining);
      if (remaining <= 0) {
        setExpired(true);
        try {
          localStorage.removeItem("activeHold");
        } catch {
          // Ignore storage errors.
        }
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [booking]);

  async function pay() {
    if (!booking) return;
    setPaying(true);
    setNotice("");
    try {
      const data = await apiPost<{ paymentRef: string; gatewayUrl: string }>(`/api/payments`, {
        bookingId: booking.bookingId,
      });
      const absolute = data.gatewayUrl.startsWith("http") ? data.gatewayUrl : `${API_URL}${data.gatewayUrl}`;
      setGatewayUrl(absolute);
      window.open(absolute, "_blank", "noopener");
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : "Could not start the payment. Please try again.");
    } finally {
      setPaying(false);
    }
  }

  async function cancelAll() {
    if (!booking) return;
    if (!window.confirm("Cancel this booking? The seats will go back on sale.")) return;
    setCancelling(true);
    setNotice("");
    try {
      const data = await apiPost<{ refunds: { seat: string; amountPoisha: number; tier: number }[] }>(
        `/api/bookings/${booking.bookingId}/cancel`,
        {},
      );
      setNotice(
        data.refunds.length > 0
          ? `Booking cancelled. Refunds: ${data.refunds.map((r) => `${r.seat} — ${formatBdt(r.amountPoisha)}`).join(", ")}.`
          : "Booking cancelled. No refund is due for these seats.",
      );
      try {
        localStorage.removeItem("activeHold");
      } catch {
        // Ignore storage errors.
      }
      load();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : "Could not cancel the booking. Please try again.");
    } finally {
      setCancelling(false);
    }
  }

  if (loading) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Booking</h1>
        <p className="mt-4 text-slate-600">Loading your booking…</p>
      </div>
    );
  }

  if (error || !booking) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Booking</h1>
        <p role="alert" className="mt-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-red-800">
          {error || "This booking could not be found."}
        </p>
        <Link href="/bookings" className="mt-4 inline-block">
          Back to my bookings
        </Link>
      </div>
    );
  }

  const isHeld = booking.status === "HELD";
  const showExpired = expired || (isHeld && remainingMs !== null && remainingMs <= 0);

  return (
    <div>
      <h1 className="text-2xl font-bold">{booking.eventName}</h1>
      <p className="mt-1 text-slate-700">
        Booking {booking.bookingId} — status: <strong>{booking.status}</strong>
      </p>

      {notice && (
        <p role="alert" className="mt-4 rounded border border-blue-300 bg-blue-50 px-3 py-2 text-blue-900">
          {notice}
        </p>
      )}

      {isHeld && !showExpired && remainingMs !== null && (
        <p role="timer" className="mt-4 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
          Your hold ends in {formatCountdown(remainingMs)}. Pay before then or the seats go back on sale.
        </p>
      )}

      {isHeld && showExpired && (
        <div role="alert" className="mt-4 rounded border border-red-300 bg-red-50 px-3 py-2 text-red-800">
          <p className="font-medium">Your hold has expired.</p>
          <p className="mt-1">
            The seats are free again, so this booking can no longer be paid. Please pick your seats again from the
            event page.
          </p>
          <Link href={`/events/${booking.eventId}`} className="mt-2 inline-block font-medium">
            Pick seats again
          </Link>
        </div>
      )}

      {booking.rebookedAsBookingId && (
        <p className="mt-4 rounded border border-blue-300 bg-blue-50 px-3 py-2 text-blue-900">
          Your late payment was confirmed on a new booking:{" "}
          <Link href={`/bookings/${booking.rebookedAsBookingId}`}>{booking.rebookedAsBookingId}</Link>
        </p>
      )}

      <div className="mt-6 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-semibold">Seats</h2>
        <ul className="mt-2 space-y-2">
          {booking.seats.map((seat) => (
            <li key={seat.label} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2">
              <span>
                {seat.label} — {seat.status}
                {seat.ticketCode ? ` — ticket ${seat.ticketCode}` : ""}
              </span>
              <span>{formatBdt(seat.netPricePoisha)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex justify-between text-base font-bold">
          <span>Total to pay</span>
          <span>{formatBdt(booking.payablePoisha)}</span>
        </div>
      </div>

      {booking.payments.length > 0 && (
        <div className="mt-6 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">Payments</h2>
          <ul className="mt-2 space-y-2">
            {booking.payments.map((payment) => (
              <li key={payment.paymentRef} className="border-b border-slate-100 pb-2">
                {payment.paymentRef} — {payment.status} — {formatBdt(payment.amountPoisha)}
                {payment.status === "FAILED" && payment.failureReason && (
                  <span className="block text-sm text-red-800">
                    This payment failed because {failureReasonText(payment.failureReason)}.
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {booking.refunds.length > 0 && (
        <div className="mt-6 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold">Refunds</h2>
          <ul className="mt-2 space-y-2">
            {booking.refunds.map((refund, i) => (
              <li key={i}>
                {refund.seat} — {formatBdt(refund.amountPoisha)} ({Math.round(refund.tier * 100)}% tier)
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-6 flex flex-wrap gap-3">
        {isHeld && !showExpired && (
          <button
            type="button"
            onClick={pay}
            disabled={paying}
            className="rounded bg-blue-700 px-5 py-3 font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {paying ? "Starting payment…" : `Pay ${formatBdt(booking.payablePoisha)}`}
          </button>
        )}
        {(isHeld || booking.status === "PAID" || booking.status === "PARTIALLY_REFUNDED") && (
          <button
            type="button"
            onClick={cancelAll}
            disabled={cancelling}
            className="rounded border border-red-700 bg-white px-5 py-3 font-medium text-red-800 hover:bg-red-50 disabled:opacity-50"
          >
            {cancelling ? "Cancelling…" : "Cancel booking"}
          </button>
        )}
        <button
          type="button"
          onClick={() => load()}
          className="rounded border border-slate-300 bg-white px-5 py-3 font-medium text-slate-800 hover:bg-slate-100"
        >
          Refresh status
        </button>
        <Link href="/bookings" className="self-center">
          Back to my bookings
        </Link>
      </div>

      {gatewayUrl && (
        <p className="mt-4 rounded border border-blue-300 bg-blue-50 px-3 py-2 text-blue-900">
          The payment page opened in a new tab. If it did not open,{" "}
          <a href={gatewayUrl} target="_blank" rel="noopener noreferrer">
            open the payment page here
          </a>
          . After paying, use Refresh status above to see the result.
        </p>
      )}
      {showExpired && (
        <p className="mt-4">
          <Link href={`/events/${booking.eventId}`}>Pick seats again</Link>
        </p>
      )}
      {booking.status === "PAID" && (
        <p className="mt-4 text-slate-700">Your tickets are listed above next to each seat.</p>
      )}
      <p className="mt-4 text-sm text-slate-600">
        <button
          type="button"
          className="underline"
          onClick={() => router.push("/")}
        >
          Back to events
        </button>
      </p>
    </div>
  );
}
