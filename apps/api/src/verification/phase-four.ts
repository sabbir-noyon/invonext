import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { readLocalMigrationUrl } from "../config.js";
import { Database } from "../database.js";
import {
  account,
  assertNoPrivateFields,
  assertPartnerVerificationEnvironment,
  fixture,
  redisControl,
  request,
} from "./partner-verification.js";
import { verifyPipeline } from "./phase-four-pipeline.js";
import { verifyWebhooks } from "./phase-four-webhooks.js";

test(
  "Phase 4 real partner order, durable recovery, and webhook boundaries",
  { timeout: 300_000 },
  async () => {
    await assertPartnerVerificationEnvironment();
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
