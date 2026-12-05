import { createHash } from "node:crypto";
import { ConflictException, Injectable } from "@nestjs/common";
import type { SessionPrincipal } from "../auth/index.js";
import { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import { assertPurchasingWrite, purchaseTransaction } from "../phase-two.js";
import { lockSalesReferences } from "../sales/common.js";
import type { AdjustmentInput } from "./input.js";

const adjustmentSelect = {
  id: true,
  warehouseId: true,
  skuId: true,
  quantity: true,
  reason: true,
  createdAt: true,
} as const;

async function changeOnHand(
  tx: Prisma.TransactionClient,
  organizationId: string,
  { warehouseId, skuId, quantity }: AdjustmentInput,
): Promise<void> {
  const changed =
    quantity > 0
      ? await tx.$executeRaw`
        INSERT INTO stock_balances (organization_id, warehouse_id, sku_id, on_hand, reserved, updated_at)
        VALUES (${organizationId}::uuid, ${warehouseId}::uuid, ${skuId}::uuid, ${quantity}::integer, 0, clock_timestamp())
        ON CONFLICT (organization_id, warehouse_id, sku_id) DO UPDATE
        SET on_hand = stock_balances.on_hand + EXCLUDED.on_hand,
            updated_at = clock_timestamp()
        WHERE stock_balances.on_hand <= 2147483647 - EXCLUDED.on_hand
      `
      : await tx.$executeRaw`
        UPDATE stock_balances
        SET on_hand = on_hand + ${quantity}::integer, updated_at = clock_timestamp()
        WHERE organization_id = ${organizationId}::uuid
          AND warehouse_id = ${warehouseId}::uuid
          AND sku_id = ${skuId}::uuid
          AND on_hand - reserved >= ${-quantity}::integer
      `;
  if (changed !== 1) {
    throw new ConflictException(
      "The adjustment would exceed the available stock or quantity limit.",
    );
  }
}

@Injectable()
export class AdjustmentService {
  constructor(private readonly db: Database) {}

  post(principal: SessionPrincipal, key: string, input: AdjustmentInput) {
    assertPurchasingWrite(principal);
    const { organizationId, userId } = principal;
    const { warehouseId, skuId, quantity, reason } = input;
    const requestHash = createHash("sha256")
      .update(JSON.stringify({ warehouseId, skuId, quantity, reason }))
      .digest("hex");
    const lockKey = `invonext.stock-adjustment:${organizationId}:${key}`;

    return purchaseTransaction(this.db, async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
      const saved = await tx.stockAdjustment.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId,
            idempotencyKey: key,
          },
        },
        select: { ...adjustmentSelect, requestHash: true },
      });
      if (saved) {
        const { requestHash: savedHash, ...adjustment } = saved;
        if (savedHash !== requestHash) {
          throw new ConflictException(
            "The idempotency key belongs to a different adjustment request.",
          );
        }
        return { adjustment, replayed: true };
      }

      await lockSalesReferences(tx, organizationId, warehouseId, [skuId]);
      await changeOnHand(tx, organizationId, input);
      const magnitude = Math.abs(quantity);
      const adjustment = await tx.stockAdjustment.create({
        data: {
          organizationId,
          actorUserId: userId,
          idempotencyKey: key,
          requestHash,
          warehouseId,
          skuId,
          quantity,
          magnitude,
          reason,
        },
        select: adjustmentSelect,
      });
      await tx.stockMovement.create({
        data: {
          organizationId,
          warehouseId,
          skuId,
          adjustmentId: adjustment.id,
          quantity: magnitude,
          type: "ADJUSTMENT",
        },
      });
      await tx.auditRecord.create({
        data: {
          organizationId,
          actorUserId: userId,
          entityId: adjustment.id,
          action: "stock_adjustment.create",
          entityType: "stock_adjustment",
        },
      });
      return { adjustment, replayed: false };
    });
  }
}
