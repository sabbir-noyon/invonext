import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { normalizePartnerUuid } from "./contract.js";

const errorSampleWindowMs = 15_000;
const lastWebhookError = new Map<number, number>();

export function requestDiagnostics(
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
): void {
  const requestId = randomUUID();
  response.setHeader("X-Request-Id", requestId);
  const path = request.url?.split("?", 1)[0];
  const webhook =
    request.method === "POST"
      ? /^\/api\/v1\/webhooks\/([^/]+)\/?$/i.exec(path ?? "")
      : null;
  if (webhook) {
    const connectorId = normalizePartnerUuid(webhook[1]);
    response.once("finish", () => {
      const status = response.statusCode;
      if (status >= 400) {
        const now = Date.now();
        const statusGroup = status < 500 ? status : 500;
        if (
          now - (lastWebhookError.get(statusGroup) ?? 0) <
          errorSampleWindowMs
        )
          return;
        lastWebhookError.set(statusGroup, now);
      }
      console.info(
        JSON.stringify({
          event: "integration.webhook.response",
          requestId,
          connectorId,
          status,
        }),
      );
    });
  }
  next();
}
