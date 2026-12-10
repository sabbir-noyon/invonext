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
import {
  acknowledgedLimit,
  readSimulatorReceipts,
  saveSimulatorReceipt,
  signAcknowledgementLookup,
} from "./partner-simulator-state.js";

const ackPath = new URL(acknowledgementUrl).pathname;
const observationsPath = ackPath + "/observations";
const lookupPath = ackPath + "/lookup";
const acceptedResponseCodes = [
  200, 307, 400, 401, 403, 409, 422, 429, 500, 502, 503, 504,
] as const;
const responseFaults = [
  "timeout",
  "accepted-timeout",
  "dropped-response",
  "wrong-id",
  "wrong-body-id",
] as const;
type Outcome =
  (typeof acceptedResponseCodes)[number] | (typeof responseFaults)[number];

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
    const fault = responseFaults.find((candidate) => candidate === text);
    if (fault !== undefined) {
      return fault;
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
  const statePath = process.env.PARTNER_ACK_STATE_FILE;
  const retryAfter = process.env.PARTNER_ACK_RETRY_AFTER;
  if (retryAfter !== undefined && !/^[\x20-\x7e]{1,128}$/.test(retryAfter)) {
    throw new Error("Invalid Retry-After configuration.");
  }
  const observed = {
    attempts: 0,
    accepted: 0,
    duplicates: 0,
    rejected: 0,
    outcomes: {} as Record<string, number>,
  };
  let receipts = new Map<string, string>();
  let sequenceIndex = 0;

  function authenticate(request: IncomingMessage, expectedSignature: string) {
    return (
      normalizePartnerUuid(request.headers["x-invonext-connector-id"]) ===
        connectorId &&
      matchesPartnerSignature(
        expectedSignature,
        request.headers["x-invonext-signature"],
      )
    );
  }

  function count(outcome: Outcome) {
    observed.outcomes[String(outcome)] =
      (observed.outcomes[String(outcome)] ?? 0) + 1;
  }

  function lookup(
    request: IncomingMessage,
    response: ServerResponse,
    raw: Buffer,
  ) {
    if (
      !authenticate(
        request,
        signAcknowledgementLookup(secret, connectorId, raw),
      )
    ) {
      return sendJson(response, 401, { error: "Unauthorized." });
    }
    let id: string | undefined;
    try {
      const body = readPartnerJson(raw);
      if (
        body &&
        typeof body === "object" &&
        "id" in body &&
        Object.keys(body).length === 1
      ) {
        id = normalizePartnerUuid(body.id);
      }
    } catch {
      // Respond uniformly to malformed lookup requests.
    }
    if (!id) {
      return sendJson(response, 400, {
        error: "Invalid acknowledgement identity.",
      });
    }
    const fingerprint = receipts.get(id);
    if (fingerprint === undefined) {
      return sendJson(response, 404, { id, status: "unknown" });
    }
    return sendJson(response, 200, { id, status: "accepted", fingerprint });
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
      return authenticate(
        request,
        signAcknowledgement(secret, connectorId, Buffer.alloc(0)),
      )
        ? sendJson(response, 200, observed)
        : sendJson(response, 401, { error: "Unauthorized." });
    }
    if (
      request.method !== "POST" ||
      (request.url !== ackPath && request.url !== lookupPath)
    ) {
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
    if (request.url === lookupPath) {
      return lookup(request, response, raw);
    }
    if (!authenticate(request, signAcknowledgement(secret, connectorId, raw))) {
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
      return sendJson(
        response,
        200,
        { id, status: "accepted" },
        {
          "X-InvoNext-Acknowledgement-Id": id,
        },
      );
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
    if (typeof outcome === "number" && outcome !== 200) {
      count(outcome);
      const headers =
        retryAfter !== undefined && (outcome === 429 || outcome === 503)
          ? { "Retry-After": retryAfter }
          : undefined;
      return sendJson(
        response,
        outcome,
        { error: "Partner declined the attempt." },
        headers,
      );
    }
    if (receipts.size >= acknowledgedLimit) {
      count(503);
      return sendJson(response, 503, {
        error: "Partner observation capacity reached.",
      });
    }

    if (statePath !== undefined) {
      saveSimulatorReceipt(statePath, connectorId, receipts, id, fingerprint);
    }
    receipts.set(id, fingerprint);
    observed.accepted += 1;
    count(outcome);
    if (outcome === "accepted-timeout") {
      await delay(7_000, undefined, { ref: false });
    }
    if (outcome === "dropped-response") {
      response.destroy();
      return;
    }
    const differentId = (id.startsWith("0") ? "1" : "0") + id.slice(1);
    sendJson(
      response,
      200,
      {
        id:
          outcome === "wrong-id" || outcome === "wrong-body-id"
            ? differentId
            : id,
        status: "accepted",
      },
      {
        "X-InvoNext-Acknowledgement-Id":
          outcome === "wrong-id" ? differentId : id,
      },
    );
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
    try {
      if (statePath !== undefined) {
        receipts = readSimulatorReceipts(statePath, connectorId);
      }
    } catch {
      console.error("Partner simulator receipt state could not be opened.");
      process.exitCode = 1;
      server.close();
      return;
    }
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
