import assert from "node:assert/strict";
import { test } from "node:test";
import { checkReadiness } from "../src/readiness.ts";

test("both dependencies must respond for readiness", async () => {
  const up = async () => true;
  assert.deepEqual(await checkReadiness(up, up), {
    status: "ready",
    checks: { database: "up", redis: "up" },
  });
});

test("separates dependency failures and discards operational details", async () => {
  assert.deepEqual(
    await checkReadiness(
      async () => {
        throw new Error("Internal connection detail");
      },
      async () => true,
    ),
    { status: "unavailable", checks: { database: "down", redis: "up" } },
  );
  assert.deepEqual(
    await checkReadiness(
      async () => true,
      async () => false,
    ),
    { status: "unavailable", checks: { database: "up", redis: "down" } },
  );
});
