import type { OutboxResult } from "./dispatcher.js";

const maxRetryAfterMs = 60_000;
const httpDate =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

function parseRetryAfter(value: string | null, now: number) {
  if (value === null) return;
  if (/^\d+$/.test(value)) {
    return Math.min(Number(value) * 1_000, maxRetryAfterMs);
  }
  if (!httpDate.test(value)) return;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toUTCString() !== value) return;
  return Math.min(Math.max(date.getTime() - now, 0), maxRetryAfterMs);
}

export function classifyAcknowledgement(
  response: Pick<Response, "status" | "ok" | "headers">,
  acknowledgementId: string,
  body: unknown,
  now = Date.now(),
): OutboxResult {
  if (
    response.status === 200 &&
    response.headers.get("x-invonext-acknowledgement-id") ===
      acknowledgementId &&
    typeof body === "object" &&
    body !== null &&
    "id" in body &&
    body.id === acknowledgementId &&
    "status" in body &&
    body.status === "accepted"
  )
    return { status: "SUCCEEDED" };

  if (response.status === 409) {
    return { status: "FAILED", code: "ACK_REJECTED", deliveryUncertain: true };
  }

  const declinedTemporarily =
    response.status === 429 || response.status === 425;
  const deliveryUncertain =
    response.ok || response.status === 408 || response.status >= 500;
  if (declinedTemporarily || deliveryUncertain) {
    return {
      status: "RETRY",
      code: "ACK_UNAVAILABLE",
      retryAfterMs: parseRetryAfter(response.headers.get("retry-after"), now),
      deliveryUncertain,
    };
  }
  return { status: "FAILED", code: "ACK_REJECTED" };
}
