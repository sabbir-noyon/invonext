import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
} from "../config.js";
import type { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import { maxPartnerBodyBytes } from "../integrations/contract.js";
import { sealConnectorSecret } from "../integrations/credentials.js";

export interface ConnectorFixture {
  id: string;
  organizationId: string;
  secret: Buffer;
}

type WebhookOptions = {
  time?: string | null;
  eventHeader?: string | null;
  signature?: string | null;
  signedBody?: Buffer;
  headers?: Record<string, string>;
};
type Reply = { id: string; status: "accepted" };
type Transaction = Prisma.TransactionClient;

const base = "http://127.0.0.1:3321/api/v1/webhooks/";

function signingDigest(
  secret: Buffer,
  id: string,
  event: string,
  time: string,
  body: Buffer,
) {
  return createHmac("sha256", secret)
    .update("invonext.webhook.v1\n" + id + "\n" + event + "\n" + time + "\n")
    .update(body)
    .digest("hex");
}

async function deliver(
  connector: ConnectorFixture,
  event: string,
  body: Buffer,
  expected: number,
  options: WebhookOptions = {},
): Promise<Reply | undefined> {
  const now = String(Math.floor(Date.now() / 1000));
  const signedTime = options.time ?? now;
  const signedEvent = options.eventHeader ?? event;
  const signature =
    options.signature ??
    signingDigest(
      connector.secret,
      connector.id,
      signedEvent,
      signedTime,
      options.signedBody ?? body,
    );
  const headers = new Headers({
    "Content-Type": "application/json",
    ...options.headers,
  });
  if (options.time !== null) headers.set("X-InvoNext-Timestamp", signedTime);
  if (options.eventHeader !== null)
    headers.set("X-InvoNext-Event-Id", signedEvent);
  if (options.signature !== null)
    headers.set("X-InvoNext-Signature", signature);

  const response = await fetch(base + connector.id, {
    method: "POST",
    headers,
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(12_000),
    redirect: "error",
  });
  assert.equal(
    response.status,
    expected,
    "Unexpected webhook response status.",
  );
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  const result: unknown = await response.json();
  if (expected === 202) {
    assert.ok(
      result &&
        typeof result === "object" &&
        "id" in result &&
        "status" in result,
    );
    assert.equal(result.status, "accepted");
    assert.equal(typeof result.id, "string");
    assert.match(
      result.id as string,
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
    );
    assert.deepEqual(Object.keys(result).sort(), ["id", "status"]);
    return result as Reply;
  }
  assert.ok(result && typeof result === "object" && "error" in result);
  assert.deepEqual(Object.keys(result), ["error"]);
  assert.ok(
    result.error &&
      typeof result.error === "object" &&
      "status" in result.error,
  );
  assert.equal(result.error.status, expected);
}

function snapshot(db: Database, connectors: ConnectorFixture[]) {
  const inScope = { in: connectors.map(({ id }) => id) };
  const orderBy = { id: "asc" as const };
  return db.$transaction(
    [
      db.inboundEvent.findMany({ where: { connectorId: inScope }, orderBy }),
      db.outboxEvent.findMany({ where: { connectorId: inScope }, orderBy }),
      db.auditRecord.findMany({
        where: { actorConnectorId: inScope },
        orderBy,
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
}

async function proveReceipt(
  db: Database,
  connector: ConnectorFixture,
  id: string,
  eventId: string,
  body: Buffer,
) {
  const scope = {
    organizationId: connector.organizationId,
    connectorId: connector.id,
  };
  const events = await db.inboundEvent.findMany({
    where: { ...scope, externalEventId: eventId },
  });
  assert.equal(
    events.length,
    1,
    "Exactly one inbound event must be persisted.",
  );
  assert.equal(events[0].id, id);
  assert.equal(events[0].status, "PENDING");
  assert.equal(
    events[0].fingerprint,
    createHash("sha256").update(body).digest("hex"),
  );
  assert.deepEqual(events[0].payload, JSON.parse(body.toString("utf8")));
  const dispatch = await db.outboxEvent.findMany({
    where: { ...scope, inboundEventId: id },
  });
  assert.equal(
    dispatch.length,
    1,
    "Exactly one dispatch intent must be persisted.",
  );
  assert.equal(dispatch[0].kind, "PROCESS");
  assert.equal(dispatch[0].attempts, 0);
  assert.equal(dispatch[0].completedAt, null);
  const audit = await db.auditRecord.findMany({
    where: {
      organizationId: scope.organizationId,
      actorConnectorId: scope.connectorId,
      entityId: id,
      entityType: "inbound_event",
      action: "integration.receive",
    },
    select: { actorUserId: true },
  });
  assert.deepEqual(audit, [{ actorUserId: null }]);
}

async function expectWaiters(
  db: Database,
  blockerPid: number,
  pattern: string,
  minimum: bigint,
) {
  const deadline = performance.now() + 2500;
  while (performance.now() < deadline) {
    const [waiters] = await db.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) FROM pg_stat_activity AS activity
      WHERE activity.datname = current_database()
        AND activity.wait_event_type = 'Lock'
        AND activity.query ILIKE ${pattern}
        AND ${blockerPid}::integer = ANY(pg_blocking_pids(activity.pid))
    `;
    if (waiters.count >= minimum) return;
    await delay(30);
  }
  throw new Error(
    "PostgreSQL did not report the required verification lock waiters.",
  );
}

async function backendId(tx: Transaction) {
  const [connection] = await tx.$queryRaw<
    { pid: number }[]
  >`SELECT pg_backend_pid() AS pid`;
  return connection.pid;
}

async function parallelDuplicates(
  db: Database,
  connector: ConnectorFixture,
  event: string,
  body: Buffer,
) {
  let requests: Promise<(Reply | undefined)[]> | undefined;
  try {
    await db.$transaction(
      async (tx) => {
        const blockerPid = await backendId(tx);
        const key = `invonext.inbound-event:${connector.organizationId}:${connector.id}:${event}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
        requests = Promise.all([
          deliver(connector, event, body, 202),
          deliver(connector, event, body, 202),
        ]);
        void requests.catch(() => undefined);
        await expectWaiters(db, blockerPid, "%pg_advisory_xact_lock%", 2n);
      },
      { timeout: 6_000 },
    );
  } catch (error) {
    await requests?.catch(() => undefined);
    throw error;
  }
  assert.ok(
    requests,
    "No duplicate requests reached the verification barrier.",
  );
  return requests;
}

async function blockAuditWrite(
  db: Database,
  connector: ConnectorFixture,
  event: string,
  body: Buffer,
) {
  let request: Promise<Reply | undefined> | undefined;
  try {
    await db.$transaction(
      async (tx) => {
        const blockerPid = await backendId(tx);
        await tx.$executeRaw`LOCK TABLE audit_records IN SHARE MODE`;
        request = deliver(connector, event, body, 503);
        void request.catch(() => undefined);
        await expectWaiters(db, blockerPid, "%INSERT%audit_records%", 1n);
        await request;
      },
      { timeout: 9_000 },
    );
  } catch (error) {
    await request?.catch(() => undefined);
    throw error;
  }
}

export async function verifyWebhooks(
  db: Database,
  a: ConnectorFixture,
  b: ConnectorFixture,
): Promise<void> {
  const config = readApiConfig();
  assert.equal(
    config.port,
    3321,
    "Webhook verification requires the isolated API port.",
  );
  assert.equal(readAppOrigin(), "http://127.0.0.1:3320");
  assert.equal(
    config.databaseUrl,
    readLocalMigrationUrl(),
    "Webhook verification requires the migrated local database.",
  );
  assert.notEqual(a.organizationId, b.organizationId);

  const source = await db.integrationConnector.findFirstOrThrow({
    where: { id: a.id, organizationId: a.organizationId, active: true },
    select: { warehouseId: true },
  });
  const inactive: ConnectorFixture = {
    id: randomUUID(),
    organizationId: a.organizationId,
    secret: randomBytes(32),
  };
  const peer: ConnectorFixture = {
    id: randomUUID(),
    organizationId: a.organizationId,
    secret: randomBytes(32),
  };
  const run = randomBytes(6).toString("hex");
  await db.integrationConnector.createMany({
    data: [inactive, peer].map((connector) => ({
      id: connector.id,
      organizationId: connector.organizationId,
      warehouseId: source.warehouseId,
      name:
        (connector === inactive ? "Inactive" : "Active") +
        " webhook verification " +
        run,
      active: connector !== inactive,
      secretBox: sealConnectorSecret(connector.secret, connector.id),
    })),
  });

  const fixtures = [a, b, inactive, peer];
  const valid = {
    externalOrderId: "webhook-contract-" + run,
    lines: [{ externalSku: "VERIFY-WEBHOOK-UNMAPPED", quantity: 3 }],
  };
  const body = Buffer.from(JSON.stringify(valid));
  const invalid = "webhook-denied-" + run;
  const preDenied = await snapshot(db, fixtures);
  await deliver(a, invalid, body, 401, { signature: "0".repeat(64) });
  await deliver(a, invalid, body, 401, { signature: null });
  await deliver(a, invalid, body, 401, { signature: "invalid" });
  await deliver(a, invalid, body, 401, { time: null });
  await deliver(a, invalid, body, 401, { time: "invalid" });
  const now = Math.floor(Date.now() / 1000);
  await deliver(a, invalid, body, 401, { time: String(now - 900) });
  await deliver(a, invalid, body, 401, { time: String(now + 120) });
  await deliver(a, invalid, body, 401, {
    time: String(now),
    signature: signingDigest(a.secret, a.id, invalid, String(now - 10), body),
  });
  await deliver(a, invalid, body, 401, {
    time: String(now),
    signature: signingDigest(
      a.secret,
      a.id,
      "other-event-" + run,
      String(now),
      body,
    ),
  });
  await deliver(a, invalid, body, 400, { eventHeader: null });
  await deliver(a, invalid, body, 400, { eventHeader: "invalid whitespace" });
  await deliver(a, invalid, body, 403, {
    headers: { Origin: "http://127.0.0.1:3320" },
  });
  await deliver(a, invalid, body, 403, {
    headers: { Cookie: "webhook-verification=present" },
  });
  await deliver(a, invalid, body, 415, {
    headers: { "Content-Type": "text/plain" },
  });
  await deliver(a, invalid, body, 415, {
    headers: { "Content-Encoding": "gzip" },
  });
  await deliver({ ...b, secret: a.secret }, invalid, body, 401);
  await deliver({ ...a, id: randomUUID() }, invalid, body, 401);
  await deliver(inactive, invalid, body, 401);
  const changedBytes = Buffer.concat([body, Buffer.from("\n")]);
  await deliver(a, invalid, changedBytes, 401, { signedBody: body });
  await deliver(a, invalid, Buffer.from("{"), 400);
  await deliver(a, invalid, Buffer.from([0xc3]), 400);
  await deliver(a, invalid, Buffer.alloc(0), 400);
  await deliver(a, invalid, Buffer.alloc(maxPartnerBodyBytes + 1, 32), 413);
  for (const lines of [
    [],
    Array.from({ length: 51 }, (_, index) => ({
      externalSku: "LINE-" + index,
      quantity: 1,
    })),
    [
      { externalSku: "DISTINCT", quantity: 1 },
      { externalSku: "DISTINCT", quantity: 2 },
    ],
    ...[0, -1, 1.5, 1_000_000_001, "3"].map((quantity) => [
      { externalSku: "LINE", quantity },
    ]),
    [{ externalSku: "invalid quantity SKU", quantity: 1 }],
    [{ externalSku: "EXTRA", quantity: 1, extra: true }],
  ]) {
    const malformed = Buffer.from(
      JSON.stringify({ externalOrderId: "invalid-" + run, lines }),
    );
    await deliver(a, invalid, malformed, 400);
  }
  const tenantInput = Buffer.from(
    JSON.stringify({
      ...valid,
      organizationId: b.organizationId,
    }),
  );
  await deliver(a, invalid, tenantInput, 400);
  assert.deepEqual(await snapshot(db, fixtures), preDenied);

  const event = "webhook-duplicate-" + run;
  const [first, duplicate] = await parallelDuplicates(db, a, event, body);
  assert.ok(first);
  assert.deepEqual(first, duplicate);
  await proveReceipt(db, a, first.id, event, body);
  const preConflict = await snapshot(db, fixtures);
  const fresh = await deliver(a, event, body, 202, {
    time: String(Math.floor(Date.now() / 1000) - 10),
  });
  assert.deepEqual(fresh, first);
  await deliver(a, event, changedBytes, 409);
  assert.deepEqual(await snapshot(db, fixtures), preConflict);

  const second = await deliver(b, event, body, 202);
  assert.ok(second);
  assert.notEqual(second.id, first.id);
  await proveReceipt(db, b, second.id, event, body);
  const sameTenant = await deliver(peer, event, body, 202);
  assert.ok(sameTenant);
  assert.notEqual(sameTenant.id, first.id);
  await proveReceipt(db, peer, sameTenant.id, event, body);

  const rollbackEvent = "webhook-rollback-" + run;
  const preFailure = await snapshot(db, fixtures);
  await blockAuditWrite(db, a, rollbackEvent, body);
  assert.deepEqual(
    await snapshot(db, fixtures),
    preFailure,
    "Failed audit insert must roll back the inbound event and dispatch intent.",
  );
  const recovered = await deliver(a, rollbackEvent, body, 202);
  assert.ok(recovered);
  await proveReceipt(db, a, recovered.id, rollbackEvent, body);
  console.log(
    "Signed raw-body denials, overlapping duplicate receipts, tenant identity, and post-write transaction rollback verified.",
  );
}
