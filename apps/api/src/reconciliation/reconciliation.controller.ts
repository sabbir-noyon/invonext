import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiCookieAuth,
  ApiHeader,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "../auth/index.js";
import { resourceId } from "../business/input.js";
import { Database } from "../database.js";
import { assertExpectedOrganization } from "../phase-two.js";
import {
  integrationFindings,
  inventoryFindings,
  type Finding,
} from "./findings.js";
import {
  graceSeconds,
  integrationCounts,
  integrationPage,
} from "./integration.js";
import { inventoryPage } from "./inventory.js";

type Scope = "inventory" | "integration";

function requireRead(principal: SessionPrincipal, scope: Scope) {
  if (
    principal.role !== "OWNER" &&
    principal.role !== "ADMIN" &&
    !(scope === "inventory" && principal.role === "INVENTORY_MANAGER")
  ) {
    throw new ForbiddenException("Reconciliation visibility is restricted.");
  }
}

function readOptions(query: unknown, organizationId: string) {
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    throw new BadRequestException("Invalid reconciliation filters.");
  }
  const {
    scope = "inventory",
    limit = "20",
    cursor,
    ...extra
  } = query as Record<string, unknown>;
  if (
    Object.keys(extra).length ||
    (scope !== "inventory" && scope !== "integration") ||
    typeof limit !== "string" ||
    !/^([1-9]|[1-4][0-9]|50)$/.test(limit)
  ) {
    throw new BadRequestException("Invalid reconciliation filters.");
  }
  if (cursor === undefined) return { scope, limit: Number(limit) } as const;
  if (typeof cursor !== "string" || !/^[A-Za-z0-9_-]{1,224}$/.test(cursor)) {
    throw new BadRequestException("Invalid reconciliation cursor.");
  }
  const parts = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  if (parts.length !== 4 || parts[0] !== scope || parts[1] !== organizationId) {
    throw new BadRequestException(
      "The reconciliation cursor does not match the current scope.",
    );
  }
  const id = resourceId(parts[3]);
  if (scope === "inventory") {
    return {
      scope,
      limit: Number(limit),
      inventoryCursor: { warehouseId: resourceId(parts[2]), skuId: id },
    } as const;
  }
  const createdAt = new Date(parts[2]);
  if (
    !Number.isFinite(createdAt.getTime()) ||
    createdAt.toISOString() !== parts[2]
  ) {
    throw new BadRequestException("Invalid reconciliation cursor timestamp.");
  }
  return {
    scope,
    limit: Number(limit),
    integrationCursor: { createdAt, id },
  } as const;
}

function summarize<Row>(
  rows: Row[],
  limit: number,
  scope: Scope,
  organizationId: string,
  checkedAt: Date,
  cursorFor: (row: Row) => string[],
  inspect: (row: Row, now: Date) => Finding[],
) {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const inspections = page.map((row) => inspect(row, checkedAt));
  const mismatched = inspections.filter((items) =>
    items.some(({ state }) => state === "mismatched"),
  ).length;
  const matched = inspections.filter((items) => items.length === 0).length;
  return {
    scope,
    checkedAt,
    graceSeconds: scope === "integration" ? graceSeconds : 0,
    checked: page.length,
    matched,
    mismatched,
    pending: page.length - matched - mismatched,
    nextCursor:
      last && rows.length > limit
        ? Buffer.from(
            [scope, organizationId, ...cursorFor(last)].join("|"),
          ).toString("base64url")
        : null,
    items: inspections.flat(),
  };
}

@ApiTags("Reconciliation")
@ApiCookieAuth("session")
@ApiHeader({
  name: "X-InvoNext-Organization",
  required: true,
  description: "Matches the session's active organization.",
})
@UseGuards(SessionGuard)
@Controller("operations")
export class ReconciliationController {
  constructor(private readonly db: Database) {}

  @Get("reconciliation")
  @Header("Cache-Control", "no-store")
  @ApiQuery({
    name: "scope",
    required: false,
    enum: ["inventory", "integration"],
  })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: 50, default: 20 },
  })
  @ApiQuery({ name: "cursor", required: false, type: String })
  @ApiOkResponse({
    description:
      "One bounded reconciliation page from a repeatable-read snapshot. Counts describe the identities examined on this page.",
  })
  reconcile(
    @Principal() principal: SessionPrincipal,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
    @Query() query: unknown,
  ) {
    assertExpectedOrganization(principal, expectedOrganization);
    const { organizationId } = principal;
    const options = readOptions(query, organizationId);
    requireRead(principal, options.scope);
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL statement_timeout = '2500ms'`;
        const [{ checkedAt }] = await tx.$queryRaw<{ checkedAt: Date }[]>`
        SELECT transaction_timestamp() AS "checkedAt"
      `;
        if (options.scope === "inventory") {
          const rows = await inventoryPage(
            tx,
            organizationId,
            options.limit + 1,
            options.inventoryCursor,
          );
          return summarize(
            rows,
            options.limit,
            options.scope,
            organizationId,
            checkedAt,
            ({ warehouseId, skuId }) => [warehouseId, skuId],
            inventoryFindings,
          );
        }
        const rows = await integrationPage(
          tx,
          organizationId,
          options.limit + 1,
          options.integrationCursor,
        );
        return summarize(
          rows,
          options.limit,
          options.scope,
          organizationId,
          checkedAt,
          ({ createdAt, id }) => [createdAt.toISOString(), id],
          integrationFindings,
        );
      },
      { isolationLevel: "RepeatableRead" },
    );
  }

  @Get("integration-health")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({
    description:
      "Database-sourced outbox counters and inbound receipt outcomes. Live rows span the backlog and terminal/receipt counters use the displayed 24-hour window.",
  })
  health(
    @Principal() principal: SessionPrincipal,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    assertExpectedOrganization(principal, expectedOrganization);
    requireRead(principal, "integration");
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL statement_timeout = '2500ms'`;
        const [{ checkedAt }] = await tx.$queryRaw<{ checkedAt: Date }[]>`
        SELECT transaction_timestamp() AS "checkedAt"
      `;
        return {
          checkedAt,
          graceSeconds,
          ...(await integrationCounts(tx, principal.organizationId, checkedAt)),
        };
      },
      { isolationLevel: "RepeatableRead" },
    );
  }
}
