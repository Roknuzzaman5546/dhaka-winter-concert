import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from "@nestjs/common";

// Rate limit on POST /holds, per account (Part E).
//
// One account may try at most 30 holds a minute. That is far above
// what a person tapping in the UI does — even double-clicking and
// retrying — and far below what a script hammering the endpoint
// does. A blocked request gets 429 and no hold is created.
//
// This is in-memory, per API instance. With one instance (the
// docker compose setup) that is enough. With several instances the
// counts would have to live in Redis, or one instance's limit would
// not see another's attempts.
//
// The limiter is a small class of its own so it can be unit-tested
// without a database or a Nest application. It takes the time as a
// number on purpose: the wall clock, not ClockService. ClockService
// is the business clock that tests and the gateway demo move around;
// a rate limit must measure real time, or moving the demo clock
// would also move the limit.
export const HOLD_RATE_LIMIT = 30;
export const HOLD_RATE_WINDOW_MS = 60_000;
const MAX_TRACKED_USERS = 10_000;

export class HoldRateLimiter {
  private readonly attempts = new Map<string, number[]>();

  isAllowed(userId: string, now: number): boolean {
    const cutoff = now - HOLD_RATE_WINDOW_MS;
    const kept = (this.attempts.get(userId) ?? []).filter((t) => t > cutoff);
    if (kept.length >= HOLD_RATE_LIMIT) {
      this.attempts.set(userId, kept);
      return false;
    }
    kept.push(now);
    this.attempts.set(userId, kept);
    if (this.attempts.size > MAX_TRACKED_USERS) {
      // Drop the oldest entries so the map cannot grow without bound.
      const excess = this.attempts.size - MAX_TRACKED_USERS;
      let dropped = 0;
      for (const key of this.attempts.keys()) {
        if (dropped >= excess) break;
        this.attempts.delete(key);
        dropped += 1;
      }
    }
    return true;
  }
}

@Injectable()
export class HoldRateLimitGuard implements CanActivate {
  private readonly limiter = new HoldRateLimiter();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest() as { user?: { id?: unknown } };
    const userId = request.user?.id;
    // No user yet means JwtAuthGuard has not run or has rejected the
    // request; that guard owns the 401, this one stays out of the way.
    if (typeof userId !== "string" || userId.length === 0) return true;
    if (this.limiter.isAllowed(userId, Date.now())) return true;
    throw new HttpException(
      "Too many hold attempts. Wait a minute and try again.",
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
