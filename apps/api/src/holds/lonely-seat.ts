// The lonely-seat rule, as a pure function.
//
// A free seat is lonely when both neighbours are taken or a wall
// (the end of the row). Sold seats, active holds and the current
// selection all count as taken. Only seats that become lonely because
// of this selection are violations: a seat that was already lonely
// before the selection is not a violation, and it can be booked.
//
// D2: if a row had exactly two free seats before the selection, side
// by side, taking one of them is allowed even though it leaves the
// other alone. Blocking it would leave a seat that can never be sold,
// so the sale is worth more than the rule in that one case.

export const MAX_SEATS_PER_BOOKING = 6;

export function exceedsMaxSeats(count: number): boolean {
  return count > MAX_SEATS_PER_BOOKING;
}

export function findLonelySeats(
  rowSize: number,
  taken: ReadonlySet<number>,
): number[] {
  const lonely: number[] = [];
  for (let n = 1; n <= rowSize; n++) {
    if (taken.has(n)) continue;
    const leftTaken = n === 1 || taken.has(n - 1);
    const rightTaken = n === rowSize || taken.has(n + 1);
    if (leftTaken && rightTaken) lonely.push(n);
  }
  return lonely;
}

export function findNewlyLonelySeats(
  rowSize: number,
  takenBefore: ReadonlySet<number>,
  selection: ReadonlySet<number>,
): number[] {
  const freeBefore: number[] = [];
  for (let n = 1; n <= rowSize; n++) {
    if (!takenBefore.has(n)) freeBefore.push(n);
  }
  // D2: two free seats left, side by side — taking one is allowed.
  if (
    freeBefore.length === 2 &&
    freeBefore[1] === freeBefore[0] + 1 &&
    selection.size > 0
  ) {
    return [];
  }
  const takenAfter = new Set<number>(takenBefore);
  for (const n of selection) takenAfter.add(n);
  const lonelyBefore = new Set(findLonelySeats(rowSize, takenBefore));
  return findLonelySeats(rowSize, takenAfter).filter((n) => !lonelyBefore.has(n));
}
