import type { Database } from "../database.js";
import {
  acknowledgementUrl,
  signAcknowledgement,
  type PartnerAcknowledgement,
} from "./contract.js";
import { openConnectorSecret } from "./credentials.js";

type AcknowledgementClaim = {
  id: string;
  organizationId: string;
  connectorId: string;
  claimToken: string;
};

export type DeliveryResult =
  | { status: "SUCCEEDED" | "STALE" }
  | { status: "RETRY"; code: "ACK_NOT_READY" | "ACK_UNAVAILABLE" }
  | {
      status: "FAILED";
      code: "CONNECTOR_INACTIVE" | "ACK_SECRET_UNAVAILABLE" | "ACK_REJECTED";
    };

export async function deliverAcknowledgement(
  db: Database,
  { id, organizationId, connectorId, claimToken }: AcknowledgementClaim,
): Promise<DeliveryResult> {
  const row = await db.outboxEvent.findFirst({
    where: {
      id,
      organizationId,
      connectorId,
      claimToken,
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
    await response.body?.cancel().catch(() => undefined);
    if (
      response.status === 200 &&
      response.headers.get("x-invonext-acknowledgement-id") === id
    )
      return { status: "SUCCEEDED" };
    if (response.ok) return { status: "RETRY", code: "ACK_UNAVAILABLE" };
    if ([408, 425, 429].includes(response.status) || response.status >= 500) {
      return { status: "RETRY", code: "ACK_UNAVAILABLE" };
    }
    return { status: "FAILED", code: "ACK_REJECTED" };
  } catch {
    return { status: "RETRY", code: "ACK_UNAVAILABLE" };
  }
}
