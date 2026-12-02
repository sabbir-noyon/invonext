import { createHmac, timingSafeEqual } from "node:crypto";

export const maxPartnerBodyBytes = 32 * 1024;
export const maxPartnerLines = 50;
export const maxPartnerQuantity = 1_000_000_000;
export const maxPartnerTokenLength = 100;
export const acknowledgementUrl = "http://127.0.0.1:3322/acknowledgements";
export const partnerTokenPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const signaturePattern = /^[a-f0-9]{64}$/i;
const decoder = new TextDecoder("utf-8", { fatal: true });
export const acknowledgementStatuses = [
  "RESERVED",
  "INSUFFICIENT_STOCK",
  "REJECTED",
] as const;

export type PartnerOrder = {
  externalOrderId: string;
  lines: { externalSku: string; quantity: number }[];
};

export type PartnerAcknowledgement = {
  id: string;
  eventId: string;
  externalOrderId: string;
  salesOrderId: string | null;
  status: (typeof acknowledgementStatuses)[number];
};

export function readPartnerSecret(value: string | undefined): Buffer {
  const secret = Buffer.from(value ?? "", "base64url");
  if (secret.length !== 32 || secret.toString("base64url") !== value) {
    throw new Error("A canonical 32-byte connector secret is required.");
  }
  return secret;
}

export function normalizePartnerUuid(value: unknown): string | undefined {
  if (typeof value === "string" && uuidPattern.test(value)) {
    return value.toLowerCase();
  }
}

function token(value: unknown): string {
  if (typeof value !== "string" || !partnerTokenPattern.test(value)) {
    throw new Error("Invalid partner identifier.");
  }
  return value;
}

function fields(
  input: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    Object.keys(input).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(input, key))
  ) {
    throw new Error("Invalid partner payload fields.");
  }
  return input as Record<string, unknown>;
}

export function readPartnerJson(raw: Buffer): unknown {
  if (raw.length === 0 || raw.length > maxPartnerBodyBytes) {
    throw new Error("Invalid partner payload length.");
  }
  return JSON.parse(decoder.decode(raw)) as unknown;
}

export function readPartnerOrder(input: unknown): PartnerOrder {
  const { externalOrderId, lines } = fields(input, [
    "externalOrderId",
    "lines",
  ]);
  if (
    !Array.isArray(lines) ||
    lines.length < 1 ||
    lines.length > maxPartnerLines
  ) {
    throw new Error("Invalid partner order line count.");
  }
  const seen = new Set<string>();
  return {
    externalOrderId: token(externalOrderId),
    lines: lines.map((line: unknown) => {
      const { externalSku, quantity } = fields(line, [
        "externalSku",
        "quantity",
      ]);
      const sku = token(externalSku);
      if (seen.has(sku)) {
        throw new Error("Each external SKU may appear once.");
      }
      if (
        typeof quantity !== "number" ||
        !Number.isSafeInteger(quantity) ||
        quantity < 1 ||
        quantity > maxPartnerQuantity
      ) {
        throw new Error("Invalid partner order quantity.");
      }
      seen.add(sku);
      return { externalSku: sku, quantity };
    }),
  };
}

export function readPartnerAcknowledgement(
  input: unknown,
): PartnerAcknowledgement {
  const { id, eventId, externalOrderId, salesOrderId, status } = fields(input, [
    "id",
    "eventId",
    "externalOrderId",
    "salesOrderId",
    "status",
  ]);
  const acknowledgementId = normalizePartnerUuid(id);
  const orderId =
    salesOrderId === null ? null : normalizePartnerUuid(salesOrderId);
  const acknowledgementStatus = acknowledgementStatuses.find(
    (allowed) => allowed === status,
  );
  if (!acknowledgementId || orderId === undefined || !acknowledgementStatus) {
    throw new Error("Invalid acknowledgement identity or status.");
  }
  return {
    id: acknowledgementId,
    eventId: token(eventId),
    externalOrderId: token(externalOrderId),
    salesOrderId: orderId,
    status: acknowledgementStatus,
  };
}

export function signWebhook(
  secret: Buffer,
  connectorId: string,
  eventId: string,
  timestamp: string,
  raw: Buffer,
): string {
  return createHmac("sha256", secret)
    .update(`invonext.webhook.v1\n${connectorId}\n${eventId}\n${timestamp}\n`)
    .update(raw)
    .digest("hex");
}

export function signAcknowledgement(
  secret: Buffer,
  connectorId: string,
  raw: Buffer,
): string {
  return createHmac("sha256", secret)
    .update(`invonext.ack.v1\n${connectorId}\n`)
    .update(raw)
    .digest("hex");
}

export function matchesPartnerSignature(
  expected: string,
  supplied: unknown,
): boolean {
  return (
    typeof supplied === "string" &&
    signaturePattern.test(expected) &&
    signaturePattern.test(supplied) &&
    timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(supplied, "hex"))
  );
}

export function isIdentityContentEncoding(header: unknown): boolean {
  return (
    header === undefined ||
    (typeof header === "string" && header.toLowerCase() === "identity")
  );
}

export function isJsonContentType(header: unknown): boolean {
  return (
    typeof header === "string" &&
    header.split(";", 1)[0].trim().toLowerCase() === "application/json"
  );
}
