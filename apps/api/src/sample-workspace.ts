import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { hashPassword, verifyPassword } from "./auth/password.js";
import { readLocalMigrationUrl, readQueueConfig } from "./config.js";
import { Database } from "./database.js";
import type { Prisma } from "./generated/prisma/client.js";
import { readPartnerSecret } from "./integrations/contract.js";
import { sealConnectorSecret } from "./integrations/credentials.js";

const run = promisify(execFile);
const project = "invonext-p02-sample";
const role = "invonext_p02_sample";
const legacyEmail = "owner@harbor-supply.example.invalid";
const email = "daniel.mitchell@whitford-packaging.example.invalid";
const slug = "harbor-supply-sample";
const organizationName = "Whitford Packaging";
const ownerName = "Daniel Mitchell";
const connectorId = "90dd1364-cc93-44e7-88b9-87cd464f4ecf";
const connectorName = "Whitford Order Partner";
const warehouseNames = [
  ["North Distribution", "Central Distribution Centre"],
  ["Riverside Depot", "West Regional Warehouse"],
] as const;
const supplierNames = [
  ["Alder Packaging", "Hensford Carton Manufacturing"],
  ["Cedar Depot Supply", "Barrett Industrial Materials"],
] as const;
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
    (process.env.SAMPLE_OWNER_EMAIL !== email &&
      process.env.SAMPLE_OWNER_EMAIL !== legacyEmail) ||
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
      name: connectorName,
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

function renamePlan(
  records: { id: string; name: string }[],
  names: readonly (readonly [string, string])[],
  alreadyRefined: boolean,
) {
  return names.map(([previous, next]) => {
    const matches = records.filter(
      ({ name }) => name === previous || name === next,
    );
    if (
      matches.length !== 1 ||
      matches[0].name !== (alreadyRefined ? next : previous)
    )
      throw new Error(
        "The sample record names do not match the expected state.",
      );
    return { id: matches[0].id, name: next };
  });
}

async function preserveOrRefine(
  tx: Transaction,
  passphrase: string,
  refineIdentity: boolean,
) {
  const organization = await tx.organization.findUniqueOrThrow({
    where: { slug },
  });
  const users = await tx.user.findMany({
    where: { email: { in: [email, legacyEmail] } },
  });
  if (users.length !== 1)
    throw new Error("The existing sample account identity is invalid.");
  const [user] = users;
  const alreadyRefined = user.email === email;
  const organizationId = organization.id;
  const userId = user.id;
  const membership = await tx.membership.findUnique({
    where: { organizationId_userId: { organizationId, userId } },
  });
  if (membership?.role !== "OWNER")
    throw new Error(
      "The existing sample account does not match its membership.",
    );
  if (!refineIdentity) {
    if (!alreadyRefined || process.env.SAMPLE_OWNER_EMAIL !== email)
      throw new Error(
        "The existing sample requires its protected identity refinement before startup.",
      );
    return "Existing sample workspace preserved.";
  }
  if (!(await verifyPassword(passphrase, user.passwordHash)))
    throw new Error(
      "The protected passphrase does not match the existing sample account.",
    );

  const warehouses = renamePlan(
    await tx.warehouse.findMany({
      where: { organizationId },
      select: { id: true, name: true },
    }),
    warehouseNames,
    alreadyRefined,
  );
  const suppliers = renamePlan(
    await tx.supplier.findMany({
      where: { organizationId },
      select: { id: true, name: true },
    }),
    supplierNames,
    alreadyRefined,
  );
  const connector = await tx.integrationConnector.findUnique({
    where: { id: connectorId },
    select: { organizationId: true, name: true },
  });
  if (
    organization.name !==
      (alreadyRefined ? organizationName : "Harbor Supply (fictional)") ||
    user.name !== (alreadyRefined ? ownerName : "Harbor Supply Owner") ||
    connector?.organizationId !== organizationId ||
    connector.name !== (alreadyRefined ? connectorName : "Harbor Order Partner")
  )
    throw new Error("The sample identity does not match the expected state.");
  if (alreadyRefined) return "Sample identity already refined.";

  await tx.organization.update({
    where: { id: organizationId },
    data: { name: organizationName },
  });
  await tx.user.update({
    where: { id: userId },
    data: { email, name: ownerName },
  });
  for (const { id, name } of warehouses)
    await tx.warehouse.update({ where: { id }, data: { name } });
  for (const { id, name } of suppliers)
    await tx.supplier.update({ where: { id }, data: { name } });
  await tx.integrationConnector.update({
    where: { id: connectorId },
    data: { name: connectorName },
  });
  const now = new Date();
  await tx.session.updateMany({
    where: { userId, revokedAt: null, expiresAt: { gt: now } },
    data: { revokedAt: now },
  });
  return "Existing sample identity refined.";
}

async function initialize(
  tx: Transaction,
  passphrase: string,
  key: Buffer,
  refineIdentity: boolean,
) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${marker}, 0))::text`;
  const [identity] = await tx.$queryRaw<{ name: string; role: string }[]>`
    SELECT current_database() AS name, current_user AS role
  `;
  if (identity.name !== "invonext_p02" || identity.role !== role)
    throw new Error("Sample database identity is invalid.");
  if (await tx.foundationCheckpoint.findUnique({ where: { name: marker } }))
    return preserveOrRefine(tx, passphrase, refineIdentity);
  if (refineIdentity || process.env.SAMPLE_OWNER_EMAIL !== email)
    throw new Error("The existing sample workspace could not be verified.");
  if ((await tx.organization.count()) || (await tx.user.count()))
    throw new Error("Workspace is already populated.");
  const organization = await tx.organization.create({
    data: { slug, name: organizationName },
  });
  const user = await tx.user.create({
    data: {
      email,
      name: ownerName,
      passwordHash: await hashPassword(passphrase),
    },
  });
  const actor = { organizationId: organization.id, actorUserId: user.id };
  const { organizationId } = actor;
  await tx.membership.create({
    data: { organizationId, userId: user.id, role: "OWNER" },
  });
  const central = await tx.warehouse.create({
    data: { organizationId, name: warehouseNames[0][1] },
  });
  const west = await tx.warehouse.create({
    data: { organizationId, name: warehouseNames[1][1] },
  });
  const cartons = await tx.supplier.create({
    data: { organizationId, name: supplierNames[0][1] },
  });
  const materials = await tx.supplier.create({
    data: { organizationId, name: supplierNames[1][1] },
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
  await purchase(
    tx,
    actor,
    central.id,
    cartons.id,
    compact,
    1,
    80,
    80,
    date(6),
  );
  await purchase(
    tx,
    actor,
    central.id,
    materials.id,
    large,
    2,
    60,
    38,
    date(4),
  );
  await purchase(tx, actor, west.id, cartons.id, tape, 3, 70, 70, date(2));
  await purchase(tx, actor, west.id, materials.id, labels, 4, 46, 46, date(1));
  await purchase(tx, actor, central.id, cartons.id, labels, 5, 24, 0, date(0));
  await sale(tx, actor, central.id, compact, 1, 12, "FULFILLED", date(3));
  await sale(tx, actor, central.id, large, 2, 8, "RESERVED", date(1));
  await sale(tx, actor, west.id, tape, 3, 6, "CANCELLED", date(0));
  await sale(tx, actor, west.id, labels, 4, 5, "DRAFT", date(0));
  await partnerHistory(
    tx,
    organizationId,
    central.id,
    mappings,
    sealConnectorSecret(key, connectorId),
  );
  await tx.foundationCheckpoint.create({ data: { name: marker } });
  return "Fictional sample workspace initialized.";
}

async function main() {
  const args = process.argv.slice(2);
  const refineIdentity = args.length === 1 && args[0] === "--refine-identity";
  if (args.length && !refineIdentity)
    throw new Error("Unexpected sample workspace command.");
  const connection = await target();
  const passphrase = process.env.SAMPLE_OWNER_PASSWORD ?? "";
  if (passphrase.length < 24 || Buffer.byteLength(passphrase) > 512)
    throw new Error("Sample credentials are invalid.");
  const key = readPartnerSecret(process.env.PARTNER_CONNECTOR_SECRET);
  const db = new Database(connection);
  try {
    const result = await db.$transaction(
      (tx) => initialize(tx, passphrase, key, refineIdentity),
      refineIdentity
        ? { timeout: 15000, isolationLevel: "Serializable" }
        : { timeout: 15000 },
    );
    console.log(result);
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
