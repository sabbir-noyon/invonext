import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Queue } from "bullmq";
import type { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import { purchaseTransaction } from "../phase-two.js";
import { normalizePartnerUuid } from "./contract.js";

export const integrationQueue = "integration-outbox";
export const integrationJob = "dispatch";
export const maxOutboxAttempts = 5;
const dispatchLeaseMs = 8_000;
const workLeaseMs = 20_000;
const enqueueTimeoutMs = 2_000;
const pollMs = 750;
const batchSize = 4;

type Transaction = Prisma.TransactionClient;

export type IntegrationJob = { id: string; dispatchToken: string };

export type OutboxClaim = {
  id: string;
  organizationId: string;
  connectorId: string;
  inboundEventId: string;
  kind: "PROCESS" | "ACK";
  claimToken: string;
  attempts: number;
  generation: number;
  cycleStartAttempt: number;
};

type OutcomeCode =
  | "PROCESS_ERROR"
  | "ACK_NOT_READY"
  | "ACK_UNAVAILABLE"
  | "ACK_REJECTED"
  | "CONNECTOR_INACTIVE"
  | "ACK_SECRET_UNAVAILABLE";

type FailureDetails = { code: OutcomeCode; deliveryUncertain?: boolean };

export type OutboxResult =
  | { status: "SUCCEEDED" }
  | ({ status: "RETRY"; retryAfterMs?: number } & FailureDetails)
  | ({ status: "FAILED" } & FailureDetails);

function attemptScope({
  id,
  organizationId,
  connectorId,
  attempts,
  generation,
}: OutboxClaim) {
  return {
    outboxEventId: id,
    organizationId,
    connectorId,
    number: attempts,
    generation,
    status: "STARTED" as const,
  };
}

async function claimDispatches(db: Database): Promise<IntegrationJob[]> {
  return purchaseTransaction(db, async (tx) => {
    const due = await tx.$queryRaw<
      Pick<
        OutboxClaim,
        "id" | "kind" | "attempts" | "generation" | "cycleStartAttempt"
      >[]
    >`
      SELECT id, kind::text AS kind, attempts, generation,
        cycle_start_attempt AS "cycleStartAttempt"
      FROM outbox_events
      WHERE completed_at IS NULL AND failed_at IS NULL
        AND available_at <= clock_timestamp()
        AND (lease_until IS NULL OR lease_until <= clock_timestamp())
      ORDER BY available_at, id
      LIMIT ${batchSize}::integer
      FOR UPDATE SKIP LOCKED
    `;
    const jobs: IntegrationJob[] = [];
    for (const { id, kind, attempts, generation, cycleStartAttempt } of due) {
      const exhausted = attempts - cycleStartAttempt >= maxOutboxAttempts;
      const abandoned = await tx.integrationAttempt.updateMany({
        where: {
          outboxEventId: id,
          number: attempts,
          generation,
          status: "STARTED",
        },
        data: {
          status: exhausted ? "FAILED" : "RETRY",
          code: "LEASE_EXPIRED",
          deliveryUncertain: kind === "ACK",
        },
      });
      const expiredDelivery = abandoned.count > 0 && kind === "ACK";
      if (exhausted) {
        await tx.outboxEvent.update({
          where: { id },
          data: {
            failedAt: new Date(),
            leaseUntil: null,
            claimToken: null,
            lastError: "LEASE_EXPIRED",
            ...(expiredDelivery && { deliveryUncertain: true }),
          },
        });
      } else {
        const dispatchToken = randomUUID();
        await tx.outboxEvent.update({
          where: { id },
          data: {
            claimToken: dispatchToken,
            leaseUntil: new Date(Date.now() + dispatchLeaseMs),
            ...(abandoned.count > 0 && { lastError: "LEASE_EXPIRED" }),
            ...(expiredDelivery && { deliveryUncertain: true }),
          },
        });
        jobs.push({ id, dispatchToken });
      }
    }
    return jobs;
  });
}

async function enqueue(queue: Queue<IntegrationJob>, job: IntegrationJob) {
  const timer = new AbortController();
  try {
    await Promise.race([
      queue.add(integrationJob, job, {
        jobId: job.id + "-" + job.dispatchToken,
        removeOnComplete: true,
        removeOnFail: true,
      }),
      delay(enqueueTimeoutMs, undefined, { signal: timer.signal }).then(() => {
        throw new Error("Integration enqueue timed out.");
      }),
    ]);
  } finally {
    timer.abort();
  }
}

export async function dispatchOutbox(
  db: Database,
  queue: Queue<IntegrationJob>,
  ready: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  let failureReported = false;
  while (!signal.aborted) {
    try {
      if (ready()) {
        for (const job of await claimDispatches(db)) {
          if (signal.aborted) break;
          try {
            await enqueue(queue, job);
          } catch {
            await db.outboxEvent.updateMany({
              where: { id: job.id, claimToken: job.dispatchToken },
              data: {
                leaseUntil: null,
                claimToken: null,
                availableAt: new Date(Date.now() + pollMs),
              },
            });
          }
        }
        failureReported = false;
      }
    } catch {
      if (!failureReported)
        console.error(
          "Integration outbox dispatch is temporarily unavailable.",
        );
      failureReported = true;
    }
    await delay(pollMs, undefined, { signal }).catch(() => undefined);
  }
}

export async function startOutboxAttempt(
  db: Database,
  input: unknown,
): Promise<OutboxClaim | undefined> {
  if (
    typeof input !== "object" ||
    input === null ||
    !("id" in input) ||
    !("dispatchToken" in input)
  ) {
    return;
  }
  const id = normalizePartnerUuid(input.id);
  const dispatched = normalizePartnerUuid(input.dispatchToken);
  if (!id || !dispatched) return;

  const claimToken = randomUUID();
  return purchaseTransaction(db, async (tx) => {
    const [claim] = await tx.$queryRaw<OutboxClaim[]>`
      UPDATE outbox_events
      SET claim_token = ${claimToken}::uuid,
          lease_until = clock_timestamp() + ${workLeaseMs}::integer * interval '1 millisecond',
          attempts = attempts + 1
      WHERE id = ${id}::uuid AND claim_token = ${dispatched}::uuid
        AND lease_until > clock_timestamp()
        AND completed_at IS NULL AND failed_at IS NULL
        AND attempts - cycle_start_attempt < ${maxOutboxAttempts}::integer
      RETURNING id, organization_id AS "organizationId", connector_id AS "connectorId",
        inbound_event_id AS "inboundEventId", kind::text AS kind,
        claim_token AS "claimToken", attempts, generation,
        cycle_start_attempt AS "cycleStartAttempt"
    `;
    if (!claim) return;
    await tx.integrationAttempt.create({
      data: attemptScope(claim),
    });
    return claim;
  });
}

export async function lockOutboxClaim(
  tx: Transaction,
  claim: OutboxClaim,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM outbox_events
    WHERE id = ${claim.id}::uuid AND claim_token = ${claim.claimToken}::uuid
      AND organization_id = ${claim.organizationId}::uuid
      AND connector_id = ${claim.connectorId}::uuid
      AND generation = ${claim.generation}::integer
      AND completed_at IS NULL AND failed_at IS NULL
      AND lease_until > clock_timestamp()
    FOR UPDATE
  `;
  return rows.length === 1;
}

export async function completeLockedClaim(
  tx: Transaction,
  claim: OutboxClaim,
  result: OutboxResult,
) {
  const cycleAttempt = claim.attempts - claim.cycleStartAttempt;
  const status =
    result.status === "RETRY" && cycleAttempt >= maxOutboxAttempts
      ? "FAILED"
      : result.status;
  const code = result.status === "SUCCEEDED" ? null : result.code;
  const deliveryUncertain =
    result.status !== "SUCCEEDED" && result.deliveryUncertain === true;
  const retryDelayMs =
    result.status === "RETRY"
      ? Math.max(
          1_500 * 2 ** (cycleAttempt - 1) + Math.floor(Math.random() * 250),
          result.retryAfterMs ?? 0,
        )
      : 0;
  const now = new Date();
  const updated = await tx.outboxEvent.updateMany({
    where: {
      id: claim.id,
      organizationId: claim.organizationId,
      connectorId: claim.connectorId,
      claimToken: claim.claimToken,
      generation: claim.generation,
      completedAt: null,
      failedAt: null,
    },
    data: {
      claimToken: null,
      leaseUntil: null,
      completedAt: status === "SUCCEEDED" ? now : null,
      failedAt: status === "FAILED" ? now : null,
      availableAt:
        status === "RETRY" ? new Date(now.getTime() + retryDelayMs) : undefined,
      lastError: code,
      ...(deliveryUncertain && { deliveryUncertain: true }),
      ...(status === "SUCCEEDED" && { deliveryUncertain: false }),
    },
  });
  if (updated.count !== 1) throw new Error("Integration claim changed.");
  const attempt = await tx.integrationAttempt.updateMany({
    where: attemptScope(claim),
    data: { status, code, deliveryUncertain },
  });
  if (attempt.count !== 1) throw new Error("Integration attempt changed.");
  return { status, code, deliveryUncertain };
}

export async function settleOutboxClaim(
  db: Database,
  claim: OutboxClaim,
  result: OutboxResult,
) {
  return purchaseTransaction(db, async (tx) => {
    if (await lockOutboxClaim(tx, claim))
      return completeLockedClaim(tx, claim, result);
  });
}
