"use client";

import { useEffect, useState } from "react";

type ConnectionState = "up" | "down";

type HealthResult = {
  status: "ready" | "unavailable";
  checks: { database: ConnectionState; redis: ConnectionState };
};

type HealthState = HealthResult | { status: "loading" | "error" };

const messages: Record<HealthState["status"], string> = {
  loading: "Checking service health…",
  ready: "API is ready.",
  unavailable: "API is unavailable.",
  error: "Could not check API health. Try again.",
};

function isConnectionState(value: unknown): value is ConnectionState {
  return value === "up" || value === "down";
}

function readHealth(body: unknown, code: number): HealthResult {
  if (
    typeof body !== "object" ||
    body === null ||
    !("status" in body) ||
    !("checks" in body)
  ) {
    throw new Error("Invalid readiness response.");
  }

  const { status, checks } = body;
  if (
    typeof checks !== "object" ||
    checks === null ||
    !("database" in checks) ||
    !("redis" in checks) ||
    !isConnectionState(checks.database) ||
    !isConnectionState(checks.redis)
  ) {
    throw new Error("Invalid readiness checks.");
  }

  const ready = checks.database === "up" && checks.redis === "up";
  const expectedStatus = ready ? "ready" : "unavailable";
  const expectedCode = ready ? 200 : 503;
  if (status !== expectedStatus || code !== expectedCode) {
    throw new Error("Inconsistent readiness response.");
  }

  return {
    status: expectedStatus,
    checks: { database: checks.database, redis: checks.redis },
  };
}

export function ServiceHealth() {
  const [health, setHealth] = useState<HealthState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(5000),
    ]);

    async function refresh() {
      try {
        const response = await fetch("/api/v1/health/ready", {
          cache: "no-store",
          signal,
        });
        const result = readHealth(await response.json(), response.status);
        if (!controller.signal.aborted) setHealth(result);
      } catch {
        if (!controller.signal.aborted) setHealth({ status: "error" });
      }
    }

    void refresh();
    return () => controller.abort();
  }, [attempt]);

  const checks = "checks" in health ? health.checks : undefined;

  return (
    <section aria-labelledby="service-health-title">
      <h2 id="service-health-title">Service health</h2>
      <p role="status">{messages[health.status]}</p>
      {checks && (
        <dl>
          <div>
            <dt>PostgreSQL</dt>
            <dd>{checks.database === "up" ? "Reachable" : "Unreachable"}</dd>
          </div>
          <div>
            <dt>Redis</dt>
            <dd>{checks.redis === "up" ? "Reachable" : "Unreachable"}</dd>
          </div>
        </dl>
      )}
      <button
        type="button"
        disabled={health.status === "loading"}
        onClick={() => {
          setHealth({ status: "loading" });
          setAttempt((previous) => previous + 1);
        }}
      >
        {health.status === "error" ? "Try again" : "Refresh status"}
      </button>
    </section>
  );
}
