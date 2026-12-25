import { Module } from "@nestjs/common";
import { AuthModule } from "./auth/auth.module";
import { CommonModule } from "./common/common.module";
import { HealthController } from "./health/health.controller";
import { HoldsModule } from "./holds/holds.module";
import { PrismaModule } from "./prisma/prisma.module";

@Module({
  imports: [PrismaModule, CommonModule, AuthModule, HoldsModule],
  controllers: [HealthController],
})
export class AppModule {}
