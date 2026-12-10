import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "../auth/index.js";
import { resourceId } from "../business/input.js";
import { Database } from "../database.js";
import {
  maxLimit,
  maxPage,
  maxSearchLength,
  receiptHistoryOptions,
} from "../inventory/input.js";
import { canManageIntegrations, recoveryEligibility } from "./recovery.js";

const connectorStatuses = ["active", "inactive"] as const;
const eventStatuses = [
  "PENDING",
  "RESERVED",
  "INSUFFICIENT_STOCK",
  "REJECTED",
] as const;
const outcomeCodes = new Set([
  "INSUFFICIENT_STOCK",
  "INVALID_PAYLOAD",
  "CONNECTOR_INACTIVE",
  "SKU_NOT_MAPPED",
  "DUPLICATE_SKU_MAPPING",
  "INACTIVE_REFERENCE",
  "EXTERNAL_ORDER_CONFLICT",
]);
const attemptCodes = new Set([
  "LEASE_EXPIRED",
  "PROCESS_ERROR",
  "ACK_UNAVAILABLE",
  "ACK_REJECTED",
  "ACK_NOT_READY",
  "CONNECTOR_INACTIVE",
  "ACK_SECRET_UNAVAILABLE",
]);
const attemptStatuses = new Set(["STARTED", "SUCCEEDED", "RETRY", "FAILED"]);

const connectorFields = {
  id: true,
  name: true,
  active: true,
  warehouseId: true,
  warehouse: { select: { id: true, name: true } },
  createdAt: true,
} as const;

const eventFields = {
  id: true,
  connectorId: true,
  connector: { select: { id: true, name: true } },
  externalEventId: true,
  externalOrderId: true,
  status: true,
  outcomeCode: true,
  createdAt: true,
  processedAt: true,
} as const;

const outboxFields = {
  id: true,
  kind: true,
  attempts: true,
  generation: true,
  deliveryUncertain: true,
  lastError: true,
  createdAt: true,
  availableAt: true,
  completedAt: true,
  failedAt: true,
  recoveries: {
    select: { id: true, generation: true, createdAt: true },
    take: 1,
  },
} as const;

const attemptFields = {
  id: true,
  outboxEventId: true,
  number: true,
  generation: true,
  deliveryUncertain: true,
  status: true,
  code: true,
  createdAt: true,
} as const;

const newestFirst = [{ createdAt: "desc" }, { id: "desc" }] as const;

function assertIntegrationRead(principal: SessionPrincipal) {
  if (
    principal.role !== "OWNER" &&
    principal.role !== "ADMIN" &&
    principal.role !== "INVENTORY_MANAGER"
  ) {
    throw new ForbiddenException("Integration visibility is restricted.");
  }
}

function listOptions<Status extends string>(
  value: unknown,
  statuses: readonly Status[],
  allowConnector = false,
) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BadRequestException("Invalid integration filters.");
  }
  const query = value as Record<string, unknown>;
  const allowed = ["page", "limit", "q", "status"];
  if (allowConnector) allowed.push("connectorId", "operation");
  if (Object.keys(query).some((name) => !allowed.includes(name))) {
    throw new BadRequestException("Invalid integration filters.");
  }

  const { q, status, connectorId, operation } = query;
  if (
    q !== undefined &&
    (typeof q !== "string" ||
      q.trim().length > maxSearchLength ||
      q.includes("\u0000"))
  ) {
    throw new BadRequestException("The search text is invalid.");
  }
  const selectedStatus = statuses.find((entry) => entry === status);
  if (status !== undefined && status !== "all" && !selectedStatus) {
    throw new BadRequestException("Invalid integration status.");
  }
  if (
    operation !== undefined &&
    operation !== "failed" &&
    operation !== "uncertain"
  )
    throw new BadRequestException("Invalid operation filter.");
  return {
    ...receiptHistoryOptions({ page: query.page, limit: query.limit }),
    q: q?.trim(),
    status: selectedStatus,
    operation,
    connectorId:
      connectorId === undefined
        ? undefined
        : resourceId(connectorId).toLowerCase(),
  };
}

function safeCode(value: string | null, allowed: Set<string>) {
  return value && allowed.has(value) ? value : null;
}

function publicEvent<Event extends { outcomeCode: string | null }>(
  event: Event,
) {
  return { ...event, outcomeCode: safeCode(event.outcomeCode, outcomeCodes) };
}

@ApiTags("Integrations")
@ApiCookieAuth("session")
@ApiUnauthorizedResponse({ description: "An active session is required." })
@ApiForbiddenResponse({
  description: "The current role cannot read integrations.",
})
@Controller("integrations")
@UseGuards(SessionGuard)
export class IntegrationVisibilityController {
  constructor(private readonly database: Database) {}

  @Get("connectors")
  @Header("Cache-Control", "no-store")
  @ApiQuery({
    name: "page",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: maxPage },
  })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: maxLimit },
  })
  @ApiQuery({
    name: "q",
    required: false,
    schema: { type: "string", maxLength: maxSearchLength },
  })
  @ApiQuery({
    name: "status",
    required: false,
    enum: ["all", ...connectorStatuses],
  })
  @ApiBadRequestResponse({ description: "Invalid connector list parameters." })
  @ApiOkResponse({
    description:
      "A bounded page of organization connectors and their warehouse names.",
  })
  async connectors(
    @Principal() principal: SessionPrincipal,
    @Query() query: unknown,
  ) {
    assertIntegrationRead(principal);
    const { page, limit, q, status } = listOptions(query, connectorStatuses);
    const where = {
      organizationId: principal.organizationId,
      active: status === undefined ? undefined : status === "active",
      name: q ? { contains: q, mode: "insensitive" as const } : undefined,
    };
    const [items, total] = await Promise.all([
      this.database.integrationConnector.findMany({
        where,
        select: connectorFields,
        orderBy: [...newestFirst],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.database.integrationConnector.count({ where }),
    ]);
    return { items, page, limit, total };
  }

  @Get("events")
  @Header("Cache-Control", "no-store")
  @ApiQuery({
    name: "page",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: maxPage },
  })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: maxLimit },
  })
  @ApiQuery({
    name: "q",
    required: false,
    schema: { type: "string", maxLength: maxSearchLength },
  })
  @ApiQuery({
    name: "status",
    required: false,
    enum: ["all", ...eventStatuses],
  })
  @ApiQuery({
    name: "connectorId",
    required: false,
    schema: { type: "string", format: "uuid" },
  })
  @ApiQuery({
    name: "operation",
    required: false,
    enum: ["failed", "uncertain"],
  })
  @ApiBadRequestResponse({ description: "Invalid event list parameters." })
  @ApiOkResponse({
    description: "A bounded page of organization events and public outcomes.",
  })
  async events(
    @Principal() principal: SessionPrincipal,
    @Query() query: unknown,
  ) {
    assertIntegrationRead(principal);
    const { page, limit, q, status, connectorId, operation } = listOptions(
      query,
      eventStatuses,
      true,
    );
    const matchingText = q
      ? { contains: q, mode: "insensitive" as const }
      : undefined;
    const where = {
      organizationId: principal.organizationId,
      connectorId,
      status,
      outboxEvents: operation
        ? {
            some:
              operation === "failed"
                ? { failedAt: { not: null } }
                : { deliveryUncertain: true },
          }
        : undefined,
      OR: matchingText
        ? [{ externalEventId: matchingText }, { externalOrderId: matchingText }]
        : undefined,
    };
    const [events, total] = await Promise.all([
      this.database.inboundEvent.findMany({
        where,
        select: eventFields,
        orderBy: [...newestFirst],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.database.inboundEvent.count({ where }),
    ]);
    return { items: events.map(publicEvent), page, limit, total };
  }

  @Get("events/:id")
  @Header("Cache-Control", "no-store")
  @ApiParam({ name: "id", schema: { type: "string", format: "uuid" } })
  @ApiBadRequestResponse({ description: "Invalid event identifier." })
  @ApiNotFoundResponse({
    description: "The event does not exist in the organization.",
  })
  @ApiOkResponse({
    description:
      "The organization event, related sales order, and bounded delivery history.",
  })
  async event(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
  ) {
    assertIntegrationRead(principal);
    const organizationId = principal.organizationId;
    const event = await this.database.inboundEvent.findFirst({
      where: { id: resourceId(id).toLowerCase(), organizationId },
      select: {
        ...eventFields,
        connector: { select: { id: true, name: true, active: true } },
      },
    });
    if (!event) throw new NotFoundException("Integration event was not found.");

    const scope = {
      organizationId,
      connectorId: event.connectorId,
      inboundEventId: event.id,
    };
    const [externalOrderReference, outbox, attemptRecords] = await Promise.all([
      this.database.externalOrderReference.findFirst({
        where: {
          organizationId,
          connectorId: event.connectorId,
          externalOrderId: event.externalOrderId,
          ...(event.status === "RESERVED" ||
          event.status === "INSUFFICIENT_STOCK"
            ? {}
            : { inboundEventId: event.id }),
        },
        select: {
          externalOrderId: true,
          salesOrderId: true,
          salesOrder: { select: { id: true, number: true } },
        },
      }),
      this.database.outboxEvent.findMany({
        where: scope,
        select: outboxFields,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      this.database.integrationAttempt.findMany({
        where: {
          organizationId,
          connectorId: event.connectorId,
          outboxEvent: scope,
        },
        select: attemptFields,
        orderBy: [...newestFirst],
        take: 21,
      }),
    ]);
    const attempts = attemptRecords.slice(0, 20).map((attempt) => ({
      ...attempt,
      status: attemptStatuses.has(attempt.status) ? attempt.status : "UNKNOWN",
      code: safeCode(attempt.code, attemptCodes),
    }));

    return {
      ...publicEvent(event),
      externalOrderReference,
      outbox: outbox.map((operation) => {
        const eligibility = recoveryEligibility(
          operation,
          event.status,
          event.connector.active,
        );
        const { lastError, recoveries, ...publicOperation } = operation;
        return {
          ...publicOperation,
          lastError: safeCode(lastError, attemptCodes),
          recoveryEligibility: eligibility,
          canRecover:
            eligibility === "ELIGIBLE" && canManageIntegrations(principal),
          recoveryHistory: recoveries,
        };
      }),
      attempts,
      attemptHistoryTruncated: attemptRecords.length > attempts.length,
    };
  }
}
