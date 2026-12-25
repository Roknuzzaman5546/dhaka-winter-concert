import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Worker } from "bullmq";
import { TicketService } from "./tickets.service";
import { TICKETS_QUEUE } from "./ticket-queue.service";

// Runs the ticket jobs. This starts in the API process as well as in
// the separate worker process, so tickets are issued even with only
// the API running. Issuing is idempotent (TicketService skips seats
// that already have a ticket), so two workers can never double-issue.
@Injectable()
export class TicketWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TicketWorkerService.name);
  private worker: Worker | null = null;

  constructor(private readonly tickets: TicketService) {}

  onModuleInit(): void {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      this.logger.warn("REDIS_URL is not set, ticket worker is not running");
      return;
    }
    const url = new URL(redisUrl);
    this.worker = new Worker(
      TICKETS_QUEUE,
      async (job) => {
        await this.tickets.issueTicketsForBooking(job.data.bookingId as string);
      },
      {
        connection: {
          host: url.hostname,
          port: Number(url.port || 6379),
          password: url.password || undefined,
          maxRetriesPerRequest: null,
        },
        concurrency: 5,
      },
    );
    this.worker.on("error", (error) => {
      this.logger.error("Ticket worker error", error);
    });
    this.worker.on("failed", (job, error) => {
      this.logger.error(`Ticket job ${job?.id} failed`, error);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
