import { Controller, Get, Param, Query, Req, UseGuards } from "@nestjs/common";
import { JwtAuthGuard, type RequestUser } from "../auth/jwt-auth.guard";
import { ReportsService } from "./reports.service";

@Controller("events")
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get(":eventId/reports")
  @UseGuards(JwtAuthGuard)
  report(
    @Req() req: { user: RequestUser },
    @Param("eventId") eventId: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("q") q?: string,
    @Query("status") status?: string,
    @Query("cursor") cursor?: string,
  ) {
    return this.reports.getReport(eventId, req.user.id, { from, to, q, status, cursor });
  }
}
