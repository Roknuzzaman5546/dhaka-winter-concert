import { NestFactory } from "@nestjs/core";
import { json, urlencoded } from "express";
import { AppModule } from "./app.module";

async function bootstrap() {
  // bodyParser is off here so the webhook can read the raw body: the
  // HMAC signature is computed over the exact bytes the gateway sent,
  // and a parsed-then-reserialised body would not match it.
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.use(
    json({
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true }));
  app.enableCors({ origin: "http://localhost:3000", credentials: true });
  const port = Number(process.env.PORT || 3001);
  await app.listen(port);
}

bootstrap();
