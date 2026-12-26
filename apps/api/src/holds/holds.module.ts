import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CommonModule } from "../common/common.module";
import { SeatsModule } from "../seats/seats.module";
import { HoldRateLimitGuard } from "./hold-rate-limit.guard";
import { HoldsController } from "./holds.controller";
import { HoldsService } from "./holds.service";

@Module({
  // HoldsService needs ClockService. CommonModule is global in the
  // app, but this module must still declare it: a test module that
  // imports only HoldsModule would otherwise fail to resolve it.
  imports: [AuthModule, CommonModule, SeatsModule],
  controllers: [HoldsController],
  providers: [HoldsService, HoldRateLimitGuard],
  exports: [HoldsService],
})
export class HoldsModule {}
