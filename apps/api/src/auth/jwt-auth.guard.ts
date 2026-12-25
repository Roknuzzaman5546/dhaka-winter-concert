import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";

export interface RequestUser {
  id: string;
  email: string;
  role: string;
}

// Verifies the JWT from the Authorization Bearer header and puts the
// signed-in user on the request. Every protected route uses this
// guard, so permissions are checked on the server, not in the UI.
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const header: string | undefined = request.headers?.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      throw new UnauthorizedException("Missing access token");
    }
    try {
      const payload = this.jwt.verify(header.slice("Bearer ".length)) as {
        sub: string;
        email: string;
        role: string;
      };
      request.user = { id: payload.sub, email: payload.email, role: payload.role } as RequestUser;
      return true;
    } catch {
      throw new UnauthorizedException("Invalid access token");
    }
  }
}
