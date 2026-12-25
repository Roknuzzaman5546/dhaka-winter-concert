import { Body, Controller, Get, Param, Post, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard, type RequestUser } from "../auth/jwt-auth.guard";
import { BookingsService } from "./bookings.service";

@Controller("bookings")
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  listMine(@Req() req: { user: RequestUser }) {
    return this.bookings.listMyBookings(req.user.id);
  }

  @Get(":id")
  @UseGuards(JwtAuthGuard)
  get(@Req() req: { user: RequestUser }, @Param("id") id: string) {
    return this.bookings.getBooking(req.user.id, req.user.role, id);
  }

  @Post(":id/cancel")
  @UseGuards(JwtAuthGuard)
  cancel(
    @Req() req: { user: RequestUser },
    @Param("id") id: string,
    @Body() body: { seats?: string[] },
  ) {
    return this.bookings.cancelBooking(req.user.id, id, body?.seats);
  }
}
