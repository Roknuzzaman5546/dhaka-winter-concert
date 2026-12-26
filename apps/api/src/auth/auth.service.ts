import { createHash, randomBytes } from "crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcryptjs";
import { PrismaService } from "../prisma/prisma.service";

export interface AuthUser {
  id: string;
  email: string;
  role: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

// Access tokens are short-lived: a stolen one is useful for 15
// minutes at most, and there is nothing to revoke server-side.
// The refresh token (7 days, stored only as a hash) is what
// keeps a session alive; it is rotated on every use, so a replay
// of an old one is detected. JWT expiry uses real time, not
// ClockService, so the gateway's test hook that moves the server
// clock does not change when a token expires.
export const ACCESS_TOKEN_TTL_SECONDS = 900; // 15 minutes
export const REFRESH_TOKEN_TTL_DAYS = 7;

// SHA-256 of a refresh token, hex. The raw token is never stored:
// a database read alone must not be enough to sign in as anyone.
export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async login(
    email: string,
    password: string,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number; user: AuthUser }> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) throw new UnauthorizedException("Invalid email or password");
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) throw new UnauthorizedException("Invalid email or password");
    const tokens = await this.issueTokens(user.id, user.email, user.role);
    return { ...tokens, user: { id: user.id, email: user.email, role: user.role } };
  }

  // Exchange a refresh token for a new pair. The old token is
  // revoked and replaced: presenting it again afterwards is a
  // replay, and a replay revokes the whole family, because it
  // means the token was copied somewhere it should not be.
  async refresh(
    refreshToken: string,
  ): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    const tokenHash = hashRefreshToken(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored) throw new UnauthorizedException("Invalid refresh token");
    if (stored.revokedAt) {
      if (stored.replacedById) {
        // Reuse of a rotated token: revoke every token of this
        // user, so a stolen token cannot keep working.
        await this.prisma.refreshToken.updateMany({
          where: { userId: stored.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      throw new UnauthorizedException("Invalid refresh token");
    }
    if (stored.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException("Refresh token expired");
    }
    const user = await this.prisma.user.findUnique({ where: { id: stored.userId } });
    if (!user) throw new UnauthorizedException("Invalid refresh token");

    // Revoke the old row and create the new one in one
    // transaction, so two simultaneous refreshes cannot both
    // walk away with a fresh pair from the same token. A replay
    // that still slips through is caught afterwards: the old
    // token now carries a replacement, so presenting it again
    // revokes the family (see above).
    return this.prisma.$transaction(async (tx) => {
      const { refreshTokenId, ...tokens } = await this.issueTokensTx(tx, user.id, user.email, user.role);
      await tx.refreshToken.update({
        where: { id: stored.id },
        data: { revokedAt: new Date(), replacedById: refreshTokenId },
      });
      return tokens;
    });
  }

  // Revoke one session by its refresh token. Presenting the
  // token is the credential — no access token is needed, so
  // signing out works even after the 15-minute access token has
  // expired. Access tokens are not revoked; they expire on their
  // own after 15 minutes. An unknown token is a no-op.
  async logoutByToken(refreshToken: string): Promise<void> {
    const tokenHash = hashRefreshToken(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (stored && !stored.revokedAt) {
      await this.prisma.refreshToken.update({
        where: { id: stored.id },
        data: { revokedAt: new Date() },
      });
    }
  }

  private async issueTokens(userId: string, email: string, role: string): Promise<AuthTokens> {
    const issued = await this.issueTokensTx(this.prisma, userId, email, role);
    return { accessToken: issued.accessToken, refreshToken: issued.refreshToken, expiresIn: issued.expiresIn };
  }

  // `client` is the plain Prisma client or a transaction client;
  // both expose the same refreshToken delegate.
  private async issueTokensTx(
    client: Pick<PrismaService, "refreshToken">,
    userId: string,
    email: string,
    role: string,
  ): Promise<AuthTokens & { refreshTokenId: string }> {
    const accessToken = this.jwt.sign(
      { sub: userId, email, role },
      { expiresIn: ACCESS_TOKEN_TTL_SECONDS },
    );
    const refreshToken = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
    const created = await client.refreshToken.create({
      data: { userId, tokenHash: hashRefreshToken(refreshToken), expiresAt },
    });
    return { accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS, refreshTokenId: created.id };
  }
}
