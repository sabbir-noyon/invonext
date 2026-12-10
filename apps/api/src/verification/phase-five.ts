import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readLocalMigrationUrl } from "../config.js";
import { Database } from "../database.js";
import { acknowledgementUrl } from "../integrations/contract.js";
import { settleOutboxClaim } from "../integrations/dispatcher.js";
import { signAcknowledgementLookup } from "../partner-simulator-state.js";
import {
  eventKey,
  interrupt,
  launch,
  observe,
  outbox,
  partnerEnv,
  scope,
  send,
  settled,
  stock,
  stopChild,
  until,
  type PipelineFixture,
} from "./phase-four-pipeline.js";
import {
  account,
  assertNoPrivateFields,
  assertPartnerVerificationEnvironment,
  base,
  fixture,
  origin,
  request,
} from "./partner-verification.js";
import { verifyReconciliation } from "./phase-five-reconciliation.js";

type Identity = { cookie: string; organizationId: string };
type Recovery = {
  recovery: { id: string; outboxEventId: string; generation: number };
  replayed: boolean;
};

async function mutate(
  identity: Identity,
  route: string,
  status: number,
  data: object,
  options: { method?: "POST" | "PUT"; headers?: Record<string, string> } = {},
) {
  const response = await fetch(base + route, {
    method: options.method ?? "POST",
    headers: {
      Cookie: identity.cookie,
      "X-InvoNext-Organization": identity.organizationId,
      "Content-Type": "application/json",
      Origin: origin,
      ...options.headers,
    },
    body: JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, status, route);
  if (status === 200) {
    const result = (await response.json()) as unknown;
    assertNoPrivateFields(result);
    return result;
  }
  await response.body?.cancel();
}

function recover(
  identity: Identity,
  id: string,
  status: number,
  key: string,
  reason = "Connector service restored during fictional verification",
  headers?: Record<string, string>,
) {
  return mutate(
    identity,
    `/integrations/outbox/${id}/recovery`,
    status,
    { reason },
    {
      headers: { "Idempotency-Key": key, ...headers },
    },
  ) as Promise<Recovery>;
}

function sendOrder(
  fixture: PipelineFixture,
  label: string,
  externalSku = "CORE",
) {
  const externalOrderId = eventKey(`${label}-order`);
  return send(fixture, eventKey(label), {
    externalOrderId,
    lines: [{ externalSku, quantity: 1 }],
  }).then((id) => ({ id, externalOrderId }));
}

async function lookup(a: PipelineFixture, id: string) {
  const body = Buffer.from(JSON.stringify({ id }));
  const response = await fetch(acknowledgementUrl + "/lookup", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-InvoNext-Connector-Id": a.id,
      "X-InvoNext-Signature": signAcknowledgementLookup(a.secret, a.id, body),
    },
    body: new Uint8Array(body),
    redirect: "error",
    signal: AbortSignal.timeout(2_000),
  });
  assert.equal(response.status, 200);
  return response.json() as Promise<{
    id: string;
    status: string;
    fingerprint: string;
  }>;
}

async function integrationHealth(identity: Identity) {
  const response = await request("/operations/integration-health", 200, {
    Cookie: identity.cookie,
    "X-InvoNext-Organization": identity.organizationId,
  });
  const result = (await response.json()) as {
    counts: Record<string, number>;
    oldestEligibleAt: string | null;
  };
  assertNoPrivateFields(result);
  return result;
}

async function injectProcessFailure(
  db: Database,
  a: PipelineFixture,
  id: string,
) {
  const row = await outbox(db, a, id, "PROCESS");
  assert.ok(row && row.attempts === 0 && !row.claimToken && !row.leaseUntil);
  await db.$transaction(async (tx) => {
    const updated = await tx.outboxEvent.updateMany({
      where: {
        ...scope(a),
        id: row.id,
        attempts: 0,
        failedAt: null,
        claimToken: null,
      },
      data: { attempts: 5, failedAt: new Date(), lastError: "PROCESS_ERROR" },
    });
    assert.equal(updated.count, 1);
    await tx.integrationAttempt.createMany({
      data: [1, 2, 3, 4, 5].map((number) => ({
        ...scope(a),
        outboxEventId: row.id,
        number,
        generation: 0,
        status: number === 5 ? "FAILED" : "RETRY",
        code: "PROCESS_ERROR",
      })),
    });
  });
  return row.id;
}

async function verifyDuplicateRecovery(
  db: Database,
  a: Identity,
  rowId: string,
) {
  const key = eventKey("same-recovery");
  const lock = `invonext.integration-recovery:${a.organizationId}:${key}`;
  let requests: Promise<Recovery[]> | undefined;
  let requestFailure: unknown;
  await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))::text`;
      requests = Promise.all([
        recover(a, rowId, 200, key),
        recover(a, rowId, 200, key),
      ]);
      void requests.catch((error: unknown) => {
        requestFailure = error;
      });
      await until(
        "Both recovery requests overlapped at the advisory lock",
        async () => {
          if (requestFailure) throw requestFailure;
          const [row] = await tx.$queryRaw<{ count: bigint }[]>`
            SELECT count(*) FROM pg_locks waiting
            JOIN pg_locks held
              ON (waiting.database,waiting.classid,waiting.objid,waiting.objsubid)
                 = (held.database,held.classid,held.objid,held.objsubid)
            WHERE held.locktype = 'advisory' AND held.granted
              AND held.pid = pg_backend_pid()
              AND waiting.locktype = 'advisory' AND NOT waiting.granted
          `;
          return row.count >= 2n ? true : undefined;
        },
        5_000,
      );
    },
    { timeout: 8_000 },
  );
  assert.ok(requests);
  const results = await requests;
  assert.deepEqual(results.map(({ replayed }) => replayed).sort(), [
    false,
    true,
  ]);
  assert.deepEqual(results[0].recovery, results[1].recovery);
  assert.equal(results[0].recovery.generation, 1);
  await recover(a, rowId, 409, key, "Conflicting verification reason");
  await recover(a, rowId, 409, eventKey("parallel-recovery"));
  return results[0].recovery;
}

test(
  "Phase 5 live integration recovery, external confirmation and reconciliation",
  { timeout: 360_000 },
  async () => {
    await assertPartnerVerificationEnvironment();
    const db = new Database(readLocalMigrationUrl());
    const children = new Set<ReturnType<typeof launch>>();
    const cache = new URL("../../../../.npm-cache/", import.meta.url);
    await mkdir(cache, { recursive: true });
    const temporary = await mkdtemp(
      fileURLToPath(new URL("phase-five-peer-", cache)),
    );
    const statePath = temporary + "/receipts.json";
    function start(
      filename: "worker.js" | "partner-simulator.js",
      args: string[],
      env?: NodeJS.ProcessEnv,
    ) {
      const child = launch(filename, args, env);
      children.add(child);
      return child;
    }
    try {
      const name = eventKey("phase-five");
      const a = await fixture(db, name + "-a", true);
      const b = await fixture(db, name + "-b", false);
      const admin = await account(db, name + "-a", "ADMIN");
      const denied = [];
      for (const role of [
        "INVENTORY_MANAGER",
        "ORDER_OPERATOR",
        "VIEWER",
      ] as const) {
        denied.push(await account(db, name + "-a", role));
      }
      const reconciliation = await account(
        db,
        name + "-reconciliation",
        "OWNER",
      );
      await verifyReconciliation(
        db,
        base,
        reconciliation.organizationId,
        reconciliation.cookie,
      );
      for (const [index, identity] of denied.entries()) {
        const headers = {
          Cookie: identity.cookie,
          "X-InvoNext-Organization": identity.organizationId,
        };
        await (
          await request(
            "/operations/reconciliation?scope=inventory",
            index === 0 ? 200 : 403,
            headers,
          )
        ).body?.cancel();
        await (
          await request(
            "/operations/reconciliation?scope=integration",
            403,
            headers,
          )
        ).body?.cancel();
      }
      const operator = await db.user.findUniqueOrThrow({
        where: { email: a.email },
        select: { id: true },
      });

      const externalSku = eventKey("new-mapping");
      const mapping = `/integrations/connectors/${a.id}/mappings`;
      const data = { externalSku, skuId: a.skuIds.CORE };
      const put = { method: "PUT" } as const;
      await mutate(b, mapping, 404, data, put);
      await mutate(a, mapping, 404, { ...data, skuId: b.skuIds.CORE }, put);
      for (const viewer of denied)
        await mutate(viewer, mapping, 403, data, put);
      assert.deepEqual(await mutate(admin, mapping, 200, data, put), {
        ...data,
        connectorId: a.id,
        replayed: false,
      });
      assert.deepEqual(await mutate(a, mapping, 200, data, put), {
        ...data,
        connectorId: a.id,
        replayed: true,
      });
      await mutate(a, mapping, 409, { ...data, skuId: a.skuIds.SECOND }, put);
      assert.equal(
        await db.externalSkuReference.count({
          where: { ...scope(a), externalSku },
        }),
        1,
      );
      assert.equal(
        await db.auditRecord.count({
          where: {
            organizationId: a.organizationId,
            entityId: a.id,
            action: "integration.mapping.create",
          },
        }),
        1,
      );

      let peer: ReturnType<typeof launch> | undefined;
      async function runPartner(responses: string, retryAfter?: string) {
        if (peer) await stopChild(peer);
        peer = start("partner-simulator.js", ["serve"], {
          ...partnerEnv(a),
          PARTNER_ACK_STATE_FILE: statePath,
          PARTNER_ACK_RESPONSES: responses,
          PARTNER_ACK_RETRY_AFTER: retryAfter,
        });
        const target = peer;
        await until(
          "Isolated simulator readiness",
          async () => {
            if (
              target
                .stdout()
                .includes("Partner simulator listening on 127.0.0.1:3322.")
            )
              return observe(a).catch(() => undefined);
          },
          10_000,
        );
        return target;
      }

      const retried = await sendOrder(a, "process-recovery", externalSku);
      const rowId = await injectProcessFailure(db, a, retried.id);
      const foreignActor = await db.user.findUniqueOrThrow({
        where: { email: b.email },
        select: { id: true },
      });
      const invalidRecovery = {
        outboxEventId: rowId,
        generation: 1,
        previousFailedAt: new Date(),
        previousError: "PROCESS_ERROR",
        reason: "Disposable tenant constraint verification",
        idempotencyKey: eventKey("db-invariant"),
      };
      await assert.rejects(
        db.integrationRecovery.create({
          data: {
            ...invalidRecovery,
            ...scope(a),
            actorUserId: foreignActor.id,
          },
        }),
        { code: "P2003" },
      );
      await assert.rejects(
        db.integrationRecovery.create({
          data: {
            ...invalidRecovery,
            ...scope(b),
            actorUserId: foreignActor.id,
          },
        }),
        { code: "P2003" },
      );
      const guardKey = eventKey("recovery-guard");
      for (const viewer of denied) await recover(viewer, rowId, 403, guardKey);
      await recover(b, rowId, 404, guardKey);
      await recover(a, rowId, 409, guardKey, undefined, {
        "X-InvoNext-Organization": b.organizationId,
      });
      await recover(a, rowId, 403, guardKey, undefined, {
        Origin: "https://example.invalid",
      });
      await recover(a, rowId, 401, guardKey, undefined, { Cookie: "" });
      await recover(a, rowId, 400, guardKey, " ");
      assert.equal(
        await db.integrationRecovery.count({
          where: { ...scope(a), outboxEventId: rowId },
        }),
        0,
      );
      const scheduled = await verifyDuplicateRecovery(db, a, rowId);
      const backlog = await integrationHealth(a);
      assert.equal(backlog.counts.pending, 1);
      assert.ok(backlog.oldestEligibleAt);
      assert.equal((await integrationHealth(b)).counts.pending, 0);
      const recorded = await db.integrationRecovery.findUniqueOrThrow({
        where: { id: scheduled.id },
      });
      assert.equal(recorded.actorUserId, operator.id);
      assert.equal(recorded.previousError, "PROCESS_ERROR");
      assert.equal(
        await db.auditRecord.count({
          where: {
            organizationId: a.organizationId,
            entityId: scheduled.id,
            actorUserId: operator.id,
            action: "integration.recovery.schedule",
          },
        }),
        1,
      );

      await runPartner("429,500,timeout,200", "4");
      let worker = start("worker.js", []);
      const firstRetry = await until(
        "Persisted first ACK rate-limit delay",
        async () => {
          const row = await outbox(db, a, retried.id, "ACK");
          return row?.attempts === 1 && row.lastError === "ACK_UNAVAILABLE"
            ? row
            : undefined;
        },
      );
      assert.equal(firstRetry.deliveryUncertain, false);
      const rateLimited = await settled(db, a, retried.id);
      assert.equal(rateLimited.result.attempts, 4);
      assert.equal(rateLimited.result.deliveryUncertain, false);
      const attempts = await db.integrationAttempt.findMany({
        where: { ...scope(a), outboxEventId: rateLimited.result.id },
        orderBy: { number: "asc" },
      });
      assert.ok(
        attempts[1].createdAt.getTime() - attempts[0].createdAt.getTime() >=
          4_000,
      );
      assert.deepEqual(
        attempts.map(({ status, deliveryUncertain }) => [
          status,
          deliveryUncertain,
        ]),
        [
          ["RETRY", false],
          ["RETRY", true],
          ["RETRY", true],
          ["SUCCEEDED", false],
        ],
      );
      assert.deepEqual((await observe(a)).outcomes, {
        "429": 1,
        "500": 1,
        timeout: 1,
        "200": 1,
      });
      assert.deepEqual(
        await db.integrationAttempt.findMany({
          where: { ...scope(a), outboxEventId: rowId },
          orderBy: { number: "asc" },
          select: { generation: true, number: true, status: true },
        }),
        [
          ...[1, 2, 3, 4, 5].map((number) => ({
            number,
            generation: 0,
            status: number === 5 ? "FAILED" : "RETRY",
          })),
          { number: 6, generation: 1, status: "SUCCEEDED" },
        ],
      );
      assert.equal(
        await db.externalOrderReference.count({
          where: { ...scope(a), externalOrderId: retried.externalOrderId },
        }),
        1,
      );
      assert.deepEqual(await stock(db, a, "CORE"), { onHand: 10, reserved: 1 });
      console.log(
        "Concurrent owner recovery produced one audited generation; live 429, Retry-After, 500 and timeout recovered without duplicate stock allocation.",
      );

      const firstPeer = await runPartner("accepted-timeout");
      const interrupted = await sendOrder(a, "peer-restart");
      await until(
        "Peer persisted acknowledgement before returning",
        async () => {
          const current = await observe(a);
          return current.outcomes["accepted-timeout"] === 1
            ? current
            : undefined;
        },
      );
      const active = await outbox(db, a, interrupted.id, "ACK");
      assert.ok(
        active?.claimToken && active.leaseUntil && active.attempts === 1,
      );
      await interrupt(worker, "Worker interrupted after peer persistence");
      await stopChild(firstPeer);
      await runPartner("422");
      const confirmation = await lookup(a, active.id);
      assert.equal(confirmation.id, active.id);
      assert.equal(confirmation.status, "accepted");
      assert.match(confirmation.fingerprint, /^[a-f0-9]{64}$/);
      const leaseUntil = active.leaseUntil.getTime();
      await until("Original worker lease expiry", async () =>
        Date.now() >= leaseUntil ? true : undefined,
      );
      await settleOutboxClaim(
        db,
        { ...active, claimToken: active.claimToken },
        { status: "SUCCEEDED" },
      );
      const stale = await outbox(db, a, interrupted.id, "ACK");
      assert.ok(
        stale && !stale.completedAt && stale.claimToken === active.claimToken,
      );
      worker = start("worker.js", []);
      const reclaimed = await settled(db, a, interrupted.id);
      assert.equal(reclaimed.result.id, active.id);
      assert.equal(reclaimed.result.attempts, 2);
      assert.equal(reclaimed.result.deliveryUncertain, false);
      assert.equal((await observe(a)).duplicates, 1);
      assert.equal((await observe(a)).accepted, 0);
      assert.deepEqual(
        await db.integrationAttempt.findMany({
          where: { ...scope(a), outboxEventId: active.id },
          orderBy: { number: "asc" },
          select: { code: true, deliveryUncertain: true },
        }),
        [
          { code: "LEASE_EXPIRED", deliveryUncertain: true },
          { code: null, deliveryUncertain: false },
        ],
      );
      assert.equal(
        await db.externalOrderReference.count({
          where: { ...scope(a), externalOrderId: interrupted.externalOrderId },
        }),
        1,
      );
      assert.deepEqual(await stock(db, a, "CORE"), { onHand: 10, reserved: 2 });
      console.log(
        "Worker and simulator restarted after peer acceptance; persisted peer lookup and single duplicate confirmation preserved the stable identity.",
      );

      await runPartner("wrong-body-id");
      const invalid = await sendOrder(a, "invalid-acknowledgement");
      const confirmed = await settled(db, a, invalid.id);
      assert.equal(confirmed.result.attempts, 2);
      assert.equal((await observe(a)).duplicates, 1);
      assert.equal(
        await db.integrationAttempt.count({
          where: {
            ...scope(a),
            outboxEventId: confirmed.result.id,
            deliveryUncertain: true,
          },
        }),
        1,
      );

      await runPartner("503,422");
      const ambiguous = await sendOrder(a, "ambiguous-delivery");
      const unconfirmed = await settled(db, a, ambiguous.id, false);
      assert.equal(unconfirmed.result.lastError, "ACK_REJECTED");
      assert.equal(unconfirmed.result.deliveryUncertain, true);
      const failureHealth = await integrationHealth(a);
      assert.equal(failureHealth.counts.terminalFailure, 1);
      assert.equal(failureHealth.counts.unknownDeliveryOutcome, 1);
      assert.equal(
        (await integrationHealth(b)).counts.unknownDeliveryOutcome,
        0,
      );
      await recover(
        a,
        unconfirmed.result.id,
        409,
        eventKey("ambiguous-replay"),
      );
      assert.equal(
        await db.integrationRecovery.count({
          where: { ...scope(a), outboxEventId: unconfirmed.result.id },
        }),
        0,
      );

      await runPartner("429");
      const rejected = await sendOrder(
        a,
        "known-delivery-exhaustion",
        eventKey("unmapped"),
      );
      const exhausted = await settled(db, a, rejected.id, false);
      assert.equal(exhausted.event.status, "REJECTED");
      assert.equal(exhausted.result.attempts, 5);
      assert.equal(exhausted.result.deliveryUncertain, false);
      assert.equal((await observe(a)).attempts, 5);
      const rejectedProcess = await outbox(db, a, rejected.id, "PROCESS");
      assert.ok(rejectedProcess?.completedAt);
      await recover(a, rejectedProcess.id, 409, eventKey("business-replay"));
      await runPartner("422");
      const ackRecovery = await recover(
        admin,
        exhausted.result.id,
        200,
        eventKey("ack-recovery"),
      );
      const failedAgain = await until("Manual ACK cycle terminal", async () => {
        const row = await outbox(db, a, rejected.id, "ACK");
        return row?.generation === 1 && row.failedAt ? row : undefined;
      });
      assert.equal(failedAgain.id, exhausted.result.id);
      assert.equal(failedAgain.attempts, 6);
      assert.equal(failedAgain.cycleStartAttempt, 5);
      assert.equal(failedAgain.lastError, "ACK_REJECTED");
      assert.equal(ackRecovery.recovery.outboxEventId, exhausted.result.id);
      await recover(
        a,
        exhausted.result.id,
        409,
        eventKey("second-manual-cycle"),
      );
      assert.equal((await outbox(db, a, rejected.id, "PROCESS"))?.attempts, 1);
      assert.equal(
        await db.externalOrderReference.count({
          where: {
            ...scope(a),
            externalOrderId: rejected.externalOrderId,
            salesOrderId: { not: null },
          },
        }),
        0,
      );

      await runPartner("422");
      const refused = await sendOrder(a, "recoverable-ack");
      const declined = await settled(db, a, refused.id, false);
      await runPartner("200");
      await recover(admin, declined.result.id, 200, eventKey("restore-ack"));
      const delivered = await settled(db, a, refused.id);
      assert.equal(delivered.result.id, declined.result.id);
      assert.equal(delivered.result.generation, 1);
      assert.equal(delivered.result.attempts, 2);
      assert.equal(
        await db.externalOrderReference.count({
          where: { ...scope(a), externalOrderId: refused.externalOrderId },
        }),
        1,
      );
      const detail = await request(`/integrations/events/${refused.id}`, 200, {
        Cookie: a.cookie,
      });
      assertNoPrivateFields(await detail.json());
      await (
        await request(`/integrations/events/${refused.id}`, 404, {
          Cookie: b.cookie,
        })
      ).body?.cancel();
      assert.ok(peer);
      await stopChild(peer);
      const offline = await sendOrder(a, "peer-offline");
      const connectionRetry = await until(
        "Retry after the absent peer refused connection",
        async () => {
          const row = await outbox(db, a, offline.id, "ACK");
          return row?.lastError === "ACK_UNAVAILABLE" ? row : undefined;
        },
      );
      assert.equal(connectionRetry.deliveryUncertain, false);
      await runPartner("200");
      const online = await settled(db, a, offline.id);
      assert.equal(online.result.id, connectionRetry.id);
      assert.ok(online.result.attempts >= 2);
      console.log(
        "Wrong response identity, ambiguous terminal state, confirmed exhaustion, one-cycle limits and a successful ACK recovery were verified.",
      );

      if (process.env.P02_SAVE_PHASE_FIVE_BROWSER_FIXTURE === "1") {
        await runPartner("422");
        const browser = await sendOrder(a, "browser-operator-recovery");
        const browserAck = await settled(db, a, browser.id, false);
        await writeFile(
          new URL("m007-browser-fixture.json", cache),
          JSON.stringify({
            email: a.email,
            password: a.password,
            organizationId: a.organizationId,
            eventId: browser.id,
            outboxEventId: browserAck.result.id,
            connectorId: a.id,
            connectorSecret: a.secret.toString("base64url"),
            statePath,
          }),
          { flag: "wx", mode: 0o600 },
        );
      }
    } finally {
      const exits = await Promise.allSettled([...children].map(stopChild));
      await db.$disconnect();
      assert.ok(exits.every(({ status }) => status === "fulfilled"));
    }
  },
);
