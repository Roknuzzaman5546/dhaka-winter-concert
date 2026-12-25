import { Injectable } from "@nestjs/common";

// The one place server time comes from. Every time rule in the API
// (hold expiry, promotion windows, refund tiers) reads now() here,
// never Date.now() directly and never the browser clock. Tests can
// pin the time with setNow() and release it with reset().
@Injectable()
export class ClockService {
  private override: Date | null = null;

  now(): Date {
    return this.override ? new Date(this.override) : new Date();
  }

  setNow(date: Date): void {
    this.override = new Date(date);
  }

  reset(): void {
    this.override = null;
  }
}
