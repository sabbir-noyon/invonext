import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
  readQueueConfig,
} from "../config.js";
import { Database } from "../database.js";
import type { Role } from "../generated/prisma/enums.js";
import { sealConnectorSecret } from "../integrations/credentials.js";
import { provisionAccount } from "../provision-account.js";
import { verifyPipeline } from "./phase-four-pipeline.js";
import { verifyWebhooks } from "./phase-four-webhooks.js";

const execute = promisify(execFile);
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const base = "http://127.0.0.1:3321/api/v1";
const origin = "http://127.0.0.1:3320";
const project =
  process.env.GITHUB_ACTIONS === "true"
    ? "invonext-p02"
    : "invonext-p02-gate-a";
const context =
  process.platform === "win32" ? ["--context", "desktop-linux"] : [];
const compose = [
  ...context,
  "compose",
  "--project-name",
  project,
  "--file",
  "compose.yaml",
  "--env-file",
  ".env",
];

async function assertVerificationVolumes() {
  for (const [service, expected] of [
    ["postgres", "127.0.0.1:55432"],
    ["redis", "127.0.0.1:56379"],
  ] as const) {
    const options = { cwd: root, windowsHide: true, timeout: 10_000 };
    const { stdout: id } = await execute(
      "docker",
      [...compose, "ps", "-q", service],
      options,
    );
    assert.match(id.trim(), /^[a-f0-9]{12,64}$/);
    const { stdout: mounts } = await execute(
      "docker",
      [
        ...context,
        "inspect",
        "--format",
        "{{range .Mounts}}{{println .Name}}{{end}}",
        id.trim(),
      ],
      options,
    );
    assert.equal(mounts.trim(), `${project}_${service}-data`);
    const { stdout: binding } = await execute(
      "docker",
      [...compose, "port", service, service === "postgres" ? "5432" : "6379"],
      options,
    );
    assert.equal(binding.trim(), expected);
  }
}

async function redisControl(action: "stop" | "start") {
  const operation =
    action === "stop"
      ? ["stop", "--timeout", "45", "redis"]
      : ["up", "-d", "--wait", "--wait-timeout", "90", "redis"];
  await execute("docker", [...compose, ...operation], {
    cwd: root,
    windowsHide: true,
    timeout: 100_000,
  });
}

async function request(
  route: string,
  status: number,
  headers: Record<string, string>,
  data?: object,
) {
  const r = await fetch(base + route, {
    method: data ? "POST" : "GET",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body: data && JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(r.status, status, route);
  return r;
}

async function account(db: Database, slug: string, role: Role) {
  const email = randomUUID() + "@example.invalid";
  const password = randomBytes(24).toString("base64url");
  const { organizationId } = await provisionAccount(db, {
    email,
    password,
    role,
    name: "Fictional " + role,
    slug,
    organizationName: "Fictional integration " + slug,
  });
  const response = await request("/auth/sign-in", 200, {}, { email, password });
  const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
  assert.ok(cookie);
  await response.body?.cancel();
  return { organizationId, cookie, email, password };
}

async function fixture(db: Database, slug: string, stock: boolean) {
  const user = await account(db, slug, "OWNER");
  const { organizationId, cookie } = user;
  const id = randomUUID();
  const secret = randomBytes(32);
  const sealed = sealConnectorSecret(secret, id);
  const references = await db.$transaction(async (tx) => {
    const { id: warehouseId } = await tx.warehouse.create({
      data: { organizationId, name: "Fictional partner warehouse" },
    });
    const { id: supplierId } = await tx.supplier.create({
      data: { organizationId, name: "Fictional partner supplier" },
    });
    const product = await tx.product.create({
      data: { organizationId, name: "Fictional partner catalog" },
    });
    const addSku = async (code: string) =>
      (
        await tx.sku.create({
          data: { organizationId, productId: product.id, code, name: code },
        })
      ).id;
    const skuIds = {
      CORE: await addSku("CORE"),
      RACE: await addSku("RACE"),
      SECOND: await addSku("SECOND"),
    };
    await tx.integrationConnector.create({
      data: {
        id,
        organizationId,
        warehouseId,
        name: "Fictional order partner",
        secretBox: sealed,
      },
    });
    await tx.externalSkuReference.createMany({
      data: Object.entries(skuIds).map(([externalSku, skuId]) => ({
        organizationId,
        connectorId: id,
        externalSku,
        skuId,
      })),
    });
    return { warehouseId, supplierId, skuIds };
  });
  const { warehouseId, supplierId, skuIds } = references;
  if (stock) {
    const headers = {
      Cookie: cookie,
      "X-InvoNext-Organization": organizationId,
    };
    const order = (await (
      await request("/purchase-orders", 201, headers, {
        supplierId,
        warehouseId,
        lines: [
          { skuId: skuIds.CORE, orderedQuantity: 10 },
          { skuId: skuIds.RACE, orderedQuantity: 10 },
          { skuId: skuIds.SECOND, orderedQuantity: 4 },
        ],
      })
    ).json()) as {
      id: string;
      lines: { id: string; orderedQuantity: number }[];
    };
    const route = "/purchase-orders/" + order.id;
    await (await request(route + "/submit", 200, headers, {})).body?.cancel();
    await (
      await request(
        route + "/receipts",
        201,
        { ...headers, "Idempotency-Key": "phase-four-opening-stock" },
        {
          lines: order.lines.map(({ id, orderedQuantity }) => ({
            purchaseOrderLineId: id,
            quantity: orderedQuantity,
          })),
        },
      )
    ).body?.cancel();
  }
  return { ...user, ...references, id, secret };
}

function assertNoPrivateFields(value: unknown): void {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(
      !["secretBox", "payload", "fingerprint", "claimToken"].includes(key),
    );
    assertNoPrivateFields(child);
  }
}

test(
  "Phase 4 real partner order, durable recovery, and webhook boundaries",
  { timeout: 300_000 },
  async () => {
    assert.equal(readApiConfig().port, 3321);
    assert.equal(readAppOrigin(), origin);
    const queue = new URL(readQueueConfig().redisUrl);
    assert.equal(queue.hostname, "127.0.0.1");
    assert.equal(queue.port, "56379");
    assert.equal(readQueueConfig().prefix, "invonext-p02");
    await assertVerificationVolumes();
    const db = new Database(readLocalMigrationUrl());
    try {
      const slug = "integration-" + randomUUID();
      const a = await fixture(db, slug + "-a", true);
      const b = await fixture(db, slug + "-b", false);

      await assert.rejects(
        db.externalSkuReference.create({
          data: {
            organizationId: a.organizationId,
            connectorId: a.id,
            externalSku: "FOREIGN",
            skuId: b.skuIds.CORE,
          },
        }),
        { code: "P2003" },
      );

      const { eventId, salesOrderId } = await verifyPipeline(
        db,
        a,
        redisControl,
      );
      await verifyWebhooks(db, a, b);
      await (
        await request(
          "/sales-orders/" + salesOrderId + "/reserve",
          400,
          {
            Cookie: a.cookie,
            "X-InvoNext-Organization": a.organizationId,
            "Idempotency-Key": "ExTeRnAl-" + eventId,
          },
          {},
        )
      ).body?.cancel();

      const path = "/integrations/events/" + eventId;
      const data = (await (
        await request(path, 200, { Cookie: a.cookie })
      ).json()) as {
        externalOrderReference?: { salesOrderId: string };
        status: string;
      };
      assert.equal(data.status, "RESERVED");
      assert.equal(data.externalOrderReference?.salesOrderId, salesOrderId);
      assertNoPrivateFields(data);
      await (await request(path, 404, { Cookie: b.cookie })).body?.cancel();
      const connectors = (await (
        await request("/integrations/connectors", 200, { Cookie: b.cookie })
      ).json()) as { items: { id: string }[] };
      assert.deepEqual(
        connectors.items.map(({ id }) => id),
        [b.id],
      );
      assertNoPrivateFields(connectors);
      for (const role of [
        "ADMIN",
        "INVENTORY_MANAGER",
        "ORDER_OPERATOR",
        "VIEWER",
      ] as const) {
        const { cookie } = await account(db, slug + "-a", role);
        const canRead = role === "ADMIN" || role === "INVENTORY_MANAGER";
        await (
          await request(path, canRead ? 200 : 403, { Cookie: cookie })
        ).body?.cancel();
      }
      await (await request(path, 401, {})).body?.cancel();
      await (
        await request("/sales-orders/" + salesOrderId, 404, {
          Cookie: b.cookie,
        })
      ).body?.cancel();
      console.log(
        "Five roles, two organizations, and sanitized integration and order reads verified.",
      );

      if (process.env.P02_SAVE_BROWSER_FIXTURE === "1") {
        const directory = new URL("../../../../.npm-cache/", import.meta.url);
        await mkdir(directory, { recursive: true });
        await writeFile(
          new URL("m005-browser-fixture.json", directory),
          JSON.stringify({
            email: a.email,
            password: a.password,
            eventId,
            salesOrderId,
          }),
          { flag: "wx", mode: 0o600 },
        );
      }
    } finally {
      await db.$disconnect();
    }
  },
);
