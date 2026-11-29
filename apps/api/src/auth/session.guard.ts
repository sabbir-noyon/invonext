import type { IncomingMessage } from "node:http";
import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { AuthService, type SessionPrincipal } from "./auth.service.js";
import { SessionCookie } from "./session-cookie.js";

const principalKey = Symbol("sessionPrincipal");
type AuthenticatedRequest = IncomingMessage & {
  [principalKey]?: SessionPrincipal;
};

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly cookie: SessionCookie,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = this.cookie.read(request.headers.cookie);
    if (!token) {
      throw new UnauthorizedException("Session required.");
    }
    request[principalKey] = await this.auth.authenticate(token);
    return true;
  }
}

export const Principal = createParamDecorator(
  (_value: unknown, context: ExecutionContext): SessionPrincipal => {
    const principal = context.switchToHttp().getRequest<AuthenticatedRequest>()[
      principalKey
    ];
    if (!principal) {
      throw new UnauthorizedException("Session required.");
    }
    return principal;
  },
);
