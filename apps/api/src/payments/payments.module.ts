import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { CommonModule } from "../common/common.module";
import { PrismaModule } from "../prisma/prisma.module";
import { SeatsModule } from "../seats/seats.module";
import { TicketsModule } from "../tickets/tickets.module";
import { GatewayController } from "./gateway.controller";
import { PaymentsController } from "./payments.controller";
import { PaymentsService } from "./payments.service";
import { WebhookController } from "./webhook.controller";
import { WebhookService } from "./webhook.service";

@Module({
  imports: [PrismaModule, CommonModule, AuthModule, TicketsModule, SeatsModule],
  controllers: [PaymentsController, WebhookController, GatewayController],
  providers: [PaymentsService, WebhookService],
  exports: [PaymentsService, WebhookService],
})
export class PaymentsModule {}
