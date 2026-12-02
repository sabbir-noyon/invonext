import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import { purchaseTransaction } from "../phase-two.js";
import { lockSalesReferences } from "../sales/common.js";
import { reserveImportedOrder } from "../sales/operations.service.js";
import { readPartnerOrder, type PartnerOrder } from "./contract.js";
import {
  completeLockedClaim,
  lockOutboxClaim,
  type OutboxClaim,
} from "./dispatcher.js";

type Transaction = Prisma.TransactionClient;
type RejectionCode =
  | "INVALID_PAYLOAD"
  | "CONNECTOR_INACTIVE"
  | "SKU_NOT_MAPPED"
  | "DUPLICATE_SKU_MAPPING"
  | "INACTIVE_REFERENCE"
  | "EXTERNAL_ORDER_CONFLICT";

type FinalOutcome =
  | { status: "RESERVED"; salesOrderId: string; outcomeCode: null }
  | {
      status: "INSUFFICIENT_STOCK";
      salesOrderId: string;
      outcomeCode: "INSUFFICIENT_STOCK";
    }
  | { status: "REJECTED"; salesOrderId: null; outcomeCode: RejectionCode };

function rejected(outcomeCode: RejectionCode): FinalOutcome {
  return { status: "REJECTED", salesOrderId: null, outcomeCode };
}

function parseOrder(
  payload: unknown,
  externalOrderId: string,
): PartnerOrder | undefined {
  try {
    const order = readPartnerOrder(payload);
    return order.externalOrderId === externalOrderId ? order : undefined;
  } catch {
    return undefined;
  }
}

function canonicalLines(order: PartnerOrder): string {
  const lines = [...order.lines].sort(
    ({ externalSku: a }, { externalSku: b }) => (a < b ? -1 : a > b ? 1 : 0),
  );
  return JSON.stringify(lines);
}

async function lockExternalOrder(
  tx: Transaction,
  claim: OutboxClaim,
  externalOrderId: string,
) {
  const lockKey =
    "invonext.external-order:" + claim.connectorId + ":" + externalOrderId;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
}

async function importOrder(
  tx: Transaction,
  { organizationId, connectorId, inboundEventId }: OutboxClaim,
  order: PartnerOrder | undefined,
): Promise<FinalOutcome> {
  if (!order) return rejected("INVALID_PAYLOAD");

  const [connector] = await tx.$queryRaw<
    { active: boolean; warehouseId: string }[]
  >`
    SELECT active, warehouse_id AS "warehouseId" FROM integration_connectors
    WHERE organization_id = ${organizationId}::uuid AND id = ${connectorId}::uuid
    FOR SHARE
  `;
  if (!connector?.active) return rejected("CONNECTOR_INACTIVE");

  const references = await tx.externalSkuReference.findMany({
    where: {
      organizationId,
      connectorId,
      externalSku: { in: order.lines.map(({ externalSku }) => externalSku) },
    },
    select: { externalSku: true, skuId: true },
  });
  if (references.length !== order.lines.length)
    return rejected("SKU_NOT_MAPPED");
  const skuByExternal = new Map(
    references.map(({ externalSku, skuId }) => [externalSku, skuId]),
  );
  const lines: { skuId: string; orderedQuantity: number }[] = [];
  const usedSkus = new Set<string>();
  for (const { externalSku, quantity } of order.lines) {
    const skuId = skuByExternal.get(externalSku);
    if (!skuId) return rejected("SKU_NOT_MAPPED");
    if (usedSkus.has(skuId)) return rejected("DUPLICATE_SKU_MAPPING");
    usedSkus.add(skuId);
    lines.push({ skuId, orderedQuantity: quantity });
  }

  const { warehouseId } = connector;
  try {
    await lockSalesReferences(tx, organizationId, warehouseId, [...usedSkus]);
  } catch (error) {
    if (
      error instanceof ConflictException ||
      error instanceof NotFoundException
    ) {
      return rejected("INACTIVE_REFERENCE");
    }
    throw error;
  }

  const imported = await reserveImportedOrder(tx, {
    organizationId,
    connectorId,
    warehouseId,
    lines,
    idempotencyKey: "external-" + inboundEventId,
  });
  return imported.status === "RESERVED"
    ? {
        status: "RESERVED",
        salesOrderId: imported.salesOrderId,
        outcomeCode: null,
      }
    : {
        status: "INSUFFICIENT_STOCK",
        salesOrderId: imported.salesOrderId,
        outcomeCode: "INSUFFICIENT_STOCK",
      };
}

export async function processInboundEvent(
  db: Database,
  claim: OutboxClaim,
): Promise<void> {
  await purchaseTransaction(db, async (tx) => {
    if (!(await lockOutboxClaim(tx, claim))) return;
    const { organizationId, connectorId, inboundEventId } = claim;
    const eventScope = { organizationId, connectorId, id: inboundEventId };
    const event = await tx.inboundEvent.findFirstOrThrow({
      where: { ...eventScope, status: "PENDING" },
      select: { externalOrderId: true, payload: true },
    });
    const order = parseOrder(event.payload, event.externalOrderId);

    await lockExternalOrder(tx, claim, event.externalOrderId);
    const orderScope = {
      organizationId,
      connectorId,
      externalOrderId: event.externalOrderId,
    };
    const prior = await tx.externalOrderReference.findFirst({
      where: orderScope,
      select: {
        inboundEvent: {
          select: { payload: true, status: true, outcomeCode: true },
        },
        salesOrderId: true,
      },
    });

    let final: { status: FinalOutcome["status"]; outcomeCode: string | null };
    if (prior) {
      const earlier = parseOrder(
        prior.inboundEvent.payload,
        event.externalOrderId,
      );
      const { status, outcomeCode } = prior.inboundEvent;
      if (status === "PENDING")
        throw new Error("External order outcome is not ready.");
      final =
        order && earlier && canonicalLines(order) === canonicalLines(earlier)
          ? { status, outcomeCode }
          : rejected("EXTERNAL_ORDER_CONFLICT");
    } else {
      const imported = await importOrder(tx, claim, order);
      await tx.externalOrderReference.create({
        data: {
          ...orderScope,
          inboundEventId,
          salesOrderId: imported.salesOrderId,
        },
      });
      final = imported;
    }

    const updated = await tx.inboundEvent.updateMany({
      where: { ...eventScope, status: "PENDING" },
      data: {
        status: final.status,
        outcomeCode: final.outcomeCode,
        processedAt: new Date(),
      },
    });
    if (updated.count !== 1) throw new Error("Inbound event changed.");
    await tx.outboxEvent.create({
      data: { organizationId, connectorId, inboundEventId, kind: "ACK" },
    });
    await completeLockedClaim(tx, claim, { status: "SUCCEEDED" });
  });
}
