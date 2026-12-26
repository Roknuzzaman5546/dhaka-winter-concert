import { BadRequestException, Body, Controller, Get, Post, Req, UseGuards } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { JwtAuthGuard, type RequestUser } from "./jwt-auth.guard";

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get("me")
  @UseGuards(JwtAuthGuard)
  me(@Req() req: { user: RequestUser }) {
    return req.user;
  }

  @Post("login")
  login(@Body() body: { email?: string; password?: string }) {
    if (!body.email || !body.password) {
      throw new BadRequestException("email and password are required");
    }
    return this.auth.login(body.email, body.password);
  }

  // No JWT guard: the point is to get a new access token when the
  // old one has expired. The refresh token itself is the credential.
  @Post("refresh")
  refresh(@Body() body: { refreshToken?: string }) {
    if (!body.refreshToken) {
      throw new BadRequestException("refreshToken is required");
    }
    return this.auth.refresh(body.refreshToken);
  }

  // No JWT guard on purpose: signing out must work even after
  // the 15-minute access token has expired. The refresh token in
  // the body is the credential for the session being ended.
  @Post("logout")
  logout(@Body() body: { refreshToken?: string }) {
    if (!body.refreshToken) return { ok: true };
    return this.auth.logoutByToken(body.refreshToken).then(() => ({ ok: true }));
  }
}
