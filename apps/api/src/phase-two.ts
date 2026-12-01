import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { setTimeout as delay } from "node:timers/promises";
import type { SessionPrincipal } from "./auth/index.js";
import type { Database } from "./database.js";
import { Prisma } from "./generated/prisma/client.js";

type Transaction = Prisma.TransactionClient;
type Reference = { id: string; archivedAt: Date | null };

export function assertPurchasingWrite(principal: SessionPrincipal): void {
  if (!["OWNER", "ADMIN", "INVENTORY_MANAGER"].includes(principal.role)) {
    throw new ForbiddenException();
  }
}

export function assertExpectedOrganization(
  principal: SessionPrincipal,
  header: unknown,
): void {
  if (header !== principal.organizationId) throw new ConflictException();
}

export async function lockPurchaseOrder(
  tx: Transaction,
  organizationId: string,
  id: string,
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM purchase_orders
    WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
    FOR UPDATE
  `;
  if (rows.length !== 1) throw new NotFoundException();
}

function requireActive(rows: Reference[], expected: number): void {
  if (rows.length !== expected) throw new NotFoundException();
  if (rows.some((row) => row.archivedAt !== null))
    throw new ConflictException();
}

export async function lockPurchasingReferences(
  tx: Transaction,
  organizationId: string,
  {
    supplierId,
    warehouseId,
    skuIds,
  }: { supplierId: string; warehouseId: string; skuIds: readonly string[] },
): Promise<void> {
  const supplier = await tx.$queryRaw<Reference[]>`
    SELECT id, archived_at AS "archivedAt" FROM suppliers
    WHERE organization_id = ${organizationId}::uuid AND id = ${supplierId}::uuid
    FOR SHARE
  `;
  requireActive(supplier, 1);
  const warehouse = await tx.$queryRaw<Reference[]>`
    SELECT id, archived_at AS "archivedAt" FROM warehouses
    WHERE organization_id = ${organizationId}::uuid AND id = ${warehouseId}::uuid
    FOR SHARE
  `;
  requireActive(warehouse, 1);
  if (skuIds.length === 0) throw new ConflictException();
  const ids = [...new Set(skuIds)];
  const skus = await tx.$queryRaw<Reference[]>`
    SELECT id, archived_at AS "archivedAt" FROM skus
    WHERE organization_id = ${organizationId}::uuid
      AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY id FOR SHARE
  `;
  requireActive(skus, ids.length);
}

function errorCodes(error: unknown) {
  if (typeof error !== "object" || error === null) return {};
  const { code, meta } = error as {
    code?: string;
    meta?: {
      code?: string;
      driverAdapterError?: { cause?: { originalCode?: string } };
    };
  };
  return {
    code,
    sql: meta?.driverAdapterError?.cause?.originalCode ?? meta?.code,
  };
}

const catalogTables = {
  skus: Prisma.sql`skus`,
  warehouses: Prisma.sql`warehouses`,
  suppliers: Prisma.sql`suppliers`,
} as const;

export async function assertCatalogReferenceCanArchive(
  tx: Transaction,
  organizationId: string,
  resource: keyof typeof catalogTables,
  id: string,
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM ${catalogTables[resource]}
    WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
    FOR UPDATE
  `;
  if (rows.length !== 1) throw new NotFoundException();

  const scope =
    resource === "skus"
      ? { lines: { some: { skuId: id } } }
      : resource === "warehouses"
        ? { warehouseId: id }
        : { supplierId: id };
  const order = await tx.purchaseOrder.findFirst({
    where: {
      organizationId,
      status: { in: ["SUBMITTED", "PARTIALLY_RECEIVED"] },
      ...scope,
    },
    select: { id: true },
  });
  if (order)
    throw new ConflictException("An open purchase order uses this record.");
  if (resource === "suppliers") return;
  const salesOrder = await tx.salesOrder.findFirst({
    where: {
      organizationId,
      status: "RESERVED",
      ...(resource === "skus"
        ? { lines: { some: { skuId: id } } }
        : { warehouseId: id }),
    },
    select: { id: true },
  });
  if (salesOrder)
    throw new ConflictException("A reserved sales order uses this record.");
}

export async function purchaseTransaction<T>(
  db: Database,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db.$transaction(work, {
        isolationLevel: "ReadCommitted",
        maxWait: 3000,
        timeout: 8000,
      });
    } catch (error) {
      const { code, sql } = errorCodes(error);
      if (code === "P2020" || sql === "22003") throw new ConflictException();
      if (code === "P2028" || sql === "57014" || sql === "55P03") {
        throw new ServiceUnavailableException();
      }
      if (code !== "P2034" && sql !== "40001" && sql !== "40P01") throw error;
      if (attempt < 2) await delay(30 * (attempt + 1));
    }
  }
  throw new ServiceUnavailableException();
}
