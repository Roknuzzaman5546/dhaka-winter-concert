import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ClockService } from "../common/clock.service";
import { priceBooking, type PriceResult } from "../pricing/pricing";
import { PrismaService } from "../prisma/prisma.service";
import { SeatEventsService } from "../seats/seat-events.service";
import { exceedsMaxSeats, findNewlyLonelySeats, MAX_SEATS_PER_BOOKING } from "./lonely-seat";

export interface HoldViolation {
  ruleId: string;
  seats: string[];
  message: string;
}

export interface CreateHoldDto {
  eventId: string;
  seats: string[];
  coupon?: string;
}

export interface HoldResponse {
  bookingId: string;
  eventId: string;
  status: string;
  seats: string[];
  price: PriceResult;
  holdExpiresAt: Date;
}

export class HoldValidationException extends HttpException {
  constructor(violations: HoldViolation[]) {
    super({ message: "Hold validation failed", violations }, HttpStatus.UNPROCESSABLE_ENTITY);
  }
}

export class HoldConflictException extends HttpException {
  constructor(violations: HoldViolation[]) {
    super({ message: "Some seats are already taken", violations }, HttpStatus.CONFLICT);
  }
}

interface ParsedLabel {
  label: string;
  row: string;
  number: number;
}

function parseLabel(label: string): ParsedLabel | null {
  const match = /^([A-Z]+)-(\d+)$/.exec(label.trim().toUpperCase());
  if (!match) return null;
  return { label: label.trim().toUpperCase(), row: match[1], number: Number(match[2]) };
}

function labelOf(row: string, number: number): string {
  return `${row}-${number}`;
}

@Injectable()
export class HoldsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
    private readonly seatEvents: SeatEventsService,
  ) {}

  async createHold(userId: string, dto: CreateHoldDto, idempotencyKey: string): Promise<HoldResponse> {
    // A retry with the same key returns the same hold, not a second one.
    const existing = await this.prisma.booking.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      include: { seats: { include: { seat: { include: { row: true, section: true } } } } },
    });
    if (existing) return this.formatHold(existing);

    const now = this.clock.now();
    const labels = [...new Set((dto.seats ?? []).map((s) => s.trim().toUpperCase()))];
    const duplicates = (dto.seats ?? []).length - labels.length;
    // Seats whose expired hold is freed by this request, so the live
    // map can be told they are free again.
    let freedLabels: string[] = [];

    try {
      const hold = await this.prisma.$transaction(
        async (tx) => {
          const violations: HoldViolation[] = [];
          if (exceedsMaxSeats(labels.length)) {
            violations.push({
              ruleId: "MAX_SEATS",
              seats: labels,
              message: `A booking has at most ${MAX_SEATS_PER_BOOKING} seats, got ${labels.length}`,
            });
          }
          if (duplicates > 0) {
            violations.push({
              ruleId: "DUPLICATE_SEAT",
              seats: labels,
              message: "The same seat was selected more than once",
            });
          }
          if (labels.length === 0) {
            violations.push({ ruleId: "EMPTY_SELECTION", seats: [], message: "Select at least one seat" });
          }

          const parsed = labels.map(parseLabel);
          const malformed = parsed
            .map((p, i) => (p === null ? labels[i] : null))
            .filter((l): l is string => l !== null);
          if (malformed.length > 0) {
            violations.push({
              ruleId: "SEAT_NOT_FOUND",
              seats: malformed,
              message: `These seats do not exist: ${malformed.join(", ")}`,
            });
          }
          const good = parsed.filter((p): p is ParsedLabel => p !== null);

          const event = await tx.event.findUnique({ where: { id: dto.eventId } });
          if (!event) {
            violations.push({
              ruleId: "EVENT_NOT_FOUND",
              seats: [],
              message: `Event ${dto.eventId} does not exist`,
            });
            throw new HoldValidationException(violations);
          }

          const seats = await tx.seat.findMany({
            where: {
              OR: good.map((p) => ({ row: { name: p.row }, number: p.number })),
            },
            include: { row: true, section: true },
          });
          const byLabel = new Map(seats.map((s) => [labelOf(s.row.name, s.number), s]));
          const missing = good.filter((p) => !byLabel.has(p.label)).map((p) => p.label);
          if (missing.length > 0) {
            violations.push({
              ruleId: "SEAT_NOT_FOUND",
              seats: missing,
              message: `These seats do not exist: ${missing.join(", ")}`,
            });
          }
          const found = good
            .map((p) => byLabel.get(p.label))
            .filter((s): s is NonNullable<typeof s> => s !== undefined);
          const mixed = found.filter((s) => s.section.eventId !== dto.eventId);
          if (mixed.length > 0) {
            violations.push({
              ruleId: "MIXED_EVENT",
              seats: mixed.map((s) => labelOf(s.row.name, s.number)),
              message: "All seats in a booking must be from the same event",
            });
          }
          if (violations.length > 0) throw new HoldValidationException(violations);

          // C1: lock the whole row, not just the requested seats. Two
          // customers holding E-1,E-2 and E-4,E-5 at the same time
          // would each pass a check on their own seats and leave E-3
          // alone; locking the full row makes the second one wait and
          // see the first one's seats. Rows are locked in a fixed
          // order (row id, then seat number) so opposite orders in
          // two requests cannot deadlock.
          const rowIds = [...new Set(found.map((s) => s.rowId))].sort();
          const locked = await tx.$queryRaw<{ id: string; row_id: string; number: number }[]>(
            Prisma.sql`SELECT "id", "row_id", "number" FROM "seats" WHERE "row_id" IN (${Prisma.join(rowIds)}) ORDER BY "row_id", "number" FOR UPDATE`,
          );
          const lockedSeatIds = locked.map((s) => s.id);
          const rowSize = new Map<string, number>();
          for (const s of locked) {
            rowSize.set(s.row_id, Math.max(rowSize.get(s.row_id) ?? 0, s.number));
          }

          // Expired holds are free at once, even with the worker
          // stopped: inside this locked transaction, flip expired
          // holds in these rows to EXPIRED so the partial unique
          // index no longer blocks the seats.
          const expiredHeld = await tx.bookingSeat.findMany({
            where: {
              seatId: { in: lockedSeatIds },
              status: "HELD",
              booking: { status: "HELD", holdExpiresAt: { lte: now } },
            },
            include: { seat: { include: { row: true } } },
          });
          freedLabels = expiredHeld.map((bs) => labelOf(bs.seat.row.name, bs.seat.number));
          await tx.bookingSeat.updateMany({
            where: {
              seatId: { in: lockedSeatIds },
              status: "HELD",
              booking: { status: "HELD", holdExpiresAt: { lte: now } },
            },
            data: { status: "CANCELLED" },
          });
          await tx.booking.updateMany({
            where: {
              status: "HELD",
              holdExpiresAt: { lte: now },
              seats: { some: { seatId: { in: lockedSeatIds } } },
            },
            data: { status: "EXPIRED" },
          });

          // Re-check taken seats inside the transaction, after the
          // lock: a plain check before the insert would race.
          const active = await tx.bookingSeat.findMany({
            where: {
              seatId: { in: lockedSeatIds },
              status: { in: ["HELD", "PAID"] },
              booking: {
                OR: [
                  { status: "PAID" },
                  { status: "HELD", holdExpiresAt: { gt: now } },
                ],
              },
            },
            include: { seat: { include: { row: true } } },
          });
          const takenByRow = new Map<string, Set<number>>();
          const takenLabels = new Set<string>();
          for (const bs of active) {
            const rowId = bs.seat.rowId;
            if (!takenByRow.has(rowId)) takenByRow.set(rowId, new Set());
            takenByRow.get(rowId)!.add(bs.seat.number);
            takenLabels.add(labelOf(bs.seat.row.name, bs.seat.number));
          }
          const requestedTaken = found
            .map((s) => labelOf(s.row.name, s.number))
            .filter((label) => takenLabels.has(label));
          if (requestedTaken.length > 0) {
            throw new HoldConflictException([
              {
                ruleId: "SEAT_TAKEN",
                seats: requestedTaken,
                message: `These seats are already taken: ${requestedTaken.join(", ")}`,
              },
            ]);
          }

          // Lonely-seat rule, per row, on the state after this
          // selection. Seats already lonely before are not violations.
          const byRow = new Map<string, { size: number; selection: Set<number> }>();
          for (const s of found) {
            if (!byRow.has(s.rowId)) {
              byRow.set(s.rowId, { size: rowSize.get(s.rowId) ?? 0, selection: new Set() });
            }
            byRow.get(s.rowId)!.selection.add(s.number);
          }
          for (const [rowId, info] of byRow) {
            const newly = findNewlyLonelySeats(
              info.size,
              takenByRow.get(rowId) ?? new Set(),
              info.selection,
            );
            if (newly.length > 0) {
              const rowName = found.find((s) => s.rowId === rowId)!.row.name;
              violations.push({
                ruleId: "LONELY_SEAT",
                seats: newly.map((n) => labelOf(rowName, n)),
                message: `This selection leaves ${newly.map((n) => labelOf(rowName, n)).join(", ")} alone`,
              });
            }
          }
          if (violations.length > 0) throw new HoldValidationException(violations);

          // Price is fixed at the hold time, from the promotions
          // stored in the database — never hardcoded here.
          const promotions = await tx.promotion.findMany({ where: { eventId: dto.eventId } });
          const sorted = [...found].sort((a, b) =>
            a.row.name === b.row.name ? a.number - b.number : a.row.name < b.row.name ? -1 : 1,
          );
          const price = priceBooking(
            sorted.map((s) => ({
              row: s.row.name,
              number: s.number,
              section: s.section.name,
              pricePoisha: s.section.pricePoisha,
            })),
            promotions.map((p) => ({
              key: p.key,
              code: p.code,
              type: p.type,
              percent: p.percent,
              capPoisha: p.capPoisha,
              minSubtotalPoisha: p.minSubtotalPoisha,
              minSeats: p.minSeats,
              validTo: p.validTo,
              appliesToSections: p.appliesToSections,
            })),
            dto.coupon ?? null,
            now,
          );

          const holdExpiresAt = new Date(now.getTime() + 8 * 60 * 1000);
          const booking = await tx.booking.create({
            data: {
              eventId: dto.eventId,
              userId,
              status: "HELD",
              payablePoisha: price.payablePoisha,
              holdExpiresAt,
              idempotencyKey,
              couponCode: dto.coupon ?? null,
              priceBreakdown: price as unknown as Prisma.InputJsonValue,
              seats: {
                create: sorted.map((s, i) => ({
                  seatId: s.id,
                  netPricePoisha: price.netPricesPoisha[i],
                  status: "HELD",
                })),
              },
            },
            include: { seats: { include: { seat: { include: { row: true, section: true } } } } },
          });
          return this.formatHold(booking);
        },
        { isolationLevel: "ReadCommitted" },
      );
      // Only now, after the commit, tell the live maps: the new
      // hold's seats are HELD, and any expired hold freed above is
      // FREE again (a seat that was freed and re-held here ends HELD).
      const held = new Set(hold.seats);
      const changes = [
        ...freedLabels
          .filter((label) => !held.has(label))
          .map((label) => ({ label, status: "FREE" as const })),
        ...hold.seats.map((label) => ({ label, status: "HELD" as const })),
      ];
      this.seatEvents.publish(dto.eventId, changes, this.clock.now());
      return hold;
    } catch (error) {
      if (error instanceof HoldValidationException || error instanceof HoldConflictException) {
        throw error;
      }
      // Last defence: the partial unique index rejected a double
      // sale, or a parallel request with the same key won the race.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const target = String((error.meta as { target?: unknown } | undefined)?.target ?? "");
        if (target.includes("idempotency")) {
          const existing = await this.prisma.booking.findUnique({
            where: { userId_idempotencyKey: { userId, idempotencyKey } },
            include: { seats: { include: { seat: { include: { row: true, section: true } } } } },
          });
          if (existing) return this.formatHold(existing);
        }
        const taken = await this.findTakenSeats(userId, dto);
        throw new HoldConflictException([
          { ruleId: "SEAT_TAKEN", seats: taken, message: `These seats are already taken: ${taken.join(", ")}` },
        ]);
      }
      throw error;
    }
  }

  private async findTakenSeats(_userId: string, dto: CreateHoldDto): Promise<string[]> {
    const now = this.clock.now();
    const parsed = (dto.seats ?? []).map(parseLabel).filter((p): p is ParsedLabel => p !== null);
    const seats = await this.prisma.seat.findMany({
      where: { OR: parsed.map((p) => ({ row: { name: p.row }, number: p.number })) },
      include: { row: true, bookingSeats: { include: { booking: true } } },
    });
    return seats
      .filter((s) =>
        s.bookingSeats.some(
          (bs) =>
            (bs.status === "HELD" || bs.status === "PAID") &&
            (bs.booking.status === "PAID" ||
              (bs.booking.status === "HELD" && bs.booking.holdExpiresAt && bs.booking.holdExpiresAt > now)),
        ),
      )
      .map((s) => labelOf(s.row.name, s.number));
  }

  private formatHold(
    booking: {
      id: string;
      eventId: string;
      status: string;
      holdExpiresAt: Date | null;
      priceBreakdown: unknown;
      payablePoisha: number;
      seats: { seat: { row: { name: string }; section: { name: string }; number: number } }[];
    },
  ): HoldResponse {
    const seats = booking.seats
      .map((bs) => ({ row: bs.seat.row.name, number: bs.seat.number }))
      .sort((a, b) => (a.row === b.row ? a.number - b.number : a.row < b.row ? -1 : 1))
      .map((s) => labelOf(s.row, s.number));
    const price = booking.priceBreakdown as PriceResult | null;
    return {
      bookingId: booking.id,
      eventId: booking.eventId,
      status: booking.status,
      seats,
      price:
        price ??
        ({
          grossPoisha: 0,
          earlyBirdPoisha: 0,
          subtotalPoisha: 0,
          discountPoisha: 0,
          discountKey: null,
          serviceFeePoisha: 0,
          vatPoisha: 0,
          payablePoisha: booking.payablePoisha,
          payableBdt: booking.payablePoisha / 100,
          netPricesPoisha: [],
        } satisfies PriceResult),
      holdExpiresAt: booking.holdExpiresAt ?? new Date(0),
    };
  }
}
