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
}
