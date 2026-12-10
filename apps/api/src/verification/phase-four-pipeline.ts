import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { readAppOrigin, readQueueConfig } from "../config.js";
import type { Database } from "../database.js";
import {
  acknowledgementUrl,
  normalizePartnerUuid,
  signAcknowledgement,
  signWebhook,
  type PartnerOrder,
} from "../integrations/contract.js";
import {
  integrationQueue,
  type IntegrationJob,
} from "../integrations/dispatcher.js";

export type PipelineFixture = {
  id: string;
  organizationId: string;
  secret: Buffer;
  warehouseId: string;
  supplierId: string;
  skuIds: { CORE: string; RACE: string; SECOND: string };
  cookie: string;
};

type RedisControl = (action: "stop" | "start") => Promise<void>;
type Managed = {
  child: ChildProcess;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stdout: () => string;
};
type Observations = {
  attempts: number;
  accepted: number;
  duplicates: number;
  outcomes: Record<string, number>;
};

const api = "http://127.0.0.1:3321/api/v1";
const fixtureKind = "PROCESS" as const;

export function launch(
  filename: "partner-simulator.js" | "worker.js",
  args: string[],
  extraEnv: NodeJS.ProcessEnv = {},
): Managed {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../" + filename, import.meta.url)), ...args],
    {
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    },
  );
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    if (stdout.length < 16_384) stdout += chunk.toString("utf8");
  });
  const exited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal }));
    child.once("error", () => resolve({ code: -1, signal: null }));
  });
  return { child, exited, stdout: () => stdout };
}

async function bounded<T>(
  value: Promise<T>,
  label: string,
  milliseconds: number,
) {
  return Promise.race([
    value,
    delay(milliseconds, undefined, { ref: false }).then(() => {
      throw new Error(label + " timed out.");
    }),
  ]);
}

export async function stopChild(target: Managed) {
  const { child } = target;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
  return bounded(target.exited, "Child exit", 8_000);
}

export async function interrupt(target: Managed, label: string) {
  const { child } = target;
  assert.ok(
    child.pid && child.exitCode === null && child.signalCode === null,
    "Expected an active worker.",
  );
  const exit = await stopChild(target);
  assert.ok(
    exit.signal === "SIGKILL" || (exit.code !== null && exit.code !== 0),
    "Worker did not terminate unexpectedly.",
  );
  console.log(
    label +
      " stopped worker PID " +
      child.pid +
      " with " +
      (exit.signal ?? "exit " + exit.code) +
      ".",
  );
}

export async function until<T>(
  label: string,
  read: () => Promise<T | undefined>,
  milliseconds = 44_000,
): Promise<T> {
  const deadline = performance.now() + milliseconds;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await delay(110);
  } while (performance.now() < deadline);
  throw new Error(label + " was not observed.");
}

export function eventKey(label: string) {
  return label + "-" + randomUUID();
}

export function scope(a: PipelineFixture) {
  return { organizationId: a.organizationId, connectorId: a.id };
}

export function partnerEnv(a: PipelineFixture) {
  return {
    PARTNER_CONNECTOR_ID: a.id,
    PARTNER_CONNECTOR_SECRET: a.secret.toString("base64url"),
  };
}

export async function observe(a: PipelineFixture): Promise<Observations> {
  const result = await fetch(acknowledgementUrl + "/observations", {
    headers: {
      "X-InvoNext-Connector-Id": a.id,
      "X-InvoNext-Signature": signAcknowledgement(
        a.secret,
        a.id,
        Buffer.alloc(0),
      ),
    },
    redirect: "error",
    signal: AbortSignal.timeout(1_000),
  });
  assert.equal(
    result.status,
    200,
    "The simulator observation endpoint failed.",
  );
  return result.json() as Promise<Observations>;
}

export async function send(
  a: PipelineFixture,
  externalEventId: string,
  order: PartnerOrder,
) {
  const raw = Buffer.from(JSON.stringify(order), "utf8");
  const timestamp = String(Math.floor(Date.now() / 1000));
  const response = await fetch(api + "/webhooks/" + a.id, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-InvoNext-Event-Id": externalEventId,
      "X-InvoNext-Timestamp": timestamp,
      "X-InvoNext-Signature": signWebhook(
        a.secret,
        a.id,
        externalEventId,
        timestamp,
        raw,
      ),
    },
    body: new Uint8Array(raw),
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 202, "The pipeline event was not accepted.");
  const payload = (await response.json()) as { id?: unknown };
  const id = normalizePartnerUuid(payload.id);
  assert.ok(id, "The pipeline event receipt is missing.");
  return id;
}

async function order(db: Database, a: PipelineFixture, inboundEventId: string) {
  const orderRef = await db.externalOrderReference.findFirst({
    where: { ...scope(a), inboundEventId },
    select: { salesOrderId: true },
  });
  assert.ok(orderRef?.salesOrderId, "The imported sales order is missing.");
  return orderRef.salesOrderId;
}

export function outbox(
  db: Database,
  a: PipelineFixture,
  inboundEventId: string,
  kind: "PROCESS" | "ACK",
) {
  return db.outboxEvent.findFirst({
    where: { ...scope(a), inboundEventId, kind },
  });
}

export async function settled(
  db: Database,
  a: PipelineFixture,
  eventId: string,
  success = true,
) {
  const result = await until(
    "Terminal acknowledgement outbox state",
    async () => {
      const row = await outbox(db, a, eventId, "ACK");
      return row && (row.completedAt || row.failedAt) ? row : undefined;
    },
  );
  const event = await db.inboundEvent.findFirstOrThrow({
    where: { ...scope(a), id: eventId },
    select: { status: true, outcomeCode: true },
  });
  assert.notEqual(event.status, "PENDING");
  assert.equal(
    Boolean(result.completedAt),
    success,
    "Unexpected acknowledgement completion state.",
  );
  assert.equal(
    Boolean(result.failedAt),
    !success,
    "Unexpected acknowledgement failure state.",
  );
  return { event, result };
}

export async function stock(
  db: Database,
  a: PipelineFixture,
  sku: keyof PipelineFixture["skuIds"],
) {
  return db.stockBalance.findFirstOrThrow({
    where: {
      organizationId: a.organizationId,
      warehouseId: a.warehouseId,
      skuId: a.skuIds[sku],
    },
    select: { onHand: true, reserved: true },
  });
}

async function salesMutation(
  a: PipelineFixture,
  path: string,
  body: object,
  key?: string,
) {
  return fetch(api + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: a.cookie,
      Origin: readAppOrigin(),
      "X-InvoNext-Organization": a.organizationId,
      ...(key && { "Idempotency-Key": key }),
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
}

async function compareRace(db: Database, a: PipelineFixture) {
  const draft = await salesMutation(a, "/sales-orders", {
    warehouseId: a.warehouseId,
    lines: [{ skuId: a.skuIds.RACE, orderedQuantity: 7 }],
  });
  assert.equal(draft.status, 201);
  const internal = (await draft.json()) as { id: string };
  assert.ok(normalizePartnerUuid(internal.id));
  const externalOrderId = eventKey("race-order");

  let pending: Promise<[Response, string]> | undefined;
  try {
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`
        SELECT sku_id FROM stock_balances
        WHERE organization_id = ${a.organizationId}::uuid
          AND warehouse_id = ${a.warehouseId}::uuid AND sku_id = ${a.skuIds.RACE}::uuid
        FOR UPDATE
      `;
        pending = Promise.all([
          salesMutation(
            a,
            "/sales-orders/" + internal.id + "/reserve",
            {},
            eventKey("race-reserve"),
          ),
          send(a, eventKey("race-event"), {
            externalOrderId,
            lines: [{ externalSku: "RACE", quantity: 6 }],
          }),
        ]);
        void pending.catch(() => undefined);
        await until(
          "Both stock mutations waiting on PostgreSQL",
          async () => {
            const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE '%UPDATE stock_balances%'
        `;
            if (count >= 2n) return true;
          },
          3_200,
        );
      },
      { timeout: 6_000 },
    );
  } catch (error) {
    await pending?.catch(() => undefined);
    throw error;
  }

  assert.ok(pending, "The concurrent requests were not started.");
  const [internalResponse, externalId] = await pending;
  await internalResponse.body?.cancel();
  const { event } = await settled(db, a, externalId);
  if (internalResponse.status === 200) {
    assert.equal(event.status, "INSUFFICIENT_STOCK");
    assert.deepEqual(await stock(db, a, "RACE"), { onHand: 10, reserved: 7 });
  } else {
    assert.equal(internalResponse.status, 409);
    assert.equal(event.status, "RESERVED");
    assert.deepEqual(await stock(db, a, "RACE"), { onHand: 10, reserved: 6 });
  }
  console.log(
    "Concurrent stock locks observed: internal 7 units HTTP " +
      internalResponse.status +
      ", external 6 units " +
      event.status +
      ".",
  );
}

async function reconcile(db: Database, a: PipelineFixture) {
  for (const sku of ["CORE", "RACE", "SECOND"] as const) {
    const where = {
      organizationId: a.organizationId,
      warehouseId: a.warehouseId,
      skuId: a.skuIds[sku],
    };
    const [balance, movements, active] = await Promise.all([
      stock(db, a, sku),
      db.stockMovement.findMany({
        where,
        select: { type: true, quantity: true },
      }),
      db.salesReservation.findMany({
        where: { ...where, salesOrder: { status: "RESERVED" } },
        select: { quantity: true },
      }),
    ]);
    const physical = movements.reduce(
      (sum, item) =>
        sum + (item.type === "RECEIPT" ? item.quantity : -item.quantity),
      0,
    );
    const reserved = active.reduce((sum, item) => sum + item.quantity, 0);
    assert.deepEqual(
      balance,
      { onHand: physical, reserved },
      sku + " did not reconcile.",
    );
    assert.ok(balance.onHand >= balance.reserved && balance.reserved >= 0);
  }
}

export async function verifyPipeline(
  db: Database,
  a: PipelineFixture,
  redisControl?: RedisControl,
): Promise<{ eventId: string; salesOrderId: string }> {
  assert.ok(
    redisControl,
    "Redis lifecycle control is required for pipeline verification.",
  );
  assert.equal(
    readAppOrigin(),
    "http://127.0.0.1:3320",
    "Use the isolated local origin.",
  );
  const children = new Set<Managed>();
  let paused = false;
  let redisStopped = false;
  let redis: Redis | undefined;
  let queue: Queue<IntegrationJob> | undefined;
  function managed(
    filename: "worker.js" | "partner-simulator.js",
    args: string[],
    env?: NodeJS.ProcessEnv,
  ) {
    const result = launch(filename, args, env);
    children.add(result);
    return result;
  }
  async function simulator(responses: string) {
    const server = managed("partner-simulator.js", ["serve"], {
      ...partnerEnv(a),
      PARTNER_ACK_RESPONSES: responses,
    });
    await until(
      "Partner simulator readiness",
      async () => {
        if (
          !server
            .stdout()
            .includes("Partner simulator listening on 127.0.0.1:3322.")
        )
          return;
        return observe(a).catch(() => undefined);
      },
      10_000,
    );
    return server;
  }

  try {
    const firstSimulator = await simulator("accepted-timeout,200");
    const firstExternal = eventKey("outage-order");
    redisStopped = true;
    await redisControl("stop");
    const sender = managed(
      "partner-simulator.js",
      ["send", eventKey("outage-event"), firstExternal, "CORE:3"],
      partnerEnv(a),
    );
    assert.equal(
      (await bounded(sender.exited, "Partner send command", 15_000)).code,
      0,
      "Partner send command failed.",
    );
    const sendOutput = JSON.parse(sender.stdout()) as { id?: unknown };
    const eventId = normalizePartnerUuid(sendOutput.id);
    assert.ok(eventId, "Partner CLI did not return a durable receipt.");
    const pending = await db.inboundEvent.findFirstOrThrow({
      where: { ...scope(a), id: eventId },
    });
    assert.equal(pending.status, "PENDING");
    const pendingOutbox = await outbox(db, a, eventId, fixtureKind);
    assert.ok(
      pendingOutbox &&
        pendingOutbox.attempts === 0 &&
        !pendingOutbox.completedAt,
    );
    assert.deepEqual(await stock(db, a, "CORE"), { onHand: 10, reserved: 0 });
    console.log(
      "Simulator received 202 while Redis was stopped; event and PROCESS row were durable.",
    );
    await redisControl("start");
    redisStopped = false;

    const { redisUrl, prefix } = readQueueConfig();
    assert.equal(
      prefix,
      "invonext-p02",
      "Use the isolated integration queue prefix.",
    );
    const redisTarget = new URL(redisUrl);
    assert.equal(redisTarget.hostname, "127.0.0.1");
    assert.equal(redisTarget.port, "56379");
    redis = new Redis(redisUrl, {
      connectTimeout: 2_000,
      commandTimeout: 2_000,
      maxRetriesPerRequest: 1,
    });
    redis.on("error", () => undefined);
    queue = new Queue<IntegrationJob>(integrationQueue, {
      connection: redis,
      prefix,
    });
    queue.on("error", () => undefined);
    await bounded(queue.waitUntilReady(), "Isolated queue connection", 12_000);
    assert.equal(
      await queue.isPaused(),
      false,
      "Reconcile the already paused integration queue before verification.",
    );
    paused = true;
    await queue.pause();
    const pausedQueue = queue;
    const publisher = managed("worker.js", []);
    const dispatched = await until(
      "Lease and paused queue publication",
      async () => {
        const row = await outbox(db, a, eventId, fixtureKind);
        if (
          row?.claimToken &&
          row.leaseUntil &&
          row.attempts === 0 &&
          (await pausedQueue.getJob(row.id + "-" + row.claimToken))
        )
          return row;
      },
      25_000,
    );
    await interrupt(publisher, "Dispatcher publication interruption");
    await until(
      "Abandoned dispatch lease expiry",
      async () => {
        if (
          dispatched.leaseUntil &&
          dispatched.leaseUntil.getTime() <= Date.now()
        )
          return true;
      },
      12_000,
    );
    assert.equal((await outbox(db, a, eventId, fixtureKind))?.attempts, 0);
    await queue.resume();
    paused = false;

    const firstWorker = managed("worker.js", []);
    await until("Partner commit before timed-out response", async () => {
      const observed = await observe(a);
      if (
        observed.accepted === 1 &&
        observed.outcomes["accepted-timeout"] === 1
      )
        return observed;
    });
    const accepted = await outbox(db, a, eventId, "ACK");
    assert.ok(
      accepted &&
        accepted.attempts === 1 &&
        !accepted.completedAt &&
        !accepted.failedAt,
    );
    await interrupt(firstWorker, "Acknowledgement response interruption");
    managed("worker.js", []);
    const recovered = await settled(db, a, eventId);
    assert.equal(recovered.event.status, "RESERVED");
    assert.equal(
      recovered.result.id,
      accepted.id,
      "The acknowledgement identity changed.",
    );
    assert.equal(recovered.result.attempts, 2);
    assert.deepEqual(
      await db.integrationAttempt.findMany({
        where: { ...scope(a), outboxEventId: recovered.result.id },
        select: { status: true, code: true },
        orderBy: { number: "asc" },
      }),
      [
        { status: "RETRY", code: "LEASE_EXPIRED" },
        { status: "SUCCEEDED", code: null },
      ],
    );
    assert.equal((await outbox(db, a, eventId, fixtureKind))?.attempts, 1);
    const sameProcess = await observe(a);
    assert.equal(sameProcess.accepted, 1);
    assert.equal(sameProcess.duplicates, 1);
    assert.equal(sameProcess.attempts, 2);
    console.log(
      "Recovered stable ACK: one simulator acceptance, one replay, and a fenced lease-expired attempt.",
    );
    const salesOrderId = await order(db, a, eventId);
    assert.equal(
      await db.externalOrderReference.count({
        where: { ...scope(a), externalOrderId: firstExternal },
      }),
      1,
    );
    assert.equal(
      await db.salesReservation.count({
        where: { organizationId: a.organizationId, salesOrderId },
      }),
      1,
    );
    const identity = await db.salesOrderEvent.findFirstOrThrow({
      where: {
        organizationId: a.organizationId,
        salesOrderId,
        action: "RESERVE",
      },
      select: { actorConnectorId: true, actorUserId: true },
    });
    assert.deepEqual(identity, { actorConnectorId: a.id, actorUserId: null });
    assert.deepEqual(await stock(db, a, "CORE"), { onHand: 10, reserved: 3 });

    const left = a.skuIds.CORE < a.skuIds.SECOND ? "CORE" : "SECOND";
    const right = left === "CORE" ? "SECOND" : "CORE";
    const tooMany = { CORE: 8, SECOND: 5 };
    for (const shortage of [left, right] as const) {
      const other = shortage === left ? right : left;
      const badId = await send(a, eventKey("shortage"), {
        externalOrderId: eventKey("short-order"),
        lines: [
          { externalSku: other, quantity: 1 },
          { externalSku: shortage, quantity: tooMany[shortage] },
        ],
      });
      const bad = await settled(db, a, badId);
      assert.equal(bad.event.status, "INSUFFICIENT_STOCK");
      const draftId = await order(db, a, badId);
      assert.equal(
        (
          await db.salesOrder.findFirstOrThrow({
            where: { organizationId: a.organizationId, id: draftId },
            select: { status: true },
          })
        ).status,
        "DRAFT",
      );
      assert.equal(
        await db.salesReservation.count({
          where: { organizationId: a.organizationId, salesOrderId: draftId },
        }),
        0,
      );
      assert.deepEqual(await stock(db, a, "CORE"), { onHand: 10, reserved: 3 });
      assert.deepEqual(await stock(db, a, "SECOND"), {
        onHand: 4,
        reserved: 0,
      });
    }

    const multiline: PartnerOrder = {
      externalOrderId: eventKey("multi-order"),
      lines: [
        { externalSku: "CORE", quantity: 2 },
        { externalSku: "SECOND", quantity: 2 },
      ],
    };
    const multiId = await send(a, eventKey("multiline"), multiline);
    assert.equal((await settled(db, a, multiId)).event.status, "RESERVED");
    const multiOrderId = await order(db, a, multiId);
    const repeated = await send(a, eventKey("reordered"), {
      ...multiline,
      lines: [...multiline.lines].reverse(),
    });
    assert.equal((await settled(db, a, repeated)).event.status, "RESERVED");
    const conflict = await send(a, eventKey("changed-order"), {
      ...multiline,
      lines: [{ externalSku: "CORE", quantity: 3 }, multiline.lines[1]],
    });
    const conflicting = await settled(db, a, conflict);
    assert.deepEqual(conflicting.event, {
      status: "REJECTED",
      outcomeCode: "EXTERNAL_ORDER_CONFLICT",
    });
    assert.equal(
      await db.externalOrderReference.count({
        where: { ...scope(a), externalOrderId: multiline.externalOrderId },
      }),
      1,
    );
    assert.deepEqual(await stock(db, a, "CORE"), { onHand: 10, reserved: 5 });
    assert.deepEqual(await stock(db, a, "SECOND"), { onHand: 4, reserved: 2 });
    const fulfill = await salesMutation(
      a,
      "/sales-orders/" + multiOrderId + "/fulfill",
      {},
      eventKey("fulfill"),
    );
    await fulfill.body?.cancel();
    assert.equal(fulfill.status, 200);
    assert.deepEqual(await stock(db, a, "CORE"), { onHand: 8, reserved: 3 });
    assert.deepEqual(await stock(db, a, "SECOND"), { onHand: 2, reserved: 0 });
    await compareRace(db, a);

    await stopChild(firstSimulator);
    const faultSimulator = await simulator("422,307,503,timeout,200");
    for (const name of ["terminal", "redirect", "retry"] as const) {
      const id = await send(a, eventKey(name), {
        externalOrderId: eventKey(name + "-order"),
        lines: [{ externalSku: "UNREGISTERED-" + randomUUID(), quantity: 1 }],
      });
      const retry = name === "retry";
      const { event, result } = await settled(db, a, id, retry);
      assert.equal(event.status, "REJECTED");
      assert.equal(result.attempts, retry ? 3 : 1);
      assert.equal(result.lastError, retry ? null : "ACK_REJECTED");
      const attempts = await db.integrationAttempt.findMany({
        where: { ...scope(a), outboxEventId: result.id },
        orderBy: { number: "asc" },
        select: { status: true, code: true },
      });
      assert.deepEqual(
        attempts,
        retry
          ? [
              { status: "RETRY", code: "ACK_UNAVAILABLE" },
              { status: "RETRY", code: "ACK_UNAVAILABLE" },
              { status: "SUCCEEDED", code: null },
            ]
          : [{ status: "FAILED", code: "ACK_REJECTED" }],
      );
    }
    const responses = await observe(a);
    assert.equal(responses.attempts, 5);
    assert.deepEqual(responses.outcomes, {
      "422": 1,
      "307": 1,
      "503": 1,
      timeout: 1,
      "200": 1,
    });
    console.log(
      "Actual peer 422 and 307 stopped immediately; 503 and timeout retried to 200.",
    );
    await stopChild(faultSimulator);
    await simulator("503");
    const exhaustedId = await send(a, eventKey("retry-limit"), {
      externalOrderId: eventKey("retry-limit-order"),
      lines: [{ externalSku: "UNREGISTERED-" + randomUUID(), quantity: 1 }],
    });
    const exhausted = await settled(db, a, exhaustedId, false);
    assert.equal(exhausted.result.attempts, 5);
    assert.equal(exhausted.result.lastError, "ACK_UNAVAILABLE");
    assert.equal((await observe(a)).attempts, 5);
    console.log(
      "Transient HTTP failure reached the durable five-attempt limit.",
    );
    await reconcile(db, a);
    return { eventId, salesOrderId };
  } finally {
    const exitResults = await Promise.allSettled([...children].map(stopChild));
    try {
      if (redisStopped) await redisControl("start");
      if (paused) await queue?.resume();
    } finally {
      try {
        if (queue) await bounded(queue.close(), "Isolated queue close", 8_000);
      } finally {
        redis?.disconnect();
      }
    }
    assert.ok(
      exitResults.every(({ status }) => status === "fulfilled"),
      "A verification child did not stop.",
    );
  }
}
