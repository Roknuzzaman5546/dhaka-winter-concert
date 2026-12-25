import * as crypto from "node:crypto";

// The fake gateway signs every webhook the same way a real one would:
//   X-Timestamp: seconds since epoch, as a string
//   X-Signature: hex HMAC-SHA256 of "{timestamp}.{raw body}"
// The secret comes from WEBHOOK_SECRET, never from the code.

export function signWebhook(secret: string, timestamp: string, rawBody: string): string {
  return crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

export interface VerifyWebhookInput {
  secret: string;
  timestamp: string;
  rawBody: string;
  signature: string;
  now: Date;
  maxSkewSeconds?: number;
}

export function verifyWebhookSignature(input: VerifyWebhookInput): { ok: boolean; reason?: string } {
  const maxSkew = input.maxSkewSeconds ?? 300;
  const timestampSeconds = Number(input.timestamp);
  if (!input.timestamp || !Number.isFinite(timestampSeconds) || !Number.isInteger(timestampSeconds)) {
    return { ok: false, reason: "bad timestamp" };
  }
  const skewSeconds = Math.abs(input.now.getTime() / 1000 - timestampSeconds);
  if (skewSeconds > maxSkew) {
    return { ok: false, reason: "stale timestamp" };
  }
  const expected = signWebhook(input.secret, input.timestamp, input.rawBody);
  const given = Buffer.from(input.signature, "utf8");
  const want = Buffer.from(expected, "utf8");
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
    return { ok: false, reason: "bad signature" };
  }
  return { ok: true };
}
