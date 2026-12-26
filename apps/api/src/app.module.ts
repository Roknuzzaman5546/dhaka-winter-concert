import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { BookingsModule } from "./bookings/bookings.module";
import { CommonModule } from "./common/common.module";
import { HealthController } from "./health/health.controller";
import { HoldsModule } from "./holds/holds.module";
import { PaymentsModule } from "./payments/payments.module";
import { PrismaModule } from "./prisma/prisma.module";
import { ReportsModule } from "./reports/reports.module";
import { SeatsModule } from "./seats/seats.module";
import { TicketsModule } from "./tickets/tickets.module";

@Module({
  imports: [PrismaModule, CommonModule, AuthModule, HoldsModule, PaymentsModule, BookingsModule, TicketsModule, SeatsModule, ReportsModule],
  controllers: [HealthController],
})
export class AppModule {}
