import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CommonModule } from "../common/common.module";
import { PrismaModule } from "../prisma/prisma.module";
import { EventsController } from "./events.controller";
import { EventsService } from "./events.service";
import { SeatEventsService } from "./seat-events.service";
import { SeatsGateway } from "./seats.gateway";

@Module({
  imports: [PrismaModule, CommonModule, AuthModule],
  controllers: [EventsController],
  providers: [EventsService, SeatEventsService, SeatsGateway],
  exports: [SeatEventsService, EventsService],
})
export class SeatsModule {}
