import { HttpException } from "@nestjs/common";
import {
  HOLD_RATE_LIMIT,
  HOLD_RATE_WINDOW_MS,
  HoldRateLimitGuard,
  HoldRateLimiter,
} from "./hold-rate-limit.guard";

function contextFor(userId: string | undefined): Parameters<HoldRateLimitGuard["canActivate"]>[0] {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user: userId === undefined ? undefined : { id: userId } }),
    }),
  } as unknown as Parameters<HoldRateLimitGuard["canActivate"]>[0];
}

describe("HoldRateLimiter", () => {
  it("allows up to the limit, then blocks", () => {
    const limiter = new HoldRateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < HOLD_RATE_LIMIT; i++) {
      expect(limiter.isAllowed("user-1", now)).toBe(true);
    }
    expect(limiter.isAllowed("user-1", now)).toBe(false);
  });

  it("counts each user separately", () => {
    const limiter = new HoldRateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < HOLD_RATE_LIMIT; i++) {
      expect(limiter.isAllowed("user-1", now)).toBe(true);
    }
    expect(limiter.isAllowed("user-1", now)).toBe(false);
    expect(limiter.isAllowed("user-2", now)).toBe(true);
  });

  it("lets the user try again once the window has passed", () => {
    const limiter = new HoldRateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < HOLD_RATE_LIMIT; i++) {
      limiter.isAllowed("user-1", now);
    }
    expect(limiter.isAllowed("user-1", now)).toBe(false);
    expect(limiter.isAllowed("user-1", now + HOLD_RATE_WINDOW_MS + 1)).toBe(true);
  });

  it("old attempts fall out of the window one by one", () => {
    const limiter = new HoldRateLimiter();
    for (let i = 0; i < HOLD_RATE_LIMIT; i++) {
      expect(limiter.isAllowed("user-1", i * 1000)).toBe(true);
    }
    // At 61 seconds the attempts from second 0 and second 1 are
    // older than the window, so two slots are free — and no more.
    const at = HOLD_RATE_WINDOW_MS + 1000;
    expect(limiter.isAllowed("user-1", at)).toBe(true);
    expect(limiter.isAllowed("user-1", at)).toBe(true);
    expect(limiter.isAllowed("user-1", at)).toBe(false);
  });
});

describe("HoldRateLimitGuard", () => {
  it("passes normal requests and throws 429 past the limit", () => {
    const guard = new HoldRateLimitGuard();
    const context = contextFor("user-1");
    for (let i = 0; i < HOLD_RATE_LIMIT; i++) {
      expect(guard.canActivate(context)).toBe(true);
    }
    expect(() => guard.canActivate(context)).toThrow(HttpException);
    try {
      guard.canActivate(context);
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(429);
    }
  });

  it("does not block a request with no user on it", () => {
    const guard = new HoldRateLimitGuard();
    expect(guard.canActivate(contextFor(undefined))).toBe(true);
  });
});
