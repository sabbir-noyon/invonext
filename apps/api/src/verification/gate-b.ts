import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request, type RequestOptions } from "node:https";
import { test } from "node:test";
import { checkServerIdentity } from "node:tls";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
  readQueueConfig,
} from "../config.js";
import { Database } from "../database.js";
import { maxPartnerBodyBytes, signWebhook } from "../integrations/contract.js";
import { sealConnectorSecret } from "../integrations/credentials.js";
import { provisionAccount } from "../provision-account.js";
import { assertVerificationVolumes } from "./partner-verification.js";

const origin = "https://127.0.0.1:3443";

function localRequest(
  path: string,
  ca: Buffer | undefined,
  headers: Record<string, string> = {},
  body?: Buffer,
) {
  const options: RequestOptions = {
    ca,
    checkServerIdentity: (_name, certificate) =>
      checkServerIdentity(new URL(origin).hostname, certificate),
    method: body ? "POST" : "GET",
    headers: body
      ? {
          "Content-Type": "application/json",
          "Content-Length": String(body.length),
          ...headers,
        }
      : headers,
    signal: AbortSignal.timeout(12_000),
  };
  return new Promise<{
    status: number;
    headers: import("node:http").IncomingHttpHeaders;
    body: string;
  }>((resolve, reject) => {
    const client = request(new URL(path, origin), options, (response) => {
      const chunks: Buffer[] = [];
      let length = 0;
      response.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > 512 * 1024) {
          response.destroy(
            new Error("Verification response exceeded its bound."),
          );
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    client.on("error", reject);
    client.end(body);
  });
}

type Call = (
  path: string,
  expected: number,
  headers?: Record<string, string>,
  body?: Buffer,
) => ReturnType<typeof localRequest>;

function json(value: object) {
  return Buffer.from(JSON.stringify(value), "utf8");
}

function cookie(response: Awaited<ReturnType<Call>>, clearing = false) {
  const entries = response.headers["set-cookie"] ?? [];
  assert.equal(entries.length, 1);
  const [nameValue, ...attributes] = entries[0].split("; ");
  assert.ok(
    /^__Host-invonext_session=[A-Za-z0-9_-]*$/.test(nameValue),
    "The response must emit only the HTTPS session cookie.",
  );
  for (const attribute of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax"]) {
    assert.ok(attributes.includes(attribute), `Missing ${attribute}`);
  }
  assert.ok(!attributes.some((attribute) => /^Domain=/i.test(attribute)));
  assert.ok(
    clearing
      ? attributes.includes("Max-Age=0")
      : /^__Host-invonext_session=[A-Za-z0-9_-]{43}$/.test(nameValue),
  );
  return nameValue;
}

async function verifySession(db: Database, call: Call) {
  const key = randomUUID();
  const name = `Fictional HTTPS warehouse ${key}`;
  const email = `${key}@example.invalid`;
  const password = randomBytes(24).toString("base64url");
  const owner = await provisionAccount(db, {
    email,
    name: "Fictional HTTPS operator",
    password,
    slug: `https-${key}`,
    organizationName: name,
    role: "OWNER",
  });
  const signIn = "/api/v1/auth/sign-in";
  const session = "/api/v1/auth/session";
  const credentials = json({ email, password });
  await call(session, 401);
  await call(signIn, 403, {}, credentials);
  await call(
    signIn,
    403,
    { Origin: "https://outside.example.invalid" },
    credentials,
  );
  const initial = cookie(
    await call(signIn, 200, { Origin: origin }, credentials),
  );
  const record = await call(session, 200, { Cookie: initial });
  assert.ok(record.body.includes(owner.organizationId));
  const shell = await call("/app", 200, { Cookie: initial });
  assert.ok(!shell.body.includes(email) && !shell.body.includes(initial));

  const second = await db.organization.create({
    data: { slug: `https-viewer-${key}`, name: "Fictional viewer workspace" },
    select: { id: true },
  });
  await db.membership.create({
    data: { organizationId: second.id, userId: owner.userId, role: "VIEWER" },
  });
  const switchRoute = "/api/v1/auth/organization";
  const context = { Origin: origin, Cookie: initial };
  const destination = json({ organizationId: second.id });
  await call(
    switchRoute,
    403,
    { ...context, Origin: "https://outside.example.invalid" },
    destination,
  );
  const rotated = cookie(await call(switchRoute, 200, context, destination));
  assert.ok(initial !== rotated, "The session identity must rotate.");
  await call(session, 401, { Cookie: initial });
  const selected = await call(session, 200, { Cookie: rotated });
  assert.ok(
    selected.body.includes(second.id) && selected.body.includes('"VIEWER"'),
  );
  await call("/api/v1/operations/integration-health", 409, {
    Cookie: rotated,
    "X-InvoNext-Organization": owner.organizationId,
  });
  await call("/api/v1/operations/integration-health", 403, {
    Cookie: rotated,
    "X-InvoNext-Organization": second.id,
  });
  cookie(
    await call(
      "/api/v1/auth/sign-out",
      204,
      { Origin: origin, Cookie: rotated },
      json({}),
    ),
    true,
  );
  await call(session, 401, { Cookie: rotated });
  return owner.organizationId;
}

async function verifyWebhook(db: Database, call: Call, organizationId: string) {
  const warehouse = await db.warehouse.create({
    data: { organizationId, name: "Fictional release warehouse" },
  });
  const connectorId = randomUUID();
  const secret = randomBytes(32);
  try {
    await db.integrationConnector.create({
      data: {
        id: connectorId,
        organizationId,
        warehouseId: warehouse.id,
        name: "Fictional release connector",
        secretBox: sealConnectorSecret(secret, connectorId),
      },
    });
    const eventId = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const path = `/api/v1/webhooks/${connectorId}`;
    const raw = Buffer.from(
      `{\n "externalOrderId": "${randomUUID()}", "lines": [{"quantity": 1,"externalSku": "FICTIONAL"}] \n}\n`,
      "utf8",
    );
    function signed(timestamp: string) {
      return {
        "X-InvoNext-Event-Id": eventId,
        "X-InvoNext-Timestamp": timestamp,
        "X-InvoNext-Signature": signWebhook(
          secret,
          connectorId,
          eventId,
          timestamp,
          raw,
        ),
      };
    }
    await call(path, 401, signed(String(now - 600)), raw);
    const headers = signed(String(now));
    await call(path, 413, headers, Buffer.alloc(maxPartnerBodyBytes + 1));
    await call(path, 401, headers, Buffer.concat([raw, Buffer.from(" ")]));
    await call(path, 403, { ...headers, Origin: origin }, raw);
    const accepted = await call(path, 202, headers, raw);
    const intent = await db.outboxEvent.findFirstOrThrow({
      where: {
        organizationId,
        connectorId,
        kind: "PROCESS",
        inboundEvent: { externalEventId: eventId },
      },
      select: { id: true, inboundEventId: true },
    });
    assert.equal(JSON.parse(accepted.body).id, intent.inboundEventId);
    assert.equal(
      await db.inboundEvent.count({ where: { organizationId, connectorId } }),
      1,
    );
    assert.equal(
      await db.outboxEvent.count({ where: { organizationId, connectorId } }),
      1,
    );
    const scoped = await db.outboxEvent.updateMany({
      where: {
        id: intent.id,
        organizationId,
        connectorId,
        attempts: 0,
        leaseUntil: null,
        completedAt: null,
        failedAt: null,
      },
      data: { availableAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
    });
    assert.equal(
      scoped.count,
      1,
      "The release fixture must remain isolated from active workers.",
    );
    const replay = await call(path, 202, headers, raw);
    assert.ok(accepted.body === replay.body);
  } finally {
    secret.fill(0);
  }
}

async function verifyForwardedIdentity(call: Call) {
  const invalid = json({
    email: `${randomUUID()}@example.invalid`,
    password: randomBytes(24).toString("base64url"),
  });
  for (let attempt = 1; attempt <= 9; attempt++) {
    const address = `192.0.2.${attempt}`;
    await call(
      "/api/v1/auth/sign-in",
      attempt <= 8 ? 401 : 429,
      {
        Origin: origin,
        Forwarded: `for=${address};proto=http`,
        "X-Forwarded-For": address,
        "X-Real-IP": address,
      },
      invalid,
    );
  }
}

test(
  "loopback HTTPS release topology preserves the session, webhook and trust boundaries",
  { timeout: 60_000 },
  async (context) => {
    assert.equal(readAppOrigin(), origin);
    assert.equal(readApiConfig().port, 3321);
    assert.equal(readQueueConfig().prefix, "invonext-p02");
    const redis = new URL(readQueueConfig().redisUrl);
    assert.ok(redis.hostname === "127.0.0.1" && redis.port === "56379");
    const databaseUrl = readLocalMigrationUrl();
    await assertVerificationVolumes();
    const certificate = process.env.GATE_B_TLS_CERTIFICATE;
    assert.ok(certificate, "Provide the isolated loopback certificate path.");
    assert.ok(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0");
    const ca = await readFile(certificate);
    await assert.rejects(localRequest("/api/v1/health/live", undefined), {
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    });
    const call: Call = async (path, expected, headers, body) => {
      const response = await localRequest(path, ca, headers, body);
      assert.equal(response.status, expected, path);
      assert.equal(response.headers["x-content-type-options"], "nosniff");
      assert.equal(response.headers["x-frame-options"], "DENY");
      assert.match(
        String(response.headers["content-security-policy"] ?? ""),
        /frame-ancestors 'none'/,
      );
      assert.match(response.headers["cache-control"] ?? "", /\bno-store\b/);
      return response;
    };
    const frontend = await call("/healthz", 200);
    assert.deepEqual(JSON.parse(frontend.body), { status: "live" });
    const ready = await call("/api/v1/health/ready", 200);
    assert.deepEqual(JSON.parse(ready.body), {
      status: "ready",
      checks: { database: "up", redis: "up" },
    });
    const spec = JSON.parse((await call("/api/v1/openapi.json", 200)).body);
    assert.deepEqual(spec.components.securitySchemes.session, {
      type: "apiKey",
      in: "cookie",
      name: "__Host-invonext_session",
    });
    await call("/api/v1/health/live", 400, { Host: "outside.example.invalid" });
    context.diagnostic(
      "TLS required explicit trust and accepted the certificate for the verified loopback IP.",
    );

    const db = new Database(databaseUrl);
    try {
      const organizationId = await verifySession(db, call);
      context.diagnostic(
        "HTTPS session cookie, anonymous denial, rotation, stale context, role and origin checks passed.",
      );
      await verifyWebhook(db, call, organizationId);
      context.diagnostic(
        "The exact signed JSON reached one durable receipt and one PROCESS intent over HTTPS.",
      );
      await verifyForwardedIdentity(call);
      context.diagnostic(
        "Forwarded identity headers did not reset the single-instance sign-in budget.",
      );
    } finally {
      await db.$disconnect();
    }
  },
);
