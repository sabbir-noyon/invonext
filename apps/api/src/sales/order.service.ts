import { randomBytes } from "node:crypto";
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
  lockSalesOrder,
  lockSalesReferences,
} from "./common.js";
import type { SalesDraft, SalesListOptions } from "./order-input.js";

const summarySelect = {
  id: true,
  number: true,
  status: true,
  warehouseId: true,
  warehouse: { select: { id: true, name: true } },
  createdAt: true,
  updatedAt: true,
} as const;
const detailSelect = {
  ...summarySelect,
  lines: {
    orderBy: { skuId: "asc" },
    select: {
      id: true,
      sku: { select: { id: true, code: true, name: true } },
      orderedQuantity: true,
    },
  },
} as const;

async function readDetail(
  tx: Prisma.TransactionClient,
  organizationId: string,
  id: string,
) {
  const order = await tx.salesOrder.findFirst({
    where: { organizationId, id },
    select: detailSelect,
  });
  if (!order) {
    throw new NotFoundException("Sales order not found.");
  }
  const stock = await tx.stockBalance.findMany({
    where: {
      organizationId,
      warehouseId: order.warehouseId,
      skuId: { in: order.lines.map(({ sku }) => sku.id) },
    },
    select: { skuId: true, onHand: true, reserved: true },
  });
  const available = new Map(
    stock.map(({ skuId, onHand, reserved }) => [skuId, onHand - reserved]),
  );
  return {
    ...order,
    lines: order.lines.map((line) => ({
      ...line,
      availableQuantity: available.get(line.sku.id) ?? 0,
    })),
  };
}

async function addLines(
  tx: Prisma.TransactionClient,
  organizationId: string,
  salesOrderId: string,
  lines: SalesDraft["lines"],
): Promise<void> {
  await tx.salesOrderLine.createMany({
    data: lines.map((line) => ({ ...line, organizationId, salesOrderId })),
  });
}

async function audit(
  tx: Prisma.TransactionClient,
  { organizationId, userId }: SessionPrincipal,
  id: string,
  action: "create" | "update",
): Promise<void> {
  await tx.auditRecord.create({
    data: {
      organizationId,
      actorUserId: userId,
      entityId: id,
      entityType: "sales_order",
      action: `sales_order.${action}`,
    },
  });
}

@Injectable()
export class OrderService {
  constructor(private readonly db: Database) {}

  async list(
    { organizationId }: SessionPrincipal,
    { q, status, warehouseId, page, limit }: SalesListOptions,
  ) {
    const query = q?.replace(/[\\%_]/g, (character) => "\\" + character);
    const match = query
      ? { contains: query, mode: "insensitive" as const }
      : undefined;
    const where: Prisma.SalesOrderWhereInput = {
      organizationId,
      warehouseId,
      status: status === "all" ? undefined : status,
      OR: match
        ? [{ number: match }, { warehouse: { name: match } }]
        : undefined,
    };
    const [items, total] = await this.db.$transaction(
      [
        this.db.salesOrder.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (page - 1) * limit,
          take: limit,
          select: summarySelect,
        }),
        this.db.salesOrder.count({ where }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    return { items, page, limit, total };
  }

  detail({ organizationId }: SessionPrincipal, id: string) {
    return this.db.$transaction((tx) => readDetail(tx, organizationId, id), {
      isolationLevel: "RepeatableRead",
    });
  }

  create(principal: SessionPrincipal, { warehouseId, lines }: SalesDraft) {
    assertSalesWrite(principal);
    const { organizationId } = principal;
    const number = `SO-${randomBytes(8).toString("hex").toUpperCase()}`;
    return purchaseTransaction(this.db, async (tx) => {
      await lockSalesReferences(
        tx,
        organizationId,
        warehouseId,
        lines.map(({ skuId }) => skuId),
      );
      const { id } = await tx.salesOrder.create({
        data: { organizationId, warehouseId, number, status: "DRAFT" },
        select: { id: true },
      });
      await addLines(tx, organizationId, id, lines);
      await audit(tx, principal, id, "create");
      return readDetail(tx, organizationId, id);
    });
  }

  update(
    principal: SessionPrincipal,
    id: string,
    { warehouseId, lines }: SalesDraft,
  ) {
    assertSalesWrite(principal);
    const { organizationId } = principal;
    return purchaseTransaction(this.db, async (tx) => {
      await lockSalesOrder(tx, organizationId, id);
      const where = { id, organizationId };
      const order = await tx.salesOrder.findFirst({
        where,
        select: { status: true },
      });
      if (!order) {
        throw new NotFoundException("Sales order not found.");
      }
      if (order.status !== "DRAFT") {
        throw new ConflictException("Only draft sales orders can be edited.");
      }
      await lockSalesReferences(
        tx,
        organizationId,
        warehouseId,
        lines.map(({ skuId }) => skuId),
      );
      await tx.salesOrder.update({ where, data: { warehouseId } });
      await tx.salesOrderLine.deleteMany({
        where: { organizationId, salesOrderId: id },
      });
      await addLines(tx, organizationId, id, lines);
      await audit(tx, principal, id, "update");
      return readDetail(tx, organizationId, id);
    });
  }
}
