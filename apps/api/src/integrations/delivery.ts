import type { Database } from "../database.js";
import {
  acknowledgementUrl,
  isJsonContentType,
  maxPartnerBodyBytes,
  readPartnerJson,
  signAcknowledgement,
  type PartnerAcknowledgement,
} from "./contract.js";
import { openConnectorSecret } from "./credentials.js";
import { classifyAcknowledgement } from "./delivery-policy.js";
import type { OutboxClaim, OutboxResult } from "./dispatcher.js";

export type DeliveryResult = { status: "STALE" } | OutboxResult;

function connectionRefused(error: unknown): boolean {
  return (
    error instanceof Error &&
    typeof error.cause === "object" &&
    error.cause !== null &&
    "code" in error.cause &&
    error.cause.code === "ECONNREFUSED"
  );
}

async function readConfirmation(
  response: Response,
  id: string,
): Promise<unknown> {
  if (!response.body) return;
  if (
    response.status !== 200 ||
    response.headers.get("x-invonext-acknowledgement-id") !== id ||
    !isJsonContentType(response.headers.get("content-type")) ||
    Number(response.headers.get("content-length")) > maxPartnerBodyBytes
  ) {
    void response.body.cancel().catch(() => undefined);
    return;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return readPartnerJson(Buffer.concat(chunks, length));
      length += value.byteLength;
      if (length > maxPartnerBodyBytes) return;
      chunks.push(Buffer.from(value));
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function deliverAcknowledgement(
  db: Database,
  { id, organizationId, connectorId, claimToken, generation }: OutboxClaim,
): Promise<DeliveryResult> {
  const row = await db.outboxEvent.findFirst({
    where: {
      id,
      organizationId,
      connectorId,
      claimToken,
      generation,
      kind: "ACK",
      leaseUntil: { gt: new Date() },
      completedAt: null,
      failedAt: null,
    },
    select: {
      inboundEvent: {
        select: {
          externalEventId: true,
          externalOrderId: true,
          status: true,
          connector: { select: { id: true, active: true, secretBox: true } },
        },
      },
    },
  });
  if (!row) return { status: "STALE" };

  const { connector, externalEventId, externalOrderId, status } =
    row.inboundEvent;
  if (!connector.active)
    return { status: "FAILED", code: "CONNECTOR_INACTIVE" };
  if (status === "PENDING") return { status: "RETRY", code: "ACK_NOT_READY" };

  let salesOrderId: string | null = null;
  if (status !== "REJECTED") {
    const reference = await db.externalOrderReference.findFirst({
      where: { organizationId, connectorId, externalOrderId },
      select: { salesOrderId: true },
    });
    salesOrderId = reference?.salesOrderId ?? null;
    if (!salesOrderId) return { status: "RETRY", code: "ACK_NOT_READY" };
  }

  const payload: PartnerAcknowledgement = {
    id,
    eventId: externalEventId,
    externalOrderId,
    salesOrderId,
    status,
  };
  const body = JSON.stringify(payload);
  let signature: string;
  try {
    const secret = openConnectorSecret(connector.secretBox, connector.id);
    try {
      signature = signAcknowledgement(
        secret,
        connector.id,
        Buffer.from(body, "utf8"),
      );
    } finally {
      secret.fill(0);
    }
  } catch {
    return { status: "FAILED", code: "ACK_SECRET_UNAVAILABLE" };
  }

  try {
    const response = await fetch(acknowledgementUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-InvoNext-Connector-Id": connector.id,
        "X-InvoNext-Signature": signature,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(3_500),
    });
    return classifyAcknowledgement(
      response,
      id,
      await readConfirmation(response, id),
    );
  } catch (error) {
    return {
      status: "RETRY",
      code: "ACK_UNAVAILABLE",
      deliveryUncertain: !connectionRefused(error),
    };
  }
}
