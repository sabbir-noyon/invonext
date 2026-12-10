import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import {
  ConfigurationError,
  readLocalMigrationUrl,
  readQueueConfig,
} from "./config.js";
import { Database } from "./database.js";
import { deliverAcknowledgement } from "./integrations/delivery.js";
import {
  dispatchOutbox,
  integrationJob,
  integrationQueue,
  settleOutboxClaim,
  startOutboxAttempt,
  type IntegrationJob,
  type OutboxClaim,
} from "./integrations/dispatcher.js";
import { processInboundEvent } from "./integrations/processor.js";
import {
  smokeJob,
  smokeQueue,
  type SmokeData,
  type SmokeResult,
} from "./queue.js";

async function processIntegration(db: Database, data: unknown): Promise<void> {
  let claim: OutboxClaim | undefined;
  try {
    claim = await startOutboxAttempt(db, data);
    if (!claim) return;
    if (claim.kind === "PROCESS") {
      const result = await processInboundEvent(db, claim);
      if (result)
        logIntegrationOutcome(claim, {
          status: "SUCCEEDED",
          businessOutcome: result.status,
        });
    } else {
      const result = await deliverAcknowledgement(db, claim);
      if (result.status !== "STALE") {
        const settled = await settleOutboxClaim(db, claim, result);
        if (settled) logIntegrationOutcome(claim, settled);
      }
    }
  } catch {
    if (!claim) throw new Error("Integration attempt could not start.");
    try {
      const settled = await settleOutboxClaim(db, claim, {
        status: "RETRY",
        code: claim.kind === "PROCESS" ? "PROCESS_ERROR" : "ACK_UNAVAILABLE",
        deliveryUncertain: claim.kind === "ACK",
      });
      if (settled) logIntegrationOutcome(claim, settled);
    } catch {
      // A later dispatcher pass recovers the expired claim.
      console.error("Integration attempt could not be settled.");
    }
  }
}

function logIntegrationOutcome(
  claim: OutboxClaim,
  result: {
    status: string;
    businessOutcome?: string;
    code?: string | null;
    deliveryUncertain?: boolean;
  },
) {
  console.info(
    JSON.stringify({
      event: "integration.attempt.settled",
      organizationId: claim.organizationId,
      connectorId: claim.connectorId,
      receiptId: claim.inboundEventId,
      operationId: claim.id,
      kind: claim.kind,
      generation: claim.generation,
      attempt: claim.attempts,
      ...result,
    }),
  );
}

async function startWorker(): Promise<void> {
  const { prefix, redisUrl } = readQueueConfig();
  const db = new Database(readLocalMigrationUrl());
  const consumer = new Redis(redisUrl, {
    connectTimeout: 2_000,
    maxRetriesPerRequest: null,
  });
  const producer = new Redis(redisUrl, {
    connectTimeout: 1_000,
    commandTimeout: 1_500,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
  });
  consumer.on("error", () => {
    // Queue workers handle reconnecting.
  });
  producer.on("error", () => {
    // Pending work remains in PostgreSQL.
  });

  const queue = new Queue<IntegrationJob>(integrationQueue, {
    connection: producer,
    prefix,
  });
  queue.on("error", () => {
    // Dispatch can retry without losing PostgreSQL work.
  });

  const smoke = new Worker<SmokeData, SmokeResult>(
    smokeQueue,
    async (job) => {
      if (job.name !== smokeJob || !job.id)
        throw new Error("Unsupported foundation job.");
      return { jobId: job.id, processed: true };
    },
    { connection: consumer, prefix },
  );
  const integration = new Worker<IntegrationJob>(
    integrationQueue,
    async (job) => {
      if (job.name === integrationJob) await processIntegration(db, job.data);
    },
    { connection: consumer, prefix, concurrency: 1 },
  );
  smoke.on("error", () =>
    console.error(
      "InvoNext worker could not reach or process the foundation queue.",
    ),
  );
  smoke.on("completed", () =>
    console.log("InvoNext worker completed a foundation job."),
  );
  integration.on("error", () =>
    console.error(
      "InvoNext worker could not reach or process the integration queue.",
    ),
  );

  const controller = new AbortController();
  const dispatch = dispatchOutbox(
    db,
    queue,
    () => producer.status === "ready",
    controller.signal,
  );
  let closing: Promise<void> | undefined;

  function stop(): Promise<void> {
    if (closing) return closing;
    controller.abort();
    closing = (async () => {
      const stopped = await Promise.allSettled([
        dispatch,
        smoke.close(),
        integration.close(),
      ]);
      const closedQueue = await Promise.allSettled([queue.close()]);
      producer.disconnect();
      consumer.disconnect();
      const closedDatabase = await Promise.allSettled([db.$disconnect()]);
      if (
        [...stopped, ...closedQueue, ...closedDatabase].some(
          ({ status }) => status === "rejected",
        )
      ) {
        console.error("InvoNext worker could not close cleanly.");
        process.exitCode = 1;
      }
    })();
    return closing;
  }

  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  try {
    await Promise.all([smoke.waitUntilReady(), integration.waitUntilReady()]);
    if (!controller.signal.aborted)
      console.log("InvoNext worker connected to the queues.");
  } catch (error) {
    const stopping = controller.signal.aborted;
    await stop();
    if (!stopping) throw error;
  }
}

startWorker().catch((error: unknown) => {
  console.error(
    error instanceof ConfigurationError
      ? error.message
      : "InvoNext worker could not start.",
  );
  process.exitCode = 1;
});
