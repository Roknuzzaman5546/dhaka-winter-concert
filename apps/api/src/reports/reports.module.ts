import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CommonModule } from "../common/common.module";
import { PrismaModule } from "../prisma/prisma.module";
import { ReportsController } from "./reports.controller";
import { ReportsService } from "./reports.service";

@Module({
  // CommonModule is imported explicitly even though it is global:
  // a test module that imports only ReportsModule must still be
  // able to resolve ClockService. AuthModule is imported for the
  // same reason: the controller uses JwtAuthGuard, which needs the
  // JwtService that AuthModule provides.
  imports: [PrismaModule, CommonModule, AuthModule],
  controllers: [ReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
