import { createHash } from "node:crypto";
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { SessionPrincipal } from "../auth/index.js";
import { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import {
  assertPurchasingWrite,
  lockPurchaseOrder,
  lockPurchasingReferences,
  purchaseTransaction,
} from "../phase-two.js";
import type { PageOptions, ReceiptLineInput, StockOptions } from "./input.js";

const warehouseSummary = { id: true, name: true } as const;
const skuSummary = { id: true, code: true, name: true } as const;
const receiptSelect = {
  id: true,
  purchaseOrderId: true,
  createdAt: true,
  lines: {
    orderBy: { purchaseOrderLineId: "asc" },
    select: {
      id: true,
      purchaseOrderLineId: true,
      skuId: true,
      quantity: true,
    },
  },
} as const;

const balanceSelect = {
  warehouseId: true,
  skuId: true,
  warehouse: { select: warehouseSummary },
  sku: { select: skuSummary },
  onHand: true,
  reserved: true,
  updatedAt: true,
} as const;

const movementSelect = {
  id: true,
  warehouseId: true,
  skuId: true,
  warehouse: { select: warehouseSummary },
  sku: { select: skuSummary },
  type: true,
  quantity: true,
  createdAt: true,
  receiptLine: { select: { receiptId: true, purchaseOrderId: true } },
  fulfillmentReservation: { select: { id: true, salesOrderId: true } },
  adjustment: { select: { id: true, quantity: true, reason: true } },
} as const;

type Transaction = Prisma.TransactionClient;
type Receipt = Prisma.GoodsReceiptGetPayload<{ select: typeof receiptSelect }>;
type CreatedReceipt = { receipt: Receipt; replayed: boolean };

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function paginate({ page, limit }: PageOptions) {
  return { skip: (page - 1) * limit, take: limit };
}

function stockScope(
  organizationId: string,
  { warehouseId, skuId, q }: StockOptions,
) {
  const escaped = q?.replace(/[\\%_]/g, (character) => "\\" + character);
  const match = escaped
    ? { contains: escaped, mode: "insensitive" as const }
    : undefined;
  return {
    organizationId,
    warehouseId,
    skuId,
    OR: match
      ? [
          { warehouse: { name: match } },
          { sku: { code: match } },
          { sku: { name: match } },
        ]
      : undefined,
  };
}

async function lockReceiptKey(
  tx: Transaction,
  organizationId: string,
  key: string,
) {
  const lockKey = "invonext.goods-receipt:" + organizationId + ":" + key;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
}

async function incrementStock(
  tx: Transaction,
  organizationId: string,
  warehouseId: string,
  skuId: string,
  quantity: number,
) {
  await tx.$executeRaw`
    INSERT INTO stock_balances (organization_id, warehouse_id, sku_id, on_hand, reserved, updated_at)
    VALUES (${organizationId}::uuid, ${warehouseId}::uuid, ${skuId}::uuid, ${quantity}::integer, 0, clock_timestamp())
    ON CONFLICT (organization_id, warehouse_id, sku_id) DO UPDATE
    SET on_hand = stock_balances.on_hand + EXCLUDED.on_hand,
        updated_at = clock_timestamp()
  `;
}

@Injectable()
export class InventoryService {
  constructor(private readonly db: Database) {}

  postReceipt(
    principal: SessionPrincipal,
    purchaseOrderId: string,
    key: string,
    input: ReceiptLineInput[],
  ): Promise<CreatedReceipt> {
    assertPurchasingWrite(principal);

    const { organizationId, userId } = principal;
    const lines = [...input].sort((a, b) =>
      compareIds(a.purchaseOrderLineId, b.purchaseOrderLineId),
    );
    const requestHash = createHash("sha256")
      .update(JSON.stringify({ purchaseOrderId, lines }))
      .digest("hex");

    return purchaseTransaction(this.db, async (tx) => {
      await lockReceiptKey(tx, organizationId, key);
      const existing = await tx.goodsReceipt.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId,
            idempotencyKey: key,
          },
        },
        select: { ...receiptSelect, requestHash: true },
      });
      if (existing) {
        const { requestHash: storedHash, ...receipt } = existing;
        if (storedHash !== requestHash) {
          throw new ConflictException(
            "The idempotency key belongs to a different receipt request.",
          );
        }
        return { receipt, replayed: true };
      }

      await lockPurchaseOrder(tx, organizationId, purchaseOrderId);
      const where = {
        organizationId_id: { organizationId, id: purchaseOrderId },
      };
      const order = await tx.purchaseOrder.findUnique({
        where,
        select: {
          status: true,
          supplierId: true,
          warehouseId: true,
          lines: {
            select: {
              id: true,
              skuId: true,
              orderedQuantity: true,
              receivedQuantity: true,
            },
          },
        },
      });
      if (!order) {
        throw new NotFoundException("Purchase order not found.");
      }
      if (
        order.status !== "SUBMITTED" &&
        order.status !== "PARTIALLY_RECEIVED"
      ) {
        throw new ConflictException(
          "The purchase order cannot receive stock in its current state.",
        );
      }

      const orderedLines = new Map(order.lines.map((line) => [line.id, line]));
      const requested = new Map(
        lines.map((line) => [line.purchaseOrderLineId, line.quantity]),
      );
      const accepted = lines.map((line) => {
        const orderLine = orderedLines.get(line.purchaseOrderLineId);
        if (
          !orderLine ||
          line.quantity > orderLine.orderedQuantity - orderLine.receivedQuantity
        ) {
          throw new ConflictException(
            "A receipt line is outside the remaining purchase order quantities.",
          );
        }
        return { ...line, skuId: orderLine.skuId };
      });

      const { supplierId, warehouseId } = order;
      await lockPurchasingReferences(tx, organizationId, {
        supplierId,
        warehouseId,
        skuIds: order.lines.map((line) => line.skuId),
      });

      const { id: receiptId } = await tx.goodsReceipt.create({
        data: {
          organizationId,
          purchaseOrderId,
          warehouseId,
          actorUserId: userId,
          idempotencyKey: key,
          requestHash,
        },
        select: { id: true },
      });
      const receiptLines = await tx.goodsReceiptLine.createManyAndReturn({
        data: accepted.map((line) => ({
          ...line,
          organizationId,
          purchaseOrderId,
          warehouseId,
          receiptId,
        })),
        select: { id: true, skuId: true, quantity: true },
      });
      await tx.stockMovement.createMany({
        data: receiptLines.map(({ id: receiptLineId, skuId, quantity }) => ({
          organizationId,
          warehouseId,
          skuId,
          receiptLineId,
          type: "RECEIPT",
          quantity,
        })),
      });

      const increments = new Map<string, number>();
      for (const { purchaseOrderLineId, skuId, quantity } of accepted) {
        const update = await tx.purchaseOrderLine.updateMany({
          where: { organizationId, purchaseOrderId, id: purchaseOrderLineId },
          data: { receivedQuantity: { increment: quantity } },
        });
        if (update.count !== 1) {
          throw new ConflictException(
            "A purchase order line changed during receipt posting.",
          );
        }
        increments.set(skuId, (increments.get(skuId) ?? 0) + quantity);
      }
      for (const [skuId, quantity] of [...increments].sort(([a], [b]) =>
        compareIds(a, b),
      )) {
        await incrementStock(tx, organizationId, warehouseId, skuId, quantity);
      }

      const completed = order.lines.every(
        ({ id, orderedQuantity, receivedQuantity }) =>
          receivedQuantity + (requested.get(id) ?? 0) === orderedQuantity,
      );
      await tx.purchaseOrder.update({
        where,
        data: { status: completed ? "RECEIVED" : "PARTIALLY_RECEIVED" },
      });
      await tx.auditRecord.create({
        data: {
          organizationId,
          actorUserId: userId,
          action: "goods_receipt.create",
          entityType: "goods_receipt",
          entityId: receiptId,
        },
      });
      const receipt = await tx.goodsReceipt.findFirstOrThrow({
        where: { organizationId, id: receiptId },
        select: receiptSelect,
      });
      return { receipt, replayed: false };
    });
  }

  listReceipts(
    { organizationId }: SessionPrincipal,
    purchaseOrderId: string,
    options: PageOptions,
  ) {
    return this.db.$transaction(
      async (tx) => {
        const order = await tx.purchaseOrder.findUnique({
          where: { organizationId_id: { organizationId, id: purchaseOrderId } },
          select: { id: true },
        });
        if (!order) {
          throw new NotFoundException("Purchase order not found.");
        }
        const where = { organizationId, purchaseOrderId };
        const items = await tx.goodsReceipt.findMany({
          ...paginate(options),
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: receiptSelect,
        });
        const total = await tx.goodsReceipt.count({ where });
        return { items, ...options, total };
      },
      { isolationLevel: "RepeatableRead" },
    );
  }

  async listBalances(
    { organizationId }: SessionPrincipal,
    options: StockOptions,
  ) {
    const where = stockScope(organizationId, options);
    const [rows, total] = await this.db.$transaction(
      [
        this.db.stockBalance.findMany({
          ...paginate(options),
          where,
          orderBy: [{ warehouseId: "asc" }, { skuId: "asc" }],
          select: balanceSelect,
        }),
        this.db.stockBalance.count({ where }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    const items = rows.map((row) => ({
      ...row,
      available: row.onHand - row.reserved,
    }));
    return { items, page: options.page, limit: options.limit, total };
  }

  async listMovements(
    { organizationId }: SessionPrincipal,
    options: StockOptions,
  ) {
    const where = stockScope(organizationId, options);
    const [items, total] = await this.db.$transaction(
      [
        this.db.stockMovement.findMany({
          ...paginate(options),
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: movementSelect,
        }),
        this.db.stockMovement.count({ where }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    return {
      items: items.map((item) => {
        if (item.type === "ADJUSTMENT" && !item.adjustment) {
          throw new Error("The stock adjustment movement has no source.");
        }
        return {
          ...item,
          delta:
            item.adjustment?.quantity ??
            (item.type === "FULFILLMENT" ? -item.quantity : item.quantity),
        };
      }),
      page: options.page,
      limit: options.limit,
      total,
    };
  }
}
