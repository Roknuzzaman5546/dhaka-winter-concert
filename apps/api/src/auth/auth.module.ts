import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { JwtAuthGuard } from "./jwt-auth.guard";

@Module({
  imports: [
    JwtModule.register({
      // Set JWT_SECRET in the environment. The fallback only exists
      // so local development works before .env is filled in.
      secret: process.env.JWT_SECRET || "dev-secret",
      // Access tokens live 15 minutes. The default here is the
      // same value AuthService passes when it signs; a long
      // session is kept alive by rotating refresh tokens instead.
      signOptions: { expiresIn: "15m" },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtAuthGuard],
  exports: [JwtAuthGuard, JwtModule],
})
export class AuthModule {}
