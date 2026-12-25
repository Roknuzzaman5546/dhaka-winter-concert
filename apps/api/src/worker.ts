import { NestFactory } from "@nestjs/core";
import { TicketsModule } from "./tickets/tickets.module";

// Separate worker process: `npm run start:worker` (or the `worker`
// service in docker-compose.yml). It only runs the ticket queue —
// the API process also runs a worker, so this is for scaling the
// ticket work away from request handling, not for correctness.
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(TicketsModule);
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

bootstrap();
