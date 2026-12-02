import { randomUUID } from "node:crypto";
import { readLocalMigrationUrl } from "./config.js";
import { Database } from "./database.js";
import {
  integrationSecret,
  sealConnectorSecret,
} from "./integrations/credentials.js";
import { lockSalesReferences } from "./sales/common.js";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const externalSku = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function readInput(raw: string | undefined) {
  const { organizationId, warehouseId, name, mappings } = JSON.parse(
    raw ?? "null",
  ) as {
    organizationId?: string;
    warehouseId?: string;
    name?: string;
    mappings?: Record<string, string>;
  };
  if (
    typeof organizationId !== "string" ||
    !uuid.test(organizationId) ||
    typeof warehouseId !== "string" ||
    !uuid.test(warehouseId) ||
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 120 ||
    !mappings ||
    Array.isArray(mappings) ||
    typeof mappings !== "object"
  )
    throw new Error("Invalid connector configuration.");
  const entries = Object.entries(mappings);
  if (
    !entries.length ||
    entries.length > 100 ||
    entries.some(([code, sku]) => !externalSku.test(code) || !uuid.test(sku))
  )
    throw new Error("Invalid connector mappings.");

  return { organizationId, warehouseId, name: name.trim(), entries };
}

async function main() {
  const db = new Database(readLocalMigrationUrl());
  try {
    const { organizationId, warehouseId, name, entries } = readInput(
      process.env.INTEGRATION_CONNECTOR_CONFIG,
    );
    const secret = integrationSecret(
      process.env.PARTNER_CONNECTOR_SECRET,
      "PARTNER_CONNECTOR_SECRET",
    );
    const id = randomUUID();
    const secretBox = sealConnectorSecret(secret, id);
    secret.fill(0);
    await db.$transaction(async (tx) => {
      await lockSalesReferences(tx, organizationId, warehouseId, [
        ...new Set(entries.map(([, sku]) => sku)),
      ]);
      await tx.integrationConnector.create({
        data: { id, organizationId, warehouseId, name, secretBox },
      });
      await tx.externalSkuReference.createMany({
        data: entries.map(([externalSku, skuId]) => ({
          organizationId,
          connectorId: id,
          externalSku,
          skuId,
        })),
      });
    });
    console.log(id);
  } finally {
    await db.$disconnect();
  }
}

main().catch(() => {
  console.error(
    "Could not provision the local connector. Check its configuration.",
  );
  process.exitCode = 1;
});
