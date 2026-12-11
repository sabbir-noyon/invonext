import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { hashPassword } from "./auth/password.js";
import { readLocalMigrationUrl, readQueueConfig } from "./config.js";
import { Database } from "./database.js";
import type { Prisma } from "./generated/prisma/client.js";
import { readPartnerSecret } from "./integrations/contract.js";
import { sealConnectorSecret } from "./integrations/credentials.js";

const run = promisify(execFile);
const project = "invonext-p02-sample";
const role = "invonext_p02_sample";
const email = "owner@harbor-supply.example.invalid";
const connectorId = "90dd1364-cc93-44e7-88b9-87cd464f4ecf";
const marker = "sample-workspace-v1";
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const date = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000);
type Transaction = Prisma.TransactionClient;
type Actor = { organizationId: string; actorUserId: string };

async function target() {
  const database = new URL(readLocalMigrationUrl());
  if (
    process.env.INVONEXT_WORKSPACE !== "Sample" ||
    database.username !== role ||
    readQueueConfig().prefix !== project ||
    process.env.SAMPLE_OWNER_EMAIL !== email ||
    process.env.PARTNER_CONNECTOR_ID !== connectorId
  )
    throw new Error("Sample workspace identity is invalid.");
  const { stdout } = await run(
    "docker",
    [
      "--context",
      "desktop-linux",
      "inspect",
      "--format",
      '{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{range .Mounts}}{{.Name}}{{end}}|{{with index .NetworkSettings.Ports "5432/tcp"}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}',
      project + "-postgres-1",
    ],
    { windowsHide: true, timeout: 8000 },
  );
  if (
    stdout.trim() !==
    project + "|postgres|" + project + "_postgres-data|127.0.0.1:55432"
  )
    throw new Error("Sample PostgreSQL ownership could not be verified.");
  return database.href;
}

function audit(
  tx: Transaction,
  actor: Actor,
  action: string,
  entityType: string,
  entityId: string,
  createdAt = new Date(),
) {
  return tx.auditRecord.create({
    data: { ...actor, action, entityType, entityId, createdAt },
  });
}

async function purchase(
  tx: Transaction,
  actor: Actor,
  warehouseId: string,
  supplierId: string,
  skuId: string,
  number: number,
  orderedQuantity: number,
  receivedQuantity: number,
  createdAt: Date,
) {
  const { organizationId } = actor;
  const status =
    receivedQuantity === 0
      ? "SUBMITTED"
      : receivedQuantity === orderedQuantity
        ? "RECEIVED"
        : "PARTIALLY_RECEIVED";
  const { id: purchaseOrderId } = await tx.purchaseOrder.create({
    data: {
      organizationId,
      warehouseId,
      supplierId,
      number: "PO-SAMPLE-00" + number,
      status,
      currency: "USD",
      createdAt,
    },
  });
  const line = await tx.purchaseOrderLine.create({
    data: {
      organizationId,
      purchaseOrderId,
      skuId,
      orderedQuantity,
      receivedQuantity,
      unitCostMinor: 450 + number * 85,
    },
  });
  await audit(
    tx,
    actor,
    "purchase_order.create",
    "purchase_order",
    purchaseOrderId,
    createdAt,
  );
  if (!receivedQuantity) return;
  const receipt = await tx.goodsReceipt.create({
    data: {
      ...actor,
      purchaseOrderId,
      warehouseId,
      createdAt,
      idempotencyKey: "sample-receipt-" + number,
      requestHash: digest({ purchaseOrderId, receivedQuantity }),
    },
  });
  const receiptLine = await tx.goodsReceiptLine.create({
    data: {
      organizationId,
      purchaseOrderId,
      receiptId: receipt.id,
      warehouseId,
      purchaseOrderLineId: line.id,
      skuId,
      quantity: receivedQuantity,
    },
  });
  await tx.stockMovement.create({
    data: {
      organizationId,
      warehouseId,
      skuId,
      receiptLineId: receiptLine.id,
      type: "RECEIPT",
      quantity: receivedQuantity,
      createdAt,
    },
  });
  await tx.stockBalance.create({
    data: { organizationId, warehouseId, skuId, onHand: receivedQuantity },
  });
  await audit(
    tx,
    actor,
    "goods_receipt.create",
    "goods_receipt",
    receipt.id,
    createdAt,
  );
}

async function sale(
  tx: Transaction,
  actor: Actor,
  warehouseId: string,
  skuId: string,
  number: number,
  quantity: number,
  status: "FULFILLED" | "CANCELLED" | "RESERVED" | "DRAFT",
  createdAt: Date,
) {
  const { organizationId } = actor;
  const { id: salesOrderId } = await tx.salesOrder.create({
    data: {
      organizationId,
      warehouseId,
      status,
      createdAt,
      number: "SO-SAMPLE-00" + number,
    },
  });
  const line = await tx.salesOrderLine.create({
    data: { organizationId, salesOrderId, skuId, orderedQuantity: quantity },
  });
  await audit(
    tx,
    actor,
    "sales_order.create",
    "sales_order",
    salesOrderId,
    createdAt,
  );
  if (status === "DRAFT") return;
  const reservation = await tx.salesReservation.create({
    data: {
      organizationId,
      salesOrderId,
      salesOrderLineId: line.id,
      warehouseId,
      skuId,
      quantity,
      createdAt,
    },
  });
  const event = { ...actor, salesOrderId, createdAt };
  await tx.salesOrderEvent.create({
    data: {
      ...event,
      action: "RESERVE",
      fromStatus: "DRAFT",
      toStatus: "RESERVED",
      idempotencyKey: "sample-reserve-" + salesOrderId,
    },
  });
  await audit(
    tx,
    actor,
    "sales_order.reserve",
    "sales_order",
    salesOrderId,
    createdAt,
  );
  const where = {
    organizationId_warehouseId_skuId: { organizationId, warehouseId, skuId },
  };
  if (status === "RESERVED") {
    await tx.stockBalance.update({
      where,
      data: { reserved: { increment: quantity } },
    });
    return;
  }
  const action = status === "FULFILLED" ? "FULFILL" : "CANCEL";
  await tx.salesOrderEvent.create({
    data: {
      ...event,
      action,
      fromStatus: "RESERVED",
      toStatus: status,
      idempotencyKey: "sample-terminal-" + salesOrderId,
    },
  });
  await audit(
    tx,
    actor,
    "sales_order." + action.toLowerCase(),
    "sales_order",
    salesOrderId,
    createdAt,
  );
  if (action === "FULFILL") {
    await tx.stockBalance.update({
      where,
      data: { onHand: { decrement: quantity } },
    });
    await tx.stockMovement.create({
      data: {
        organizationId,
        warehouseId,
        skuId,
        fulfillmentReservationId: reservation.id,
        type: "FULFILLMENT",
        quantity,
        createdAt,
      },
    });
  }
}

async function partnerHistory(
  tx: Transaction,
  organizationId: string,
  warehouseId: string,
  mappings: { externalSku: string; skuId: string }[],
  secretBox: string,
) {
  await tx.integrationConnector.create({
    data: {
      id: connectorId,
      organizationId,
      warehouseId,
      name: "Harbor Order Partner",
      secretBox,
    },
  });
  await tx.externalSkuReference.createMany({
    data: mappings.map((mapping) => ({
      organizationId,
      connectorId,
      ...mapping,
    })),
  });
  for (const failed of [false, true]) {
    const externalOrderId = failed ? "HARBOR-EXT-1048" : "HARBOR-EXT-1047";
    const createdAt = date(failed ? 0 : 1);
    const payload = {
      externalOrderId,
      lines: [{ externalSku: "LEGACY-01", quantity: 2 }],
    };
    const { id: inboundEventId } = await tx.inboundEvent.create({
      data: {
        organizationId,
        connectorId,
        externalOrderId,
        externalEventId: externalOrderId + "-received",
        fingerprint: digest(payload),
        payload,
        status: "REJECTED",
        outcomeCode: "SKU_NOT_MAPPED",
        createdAt,
        processedAt: createdAt,
      },
    });
    const scope = { organizationId, connectorId, inboundEventId };
    await tx.externalOrderReference.create({
      data: { ...scope, externalOrderId },
    });
    for (const kind of ["PROCESS", "ACK"] as const) {
      const failure = failed && kind === "ACK";
      const outbox = await tx.outboxEvent.create({
        data: {
          ...scope,
          kind,
          attempts: 1,
          createdAt,
          availableAt: createdAt,
          completedAt: failure ? null : createdAt,
          failedAt: failure ? createdAt : null,
          lastError: failure ? "ACK_REJECTED" : null,
        },
      });
      await tx.integrationAttempt.create({
        data: {
          organizationId,
          connectorId,
          outboxEventId: outbox.id,
          number: 1,
          createdAt,
          status: failure ? "FAILED" : "SUCCEEDED",
          code: failure ? "ACK_REJECTED" : null,
        },
      });
    }
    await tx.auditRecord.create({
      data: {
        organizationId,
        actorConnectorId: connectorId,
        action: "integration.receive",
        entityType: "inbound_event",
        entityId: inboundEventId,
        createdAt,
      },
    });
  }
}

async function initialize(
  tx: Transaction,
  passwordHash: string,
  secretBox: string,
) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${marker}, 0))::text`;
  const [identity] = await tx.$queryRaw<{ name: string; role: string }[]>`
    SELECT current_database() AS name, current_user AS role
  `;
  if (identity.name !== "invonext_p02" || identity.role !== role)
    throw new Error("Sample database identity is invalid.");
  if (await tx.foundationCheckpoint.findUnique({ where: { name: marker } }))
    return false;
  if ((await tx.organization.count()) || (await tx.user.count()))
    throw new Error("Workspace is already populated.");
  const organization = await tx.organization.create({
    data: { slug: "harbor-supply-sample", name: "Harbor Supply (fictional)" },
  });
  const user = await tx.user.create({
    data: { email, name: "Harbor Supply Owner", passwordHash },
  });
  const actor = { organizationId: organization.id, actorUserId: user.id };
  const { organizationId } = actor;
  await tx.membership.create({
    data: { organizationId, userId: user.id, role: "OWNER" },
  });
  const north = await tx.warehouse.create({
    data: { organizationId, name: "North Distribution" },
  });
  const river = await tx.warehouse.create({
    data: { organizationId, name: "Riverside Depot" },
  });
  const alder = await tx.supplier.create({
    data: { organizationId, name: "Alder Packaging" },
  });
  const cedar = await tx.supplier.create({
    data: { organizationId, name: "Cedar Depot Supply" },
  });
  const mappings = [];
  for (const [externalSku, name] of [
    ["BX-12", "Compact shipping carton"],
    ["BX-24", "Large shipping carton"],
    ["TP-48", "48 mm packing tape"],
    ["LB-100", "Thermal label roll"],
  ]) {
    const product = await tx.product.create({ data: { name, organizationId } });
    const sku = await tx.sku.create({
      data: { productId: product.id, organizationId, name, code: externalSku },
    });
    mappings.push({ externalSku, skuId: sku.id });
  }
  const [compact, large, tape, labels] = mappings.map(
    (mapping) => mapping.skuId,
  );
  await purchase(tx, actor, north.id, alder.id, compact, 1, 80, 80, date(6));
  await purchase(tx, actor, north.id, cedar.id, large, 2, 60, 38, date(4));
  await purchase(tx, actor, river.id, alder.id, tape, 3, 70, 70, date(2));
  await purchase(tx, actor, river.id, cedar.id, labels, 4, 46, 46, date(1));
  await purchase(tx, actor, north.id, alder.id, labels, 5, 24, 0, date(0));
  await sale(tx, actor, north.id, compact, 1, 12, "FULFILLED", date(3));
  await sale(tx, actor, north.id, large, 2, 8, "RESERVED", date(1));
  await sale(tx, actor, river.id, tape, 3, 6, "CANCELLED", date(0));
  await sale(tx, actor, river.id, labels, 4, 5, "DRAFT", date(0));
  await partnerHistory(tx, organizationId, north.id, mappings, secretBox);
  await tx.foundationCheckpoint.create({ data: { name: marker } });
  return true;
}

async function main() {
  const connection = await target();
  const passphrase = process.env.SAMPLE_OWNER_PASSWORD ?? "";
  if (passphrase.length < 24 || Buffer.byteLength(passphrase) > 512)
    throw new Error("Sample credentials are invalid.");
  const key = readPartnerSecret(process.env.PARTNER_CONNECTOR_SECRET);
  const db = new Database(connection);
  try {
    const passwordHash = await hashPassword(passphrase);
    const box = sealConnectorSecret(key, connectorId);
    const created = await db.$transaction(
      (tx) => initialize(tx, passwordHash, box),
      { timeout: 15000 },
    );
    console.log(
      created
        ? "Fictional sample workspace initialized."
        : "Existing sample workspace preserved.",
    );
  } finally {
    key.fill(0);
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error(
    "Sample initialization failed. Verify the selected environment and migration state.",
  );
  process.exitCode = 1;
});
