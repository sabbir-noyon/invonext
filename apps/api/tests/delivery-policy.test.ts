import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyAcknowledgement } from "../src/integrations/delivery-policy.ts";

const acknowledgementId = "outbox-identity";
const now = Date.parse("Tue, 01 Dec 2026 00:00:00 GMT");

function classify(status: number, headers?: HeadersInit, body?: unknown) {
  return classifyAcknowledgement(
    new Response(null, { status, headers }),
    acknowledgementId,
    body,
    now,
  );
}

test("confirmation requires an exact match to the stable acknowledgement identity", () => {
  assert.deepEqual(
    classify(
      200,
      { "x-invonext-acknowledgement-id": acknowledgementId },
      { id: acknowledgementId, status: "accepted" },
    ),
    { status: "SUCCEEDED" },
  );
  for (const result of [
    classify(200, { "x-invonext-acknowledgement-id": "different" }),
    classify(
      200,
      { "x-invonext-acknowledgement-id": acknowledgementId },
      { id: "different", status: "accepted" },
    ),
    classify(204),
    classify(408),
    classify(500),
    classify(503),
  ]) {
    assert.equal(result.status, "RETRY");
    assert.equal(result.deliveryUncertain, true);
  }
  assert.deepEqual(classify(409), {
    status: "FAILED",
    code: "ACK_REJECTED",
    deliveryUncertain: true,
  });
  for (const status of [307, 422]) {
    assert.deepEqual(classify(status), {
      status: "FAILED",
      code: "ACK_REJECTED",
    });
  }
});

test("rate-limit responses honor bounded Retry-After values without marking delivery ambiguous", () => {
  const cases = [
    ["8", 8_000],
    ["80", 60_000],
    ["9999999999999999999999999999", 60_000],
    ["Tue, 01 Dec 2026 00:00:13 GMT", 13_000],
    ["Tue, 01 Dec 2026 00:01:01 GMT", 60_000],
    ["Mon, 30 Nov 2026 23:59:59 GMT", 0],
    ["Tue, 31 Nov 2026 00:00:00 GMT", undefined],
    ["-3", undefined],
    ["2.5", undefined],
    ["in a moment", undefined],
  ] as const;
  for (const [retryAfter, retryAfterMs] of cases) {
    assert.deepEqual(classify(429, { "retry-after": retryAfter }), {
      status: "RETRY",
      code: "ACK_UNAVAILABLE",
      retryAfterMs,
      deliveryUncertain: false,
    });
  }
});
