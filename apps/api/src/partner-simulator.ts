import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import {
  acknowledgementUrl,
  isIdentityContentEncoding,
  isJsonContentType,
  matchesPartnerSignature,
  maxPartnerBodyBytes,
  normalizePartnerUuid,
  partnerTokenPattern,
  readPartnerAcknowledgement,
  readPartnerJson,
  readPartnerOrder,
  readPartnerSecret,
  signAcknowledgement,
  signWebhook,
} from "./integrations/contract.js";

const ackPath = new URL(acknowledgementUrl).pathname;
const observationsPath = ackPath + "/observations";
const acceptedResponseCodes = [
  200, 307, 400, 401, 403, 409, 422, 429, 500, 502, 503, 504,
] as const;
type Outcome =
  (typeof acceptedResponseCodes)[number] | "timeout" | "accepted-timeout";
const acknowledgedLimit = 1000;

function config() {
  const connectorId = normalizePartnerUuid(process.env.PARTNER_CONNECTOR_ID);
  if (!connectorId) {
    throw new Error("Set a valid partner connector identifier.");
  }
  return {
    connectorId,
    secret: readPartnerSecret(process.env.PARTNER_CONNECTOR_SECRET),
  };
}

function configuredOutcomes(): Outcome[] {
  const configured = (process.env.PARTNER_ACK_RESPONSES ?? "200").split(",");
  if (configured.length > 32) {
    throw new Error("The partner response sequence is too long.");
  }
  return configured.map((value) => {
    const text = value.trim();
    const code = acceptedResponseCodes.find(
      (status) => String(status) === text,
    );
    if (text === "timeout" || text === "accepted-timeout") {
      return text;
    }
    if (code === undefined) {
      throw new Error(
        "The partner response sequence has an unsupported outcome.",
      );
    }
    return code;
  });
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: object,
  headers?: Record<string, string>,
): void {
  if (response.destroyed || response.writableEnded) {
    return;
  }
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

class BodyTooLarge extends Error {}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  const declared = Number(request.headers["content-length"]);
  if (declared > maxPartnerBodyBytes) {
    request.resume();
    throw new BodyTooLarge();
  }
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) {
      throw new Error("An exact acknowledgement body is required.");
    }
    size += chunk.length;
    if (size > maxPartnerBodyBytes) {
      throw new BodyTooLarge();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function serve(): void {
  const { connectorId, secret } = config();
  const responses = configuredOutcomes();
  const observed = {
    attempts: 0,
    accepted: 0,
    duplicates: 0,
    rejected: 0,
    outcomes: {} as Record<string, number>,
  };
  const receipts = new Map<string, string>();
  let sequenceIndex = 0;

  function authenticate(request: IncomingMessage, raw: Buffer) {
    return (
      normalizePartnerUuid(request.headers["x-invonext-connector-id"]) ===
        connectorId &&
      matchesPartnerSignature(
        signAcknowledgement(secret, connectorId, raw),
        request.headers["x-invonext-signature"],
      )
    );
  }

  function count(outcome: Outcome) {
    observed.outcomes[String(outcome)] =
      (observed.outcomes[String(outcome)] ?? 0) + 1;
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (
      request.headers.origin !== undefined ||
      request.headers.cookie !== undefined
    ) {
      request.resume();
      return sendJson(response, 403, { error: "Machine endpoint required." });
    }
    if (request.method === "GET" && request.url === observationsPath) {
      request.resume();
      return authenticate(request, Buffer.alloc(0))
        ? sendJson(response, 200, observed)
        : sendJson(response, 401, { error: "Unauthorized." });
    }
    if (request.method !== "POST" || request.url !== ackPath) {
      request.resume();
      return sendJson(response, 404, { error: "Not found." });
    }
    if (
      !isJsonContentType(request.headers["content-type"]) ||
      !isIdentityContentEncoding(request.headers["content-encoding"])
    ) {
      request.resume();
      return sendJson(response, 415, { error: "JSON required." });
    }

    let raw: Buffer;
    try {
      raw = await readBody(request);
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        response.setHeader("Connection", "close");
        request.resume();
      }
      return sendJson(response, error instanceof BodyTooLarge ? 413 : 400, {
        error: "Invalid acknowledgement body.",
      });
    }
    if (!authenticate(request, raw)) {
      observed.rejected += 1;
      return sendJson(response, 401, { error: "Unauthorized." });
    }
    let id: string;
    try {
      ({ id } = readPartnerAcknowledgement(readPartnerJson(raw)));
    } catch {
      observed.rejected += 1;
      count(400);
      return sendJson(response, 400, { error: "Invalid acknowledgement." });
    }

    observed.attempts += 1;
    const fingerprint = createHash("sha256").update(raw).digest("hex");
    const previous = receipts.get(id);
    if (previous !== undefined) {
      if (previous !== fingerprint) {
        observed.rejected += 1;
        count(409);
        return sendJson(response, 409, {
          error: "Conflicting acknowledgement.",
        });
      }
      observed.duplicates += 1;
      count(200);
      response.setHeader("X-InvoNext-Acknowledgement-Id", id);
      return sendJson(response, 200, { id, status: "accepted" });
    }

    const outcome = responses[Math.min(sequenceIndex, responses.length - 1)];
    sequenceIndex = Math.min(sequenceIndex + 1, responses.length - 1);
    if (outcome === "timeout") {
      count(outcome);
      await delay(7_000, undefined, { ref: false });
      return sendJson(response, 503, { error: "Partner response timed out." });
    }
    if (outcome === 307) {
      count(outcome);
      return sendJson(
        response,
        307,
        { error: "Partner redirect." },
        {
          Location: "/acknowledgements/redirected",
        },
      );
    }
    if (outcome !== 200 && outcome !== "accepted-timeout") {
      count(outcome);
      return sendJson(response, outcome, {
        error: "Partner declined the attempt.",
      });
    }
    if (receipts.size >= acknowledgedLimit) {
      count(503);
      return sendJson(response, 503, {
        error: "Partner observation capacity reached.",
      });
    }

    receipts.set(id, fingerprint);
    observed.accepted += 1;
    count(outcome);
    if (outcome === "accepted-timeout") {
      await delay(7_000, undefined, { ref: false });
    }
    response.setHeader("X-InvoNext-Acknowledgement-Id", id);
    sendJson(response, 200, { id, status: "accepted" });
  }

  const server = createServer(
    {
      requestTimeout: 10_000,
      headersTimeout: 5_000,
      keepAliveTimeout: 2_000,
      maxHeaderSize: 8_192,
    },
    (request, response) => {
      void handle(request, response).catch(() => {
        sendJson(response, 500, { error: "Partner response failed." });
      });
    },
  );
  server.on("error", () => {
    console.error("Partner simulator could not start.");
    process.exitCode = 1;
  });
  server.listen(3322, "127.0.0.1", () => {
    console.log("Partner simulator listening on 127.0.0.1:3322.");
  });
  const stop = () => server.close();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

async function send(args: string[]): Promise<void> {
  const [eventId, externalOrderId, ...input] = args;
  if (!eventId || !partnerTokenPattern.test(eventId)) {
    throw new Error("Supply a valid event identifier.");
  }
  const payload = readPartnerOrder({
    externalOrderId,
    lines: input.map((value) => {
      const [externalSku, quantity, extra] = value.split(":");
      if (extra !== undefined || !quantity || !/^\d+$/.test(quantity)) {
        throw new Error("Supply order lines as externalSku:quantity.");
      }
      return { externalSku, quantity: Number(quantity) };
    }),
  });
  const raw = Buffer.from(JSON.stringify(payload));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const { connectorId, secret } = config();
  const result = await fetch(
    "http://127.0.0.1:3321/api/v1/webhooks/" + connectorId,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-InvoNext-Event-Id": eventId,
        "X-InvoNext-Timestamp": timestamp,
        "X-InvoNext-Signature": signWebhook(
          secret,
          connectorId,
          eventId,
          timestamp,
          raw,
        ),
      },
      body: new Uint8Array(raw),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    },
  );
  if (result.status !== 202) {
    await result.body?.cancel();
    console.error(
      "Webhook declined the event with HTTP " + result.status + ".",
    );
    process.exitCode = 1;
    return;
  }
  const body: unknown = await result.json();
  if (
    !body ||
    typeof body !== "object" ||
    !("id" in body) ||
    !normalizePartnerUuid(body.id)
  ) {
    throw new Error("No valid durable receipt was returned.");
  }
  console.log(JSON.stringify({ id: body.id, status: "accepted" }));
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "serve" && args.length === 0) {
    serve();
  } else if (mode === "send") {
    await send(args);
  } else {
    console.error(
      "Use serve or send <eventId> <externalOrderId> <externalSku>:<quantity> [...].",
    );
    process.exitCode = 1;
  }
}

main().catch(() => {
  console.error(
    "Partner simulator command failed. Check its local configuration and input.",
  );
  process.exitCode = 1;
});
