import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readApiConfig,
  readLocalMigrationUrl,
  readQueueConfig,
} from "../src/config.ts";

const env = {
  DATABASE_URL: "postgresql://localhost:55432/invonext_p02",
  REDIS_URL: "redis://localhost:56379",
};

test("uses the InvoNext API port and queue prefix by default", () => {
  assert.equal(readApiConfig(env).port, 3321);
  assert.equal(readQueueConfig(env).prefix, "invonext-p02");
});

test("rejects invalid ports and queue prefixes", () => {
  assert.throws(() => readApiConfig({ ...env, API_PORT: "33e2" }), /API_PORT/);
  assert.throws(() => readApiConfig({ ...env, API_PORT: "65536" }), /API_PORT/);
  assert.throws(
    () => readQueueConfig({ ...env, BULLMQ_PREFIX: "p02:secondary" }),
    /BULLMQ_PREFIX/,
  );
});

test("rejects invalid connection settings without echoing their values", () => {
  assert.throws(
    () =>
      readApiConfig({
        ...env,
        DATABASE_URL: "http://sample-password@localhost",
      }),
    { message: "DATABASE_URL must be a valid connection URL." },
  );
  assert.throws(() => readQueueConfig({}), {
    message: "REDIS_URL must be a valid connection URL.",
  });
});

test("local migrations only accept the isolated database target", () => {
  const url = "postgresql://127.0.0.1:55432/invonext_p02";
  assert.equal(readLocalMigrationUrl({ DATABASE_URL: url }), url);

  for (const candidate of [
    url.replace("127.0.0.1", "localhost"),
    url.replace("55432", "5432"),
    url.replace("invonext_p02", "other_database"),
    `${url}?host=another-host`,
  ]) {
    assert.throws(
      () => readLocalMigrationUrl({ DATABASE_URL: candidate }),
      /Local migrations require/,
    );
  }
});
