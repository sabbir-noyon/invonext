import { randomBytes } from "node:crypto";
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
import type { DraftValues, OrderListOptions } from "./input.js";

const referenceSelect = { id: true, name: true } as const;
const summarySelect = {
  id: true,
  number: true,
  status: true,
  supplierId: true,
  warehouseId: true,
  currency: true,
  supplier: { select: referenceSelect },
  warehouse: { select: referenceSelect },
  createdAt: true,
  updatedAt: true,
} as const;
const detailSelect = {
  ...summarySelect,
  lines: {
    orderBy: { skuId: "asc" },
    select: {
      id: true,
      skuId: true,
      sku: { select: { ...referenceSelect, code: true } },
      orderedQuantity: true,
      receivedQuantity: true,
      unitCostMinor: true,
    },
  },
} as const;

type Transaction = Prisma.TransactionClient;
type Action = "create" | "update" | "submit" | "cancel";

async function findOrder(tx: Transaction, organizationId: string, id: string) {
  const order = await tx.purchaseOrder.findFirst({
    where: { organizationId, id },
    select: detailSelect,
  });
  if (!order) {
    throw new NotFoundException("Purchase order not found.");
  }
  return order;
}

async function addLines(
  tx: Transaction,
  organizationId: string,
  purchaseOrderId: string,
  lines: DraftValues["lines"],
): Promise<void> {
  await tx.purchaseOrderLine.createMany({
    data: lines.map((line) => ({ ...line, organizationId, purchaseOrderId })),
  });
}

async function audit(
  tx: Transaction,
  { organizationId, userId }: SessionPrincipal,
  id: string,
  action: Action,
): Promise<void> {
  await tx.auditRecord.create({
    data: {
      organizationId,
      actorUserId: userId,
      action: `purchase_order.${action}`,
      entityType: "purchase_order",
      entityId: id,
    },
  });
}

@Injectable()
export class PurchaseService {
  constructor(private readonly db: Database) {}

  async list(
    { organizationId }: SessionPrincipal,
    { q, status, warehouseId, page, limit }: OrderListOptions,
  ) {
    const query = q?.replace(/[\\%_]/g, (character) => "\\" + character);
    const match = query
      ? { contains: query, mode: "insensitive" as const }
      : undefined;
    const where: Prisma.PurchaseOrderWhereInput = {
      organizationId,
      warehouseId,
      status: status === "all" ? undefined : status,
      OR: match
        ? [
            { number: match },
            { supplier: { name: match } },
            { warehouse: { name: match } },
          ]
        : undefined,
    };
    const [items, total] = await this.db.$transaction(
      [
        this.db.purchaseOrder.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (page - 1) * limit,
          take: limit,
          select: summarySelect,
        }),
        this.db.purchaseOrder.count({ where }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    return { items, page, limit, total };
  }

  detail({ organizationId }: SessionPrincipal, id: string) {
    return this.db.$transaction((tx) => findOrder(tx, organizationId, id), {
      isolationLevel: "RepeatableRead",
    });
  }

  create(
    principal: SessionPrincipal,
    { supplierId, warehouseId, currency, lines }: DraftValues,
  ) {
    assertPurchasingWrite(principal);
    const { organizationId } = principal;
    const number = `PO-${randomBytes(8).toString("hex").toUpperCase()}`;

    return purchaseTransaction(this.db, async (tx) => {
      await lockPurchasingReferences(tx, organizationId, {
        supplierId,
        warehouseId,
        skuIds: lines.map(({ skuId }) => skuId),
      });
      const { id } = await tx.purchaseOrder.create({
        data: {
          organizationId,
          supplierId,
          warehouseId,
          currency,
          number,
          status: "DRAFT",
        },
        select: { id: true },
      });
      await addLines(tx, organizationId, id, lines);
      await audit(tx, principal, id, "create");
      return findOrder(tx, organizationId, id);
    });
  }

  update(
    principal: SessionPrincipal,
    id: string,
    { supplierId, warehouseId, currency, lines }: DraftValues,
  ) {
    assertPurchasingWrite(principal);
    const { organizationId } = principal;

    return purchaseTransaction(this.db, async (tx) => {
      await lockPurchaseOrder(tx, organizationId, id);
      const order = await findOrder(tx, organizationId, id);
      if (
        order.status !== "DRAFT" ||
        order.lines.some(({ receivedQuantity }) => receivedQuantity > 0)
      ) {
        throw new ConflictException("Only an unreceived draft can be edited.");
      }
      await lockPurchasingReferences(tx, organizationId, {
        supplierId,
        warehouseId,
        skuIds: lines.map(({ skuId }) => skuId),
      });
      await tx.purchaseOrder.update({
        where: { id, organizationId },
        data: { supplierId, warehouseId, currency },
      });
      await tx.purchaseOrderLine.deleteMany({
        where: { organizationId, purchaseOrderId: id },
      });
      await addLines(tx, organizationId, id, lines);
      await audit(tx, principal, id, "update");
      return findOrder(tx, organizationId, id);
    });
  }

  transition(
    principal: SessionPrincipal,
    id: string,
    action: "submit" | "cancel",
  ) {
    assertPurchasingWrite(principal);
    const { organizationId } = principal;

    return purchaseTransaction(this.db, async (tx) => {
      await lockPurchaseOrder(tx, organizationId, id);
      const order = await findOrder(tx, organizationId, id);
      const { status, supplierId, warehouseId, lines } = order;
      if (
        (status !== "DRAFT" &&
          !(action === "cancel" && status === "SUBMITTED")) ||
        lines.some(({ receivedQuantity }) => receivedQuantity > 0)
      ) {
        throw new ConflictException(
          "This purchase order cannot make that transition.",
        );
      }
      if (action === "submit") {
        if (lines.length === 0) {
          throw new ConflictException(
            "A purchase order must have lines before submission.",
          );
        }
        await lockPurchasingReferences(tx, organizationId, {
          supplierId,
          warehouseId,
          skuIds: lines.map(({ skuId }) => skuId),
        });
      }
      await tx.purchaseOrder.update({
        where: { id, organizationId },
        data: { status: action === "submit" ? "SUBMITTED" : "CANCELLED" },
      });
      await audit(tx, principal, id, action);
      return findOrder(tx, organizationId, id);
    });
  }
}
