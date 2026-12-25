import * as crypto from "node:crypto";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { ClockService } from "../common/clock.service";
import { PrismaService } from "../prisma/prisma.service";

export interface PaymentResponse {
  paymentRef: string;
  bookingId: string;
  amountPoisha: number;
  status: string;
  gatewayUrl: string;
}

// Creates the fake-gateway payment for a hold. The customer pays at
// the gateway URL; nothing here talks to a real payment provider.
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  async createPayment(userId: string, bookingId: string): Promise<PaymentResponse> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { payments: true },
    });
    if (!booking || booking.userId !== userId) {
      throw new NotFoundException("Booking not found");
    }
    if (booking.status === "PAID") {
      throw new ConflictException("This booking is already paid");
    }
    if (booking.status !== "HELD") {
      throw new ConflictException(`Cannot pay for a booking that is ${booking.status}`);
    }
    const now = this.clock.now();
    if (booking.holdExpiresAt && booking.holdExpiresAt.getTime() <= now.getTime()) {
      throw new ConflictException("The hold has expired");
    }
    const pending = booking.payments.find((payment) => payment.status === "PENDING");
    if (pending) return this.formatPayment(pending);
    const payment = await this.prisma.payment.create({
      data: {
        bookingId: booking.id,
        paymentRef: `PAY-${crypto.randomBytes(8).toString("hex").toUpperCase()}`,
        amountPoisha: booking.payablePoisha,
        status: "PENDING",
      },
    });
    return this.formatPayment(payment);
  }

  private formatPayment(payment: { paymentRef: string; bookingId: string; amountPoisha: number; status: string }): PaymentResponse {
    return {
      paymentRef: payment.paymentRef,
      bookingId: payment.bookingId,
      amountPoisha: payment.amountPoisha,
      status: payment.status,
      gatewayUrl: `/gateway/${payment.paymentRef}`,
    };
  }
}
