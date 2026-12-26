import { BadRequestException, Body, Controller, Headers, Post, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard, type RequestUser } from "../auth/jwt-auth.guard";
import { HoldRateLimitGuard } from "./hold-rate-limit.guard";
import { HoldsService, type CreateHoldDto } from "./holds.service";

@Controller("holds")
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  @Post()
  // JwtAuthGuard runs first and puts the user on the request; the
  // rate limit counts that user's attempts (30 a minute).
  @UseGuards(JwtAuthGuard, HoldRateLimitGuard)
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
