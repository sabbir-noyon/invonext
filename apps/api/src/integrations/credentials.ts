import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ConfigurationError } from "../config.js";

export function integrationSecret(value: string | undefined, name: string) {
  const bytes = Buffer.from(value ?? "", "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== value)
    throw new ConfigurationError(`${name} must be a 32-byte base64url value.`);
  return bytes;
}

function key() {
  return integrationSecret(process.env.INTEGRATION_KEY, "INTEGRATION_KEY");
}

function associatedData(id: string) {
  return Buffer.from("invonext.connector.v1:" + id);
}

export function sealConnectorSecret(secret: Buffer, connectorId: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  cipher.setAAD(associatedData(connectorId));
  return Buffer.concat([
    nonce,
    cipher.update(secret),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}

export function openConnectorSecret(box: string, connectorId: string) {
  const encrypted = Buffer.from(box, "base64url");
  if (encrypted.length !== 60 || encrypted.toString("base64url") !== box)
    throw new ConfigurationError("The connector credential is invalid.");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    key(),
    encrypted.subarray(0, 12),
  );
  cipher.setAAD(associatedData(connectorId));
  cipher.setAuthTag(encrypted.subarray(44));
  return Buffer.concat([
    cipher.update(encrypted.subarray(12, 44)),
    cipher.final(),
  ]);
}
