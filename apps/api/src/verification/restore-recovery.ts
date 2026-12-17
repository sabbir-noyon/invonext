import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  readAppOrigin,
  readLocalMigrationUrl,
  readQueueConfig,
} from "../config.js";
import { Database } from "../database.js";
import {
  acknowledgementUrl,
  signAcknowledgement,
  signWebhook,
} from "../integrations/contract.js";
import { openConnectorSecret } from "../integrations/credentials.js";
import { launch, stopChild, until } from "./phase-four-pipeline.js";

const project = "invonext-p02-restore";
const role = "invonext_p02_restore";
const run = promisify(execFile);

async function assertRestorationVolume() {
  for (const [service, port, hostPort] of [
    ["postgres", 5432, 55432],
    ["redis", 6379, 56379],
  ] as const) {
    const { stdout } = await run(
      "docker",
      [
        "--context",
        "desktop-linux",
        "inspect",
        "--format",
        `{{index .Config.Labels "com.docker.compose.project"}}|{{range .Mounts}}{{.Name}}{{end}}|{{with index .NetworkSettings.Ports "${port}/tcp"}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}`,
        `${project}-${service}-1`,
      ],
      { windowsHide: true, timeout: 8000 },
    );
    assert.equal(
      stdout.trim(),
      `${project}|${project}_${service}-data|127.0.0.1:${hostPort}`,
    );
  }
}

test(
  "Restored connector and queue retain identity and produce one business outcome",
  { timeout: 50_000 },
  async () => {
    const url = new URL(readLocalMigrationUrl());
    const queue = readQueueConfig();
    const redis = new URL(queue.redisUrl);
    assert.equal(process.env.INVONEXT_WORKSPACE, "Restore");
    assert.equal(url.username, role);
    assert.equal(queue.prefix, project);
    assert.equal(redis.host, "127.0.0.1:56379");
    assert.equal(readAppOrigin(), "http://127.0.0.1:3320");
    await assertRestorationVolume();
    const db = new Database(url.href);
    let peer: ReturnType<typeof launch> | undefined;
    let worker: ReturnType<typeof launch> | undefined;
    let secret: Buffer | undefined;
    try {
      const [{ currentDatabase, currentRole }] = await db.$queryRaw<
        { currentDatabase: string; currentRole: string }[]
      >`
      SELECT current_database() AS "currentDatabase", current_user AS "currentRole"
    `;
      assert.equal(currentDatabase, "invonext_p02");
      assert.equal(currentRole, role);
      assert.equal(await db.session.count({ where: { revokedAt: null } }), 0);
      assert.equal(
        await db.outboxEvent.count({
          where: { completedAt: null, failedAt: null },
        }),
        0,
      );
      const organization = await db.organization.findUniqueOrThrow({
        where: { slug: "harbor-supply-sample" },
      });
      const connector = await db.integrationConnector.findFirstOrThrow({
        where: {
          organizationId: organization.id,
          id: "90dd1364-cc93-44e7-88b9-87cd464f4ecf",
          active: true,
        },
      });
      const integrationKey = process.env.INTEGRATION_KEY;
      assert.ok(integrationKey);
      try {
        delete process.env.INTEGRATION_KEY;
        assert.throws(() =>
          openConnectorSecret(connector.secretBox, connector.id),
        );
        process.env.INTEGRATION_KEY = randomBytes(32).toString("base64url");
        assert.throws(() =>
          openConnectorSecret(connector.secretBox, connector.id),
        );
      } finally {
        process.env.INTEGRATION_KEY = integrationKey;
      }
      secret = openConnectorSecret(connector.secretBox, connector.id);
      const mapping = await db.externalSkuReference.findFirstOrThrow({
        where: {
          organizationId: organization.id,
          connectorId: connector.id,
          externalSku: "BX-12",
        },
      });
      const identity = {
        organizationId: organization.id,
        warehouseId: connector.warehouseId,
        skuId: mapping.skuId,
      };
      const where = { organizationId_warehouseId_skuId: identity };
      const before = await db.stockBalance.findUniqueOrThrow({ where });
      const event = "restore-check-" + randomUUID();
      const order = event + "-order";
      const payload = Buffer.from(
        JSON.stringify({
          externalOrderId: order,
          lines: [{ externalSku: mapping.externalSku, quantity: 2 }],
        }),
      );
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signed = signWebhook(
        secret,
        connector.id,
        event,
        timestamp,
        payload,
      );
      const accept = async () => {
        const response = await fetch(
          "http://127.0.0.1:3321/api/v1/webhooks/" + connector.id,
          {
            method: "POST",
            body: payload,
            signal: AbortSignal.timeout(4000),
            headers: {
              "Content-Type": "application/json",
              "X-InvoNext-Event-Id": event,
              "X-InvoNext-Timestamp": timestamp,
              "X-InvoNext-Signature": signed,
            },
          },
        );
        assert.equal(response.status, 202);
        return ((await response.json()) as { id: string }).id;
      };
      const accepted = await Promise.all([accept(), accept()]);
      assert.equal(accepted[0], accepted[1]);
      const inboundEventId = accepted[0];
      assert.equal(
        await db.outboxEvent.count({
          where: { inboundEventId, kind: "PROCESS" },
        }),
        1,
      );
      assert.equal(
        await db.outboxEvent.count({
          where: {
            completedAt: null,
            failedAt: null,
            inboundEventId: { not: inboundEventId },
          },
        }),
        0,
      );
      peer = launch("partner-simulator.js", ["serve"], {
        PARTNER_CONNECTOR_ID: connector.id,
        PARTNER_CONNECTOR_SECRET: secret.toString("base64url"),
        PARTNER_ACK_RESPONSES: "200",
        PARTNER_ACK_STATE_FILE: undefined,
      });
      await until(
        "Restoration simulator readiness",
        async () =>
          peer?.stdout().includes("Partner simulator listening")
            ? true
            : undefined,
        8_000,
      );
      worker = launch("worker.js", []);
      const ack = await until(
        "Restored workspace acknowledgement",
        async () => {
          const row = await db.outboxEvent.findFirst({
            where: { inboundEventId, kind: "ACK" },
          });
          return row?.completedAt ? row : undefined;
        },
        20_000,
      );
      assert.equal(await accept(), inboundEventId);
      const after = await db.stockBalance.findUniqueOrThrow({ where });
      assert.equal(after.onHand, before.onHand);
      assert.equal(after.reserved, before.reserved + 2);
      const reference = await db.externalOrderReference.findFirstOrThrow({
        where: {
          organizationId: organization.id,
          connectorId: connector.id,
          externalOrderId: order,
        },
      });
      assert.ok(reference.salesOrderId);
      assert.equal(
        await db.salesReservation.count({
          where: {
            organizationId: organization.id,
            salesOrderId: reference.salesOrderId,
          },
        }),
        1,
      );
      const receipt = await fetch(acknowledgementUrl + "/observations", {
        headers: {
          "X-InvoNext-Connector-Id": connector.id,
          "X-InvoNext-Signature": signAcknowledgement(
            secret,
            connector.id,
            Buffer.alloc(0),
          ),
        },
        signal: AbortSignal.timeout(4000),
      });
      assert.equal(receipt.status, 200);
      const totals = (await receipt.json()) as {
        accepted: number;
        attempts: number;
      };
      assert.equal(totals.accepted, 1);
      assert.equal(totals.attempts, 1);
      assert.equal(ack.attempts, 1);
      console.log(
        "Restored key checks, isolated Redis, one order, one reservation and one stable confirmed ACK passed.",
      );
    } finally {
      if (worker) await stopChild(worker);
      if (peer) await stopChild(peer);
      secret?.fill(0);
      await db.$disconnect();
    }
  },
);
