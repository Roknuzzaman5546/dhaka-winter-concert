import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";

export const TICKETS_QUEUE = "tickets";

// The BullMQ queue for ticket creation. The queue is only created when
// REDIS_URL is set; without Redis, enqueueing is a no-op that returns
// false and logs a warning, so the API still starts and payments still
// confirm — the tickets are then the worker's job once Redis is back.
// A job id of `ticket-<bookingId>` means the same booking is never
// queued twice.
@Injectable()
export class TicketQueueService implements OnModuleDestroy {
  private readonly logger = new Logger(TicketQueueService.name);
  private queue: Queue | null = null;

  private getQueue(): Queue | null {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) return null;
    if (!this.queue) {
      const url = new URL(redisUrl);
      this.queue = new Queue(TICKETS_QUEUE, {
        connection: {
          host: url.hostname,
          port: Number(url.port || 6379),
          password: url.password || undefined,
          maxRetriesPerRequest: null,
        },
      });
    }
    return this.queue;
  }

  async enqueue(bookingId: string): Promise<boolean> {
    const queue = this.getQueue();
    if (!queue) {
      this.logger.warn(`REDIS_URL is not set, ticket job for booking ${bookingId} was not queued`);
      return false;
    }
    try {
      await queue.add(
        "issue-tickets",
        { bookingId },
        { jobId: `ticket-${bookingId}`, removeOnComplete: true, removeOnFail: 100 },
      );
      return true;
    } catch (error) {
      this.logger.error(`Could not queue ticket job for booking ${bookingId}`, error as Error);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
  }
}
