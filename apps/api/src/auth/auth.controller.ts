import type { IncomingMessage, ServerResponse } from "node:http";
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import { Role } from "../generated/prisma/client.js";
import { readOrganization, readSignIn, readSignOut } from "./auth-input.js";
import {
  AuthService,
  type SessionPrincipal,
  type SessionView,
} from "./auth.service.js";
import { SessionCookie } from "./session-cookie.js";
import { Principal, SessionGuard } from "./session.guard.js";

const roleSchema = { type: "string", enum: Object.values(Role) };
const organizationFields = {
  id: { type: "string", format: "uuid" },
  name: { type: "string" },
  slug: { type: "string" },
};
const organizationRequired = ["id", "name", "slug"];
const sessionSchema = {
  type: "object",
  required: ["user", "organization", "role", "organizations"],
  properties: {
    user: {
      type: "object",
      required: ["id", "email", "name"],
      properties: {
        id: { type: "string", format: "uuid" },
        email: { type: "string", format: "email" },
        name: { type: "string" },
      },
    },
    organization: {
      type: "object",
      required: organizationRequired,
      properties: organizationFields,
    },
    role: roleSchema,
    organizations: {
      type: "array",
      items: {
        type: "object",
        required: [...organizationRequired, "role"],
        properties: { ...organizationFields, role: roleSchema },
      },
    },
  },
};

@ApiTags("Authentication")
@Controller("auth")
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cookie: SessionCookie,
  ) {}

  @Post("sign-in")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiBody({
    schema: {
      type: "object",
      required: ["email", "password"],
      additionalProperties: false,
      properties: {
        email: { type: "string", format: "email", maxLength: 254 },
        password: {
          type: "string",
          format: "password",
          minLength: 1,
          maxLength: 512,
        },
      },
    },
  })
  @ApiOkResponse({
    description: "A new session and cookie.",
    schema: sessionSchema,
  })
  @ApiBadRequestResponse({ description: "Invalid sign-in request." })
  @ApiUnauthorizedResponse({ description: "Invalid credentials." })
  @ApiTooManyRequestsResponse({ description: "Sign-in temporarily throttled." })
  async signIn(
    @Body() body: unknown,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<SessionView> {
    const { email, password } = readSignIn(body);
    const issued = await this.auth.signIn(
      email,
      password,
      request.socket.remoteAddress ?? "unknown",
      this.cookie.read(request.headers.cookie),
    );
    response.setHeader(
      "Set-Cookie",
      this.cookie.header(issued.token, issued.expiresAt),
    );
    return issued.view;
  }

  @Get("session")
  @UseGuards(SessionGuard)
  @Header("Cache-Control", "no-store")
  @ApiCookieAuth("session")
  @ApiOkResponse({
    description: "The current session and memberships.",
    schema: sessionSchema,
  })
  @ApiUnauthorizedResponse({ description: "An active session is required." })
  session(@Principal() principal: SessionPrincipal): Promise<SessionView> {
    return this.auth.session(principal);
  }

  @Post("organization")
  @HttpCode(HttpStatus.OK)
  @UseGuards(SessionGuard)
  @Header("Cache-Control", "no-store")
  @ApiCookieAuth("session")
  @ApiBody({
    schema: {
      type: "object",
      required: ["organizationId"],
      additionalProperties: false,
      properties: { organizationId: { type: "string", format: "uuid" } },
    },
  })
  @ApiOkResponse({
    description: "The selected organization and rotated session.",
    schema: sessionSchema,
  })
  @ApiBadRequestResponse({ description: "Invalid organization request." })
  @ApiUnauthorizedResponse({ description: "An active session is required." })
  @ApiForbiddenResponse({
    description: "The user is outside the organization.",
  })
  async switchOrganization(
    @Body() body: unknown,
    @Principal() principal: SessionPrincipal,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<SessionView> {
    const issued = await this.auth.switchOrganization(
      principal,
      readOrganization(body),
    );
    response.setHeader(
      "Set-Cookie",
      this.cookie.header(issued.token, issued.expiresAt),
    );
    return issued.view;
  }

  @Post("sign-out")
  @HttpCode(HttpStatus.NO_CONTENT)
  @Header("Cache-Control", "no-store")
  @ApiBody({ schema: { type: "object", additionalProperties: false } })
  @ApiNoContentResponse({ description: "The session cookie is cleared." })
  @ApiBadRequestResponse({ description: "Invalid sign-out request." })
  async signOut(
    @Body() body: unknown,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ): Promise<void> {
    readSignOut(body);
    await this.auth.signOut(this.cookie.read(request.headers.cookie));
    response.setHeader("Set-Cookie", this.cookie.clear());
  }
}
