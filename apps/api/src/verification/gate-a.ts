import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
} from "../config.js";
import { Database } from "../database.js";
import { provisionAccount } from "../provision-account.js";
import { verifyAdjustments } from "./gate-a-adjustments.js";
import { verifyAdmin } from "./gate-a-admin.js";

const origin = "http://127.0.0.1:3320";
const base = "http://127.0.0.1:3321/api/v1";

async function verifyReporting(db: Database) {
  const email = randomUUID() + "@example.invalid";
  const password = randomBytes(32).toString("base64url");
  const { organizationId } = await provisionAccount(db, {
    email,
    password,
    name: "Fictional report owner",
    organizationName: "Fictional report organization",
    slug: "report-" + randomUUID(),
    role: "OWNER",
  });
  const login = await fetch(base + "/auth/sign-in", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0]?.split(";", 1)[0];
  assert.ok(cookie);
  await login.body?.cancel();
  const product = await db.product.create({
    data: { organizationId, name: "Fictional countable item" },
  });
  const sku = await db.sku.create({
    data: {
      organizationId,
      productId: product.id,
      name: "Fictional countable item",
      code: "ITEM-01",
    },
  });
  const warehouses = await Promise.all(
    ["North warehouse", "South warehouse"].map((name) =>
      db.warehouse.create({ data: { organizationId, name } }),
    ),
  );
  for (const [warehouseId, quantity] of [
    [warehouses[0].id, 11],
    [warehouses[1].id, 3],
    [warehouses[0].id, -4],
  ] as const) {
    const adjustment = await fetch(base + "/stock/adjustments", {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/json",
        "X-InvoNext-Organization": organizationId,
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        warehouseId,
        skuId: sku.id,
        quantity,
        reason: "Fictional counted stock",
      }),
    });
    assert.equal(adjustment.status, 201);
    await adjustment.body?.cancel();
  }
  type Aggregate = {
    stock: { onHand: string; reserved: string; available: string };
    activity: { series: { adjusted: string }[] };
    warehouses: { items: { onHand: string }[]; total: number };
  };
  async function read(query: string) {
    const response = await fetch(base + "/operations/report" + query, {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 200);
    return (await response.json()) as Aggregate;
  }
  const wide = await read("?days=7");
  assert.deepEqual(wide.stock, {
    onHand: "10",
    reserved: "0",
    available: "10",
  });
  assert.equal(wide.activity.series.length, 7);
  assert.equal(
    wide.activity.series.reduce(
      (total, item) => total + BigInt(item.adjusted),
      0n,
    ),
    10n,
  );
  assert.equal(wide.warehouses.total, 2);
  assert.equal(
    wide.warehouses.items.reduce(
      (total, item) => total + BigInt(item.onHand),
      0n,
    ),
    10n,
  );
  const narrow = await read("?warehouseId=" + warehouses[0].id + "&days=30");
  assert.deepEqual(narrow.stock, {
    onHand: "7",
    reserved: "0",
    available: "7",
  });
  assert.equal(narrow.warehouses.total, 1);
  assert.equal(narrow.activity.series.length, 30);
  assert.equal(
    narrow.activity.series.reduce(
      (total, item) => total + BigInt(item.adjusted),
      0n,
    ),
    7n,
  );
  const invalid = await fetch(
    base + "/operations/report?warehouseId=" + randomUUID(),
    { headers: { Cookie: cookie } },
  );
  assert.equal(invalid.status, 404);
  await invalid.body?.cancel();
  console.log(
    "Organization totals, warehouse reconciliation, signed daily activity and missing-reference denial verified.",
  );
}

test(
  "Gate A stock adjustments, administrative authority and reporting",
  { timeout: 180000 },
  async () => {
    assert.equal(readApiConfig().port, 3321);
    assert.equal(readAppOrigin(), origin);
    const db = new Database(readLocalMigrationUrl());
    try {
      await verifyAdjustments(db);
      await verifyAdmin(db);
      await verifyReporting(db);
    } finally {
      await db.$disconnect();
    }
  },
);
