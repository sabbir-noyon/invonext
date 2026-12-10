import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Database } from "../database.js";
import { Prisma } from "../generated/prisma/client.js";
import type { Finding } from "../reconciliation/findings.js";
import { integrationPageStatement } from "../reconciliation/integration.js";
import { inventoryPageStatement } from "../reconciliation/inventory.js";

type Page = {
  checked: number;
  matched: number;
  mismatched: number;
  pending: number;
  nextCursor: string | null;
  items: Finding[];
};

async function stockFixture(db: Database, organizationId: string) {
  const product = await db.product.create({
    data: { organizationId, name: "Fictional reconciliation item" },
  });
  const sku = await db.sku.create({
    data: {
      organizationId,
      productId: product.id,
      name: product.name,
      code: "RECON-01",
    },
  });
  const warehouse = await db.warehouse.create({
    data: { organizationId, name: "Fictional reconciliation warehouse" },
  });
  return { organizationId, warehouseId: warehouse.id, skuId: sku.id };
}

async function verifyPlan(db: Database, label: string, query: Prisma.Sql) {
  type Plan = {
    "Actual Rows": number;
    "Shared Hit Blocks": number;
    "Shared Read Blocks": number;
  };
  const [result] = await db.$queryRaw<
    { "QUERY PLAN": { Plan: Plan; "Execution Time": number }[] }[]
  >`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`;
  const [report] = result["QUERY PLAN"];
  assert.ok(report.Plan["Actual Rows"] <= 2);
  console.log(
    `${label} reconciliation: ${report.Plan["Actual Rows"]} rows, ${report["Execution Time"]} ms, ${report.Plan["Shared Hit Blocks"]} shared blocks hit, ${report.Plan["Shared Read Blocks"]} read.`,
  );
}

/** Run inside the disposable verification suite, using a dedicated fictional Owner. */
export async function verifyReconciliation(
  db: Database,
  base: string,
  organizationId: string,
  cookie: string,
) {
  const fixture = await stockFixture(db, organizationId);
  const otherWarehouse = await db.warehouse.create({
    data: { organizationId, name: "Fictional inconsistent warehouse" },
  });
  const foreign = await db.organization.create({
    data: {
      slug: `recon-${randomUUID()}`,
      name: "Fictional foreign organization",
    },
  });
  const foreignFixture = await stockFixture(db, foreign.id);
  await db.stockBalance.createMany({
    data: [
      { ...fixture, warehouseId: otherWarehouse.id, onHand: 9, reserved: 1 },
      { ...foreignFixture, onHand: 3 },
    ],
  });

  const orphanedOrder = await db.salesOrder.create({
    data: {
      organizationId,
      warehouseId: otherWarehouse.id,
      number: "RECON-MISSING-RESERVATION",
      status: "RESERVED",
    },
  });
  const orphanedLine = await db.salesOrderLine.create({
    data: {
      organizationId,
      salesOrderId: orphanedOrder.id,
      skuId: fixture.skuId,
      orderedQuantity: 1,
    },
  });

  const headers = { Cookie: cookie, "X-InvoNext-Organization": organizationId };
  for (const quantity of [9, -2]) {
    const adjusted = await fetch(base + "/stock/adjustments", {
      method: "POST",
      headers: {
        ...headers,
        Origin: "http://127.0.0.1:3320",
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        warehouseId: fixture.warehouseId,
        skuId: fixture.skuId,
        quantity,
        reason: "Fictional reconciliation fixture",
      }),
    });
    assert.equal(adjusted.status, 201);
    await adjusted.body?.cancel();
  }

  const connector = await db.integrationConnector.create({
    data: {
      organizationId,
      warehouseId: fixture.warehouseId,
      name: "Fictional reconciliation connector",
      active: false,
      secretBox: "RECON_SECRET_CANARY",
    },
  });
  const receiptFields = {
    organizationId,
    connectorId: connector.id,
    fingerprint: "a".repeat(64),
    payload: { privateCanary: "RECON_PAYLOAD_CANARY" },
  };
  const missingIntent = await db.inboundEvent.create({
    data: {
      ...receiptFields,
      externalEventId: "missing",
      externalOrderId: "missing",
    },
  });
  const rejected = await db.inboundEvent.create({
    data: {
      ...receiptFields,
      externalEventId: "rejected",
      externalOrderId: "rejected",
      status: "REJECTED",
      outcomeCode: "CONNECTOR_INACTIVE",
      processedAt: new Date(),
    },
  });
  const scopedOutbox = {
    organizationId,
    connectorId: connector.id,
    inboundEventId: rejected.id,
  };
  await db.externalOrderReference.create({
    data: { ...scopedOutbox, externalOrderId: "rejected" },
  });
  const completed = await db.outboxEvent.create({
    data: {
      ...scopedOutbox,
      kind: "PROCESS",
      attempts: 1,
      completedAt: new Date(),
    },
  });
  const uncertain = await db.outboxEvent.create({
    data: {
      ...scopedOutbox,
      kind: "ACK",
      attempts: 1,
      failedAt: new Date(),
      deliveryUncertain: true,
    },
  });
  await db.integrationAttempt.createMany({
    data: [
      {
        organizationId,
        connectorId: connector.id,
        outboxEventId: completed.id,
        status: "SUCCEEDED",
        number: 1,
      },
      {
        organizationId,
        connectorId: connector.id,
        outboxEventId: uncertain.id,
        status: "FAILED",
        code: "ACK_UNAVAILABLE",
        number: 1,
        deliveryUncertain: true,
      },
    ],
  });
  const received = await db.inboundEvent.create({
    data: {
      ...receiptFields,
      externalEventId: "in-flight",
      externalOrderId: "in-flight",
    },
  });
  await db.outboxEvent.create({
    data: {
      organizationId,
      connectorId: connector.id,
      inboundEventId: received.id,
      kind: "PROCESS",
      availableAt: new Date(Date.now() + 86_400_000),
    },
  });
  const confirmed = await db.inboundEvent.create({
    data: {
      ...receiptFields,
      externalEventId: "confirmed",
      externalOrderId: "confirmed",
      status: "REJECTED",
      outcomeCode: "CONNECTOR_INACTIVE",
      processedAt: new Date(),
    },
  });
  await db.externalOrderReference.create({
    data: {
      ...scopedOutbox,
      inboundEventId: confirmed.id,
      externalOrderId: "confirmed",
    },
  });
  for (const kind of ["PROCESS", "ACK"] as const) {
    const intent = await db.outboxEvent.create({
      data: {
        ...scopedOutbox,
        inboundEventId: confirmed.id,
        kind,
        attempts: 1,
        completedAt: new Date(),
      },
    });
    await db.integrationAttempt.create({
      data: {
        organizationId,
        connectorId: connector.id,
        outboxEventId: intent.id,
        status: "SUCCEEDED",
        number: 1,
      },
    });
  }

  async function read(query: string) {
    const response = await fetch(base + "/operations/reconciliation?" + query, {
      headers,
    });
    assert.equal(response.status, 200);
    return (await response.json()) as Page;
  }
  async function authoritativeState() {
    const where = { organizationId };
    return {
      balances: await db.stockBalance.findMany({
        where,
        orderBy: { warehouseId: "asc" },
      }),
      movements: await db.stockMovement.findMany({
        where,
        orderBy: { id: "asc" },
      }),
      intents: await db.outboxEvent.findMany({ where, orderBy: { id: "asc" } }),
      receipts: await db.inboundEvent.findMany({
        where,
        orderBy: { id: "asc" },
      }),
    };
  }
  const before = await authoritativeState();
  const first = await read("scope=inventory&limit=1");
  assert.ok(first.nextCursor);
  const second = await read(
    "scope=inventory&limit=1&cursor=" + first.nextCursor,
  );
  assert.equal(second.nextCursor, null);
  assert.equal(first.checked + second.checked, 2);
  assert.equal(first.matched + second.matched, 1);
  assert.equal(first.mismatched + second.mismatched, 1);
  const stock = [...first.items, ...second.items];
  assert.ok(
    stock.every(
      (finding) => finding.recordIds.warehouseId === otherWarehouse.id,
    ),
  );
  assert.ok(
    stock.some(
      (finding) =>
        finding.category === "ON_HAND_LEDGER_MISMATCH" &&
        finding.evidence.available === "8",
    ),
  );
  assert.ok(
    stock.some(
      (finding) => finding.category === "RESERVATION_BALANCE_MISMATCH",
    ),
  );

  assert.ok(
    stock.some(
      (finding) =>
        finding.category === "RESERVATION_MISSING" &&
        finding.recordIds.salesOrderLineId === orphanedLine.id,
    ),
  );

  const integration = await read("scope=integration");
  assert.equal(integration.checked, 4);
  assert.equal(integration.matched, 1);
  assert.equal(integration.mismatched, 1);
  assert.equal(integration.pending, 2);
  assert.equal(integration.items.length, 3);
  assert.ok(
    integration.items.some(
      (item) =>
        item.category === "PROCESS_INTENT_MISSING" &&
        item.recordIds.eventId === missingIntent.id,
    ),
  );
  assert.ok(
    integration.items.some(
      (item) =>
        item.category === "ACK_OUTCOME_UNKNOWN" &&
        item.recordIds.outboxId === uncertain.id,
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(integration),
    /RECON_(SECRET|PAYLOAD)_CANARY/,
  );
  assert.ok(
    integration.items.some(
      (item) =>
        item.category === "IN_FLIGHT" &&
        item.state === "pending" &&
        item.recordIds.eventId === received.id,
    ),
  );

  const health = await fetch(base + "/operations/integration-health", {
    headers,
  });
  assert.equal(health.status, 200);
  const { counts } = (await health.json()) as {
    counts: Record<string, number>;
  };
  assert.equal(counts.received, 4);
  assert.equal(counts.businessRejected, 2);
  assert.equal(counts.completed, 3);
  assert.equal(counts.terminalFailure, 1);
  assert.equal(counts.unknownDeliveryOutcome, 1);

  const stale = await fetch(
    base + "/operations/reconciliation?scope=inventory",
    {
      headers: { ...headers, "X-InvoNext-Organization": foreign.id },
    },
  );
  assert.equal(stale.status, 409);
  await stale.body?.cancel();
  const foreignCursor = Buffer.from(
    [
      "inventory",
      foreign.id,
      foreignFixture.warehouseId,
      foreignFixture.skuId,
    ].join("|"),
  ).toString("base64url");
  const deniedCursor = await fetch(
    base + "/operations/reconciliation?cursor=" + foreignCursor,
    { headers },
  );
  assert.equal(deniedCursor.status, 400);
  await deniedCursor.body?.cancel();
  assert.deepEqual(await authoritativeState(), before);

  await verifyPlan(db, "Inventory", inventoryPageStatement(organizationId, 2));
  await verifyPlan(
    db,
    "Integration",
    integrationPageStatement(organizationId, 2),
  );
  console.log(
    "Reconciliation matched and inconsistent inventory, tenant cursor isolation, redaction, outcome uncertainty and authoritative read-only behavior verified.",
  );
}
