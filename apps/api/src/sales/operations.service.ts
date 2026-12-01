import {
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { SessionPrincipal } from "../auth/index.js";
import { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import { purchaseTransaction } from "../phase-two.js";
import {
  assertSalesWrite,
  InsufficientStockException,
  lockSalesOrder,
  lockSalesReferences,
} from "./common.js";

export type SalesAction = "RESERVE" | "FULFILL" | "CANCEL";
type Transaction = Prisma.TransactionClient;
type Page = { page: number; limit: number };

const eventSelect = {
  id: true,
  salesOrderId: true,
  action: true,
  fromStatus: true,
  toStatus: true,
  createdAt: true,
} as const;

const actionAudit = {
  RESERVE: "sales_order.reserve",
  FULFILL: "sales_order.fulfill",
  CANCEL: "sales_order.cancel",
} as const;

const orderSelect = {
  warehouseId: true,
  status: true,
  lines: {
    orderBy: { skuId: "asc" },
    select: { id: true, skuId: true, orderedQuantity: true },
  },
} as const;

type Order = Prisma.SalesOrderGetPayload<{ select: typeof orderSelect }>;
type TransitionState = "RESERVED" | "FULFILLED" | "CANCELLED";

async function lockRequestKey(
  tx: Transaction,
  organizationId: string,
  key: string,
): Promise<void> {
  const lockKey = "invonext.sales-order:" + organizationId + ":" + key;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
}

async function reserve(
  tx: Transaction,
  organizationId: string,
  salesOrderId: string,
  order: Order,
): Promise<TransitionState> {
  if (order.status !== "DRAFT" || order.lines.length === 0) {
    throw new ConflictException(
      "Only a draft with order lines can be reserved.",
    );
  }
  const { warehouseId, lines } = order;
  await lockSalesReferences(
    tx,
    organizationId,
    warehouseId,
    lines.map(({ skuId }) => skuId),
  );

  // The order query sorts SKU IDs in the same ascending order as receiving.
  for (const { skuId, orderedQuantity } of lines) {
    const changed = await tx.$executeRaw`
      UPDATE stock_balances
      SET reserved = reserved + ${orderedQuantity}::integer,
          updated_at = clock_timestamp()
      WHERE organization_id = ${organizationId}::uuid
        AND warehouse_id = ${warehouseId}::uuid
        AND sku_id = ${skuId}::uuid
        AND on_hand - reserved >= ${orderedQuantity}::integer
    `;
    if (changed !== 1) {
      throw new InsufficientStockException();
    }
  }

  await tx.salesReservation.createMany({
    data: lines.map(
      ({ id: salesOrderLineId, skuId, orderedQuantity: quantity }) => ({
        organizationId,
        salesOrderId,
        salesOrderLineId,
        warehouseId,
        skuId,
        quantity,
      }),
    ),
  });
  return "RESERVED";
}

async function finish(
  tx: Transaction,
  organizationId: string,
  salesOrderId: string,
  order: Order,
  action: "FULFILL" | "CANCEL",
): Promise<TransitionState> {
  if (action === "CANCEL" && order.status === "DRAFT") {
    return "CANCELLED";
  }
  if (order.status !== "RESERVED") {
    throw new ConflictException("This order cannot make that transition.");
  }

  const reservations = await tx.salesReservation.findMany({
    where: { organizationId, salesOrderId },
    orderBy: { skuId: "asc" },
    select: {
      id: true,
      salesOrderLineId: true,
      warehouseId: true,
      skuId: true,
      quantity: true,
    },
  });
  const lines = new Map(order.lines.map((line) => [line.id, line]));
  if (
    !reservations.length ||
    reservations.length !== lines.size ||
    reservations.some(({ salesOrderLineId, warehouseId, skuId, quantity }) => {
      const line = lines.get(salesOrderLineId);
      return (
        !line ||
        warehouseId !== order.warehouseId ||
        line.skuId !== skuId ||
        line.orderedQuantity !== quantity
      );
    })
  ) {
    throw new ConflictException("The order reservation is incomplete.");
  }

  for (const { warehouseId, skuId, quantity } of reservations) {
    const physicalDebit = action === "FULFILL" ? quantity : 0;
    const changed = await tx.$executeRaw`
      UPDATE stock_balances
      SET on_hand = on_hand - ${physicalDebit}::integer,
          reserved = reserved - ${quantity}::integer,
          updated_at = clock_timestamp()
      WHERE organization_id = ${organizationId}::uuid
        AND warehouse_id = ${warehouseId}::uuid
        AND sku_id = ${skuId}::uuid
        AND reserved >= ${quantity}::integer
        AND on_hand >= ${physicalDebit}::integer
    `;
    if (changed !== 1) {
      throw new ConflictException("The reserved quantities are unavailable.");
    }
  }

  if (action === "FULFILL") {
    await tx.stockMovement.createMany({
      data: reservations.map(
        ({ id: fulfillmentReservationId, warehouseId, skuId, quantity }) => ({
          organizationId,
          warehouseId,
          skuId,
          fulfillmentReservationId,
          type: "FULFILLMENT",
          quantity,
        }),
      ),
    });
    return "FULFILLED";
  }
  return "CANCELLED";
}

@Injectable()
export class OperationsService {
  constructor(private readonly db: Database) {}

  transition(
    principal: SessionPrincipal,
    salesOrderId: string,
    action: SalesAction,
    key: string,
  ) {
    assertSalesWrite(principal);
    const { organizationId, userId } = principal;
    return purchaseTransaction(this.db, async (tx) => {
      await lockRequestKey(tx, organizationId, key);
      const existing = await tx.salesOrderEvent.findFirst({
        where: { organizationId, idempotencyKey: key },
        select: eventSelect,
      });
      if (existing) {
        if (
          existing.salesOrderId !== salesOrderId ||
          existing.action !== action
        ) {
          throw new ConflictException(
            "The idempotency key belongs to another sales order operation.",
          );
        }
        return existing;
      }

      await lockSalesOrder(tx, organizationId, salesOrderId);
      const where = { id: salesOrderId, organizationId };
      const order = await tx.salesOrder.findFirst({
        where,
        select: orderSelect,
      });
      if (!order) throw new NotFoundException("Sales order not found.");
      const toStatus =
        action === "RESERVE"
          ? await reserve(tx, organizationId, salesOrderId, order)
          : await finish(tx, organizationId, salesOrderId, order, action);

      await tx.salesOrder.update({ where, data: { status: toStatus } });
      const event = await tx.salesOrderEvent.create({
        data: {
          organizationId,
          salesOrderId,
          actorUserId: userId,
          action,
          fromStatus: order.status,
          toStatus,
          idempotencyKey: key,
          createdAt: new Date(),
        },
        select: eventSelect,
      });
      await tx.auditRecord.create({
        data: {
          organizationId,
          actorUserId: userId,
          action: actionAudit[action],
          entityType: "sales_order",
          entityId: salesOrderId,
        },
      });
      return event;
    });
  }

  history(
    { organizationId }: SessionPrincipal,
    salesOrderId: string,
    { page, limit }: Page,
  ) {
    return this.db.$transaction(
      async (tx) => {
        const order = await tx.salesOrder.findFirst({
          where: { organizationId, id: salesOrderId },
          select: { id: true },
        });
        if (!order) throw new NotFoundException("Sales order not found.");

        const where = { organizationId, salesOrderId };
        const items = await tx.salesOrderEvent.findMany({
          where,
          // The enum orders reservation before either mutually exclusive terminal action.
          orderBy: { action: "desc" },
          skip: (page - 1) * limit,
          take: limit,
          select: eventSelect,
        });
        const total = await tx.salesOrderEvent.count({ where });
        return { items, page, limit, total };
      },
      { isolationLevel: "RepeatableRead" },
    );
  }
}
