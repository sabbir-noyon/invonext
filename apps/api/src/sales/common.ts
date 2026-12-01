import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { SessionPrincipal } from "../auth/index.js";
import { Prisma } from "../generated/prisma/client.js";

type Transaction = Prisma.TransactionClient;
type Reference = { id: string; archivedAt: Date | null };

export const insufficientStockMessage =
  "Insufficient available stock to reserve this order.";

export class InsufficientStockException extends ConflictException {
  constructor() {
    super(insufficientStockMessage);
  }
}

export function assertSalesWrite(principal: SessionPrincipal): void {
  if (!["OWNER", "ADMIN", "ORDER_OPERATOR"].includes(principal.role))
    throw new ForbiddenException();
}

export async function lockSalesOrder(
  tx: Transaction,
  organizationId: string,
  id: string,
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM sales_orders
    WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
    FOR UPDATE
  `;
  if (rows.length !== 1) throw new NotFoundException();
}

function requireActive(rows: Reference[], expected: number): void {
  if (rows.length !== expected) throw new NotFoundException();
  if (rows.some(({ archivedAt }) => archivedAt !== null))
    throw new ConflictException();
}

export async function lockSalesReferences(
  tx: Transaction,
  organizationId: string,
  warehouseId: string,
  skuIds: readonly string[],
): Promise<void> {
  const warehouse = await tx.$queryRaw<Reference[]>`
    SELECT id, archived_at AS "archivedAt" FROM warehouses
    WHERE organization_id = ${organizationId}::uuid AND id = ${warehouseId}::uuid
    FOR SHARE
  `;
  requireActive(warehouse, 1);
  const skus = await tx.$queryRaw<Reference[]>`
    SELECT id, archived_at AS "archivedAt" FROM skus
    WHERE organization_id = ${organizationId}::uuid
      AND id IN (${Prisma.join(skuIds.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY id FOR SHARE
  `;
  requireActive(skus, skuIds.length);
}
