"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { io, type Socket } from "socket.io-client";
import { ApiError, apiFetch, apiGet, apiPost } from "@/lib/api";
import { formatBdt } from "@/lib/money";
import type { PriceBreakdown, SeatSnapshot } from "@/lib/types";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
const MAX_SEATS = 6;

type SeatInfoStatus = "FREE" | "HELD" | "PAID";

type Violation = { ruleId: string; seats?: string[]; message?: string };

function seatMark(status: string, heldByMe: boolean, selected: boolean): string {
  if (selected) return "✓";
  if (status === "PAID") return "X";
  if (status === "HELD") return heldByMe ? "H" : "H";
  return "";
}

function seatClass(status: string, heldByMe: boolean, selected: boolean): string {
  if (selected) return "seat seat-selected";
  if (status === "PAID") return "seat seat-sold";
  if (status === "HELD") return "seat seat-held";
  return "seat seat-free";
}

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

export default function SeatMapPage() {
  const params = useParams<{ id: string }>();
  const eventId = params.id;
  const router = useRouter();

  const [snapshot, setSnapshot] = useState<SeatSnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [sectionFilter, setSectionFilter] = useState<string>("ALL");
  const [rowFilter, setRowFilter] = useState<string>("ALL");
  const [coupon, setCoupon] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [preview, setPreview] = useState<PriceBreakdown | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [violations, setViolations] = useState<Violation[]>([]);
  const [takenSeats, setTakenSeats] = useState<string[]>([]);
  const [holding, setHolding] = useState(false);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const lastSequenceRef = useRef<number | null>(null);
  const selectedRef = useRef<string[]>([]);
  selectedRef.current = selected;
  const mapRef = useRef<HTMLDivElement>(null);

  const fetchSnapshot = useCallback(async () => {
    try {
      const data = await apiGet<SeatSnapshot>(`/api/events/${eventId}/seats`);
      setSnapshot(data);
      lastSequenceRef.current = data.version;
      setError("");
      return data;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load the seat map.");
      return null;
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    fetchSnapshot();
  }, [fetchSnapshot]);

  // Live updates over socket.io. The JWT travels in the httpOnly
  // `token` cookie sent with the handshake; this code never reads it.
  useEffect(() => {
    const socket: Socket = io(API_URL, { withCredentials: true });

    socket.on("connect", () => {
      setConnected(true);
      setReconnecting(false);
      socket.emit("join-event", { eventId });
      // On (re)connect always re-fetch the snapshot.
      fetchSnapshot();
    });
    socket.on("disconnect", () => {
      setConnected(false);
      setReconnecting(true);
    });
    socket.on("connect_error", () => {
      setConnected(false);
      setReconnecting(true);
    });
    socket.on("seats-changed", (message: { eventId: string; sequence: number; changes: { label: string; status: string }[]; serverTime: string }) => {
      if (message.eventId !== eventId) return;
      const last = lastSequenceRef.current;
      if (last !== null && message.sequence !== last + 1) {
        fetchSnapshot();
        return;
      }
      lastSequenceRef.current = message.sequence;
      setSnapshot((prev) => {
        if (!prev) return prev;
        const byLabel = new Map(message.changes.map((c) => [c.label, c.status]));
        return {
          ...prev,
          version: message.sequence,
          serverTime: message.serverTime,
          sections: prev.sections.map((section) => ({
            ...section,
            rows: section.rows.map((row) => ({
              ...row,
              seats: row.seats.map((seat) => {
                const next = byLabel.get(seat.label);
                if (!next) return seat;
                return { ...seat, status: next as SeatInfoStatus, heldByMe: next === "HELD" ? seat.heldByMe : false };
              }),
            })),
          })),
        };
      });
      // A selected seat taken by someone else: name it, drop it, keep the rest.
      const lost = message.changes
        .filter((c) => (c.status === "HELD" || c.status === "PAID") && selectedRef.current.includes(c.label))
        .map((c) => c.label);
      if (lost.length > 0) {
        setSelected((prev) => prev.filter((label) => !lost.includes(label)));
        setNotice(
          `Seat${lost.length > 1 ? "s" : ""} ${lost.join(", ")} ${lost.length > 1 ? "were" : "was"} just taken by someone else, so ${lost.length > 1 ? "they have" : "it has"} been removed from your selection. Your other selected seats are unchanged.`,
        );
      }
    });

    return () => {
      socket.disconnect();
    };
  }, [eventId, fetchSnapshot]);

  // Price preview whenever the selection or coupon changes.
  useEffect(() => {
    if (selected.length === 0) {
      setPreview(null);
      setPreviewError("");
      return;
    }
    setPreviewLoading(true);
    const timer = setTimeout(() => {
      apiPost<PriceBreakdown>(`/api/events/${eventId}/price-preview`, {
        seats: selected,
        ...(appliedCoupon ? { coupon: appliedCoupon } : {}),
      })
        .then((data) => {
          setPreview(data);
          setPreviewError("");
        })
        .catch((err) => {
          setPreview(null);
          setPreviewError(err instanceof ApiError ? err.message : "Could not work out the price.");
        })
        .finally(() => setPreviewLoading(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [selected, appliedCoupon, eventId]);

  function toggleSeat(label: string, status: string, heldByMe: boolean) {
    setNotice("");
    setViolations([]);
    setTakenSeats([]);
    if (status === "PAID") return;
    if (status === "HELD" && !heldByMe) return;
    setSelected((prev) => {
      if (prev.includes(label)) return prev.filter((s) => s !== label);
      if (prev.length >= MAX_SEATS) {
        setNotice(`You can select up to ${MAX_SEATS} seats. Remove a seat before adding another.`);
        return prev;
      }
      return [...prev, label];
    });
  }

  function onSeatKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, rowName: string, index: number) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const buttons = mapRef.current?.querySelectorAll<HTMLButtonElement>(`button[data-row="${rowName}"]`);
    if (!buttons) return;
    const next = event.key === "ArrowRight" ? index + 1 : index - 1;
    if (next >= 0 && next < buttons.length) buttons[next].focus();
  }

  async function holdSeats() {
    if (selected.length === 0) return;
    setHolding(true);
    setViolations([]);
    setTakenSeats([]);
    setNotice("");
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const data = await apiPost<{ bookingId: string; holdExpiresAt: string }>(
        "/api/holds",
        { eventId, seats: selected, ...(appliedCoupon ? { coupon: appliedCoupon } : {}) },
        { "Idempotency-Key": idempotencyKey },
      );
      try {
        localStorage.setItem(
          "activeHold",
          JSON.stringify({ bookingId: data.bookingId, eventId, holdExpiresAt: data.holdExpiresAt }),
        );
      } catch {
        // Storage is only a convenience; the booking page restores from the server.
      }
      router.push(`/bookings/${data.bookingId}`);
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { violations?: Violation[] } | null;
        if (err.status === 422 && body?.violations) {
          setViolations(body.violations);
        } else if (err.status === 409 && body?.violations) {
          const taken = body.violations.flatMap((v) => v.seats ?? []);
          setTakenSeats(taken);
          setSelected((prev) => prev.filter((label) => !taken.includes(label)));
          setNotice(
            taken.length > 0
              ? `Seat${taken.length > 1 ? "s" : ""} ${taken.join(", ")} ${taken.length > 1 ? "were" : "was"} already taken. ${taken.length > 1 ? "They have" : "It has"} been removed from your selection; your other seats are still selected.`
              : "Some of the seats were already taken.",
          );
          fetchSnapshot();
        } else {
          setNotice(err.message);
        }
      } else {
        setNotice("Could not hold the seats. Please try again.");
      }
    } finally {
      setHolding(false);
    }
  }

  if (loading) {
    return (
      <div>
        <div className="hero">
          <div className="skeleton h-8 w-2/3" />
          <div className="skeleton mt-3 h-4 w-1/2" />
        </div>
        <div className="mt-6 space-y-3">
          <div className="skeleton h-12 w-full" />
          <div className="skeleton h-12 w-full" />
          <div className="skeleton h-12 w-3/4" />
        </div>
        <p className="mt-4 text-slate-600">Loading the seat map…</p>
      </div>
    );
  }

  if (error || !snapshot) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Seat map</h1>
        <p role="alert" className="mt-4 alert alert-error">
          {error || "Could not load the seat map."}
        </p>
      </div>
    );
  }

  const sections = snapshot.sections;
  const visibleSections = sectionFilter === "ALL" ? sections : sections.filter((s) => s.name === sectionFilter);
  const rowNames = Array.from(
    new Set(visibleSections.flatMap((s) => s.rows.map((r) => r.name))),
  );
  const visibleRows = rowFilter === "ALL" ? rowNames : rowNames.filter((r) => r === rowFilter);
  const allSeats = sections.flatMap((s) => s.rows).flatMap((r) => r.seats);
  const totalFree = allSeats.filter((s) => s.status === "FREE").length;
  const totalSeats = allSeats.length;
  const prices = sections.map((s) => s.pricePoisha);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);

  return (
    <div className="pb-24 lg:pb-0">
      <div className="hero">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold sm:text-3xl">{snapshot.eventName}</h1>
            <p className="hero-sub mt-2">{formatEventDate(snapshot.startsAt)} (Dhaka time)</p>
          </div>
          {!reconnecting && connected && (
            <span className="live-pill">
              <span className="live-dot" aria-hidden="true" />
              Live
            </span>
          )}
        </div>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <span className="hero-sub">
            <strong className="text-white">{totalFree}</strong> of {totalSeats} seats still free
          </span>
          <span className="hero-sub">
            {minPrice === maxPrice ? formatBdt(minPrice) : `${formatBdt(minPrice)} – ${formatBdt(maxPrice)}`} per seat
          </span>
          <span className="hero-sub">Select up to {MAX_SEATS} seats</span>
        </div>
      </div>

      {reconnecting && (
        <p role="status" className="mt-4 alert alert-warn">
          Reconnecting… live seat updates are paused. The map will refresh when the connection comes back.
        </p>
      )}
      {!reconnecting && connected && (
        <p role="status" className="mt-4 text-sm text-slate-600">
          Live updates on — the map changes as other people book.
        </p>
      )}

      {notice && (
        <p role="alert" className="mt-4 alert alert-warn">
          {notice}
        </p>
      )}
      {violations.length > 0 && (
        <div role="alert" className="mt-4 alert alert-error">
          <p className="font-medium">These seats could not be held:</p>
          <ul className="mt-1 list-disc pl-5">
            {violations.map((v, i) => (
              <li key={i}>
                {v.ruleId}
                {v.seats && v.seats.length > 0 ? ` — seats ${v.seats.join(", ")}` : ""}: {v.message ?? ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      {takenSeats.length > 0 && (
        <p role="alert" className="mt-4 alert alert-error">
          Already taken: {takenSeats.join(", ")}.
        </p>
      )}

      <div className="card mt-6 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="section-filter" className="block text-sm font-medium">
            Section
          </label>
          <select
            id="section-filter"
            value={sectionFilter}
            onChange={(e) => {
              setSectionFilter(e.target.value);
              setRowFilter("ALL");
            }}
            className="field mt-1"
          >
            <option value="ALL">All sections</option>
            {sections.map((s) => (
              <option key={s.name} value={s.name}>
                {s.name} — {formatBdt(s.pricePoisha)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="row-filter" className="block text-sm font-medium">
            Row
          </label>
          <select
            id="row-filter"
            value={rowFilter}
            onChange={(e) => setRowFilter(e.target.value)}
            className="field mt-1"
          >
            <option value="ALL">All rows</option>
            {rowNames.map((r) => (
              <option key={r} value={r}>
                Row {r}
              </option>
            ))}
          </select>
        </div>
        <div className="ml-auto flex flex-wrap gap-x-4 gap-y-2 text-sm text-slate-700" aria-label="Seat legend">
          <span className="inline-flex items-center gap-1.5">
            <span className="seat seat-free min-h-[24px] min-w-[24px] p-0 text-xs shadow-none">1</span> Free
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="seat seat-held min-h-[24px] min-w-[24px] p-0 text-xs shadow-none">H</span> Held
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="seat seat-sold min-h-[24px] min-w-[24px] p-0 text-xs shadow-none">X</span> Sold
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="seat seat-selected min-h-[24px] min-w-[24px] p-0 text-xs shadow-none">✓</span> Selected
          </span>
        </div>
      </div>

      <div className="stage-bar" aria-hidden="true">
        STAGE
      </div>

      <div className="mt-6 lg:flex lg:gap-8">
        <div ref={mapRef} className="min-w-0 flex-1">
          {visibleSections.map((section) => {
            const sectionFree = section.rows.flatMap((r) => r.seats).filter((s) => s.status === "FREE").length;
            const sectionTotal = section.rows.flatMap((r) => r.seats).length;
            return (
              <section key={section.name} className="card mb-6" aria-label={`Section ${section.name}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-lg font-semibold">
                    {section.name} — {formatBdt(section.pricePoisha)} per seat
                  </h2>
                  <span className="text-sm text-slate-600">
                    {sectionFree} of {sectionTotal} free
                  </span>
                </div>
                {section.rows
                  .filter((row) => visibleRows.includes(row.name))
                  .map((row) => {
                    const aisleAfter = Math.floor(row.seats.length / 2);
                    return (
                      <div key={row.name} className="mt-4">
                        <p className="mb-2 text-sm font-medium text-slate-700">Row {row.name}</p>
                        <div className="flex flex-wrap gap-2" role="group" aria-label={`Row ${row.name}`}>
                          {row.seats.map((seat, index) => {
                            const isSelected = selected.includes(seat.label);
                            const unavailable = seat.status === "PAID" || (seat.status === "HELD" && !seat.heldByMe);
                            const label = isSelected
                              ? `${seat.label}, selected`
                              : seat.status === "PAID"
                                ? `${seat.label}, sold`
                                : seat.status === "HELD"
                                  ? seat.heldByMe
                                    ? `${seat.label}, held by you`
                                    : `${seat.label}, held`
                                  : `${seat.label}, free`;
                            return (
                              <span key={seat.label} className="contents">
                                {index === aisleAfter && <span className="seat-aisle" aria-hidden="true" />}
                                <button
                                  type="button"
                                  data-row={row.name}
                                  data-label={seat.label}
                                  disabled={unavailable}
                                  aria-label={label}
                                  aria-pressed={isSelected}
                                  onClick={() => toggleSeat(seat.label, seat.status, seat.heldByMe)}
                                  onKeyDown={(e) => onSeatKeyDown(e, row.name, index)}
                                  className={seatClass(seat.status, seat.heldByMe, isSelected)}
                                >
                                  {seatMark(seat.status, seat.heldByMe, isSelected) || seat.number}
                                  <span className="sr-only">{isSelected ? " Selected" : ""}</span>
                                </button>
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
              </section>
            );
          })}
          {visibleSections.length === 0 && <p className="text-slate-600">No seats match this filter.</p>}
        </div>

        <aside className="card mt-6 w-full shrink-0 self-start lg:sticky lg:top-6 lg:mt-0 lg:w-80" aria-label="Your selection">
          <h2 className="text-lg font-semibold">Your selection</h2>
          {selected.length === 0 ? (
            <p className="mt-2 text-slate-600">No seats selected yet. Tap a seat on the map to add it.</p>
          ) : (
            <>
              <ul className="mt-3 flex flex-wrap gap-2" aria-label="Selected seats">
                {[...selected].sort().map((label) => (
                  <li key={label} className="seat-chip">
                    {label}
                    {preview?.netPricesPoisha[label] !== undefined && (
                      <span className="font-normal">{formatBdt(preview.netPricesPoisha[label])}</span>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove seat ${label}`}
                      onClick={() => setSelected((prev) => prev.filter((s) => s !== label))}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-4">
                <label htmlFor="coupon" className="block text-sm font-medium">
                  Coupon code (optional)
                </label>
                <div className="mt-1 flex gap-2">
                  <input
                    id="coupon"
                    type="text"
                    value={coupon}
                    onChange={(e) => setCoupon(e.target.value.toUpperCase())}
                    placeholder="STAGE15"
                    className="field w-full"
                  />
                  <button
                    type="button"
                    onClick={() => setAppliedCoupon(coupon.trim())}
                    className="btn-secondary"
                  >
                    Apply
                  </button>
                </div>
                {appliedCoupon && <p className="mt-1 text-sm text-slate-600">Coupon applied: {appliedCoupon}</p>}
              </div>
              {previewLoading && <p className="mt-4 text-slate-600">Working out the price…</p>}
              {previewError && (
                <p role="alert" className="mt-4 alert alert-error text-sm">
                  {previewError}
                </p>
              )}
              {preview && (
                <dl className="mt-4 space-y-1 text-sm">
                  <div className="flex justify-between">
                    <dt>Seats (gross)</dt>
                    <dd>{formatBdt(preview.grossPoisha)}</dd>
                  </div>
                  {preview.earlyBirdPoisha > 0 && (
                    <div className="flex justify-between">
                      <dt>Early bird discount</dt>
                      <dd>−{formatBdt(preview.earlyBirdPoisha)}</dd>
                    </div>
                  )}
                  {preview.discountPoisha > 0 && (
                    <div className="flex justify-between">
                      <dt>Discount{preview.discountKey ? ` (${preview.discountKey})` : ""}</dt>
                      <dd>−{formatBdt(preview.discountPoisha)}</dd>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <dt>Service fee</dt>
                    <dd>{formatBdt(preview.serviceFeePoisha)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>VAT</dt>
                    <dd>{formatBdt(preview.vatPoisha)}</dd>
                  </div>
                  <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-bold">
                    <dt>Total to pay</dt>
                    <dd>{formatBdt(preview.payablePoisha)}</dd>
                  </div>
                </dl>
              )}
              <button
                type="button"
                onClick={holdSeats}
                disabled={holding || selected.length === 0}
                className="btn-primary mt-5 w-full"
              >
                {holding ? "Holding seats…" : `Hold ${selected.length} seat${selected.length > 1 ? "s" : ""}`}
              </button>
              <p className="mt-2 text-sm text-slate-600">Holding keeps the seats for 8 minutes while you pay.</p>
            </>
          )}
        </aside>
      </div>

      {selected.length > 0 && (
        <div className="sticky-summary lg:hidden">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm">
              <strong>
                {selected.length} seat{selected.length > 1 ? "s" : ""}
              </strong>
              {preview && <span className="text-slate-700"> — {formatBdt(preview.payablePoisha)}</span>}
              {previewLoading && <span className="text-slate-600"> — working out the price…</span>}
            </p>
            <button
              type="button"
              onClick={holdSeats}
              disabled={holding}
              className="btn-primary"
            >
              {holding ? "Holding…" : "Hold seats"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
