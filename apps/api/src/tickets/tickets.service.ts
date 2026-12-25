import * as crypto from "node:crypto";
import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";

// Issues tickets for a booking. Safe to run twice: a ticket exists at
// most once per booking seat (booking_seat_id is UNIQUE), and seats
// that already have a ticket are skipped before anything is written.
@Injectable()
export class TicketService {
  constructor(private readonly prisma: PrismaService) {}

  async issueTicketsForBooking(bookingId: string): Promise<number> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { seats: { where: { status: "PAID" }, include: { tickets: true } } },
    });
    if (!booking) return 0;
    const missing = booking.seats.filter((seat) => seat.tickets.length === 0);
    if (missing.length === 0) return 0;
    await this.prisma.ticket.createMany({
      data: missing.map((seat) => ({ bookingSeatId: seat.id, code: makeTicketCode() })),
      skipDuplicates: true,
    });
    return missing.length;
  }

  async ticketsForBooking(bookingId: string) {
    return this.prisma.ticket.findMany({
      where: { bookingSeat: { bookingId } },
      orderBy: { issuedAt: "asc" },
    });
  }
}

function makeTicketCode(): string {
  return `TKT-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
}
