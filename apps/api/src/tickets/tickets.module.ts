import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module";
import { TicketQueueService } from "./ticket-queue.service";
import { TicketService } from "./tickets.service";
import { TicketWorkerService } from "./ticket-worker.service";

@Module({
  imports: [PrismaModule],
  providers: [TicketService, TicketQueueService, TicketWorkerService],
  exports: [TicketService, TicketQueueService],
})
export class TicketsModule {}
