import { Module } from "@nestjs/common";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { LoginBudget } from "./login-budget.js";
import { SessionCookie } from "./session-cookie.js";
import { SessionGuard } from "./session.guard.js";

export type { SessionPrincipal } from "./auth.service.js";
export { Principal, SessionGuard } from "./session.guard.js";

@Module({
  controllers: [AuthController],
  providers: [AuthService, LoginBudget, SessionCookie, SessionGuard],
  exports: [AuthService, SessionCookie, SessionGuard],
})
export class AuthModule {}
