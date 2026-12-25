import { BadRequestException, Body, Controller, Post, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard, type RequestUser } from "../auth/jwt-auth.guard";
import { PaymentsService } from "./payments.service";

@Controller("payments")
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post()
  @UseGuards(JwtAuthGuard)
  create(@Req() req: { user: RequestUser }, @Body() body: { bookingId?: string }) {
    if (!body?.bookingId) {
      throw new BadRequestException("bookingId is required");
    }
    return this.payments.createPayment(req.user.id, body.bookingId);
  }
}
