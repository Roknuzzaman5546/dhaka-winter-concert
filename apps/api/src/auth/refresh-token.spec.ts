import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcryptjs";
import { AuthService, hashRefreshToken } from "./auth.service";
import type { PrismaService } from "../prisma/prisma.service";

// In-memory stand-in for Prisma, so these tests run without a
// database. It keeps the same rows the service reads and writes,
// which is what the rotation and reuse cases turn on.
type StoredToken = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
};

function makePrisma(users: { id: string; email: string; passwordHash: string; role: string }[]) {
  const tokens = new Map<string, StoredToken>();
  let n = 0;
  const byId = (id: string) => [...tokens.values()].find((t) => t.id === id);
  const fake = {
    tokens,
    user: {
      findUnique: async ({ where }: { where: { email?: string; id?: string } }) =>
        users.find((u) => (where.email ? u.email === where.email : u.id === where.id)) ?? null,
    },
    refreshToken: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) => tokens.get(where.tokenHash) ?? null,
      create: async ({ data }: { data: { userId: string; tokenHash: string; expiresAt: Date } }) => {
        const row: StoredToken = {
          id: `rt-${++n}`,
          userId: data.userId,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          revokedAt: null,
          replacedById: null,
        };
        tokens.set(row.tokenHash, row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<StoredToken> }) => {
        const row = byId(where.id);
        if (!row) throw new Error("row not found");
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { userId: string; revokedAt: null };
        data: { revokedAt: Date };
      }) => {
        let count = 0;
        for (const row of tokens.values()) {
          if (row.userId === where.userId && row.revokedAt === null) {
            row.revokedAt = data.revokedAt;
            count += 1;
          }
        }
        return { count };
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(fake),
  };
  return fake as unknown as PrismaService & { tokens: Map<string, StoredToken> };
}

const USER = {
  id: "user-1",
  email: "customer@example.com",
  passwordHash: bcrypt.hashSync("changeme", 10),
  role: "CUSTOMER",
};

describe("refresh tokens", () => {
  const jwt = new JwtService({ secret: "test-secret" });

  it("login issues a 15-minute access token and stores only the hash of the refresh token", async () => {
    const prisma = makePrisma([USER]);
    const auth = new AuthService(prisma, jwt);
    const result = await auth.login("customer@example.com", "changeme");
    const payload = jwt.verify(result.accessToken) as { exp: number; iat: number };
    expect(payload.exp - payload.iat).toBe(900);
    expect(result.expiresIn).toBe(900);
    expect(result.refreshToken).toHaveLength(64);
    expect(result.refreshToken).not.toBe(hashRefreshToken(result.refreshToken));
    const stored = prisma.tokens.get(hashRefreshToken(result.refreshToken));
    expect(stored).toBeDefined();
    expect(stored?.userId).toBe("user-1");
    expect(stored?.tokenHash).toBe(hashRefreshToken(result.refreshToken));
    expect("refreshToken" in (stored as object)).toBe(false);
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    expect(stored!.expiresAt.getTime() - Date.now()).toBeGreaterThan(sevenDays - 60_000);
    expect(stored!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(sevenDays);
  });

  it("refresh rotates: the old token is revoked and a new pair comes back", async () => {
    const prisma = makePrisma([USER]);
    const auth = new AuthService(prisma, jwt);
    const first = await auth.login("customer@example.com", "changeme");
    const second = await auth.refresh(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    // Two access tokens signed in the same second are identical —
    // a JWT carries no nonce — so only check the new one verifies
    // and lives 15 minutes.
    const payload = jwt.verify(second.accessToken) as { exp: number; iat: number };
    expect(payload.exp - payload.iat).toBe(900);
    const oldRow = prisma.tokens.get(hashRefreshToken(first.refreshToken));
    expect(oldRow?.revokedAt).not.toBeNull();
    const newRow = prisma.tokens.get(hashRefreshToken(second.refreshToken));
    expect(newRow).toBeDefined();
    expect(newRow?.revokedAt).toBeNull();
    expect(oldRow?.replacedById).toBe(newRow?.id);
    // The new token works too.
    const third = await auth.refresh(second.refreshToken);
    expect(third.refreshToken).not.toBe(second.refreshToken);
  });

  it("reusing a rotated token fails and revokes the whole family", async () => {
    const prisma = makePrisma([USER]);
    const auth = new AuthService(prisma, jwt);
    const first = await auth.login("customer@example.com", "changeme");
    const other = await auth.login("customer@example.com", "changeme");
    const second = await auth.refresh(first.refreshToken);
    await expect(auth.refresh(first.refreshToken)).rejects.toThrow("Invalid refresh token");
    // Both the replacement and the unrelated second session are revoked.
    expect(prisma.tokens.get(hashRefreshToken(second.refreshToken))?.revokedAt).not.toBeNull();
    expect(prisma.tokens.get(hashRefreshToken(other.refreshToken))?.revokedAt).not.toBeNull();
    await expect(auth.refresh(second.refreshToken)).rejects.toThrow("Invalid refresh token");
    await expect(auth.refresh(other.refreshToken)).rejects.toThrow("Invalid refresh token");
  });

  it("an expired refresh token is rejected", async () => {
    const prisma = makePrisma([USER]);
    const auth = new AuthService(prisma, jwt);
    const first = await auth.login("customer@example.com", "changeme");
    const row = prisma.tokens.get(hashRefreshToken(first.refreshToken));
    row!.expiresAt = new Date(Date.now() - 1000);
    await expect(auth.refresh(first.refreshToken)).rejects.toThrow("Refresh token expired");
  });

  it("an unknown refresh token is rejected", async () => {
    const prisma = makePrisma([USER]);
    const auth = new AuthService(prisma, jwt);
    await expect(auth.refresh("a".repeat(64))).rejects.toThrow("Invalid refresh token");
  });

  it("logout revokes only that session, and works without an access token", async () => {
    const prisma = makePrisma([USER]);
    const auth = new AuthService(prisma, jwt);
    const first = await auth.login("customer@example.com", "changeme");
    const second = await auth.login("customer@example.com", "changeme");
    await auth.logoutByToken(first.refreshToken);
    expect(prisma.tokens.get(hashRefreshToken(first.refreshToken))?.revokedAt).not.toBeNull();
    expect(prisma.tokens.get(hashRefreshToken(second.refreshToken))?.revokedAt).toBeNull();
    await expect(auth.refresh(first.refreshToken)).rejects.toThrow("Invalid refresh token");
    // The other session still refreshes.
    await auth.refresh(second.refreshToken);
  });

  it("logout with an unknown token is a no-op", async () => {
    const prisma = makePrisma([USER]);
    const auth = new AuthService(prisma, jwt);
    await auth.logoutByToken("b".repeat(64));
  });
});
