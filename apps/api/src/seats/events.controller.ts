import { BadRequestException, Body, Controller, Get, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard, type RequestUser } from "../auth/jwt-auth.guard";
import { EventsService } from "./events.service";

@Controller("events")
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  list() {
    return this.events.listEvents();
  }

  @Get(":eventId/seats")
  @UseGuards(JwtAuthGuard)
  seats(@Req() req: { user: RequestUser }, @Param("eventId") eventId: string) {
    return this.events.seatSnapshot(eventId, req.user.id);
  }

  @Post(":eventId/price-preview")
  @UseGuards(JwtAuthGuard)
  preview(
    @Param("eventId") eventId: string,
    @Body() body: { seats?: string[]; coupon?: string },
  ) {
    if (!Array.isArray(body?.seats) || body.seats.length === 0) {
      throw new BadRequestException("seats are required");
    }
    return this.events.pricePreview(eventId, body.seats, body.coupon);
  }

  @Get(":eventId/dashboard")
  @UseGuards(JwtAuthGuard)
  dashboard(
    @Req() req: { user: RequestUser },
    @Param("eventId") eventId: string,
    @Query("q") query?: string,
    @Query("cursor") cursor?: string,
  ) {
    return this.events.dashboard(eventId, req.user.id, query, cursor);
  }
}
