import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "../auth/index.js";
import { resourceId } from "../business/input.js";
import { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import {
  assertExpectedOrganization,
  purchaseTransaction,
} from "../phase-two.js";
import { idempotencyKey } from "../inventory/input.js";
import { lockSalesReferences } from "../sales/common.js";
import { partnerTokenPattern } from "./contract.js";
import { openConnectorSecret } from "./credentials.js";

const processErrors = new Set(["PROCESS_ERROR", "LEASE_EXPIRED"]);
const acknowledgementErrors = new Set([
  "ACK_REJECTED",
  "ACK_UNAVAILABLE",
  "CONNECTOR_INACTIVE",
  "ACK_SECRET_UNAVAILABLE",
]);

export function canManageIntegrations({ role }: SessionPrincipal) {
  return role === "OWNER" || role === "ADMIN";
}

type RecoveryState = {
  kind: "PROCESS" | "ACK";
  generation: number;
  attempts: number;
  deliveryUncertain: boolean;
  failedAt: Date | null;
  completedAt: Date | null;
  lastError: string | null;
};

export function recoveryEligibility(
  state: RecoveryState,
  eventStatus: string,
  connectorActive: boolean,
) {
  if (
    state.completedAt ||
    !state.failedAt ||
    !state.lastError ||
    state.attempts < 1
  )
    return "NOT_TERMINAL_FAILURE";
  if (state.kind === "ACK" && state.deliveryUncertain)
    return "DELIVERY_UNCERTAIN";
  if (state.generation > 0) return "MANUAL_LIMIT";
  if (!connectorActive) return "CONNECTOR_INACTIVE";
  if (state.kind === "PROCESS")
    return eventStatus === "PENDING" && processErrors.has(state.lastError)
      ? "ELIGIBLE"
      : "BUSINESS_OUTCOME";
  return eventStatus !== "PENDING" && acknowledgementErrors.has(state.lastError)
    ? "ELIGIBLE"
    : "BUSINESS_OUTCOME";
}

const recoverySelect = {
  id: true,
  outboxEventId: true,
  generation: true,
  createdAt: true,
} as const;

function inputFields(input: unknown, names: string[]): Record<string, unknown> {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    Object.keys(input).length !== names.length ||
    !names.every((name) => Object.hasOwn(input, name))
  )
    throw new BadRequestException("Unexpected integration request fields.");
  return input as Record<string, unknown>;
}

async function assertCurrentManager(
  tx: Prisma.TransactionClient,
  principal: SessionPrincipal,
) {
  const rows = await tx.$queryRaw<{ role: string }[]>`
    SELECT role::text AS role FROM memberships
    WHERE organization_id = ${principal.organizationId}::uuid
      AND user_id = ${principal.userId}::uuid
    FOR SHARE
  `;
  if (!["OWNER", "ADMIN"].includes(rows[0]?.role ?? ""))
    throw new ForbiddenException();
}

@ApiTags("Integrations")
@ApiCookieAuth("session")
@ApiHeader({ name: "X-InvoNext-Organization", required: true })
@UseGuards(SessionGuard)
@Controller("integrations")
export class IntegrationRecoveryController {
  constructor(private readonly database: Database) {}

  @Post("outbox/:id/recovery")
  @HttpCode(200)
  @ApiOperation({
    summary: "Schedule one additional bounded cycle for an eligible failure",
  })
  @ApiHeader({ name: "Idempotency-Key", required: true })
  @ApiBody({
    schema: {
      type: "object",
      required: ["reason"],
      additionalProperties: false,
      properties: { reason: { type: "string", minLength: 1, maxLength: 500 } },
    },
  })
  recover(
    @Principal() principal: SessionPrincipal,
    @Headers("x-invonext-organization") expected: unknown,
    @Headers("idempotency-key") header: unknown,
    @Param("id") value: unknown,
    @Body() input: unknown,
  ) {
    if (!canManageIntegrations(principal)) throw new ForbiddenException();
    assertExpectedOrganization(principal, expected);
    const key = idempotencyKey(header);
    const id = resourceId(value).toLowerCase();
    const { reason: raw } = inputFields(input, ["reason"]);
    if (
      typeof raw !== "string" ||
      !raw.trim() ||
      raw.trim().length > 500 ||
      /\p{Cc}/u.test(raw)
    )
      throw new BadRequestException(
        "Enter a recovery reason of up to 500 characters.",
      );
    const reason = raw.trim();
    const { organizationId, userId } = principal;

    return purchaseTransaction(this.database, async (tx) => {
      await assertCurrentManager(tx, principal);
      const lock = `invonext.integration-recovery:${organizationId}:${key}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))::text`;
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM outbox_events
        WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE
      `;
      if (!locked.length) throw new NotFoundException();
      const prior = await tx.integrationRecovery.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId,
            idempotencyKey: key,
          },
        },
        select: { ...recoverySelect, actorUserId: true, reason: true },
      });
      if (prior) {
        if (
          prior.outboxEventId !== id ||
          prior.actorUserId !== userId ||
          prior.reason !== reason
        )
          throw new ConflictException(
            "The idempotency key belongs to a different recovery request.",
          );
        const { id: recoveryId, outboxEventId, generation, createdAt } = prior;
        const recovery = {
          id: recoveryId,
          outboxEventId,
          generation,
          createdAt,
        };
        return { recovery, replayed: true };
      }
      const state = await tx.outboxEvent.findUniqueOrThrow({
        where: { id },
        select: {
          kind: true,
          generation: true,
          failedAt: true,
          completedAt: true,
          lastError: true,
          deliveryUncertain: true,
          attempts: true,
          connectorId: true,
          inboundEvent: { select: { status: true } },
        },
      });
      const connector = await tx.$queryRaw<
        { active: boolean; secretBox: string }[]
      >`
        SELECT active, secret_box AS "secretBox" FROM integration_connectors
        WHERE organization_id = ${organizationId}::uuid AND id = ${state.connectorId}::uuid
        FOR SHARE
      `;
      const eligibility = recoveryEligibility(
        state,
        state.inboundEvent.status,
        connector[0]?.active === true,
      );
      if (eligibility === "DELIVERY_UNCERTAIN")
        throw new ConflictException(
          "Delivery is unconfirmed. Verify the stable acknowledgement with the partner before taking action.",
        );
      if (eligibility !== "ELIGIBLE" || !state.lastError || !state.failedAt)
        throw new ConflictException(
          "This operation is ineligible for another recovery cycle.",
        );
      if (state.kind === "ACK") {
        try {
          openConnectorSecret(connector[0].secretBox, state.connectorId).fill(
            0,
          );
        } catch {
          throw new ConflictException(
            "An active connector credential is required for acknowledgement recovery.",
          );
        }
      }
      const recovery = await tx.integrationRecovery.create({
        data: {
          organizationId,
          connectorId: state.connectorId,
          outboxEventId: id,
          actorUserId: userId,
          generation: 1,
          idempotencyKey: key,
          reason,
          previousError: state.lastError,
          previousFailedAt: state.failedAt,
        },
        select: recoverySelect,
      });
      await tx.outboxEvent.update({
        where: { id },
        data: {
          generation: 1,
          cycleStartAttempt: state.attempts,
          failedAt: null,
          lastError: null,
          availableAt: recovery.createdAt,
        },
      });
      await tx.auditRecord.create({
        data: {
          organizationId,
          actorUserId: userId,
          entityId: recovery.id,
          action: "integration.recovery.schedule",
          entityType: "integration_recovery",
        },
      });
      return { recovery, replayed: false };
    });
  }

  @Put("connectors/:id/mappings")
  @HttpCode(200)
  @ApiOperation({
    summary: "Bind an unassigned external SKU to an active organization SKU",
  })
  @ApiBody({
    schema: {
      type: "object",
      required: ["externalSku", "skuId"],
      additionalProperties: false,
      properties: {
        externalSku: { type: "string", pattern: partnerTokenPattern.source },
        skuId: { type: "string", format: "uuid" },
      },
    },
  })
  mapping(
    @Principal() principal: SessionPrincipal,
    @Headers("x-invonext-organization") expected: unknown,
    @Param("id") value: unknown,
    @Body() input: unknown,
  ) {
    if (!canManageIntegrations(principal)) throw new ForbiddenException();
    assertExpectedOrganization(principal, expected);
    const { externalSku, skuId: skuValue } = inputFields(input, [
      "externalSku",
      "skuId",
    ]);
    if (
      typeof externalSku !== "string" ||
      !partnerTokenPattern.test(externalSku)
    )
      throw new BadRequestException("Enter a valid external SKU.");
    const skuId = resourceId(skuValue).toLowerCase();
    const connectorId = resourceId(value).toLowerCase();
    const { organizationId, userId } = principal;
    return purchaseTransaction(this.database, async (tx) => {
      await assertCurrentManager(tx, principal);
      const lock = `invonext.integration-mapping:${organizationId}:${connectorId}:${externalSku}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))::text`;
      const [connector] = await tx.$queryRaw<
        { active: boolean; warehouseId: string }[]
      >`
        SELECT active, warehouse_id AS "warehouseId" FROM integration_connectors
        WHERE organization_id = ${organizationId}::uuid AND id = ${connectorId}::uuid
        FOR SHARE
      `;
      if (!connector) throw new NotFoundException();
      if (!connector.active)
        throw new ConflictException("The connector is inactive.");
      await lockSalesReferences(tx, organizationId, connector.warehouseId, [
        skuId,
      ]);
      const scope = { organizationId, connectorId, externalSku };
      const existing = await tx.externalSkuReference.findUnique({
        where: { organizationId_connectorId_externalSku: scope },
        select: { skuId: true },
      });
      if (existing && existing.skuId !== skuId)
        throw new ConflictException("This external SKU already has a mapping.");
      if (!existing) {
        await tx.externalSkuReference.create({ data: { ...scope, skuId } });
        await tx.auditRecord.create({
          data: {
            organizationId,
            actorUserId: userId,
            entityId: connectorId,
            action: "integration.mapping.create",
            entityType: "integration_connector",
          },
        });
      }
      return { connectorId, externalSku, skuId, replayed: Boolean(existing) };
    });
  }
}
