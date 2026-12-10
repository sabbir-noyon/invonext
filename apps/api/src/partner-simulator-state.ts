import { createHmac, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute } from "node:path";
import { normalizePartnerUuid } from "./integrations/contract.js";

export const acknowledgedLimit = 1_000;
const maxStateBytes = 128 * 1024;
const fingerprintPattern = /^[a-f0-9]{64}$/;

export function signAcknowledgementLookup(
  secret: Buffer,
  connectorId: string,
  raw: Buffer,
): string {
  return createHmac("sha256", secret)
    .update(`invonext.ack.lookup.v1\n${connectorId}\n`)
    .update(raw)
    .digest("hex");
}

export function readSimulatorReceipts(
  path: string,
  connectorId: string,
): Map<string, string> {
  if (!isAbsolute(path)) {
    throw new Error("The simulator receipt state path must be absolute.");
  }
  let file: number;
  try {
    file = openSync(path, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return new Map();
    }
    throw error;
  }
  let saved: unknown;
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > maxStateBytes) {
      throw new Error("The simulator receipt state file is invalid.");
    }
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const bytes = readSync(file, data, offset, data.length - offset, null);
      if (bytes === 0) {
        throw new Error("The simulator receipt state changed during read.");
      }
      offset += bytes;
    }
    if (readSync(file, Buffer.alloc(1), 0, 1, null) !== 0) {
      throw new Error("The simulator receipt state changed during read.");
    }
    saved = JSON.parse(data.toString("utf8")) as unknown;
  } finally {
    closeSync(file);
  }
  if (
    !saved ||
    typeof saved !== "object" ||
    !("version" in saved) ||
    saved.version !== 1 ||
    !("connectorId" in saved) ||
    saved.connectorId !== connectorId ||
    !("receipts" in saved) ||
    !Array.isArray(saved.receipts) ||
    saved.receipts.length > acknowledgedLimit
  ) {
    throw new Error(
      "The simulator receipt state is invalid for this connector.",
    );
  }
  const receipts = new Map<string, string>();
  for (const entry of saved.receipts as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw new Error(
        "The simulator receipt state contains an invalid record.",
      );
    }
    const [id, fingerprint]: unknown[] = entry;
    if (
      typeof id !== "string" ||
      normalizePartnerUuid(id) !== id ||
      receipts.has(id) ||
      typeof fingerprint !== "string" ||
      !fingerprintPattern.test(fingerprint)
    ) {
      throw new Error(
        "The simulator receipt state contains an invalid record.",
      );
    }
    receipts.set(id, fingerprint);
  }
  return receipts;
}

export function saveSimulatorReceipt(
  path: string,
  connectorId: string,
  receipts: ReadonlyMap<string, string>,
  id: string,
  fingerprint: string,
): void {
  const data = JSON.stringify({
    version: 1,
    connectorId,
    receipts: [...receipts, [id, fingerprint]],
  });
  const pending = `${path}.${randomUUID()}.pending`;
  const file = openSync(pending, "wx", 0o600);
  try {
    try {
      writeFileSync(file, data);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(pending, path);
  } catch (error) {
    try {
      unlinkSync(pending);
    } catch {
      // Preserve the original write error.
    }
    throw error;
  }
}
