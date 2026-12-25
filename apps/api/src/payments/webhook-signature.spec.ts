import { signWebhook, verifyWebhookSignature } from "./webhook-signature";

const SECRET = "test-webhook-secret";
const RAW_BODY = JSON.stringify({ eventId: "evt-1", paymentRef: "PAY-1", status: "SUCCEEDED", amountPoisha: 722000 });

describe("webhook signature", () => {
  it("accepts a good signature at the current time", () => {
    const now = new Date("2026-12-20T10:00:00.000Z");
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const signature = signWebhook(SECRET, timestamp, RAW_BODY);
    expect(verifyWebhookSignature({ secret: SECRET, timestamp, rawBody: RAW_BODY, signature, now }).ok).toBe(true);
  });

  it("rejects a bad signature", () => {
    const now = new Date("2026-12-20T10:00:00.000Z");
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const result = verifyWebhookSignature({
      secret: SECRET,
      timestamp,
      rawBody: RAW_BODY,
      signature: "0".repeat(64),
      now,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("bad signature");
  });

  it("rejects a tampered body", () => {
    const now = new Date("2026-12-20T10:00:00.000Z");
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const signature = signWebhook(SECRET, timestamp, RAW_BODY);
    const tampered = RAW_BODY.replace("722000", "100");
    expect(verifyWebhookSignature({ secret: SECRET, timestamp, rawBody: tampered, signature, now }).ok).toBe(false);
  });

  it("rejects a stale timestamp, 10 minutes old", () => {
    const now = new Date("2026-12-20T10:00:00.000Z");
    const timestamp = String(Math.floor(now.getTime() / 1000) - 600);
    const signature = signWebhook(SECRET, timestamp, RAW_BODY);
    const result = verifyWebhookSignature({ secret: SECRET, timestamp, rawBody: RAW_BODY, signature, now });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("stale timestamp");
  });

  it("rejects a timestamp 10 minutes in the future", () => {
    const now = new Date("2026-12-20T10:00:00.000Z");
    const timestamp = String(Math.floor(now.getTime() / 1000) + 600);
    const signature = signWebhook(SECRET, timestamp, RAW_BODY);
    const result = verifyWebhookSignature({ secret: SECRET, timestamp, rawBody: RAW_BODY, signature, now });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("stale timestamp");
  });

  it("accepts a timestamp 4 minutes old, inside the 5 minute window", () => {
    const now = new Date("2026-12-20T10:00:00.000Z");
    const timestamp = String(Math.floor(now.getTime() / 1000) - 240);
    const signature = signWebhook(SECRET, timestamp, RAW_BODY);
    expect(verifyWebhookSignature({ secret: SECRET, timestamp, rawBody: RAW_BODY, signature, now }).ok).toBe(true);
  });
});
