// Live seat updates (D6): every message about an event carries a
// sequence number that only goes up. A client that sees a gap knows
// it missed a message and re-fetches the full snapshot instead of
// trusting a half-updated map.

export type SeatStatus = "FREE" | "HELD" | "PAID";

export interface SeatChange {
  label: string;
  status: SeatStatus;
}

export interface SeatEventMessage {
  type: "seats-changed";
  eventId: string;
  sequence: number;
  changes: SeatChange[];
  serverTime: string;
}

export function nextSequence(current: number): number {
  return current + 1;
}

// The client has seen up to `lastSeen` (null before the first
// message). The next message is expected to be lastSeen + 1.
export function hasSequenceGap(lastSeen: number | null, next: number): boolean {
  if (lastSeen === null) return false;
  return next !== lastSeen + 1;
}
