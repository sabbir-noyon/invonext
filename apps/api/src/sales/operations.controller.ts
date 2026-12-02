import {
  applyDecorators,
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
  ApiServiceUnavailableResponse,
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
import {
  idempotencyKey,
  idempotencyKeyPattern,
  maxLimit,
  maxPage,
} from "../inventory/input.js";
import { assertExpectedOrganization } from "../phase-two.js";
import { OperationsService, type SalesAction } from "./operations.service.js";

const uuid = { type: "string", format: "uuid" };
const eventSchema = {
  type: "object",
  required: [
    "id",
    "salesOrderId",
    "action",
    "fromStatus",
    "toStatus",
    "createdAt",
  ],
  properties: {
    id: uuid,
    salesOrderId: uuid,
    action: { type: "string", enum: ["RESERVE", "FULFILL", "CANCEL"] },
    fromStatus: { type: "string", enum: ["DRAFT", "RESERVED"] },
    toStatus: { type: "string", enum: ["RESERVED", "FULFILLED", "CANCELLED"] },
    createdAt: { type: "string", format: "date-time" },
  },
};

function ActionRoute(path: "reserve" | "fulfill" | "cancel") {
  return applyDecorators(
    Post(":id/" + path),
    HttpCode(HttpStatus.OK),
    Header("Cache-Control", "no-store"),
    ApiParam({ name: "id", schema: uuid }),
    ApiHeader({
      name: "Idempotency-Key",
      description:
        "Reuse this key when retrying the same action for this order.",
      required: true,
      schema: {
        type: "string",
        pattern: idempotencyKeyPattern.source,
        minLength: 8,
        maxLength: 100,
      },
    }),
    ApiHeader({
      name: "X-InvoNext-Organization",
      description: "The selected organization UUID must match the session.",
      required: true,
      schema: uuid,
    }),
    ApiBody({ schema: { type: "object", additionalProperties: false } }),
    ApiOkResponse({
      description:
        "The saved transition. A repeat with the same key and action returns this same event.",
      schema: eventSchema,
    }),
    ApiBadRequestResponse({
      description: "Invalid order identifier, key, or body.",
    }),
    ApiForbiddenResponse({
      description:
        "The membership or request origin does not allow this action.",
    }),
    ApiNotFoundResponse({ description: "The sales order was not found." }),
    ApiConflictResponse({
      description:
        "The request conflicts with the order, stock, organization, or idempotency key.",
    }),
    ApiUnsupportedMediaTypeResponse({
      description: "The request must be JSON.",
    }),
    ApiServiceUnavailableResponse({
      description:
        "The transaction could not complete. Retry with the same key.",
    }),
  );
}

function requireEmptyBody(body: unknown): void {
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    Object.keys(body).length
  ) {
    throw new BadRequestException("Provide an empty JSON object.");
  }
}

function readBound(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value === "string" && /^[0-9]{1,5}$/.test(value)) {
    const number = Number(value);
    if (number > 0 && number <= max) return number;
  }
  throw new BadRequestException("Pagination is out of range.");
}

function readPage(query: unknown) {
  if (typeof query !== "object" || query === null || Array.isArray(query)) {
    throw new BadRequestException("Invalid history parameters.");
  }
  const fields = query as Record<string, unknown>;
  if (Object.keys(fields).some((key) => key !== "page" && key !== "limit")) {
    throw new BadRequestException("Invalid history parameters.");
  }
  return {
    page: readBound(fields.page, 1, maxPage),
    limit: readBound(fields.limit, 20, maxLimit),
  };
}

@ApiTags("Sales operations")
@ApiCookieAuth("session")
@ApiUnauthorizedResponse({ description: "An active session is required." })
@Controller("sales-orders")
@UseGuards(SessionGuard)
export class OperationsController {
  constructor(private readonly operations: OperationsService) {}

  private write(
    principal: SessionPrincipal,
    id: unknown,
    organization: unknown,
    key: unknown,
    body: unknown,
    action: SalesAction,
  ) {
    assertExpectedOrganization(principal, organization);
    requireEmptyBody(body);
    const requestKey = idempotencyKey(key);
    if (requestKey.toLowerCase().startsWith("external-"))
      throw new BadRequestException("Invalid idempotency key.");
    return this.operations.transition(
      principal,
      resourceId(id).toLowerCase(),
      action,
      requestKey,
    );
  }

  @ActionRoute("reserve")
  reserve(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Headers("x-invonext-organization") organization: unknown,
    @Headers("idempotency-key") key: unknown,
    @Body() body: unknown,
  ) {
    return this.write(principal, id, organization, key, body, "RESERVE");
  }

  @ActionRoute("fulfill")
  fulfill(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Headers("x-invonext-organization") organization: unknown,
    @Headers("idempotency-key") key: unknown,
    @Body() body: unknown,
  ) {
    return this.write(principal, id, organization, key, body, "FULFILL");
  }

  @ActionRoute("cancel")
  cancel(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Headers("x-invonext-organization") organization: unknown,
    @Headers("idempotency-key") key: unknown,
    @Body() body: unknown,
  ) {
    return this.write(principal, id, organization, key, body, "CANCEL");
  }

  @Get(":id/history")
  @Header("Cache-Control", "no-store")
  @ApiParam({ name: "id", schema: uuid })
  @ApiQuery({
    name: "page",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: maxPage, default: 1 },
  })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: maxLimit, default: 20 },
  })
  @ApiOkResponse({
    description: "A page of immutable transitions in the current organization.",
    schema: {
      type: "object",
      required: ["items", "page", "limit", "total"],
      properties: {
        items: { type: "array", items: eventSchema },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: maxLimit },
        total: { type: "integer", minimum: 0 },
      },
    },
  })
  @ApiBadRequestResponse({
    description: "Invalid order identifier or list parameters.",
  })
  @ApiNotFoundResponse({ description: "The sales order was not found." })
  history(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Query() query: unknown,
  ) {
    return this.operations.history(principal, resourceId(id), readPage(query));
  }
}
