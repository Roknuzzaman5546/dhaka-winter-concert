import { Controller, Headers, Post, Req } from "@nestjs/common";
import { WebhookService } from "./webhook.service";

interface RawBodyRequest {
  rawBody?: Buffer;
}

// POST /webhooks/payment. No JWT: the gateway proves itself with the
// HMAC signature over the raw body, which is why main.ts keeps the
// raw body on the request. A verified duplicate event_id returns 200
// without re-processing anything.
@Controller("webhooks")
export class WebhookController {
  constructor(private readonly webhooks: WebhookService) {}

  @Post("payment")
  async payment(
    @Req() req: RawBodyRequest,
    @Headers("x-timestamp") timestamp?: string,
    @Headers("x-signature") signature?: string,
  ) {
    const rawBody = req.rawBody?.toString("utf8") ?? "";
    return this.webhooks.handleWebhook(rawBody, timestamp ?? "", signature ?? "");
  }
}
