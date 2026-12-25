import * as http from "node:http";
import { Controller, Get, NotFoundException, Param, Post, Query } from "@nestjs/common";
import { ClockService } from "../common/clock.service";
import { PrismaService } from "../prisma/prisma.service";
import { signWebhook } from "./webhook-signature";

type GatewayMode = "succeed" | "fail" | "twice" | "late";

const MODES: Record<GatewayMode, { label: string; description: string }> = {
  succeed: { label: "Succeed", description: "Pay now, webhook once" },
  fail: { label: "Fail", description: "Card declined, webhook once" },
  twice: { label: "Succeed + webhook twice", description: "Same webhook event sent twice" },
  late: { label: "Succeed + webhook after 9 minutes", description: "Simulates a gateway retry after the hold expired" },
};

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// The fake payment gateway: a plain page with four buttons. Each
// button makes this server send the matching signed webhook to
// itself, exactly as a real gateway would POST it. Nothing here is a
// real payment provider.
//
// The "after 9 minutes" button does not really wait: it moves the
// server clock forward 9 minutes for the one webhook call and moves
// it back afterwards. That is the demo's test hook — in production
// the gateway would simply retry late on its own.
@Controller("gateway")
export class GatewayController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: ClockService,
  ) {}

  @Get(":paymentRef")
  async page(@Param("paymentRef") paymentRef: string): Promise<string> {
    const payment = await this.prisma.payment.findUnique({
      where: { paymentRef },
      include: { booking: { include: { seats: { include: { seat: { include: { row: true } } } } } } },
    });
    if (!payment) throw new NotFoundException("Payment not found");
    const seats = payment.booking.seats
      .map((bs) => `${bs.seat.row.name}-${bs.seat.number}`)
      .sort()
      .join(", ");
    const buttons = (Object.keys(MODES) as GatewayMode[])
      .map(
        (mode) =>
          `<form method="post" action="/gateway/${escapeHtml(paymentRef)}/complete?mode=${mode}" style="margin: 8px 0">
            <button type="submit">${MODES[mode].label}</button> ${MODES[mode].description}
          </form>`,
      )
      .join("\n");
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Fake gateway — ${escapeHtml(paymentRef)}</title></head>
<body>
<h1>Fake payment gateway</h1>
<p>Payment: ${escapeHtml(paymentRef)}</p>
<p>Booking: ${escapeHtml(payment.bookingId)} (${escapeHtml(payment.booking.status)})</p>
<p>Seats: ${escapeHtml(seats)}</p>
<p>Amount: ${(payment.amountPoisha / 100).toFixed(2)} BDT</p>
<p>Status: ${escapeHtml(payment.status)}</p>
${buttons}
</body>
</html>`;
  }

  @Post(":paymentRef/complete")
  async complete(
    @Param("paymentRef") paymentRef: string,
    @Query("mode") mode: string,
  ): Promise<string> {
    if (mode !== "succeed" && mode !== "fail" && mode !== "twice" && mode !== "late") {
      throw new NotFoundException("Unknown gateway mode");
    }
    const payment = await this.prisma.payment.findUnique({ where: { paymentRef } });
    if (!payment) throw new NotFoundException("Payment not found");
    const gatewayMode = mode as GatewayMode;

    const sendWebhook = async () => {
      const now = this.clock.now();
      const timestamp = String(Math.floor(now.getTime() / 1000));
      const eventId = `evt-${paymentRef}-${gatewayMode}`;
      const body = JSON.stringify({
        eventId,
        paymentRef,
        status: gatewayMode === "fail" ? "FAILED" : "SUCCEEDED",
        amountPoisha: payment.amountPoisha,
      });
      const signature = signWebhook(process.env.WEBHOOK_SECRET || "dev-webhook-secret", timestamp, body);
      const port = Number(process.env.PORT || 3001);
      const result = await postJson(`http://localhost:${port}/webhooks/payment`, body, {
        "X-Timestamp": timestamp,
        "X-Signature": signature,
      });
      return result;
    };

    let first: { status: number; text: string };
    if (gatewayMode === "late") {
      const now = this.clock.now();
      this.clock.setNow(new Date(now.getTime() + 9 * 60 * 1000));
      try {
        first = await sendWebhook();
      } finally {
        this.clock.reset();
      }
    } else {
      first = await sendWebhook();
    }
    let second: { status: number; text: string } | null = null;
    if (gatewayMode === "twice") {
      second = await sendWebhook();
    }
    const updated = await this.prisma.payment.findUnique({ where: { paymentRef } });
    return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Fake gateway — done</title></head>
<body>
<h1>Gateway result</h1>
<p>Payment: ${escapeHtml(paymentRef)}</p>
<p>Payment status now: ${escapeHtml(updated?.status ?? "unknown")}</p>
<p>First webhook: HTTP ${first.status} — ${escapeHtml(first.text)}</p>
${second ? `<p>Second webhook: HTTP ${second.status} — ${escapeHtml(second.text)}</p>` : ""}
<p><a href="/gateway/${escapeHtml(paymentRef)}">Back to the gateway page</a></p>
</body>
</html>`;
  }
}

function postJson(url: string, body: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const request = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), ...headers },
      },
      (response) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, text: data }));
      },
    );
    request.on("error", reject);
    request.write(body);
    request.end();
  });
}
