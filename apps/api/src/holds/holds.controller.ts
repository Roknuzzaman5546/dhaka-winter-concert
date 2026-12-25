import { BadRequestException, Body, Controller, Headers, Post, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard, type RequestUser } from "../auth/jwt-auth.guard";
import { HoldsService, type CreateHoldDto } from "./holds.service";

@Controller("holds")
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  @Post()
  @UseGuards(JwtAuthGuard)
  create(
    @Req() req: { user: RequestUser },
    @Body() body: CreateHoldDto,
    @Headers("idempotency-key") idempotencyKey?: string,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException("Idempotency-Key header is required");
    }
    if (!body || !body.eventId || !Array.isArray(body.seats)) {
      throw new BadRequestException("eventId and seats are required");
    }
    return this.holds.createHold(req.user.id, body, idempotencyKey);
  }
}
