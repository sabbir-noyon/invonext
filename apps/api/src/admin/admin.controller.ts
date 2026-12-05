import {
  applyDecorators,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  Patch,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnsupportedMediaTypeResponse,
} from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "../auth/index.js";
import { resourceId } from "../business/input.js";
import { assertExpectedOrganization } from "../phase-two.js";
import { AdminService } from "./admin.service.js";
import {
  maxLimit,
  maxPage,
  maxQuery,
  readAudit,
  readMembers,
  readOrganizationName,
  readRole,
  roles,
} from "./input.js";

const uuid = { type: "string", format: "uuid" };
const timestamp = { type: "string", format: "date-time" };
const name = { type: "string", minLength: 1, maxLength: 120 };
const role = { type: "string", enum: [...roles] };

const organizationSchema = {
  type: "object",
  required: ["id", "name", "slug"],
  properties: { id: uuid, name, slug: { type: "string", maxLength: 64 } },
};
const memberSchema = {
  type: "object",
  required: ["userId", "role", "name", "email", "createdAt"],
  properties: {
    userId: uuid,
    role,
    name,
    email: { type: "string", format: "email" },
    createdAt: timestamp,
  },
};
const auditSchema = {
  type: "object",
  required: ["id", "action", "entityType", "entityId", "createdAt", "actor"],
  properties: {
    id: uuid,
    action: { type: "string" },
    entityType: { type: "string" },
    entityId: uuid,
    createdAt: timestamp,
    actor: {
      type: "object",
      required: ["type", "id"],
      properties: {
        type: { type: "string", enum: ["USER", "CONNECTOR"] },
        id: uuid,
      },
    },
  },
};

function PageQuery() {
  return applyDecorators(
    ApiQuery({
      name: "page",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: maxPage, default: 1 },
    }),
    ApiQuery({
      name: "limit",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: maxLimit, default: 20 },
    }),
    ApiBadRequestResponse({ description: "Invalid page, limit, or filter." }),
  );
}

function pageResponse(items: typeof memberSchema | typeof auditSchema) {
  return ApiOkResponse({
    description: "A page of records in the current organization.",
    schema: {
      type: "object",
      required: ["items", "page", "limit", "total"],
      properties: {
        items: { type: "array", items },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: maxLimit },
        total: { type: "integer", minimum: 0 },
      },
    },
  });
}

function AdminMutation() {
  return applyDecorators(
    ApiHeader({
      name: "X-InvoNext-Organization",
      description: "The selected organization UUID must match the session.",
      required: true,
      schema: uuid,
    }),
    ApiBadRequestResponse({
      description: "Invalid identifier or request body.",
    }),
    ApiConflictResponse({
      description:
        "The active organization or required owner state would conflict.",
    }),
    ApiUnsupportedMediaTypeResponse({
      description: "The request must be JSON.",
    }),
  );
}

@ApiTags("Administration")
@ApiCookieAuth("session")
@ApiUnauthorizedResponse({ description: "An active session is required." })
@ApiForbiddenResponse({
  description:
    "The membership or request origin does not allow this operation.",
})
@UseGuards(SessionGuard)
@Controller("admin")
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get("organization")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({
    description: "The current organization.",
    schema: organizationSchema,
  })
  organization(@Principal() principal: SessionPrincipal) {
    return this.admin.organization(principal);
  }

  @Patch("organization")
  @Header("Cache-Control", "no-store")
  @AdminMutation()
  @ApiBody({
    schema: {
      type: "object",
      required: ["name"],
      additionalProperties: false,
      properties: { name },
    },
  })
  @ApiOkResponse({
    description: "The renamed organization. Owner access is required.",
    schema: organizationSchema,
  })
  rename(
    @Principal() principal: SessionPrincipal,
    @Headers("x-invonext-organization") organization: unknown,
    @Body() body: unknown,
  ) {
    assertExpectedOrganization(principal, organization);
    return this.admin.rename(principal, readOrganizationName(body));
  }

  @Get("members")
  @Header("Cache-Control", "no-store")
  @PageQuery()
  @ApiQuery({
    name: "q",
    required: false,
    schema: { type: "string", maxLength: maxQuery },
  })
  @pageResponse(memberSchema)
  members(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.admin.members(principal, readMembers(query));
  }

  @Patch("members/:userId")
  @Header("Cache-Control", "no-store")
  @AdminMutation()
  @ApiParam({ name: "userId", schema: uuid })
  @ApiBody({
    schema: {
      type: "object",
      required: ["role"],
      additionalProperties: false,
      properties: { role },
    },
  })
  @ApiNotFoundResponse({
    description: "No matching membership in the current organization.",
  })
  @ApiOkResponse({
    description: "The updated membership.",
    schema: memberSchema,
  })
  changeRole(
    @Principal() principal: SessionPrincipal,
    @Headers("x-invonext-organization") organization: unknown,
    @Param("userId") userId: unknown,
    @Body() body: unknown,
  ) {
    assertExpectedOrganization(principal, organization);
    return this.admin.changeRole(principal, resourceId(userId), readRole(body));
  }

  @Get("audit")
  @Header("Cache-Control", "no-store")
  @PageQuery()
  @ApiQuery({
    name: "action",
    required: false,
    schema: { type: "string", maxLength: 64 },
  })
  @ApiQuery({
    name: "entityType",
    required: false,
    schema: { type: "string", maxLength: 32 },
  })
  @pageResponse(auditSchema)
  audit(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.admin.audit(principal, readAudit(query));
  }
}
