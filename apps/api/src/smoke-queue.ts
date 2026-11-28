import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { ConfigurationError, readQueueConfig } from "./config.js";
import {
  smokeJob,
  smokeQueue,
  type SmokeData,
  type SmokeResult,
} from "./queue.js";

async function verifyWorker(): Promise<void> {
  const { prefix, redisUrl } = readQueueConfig();
  const connection = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 2_000,
    commandTimeout: 2_000,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  connection.on("error", () => {
    // The command reports a redacted message on failure.
  });

  try {
    await connection.connect();
    const queue = new Queue<SmokeData, SmokeResult>(smokeQueue, {
      connection,
      prefix,
    });
    queue.on("error", () => {
      // The verification command handles failed queue operations.
    });
    try {
      const jobId = randomUUID();
      const job = await queue.add(
        smokeJob,
        {},
        {
          jobId,
          removeOnComplete: { age: 60, count: 100 },
          removeOnFail: { age: 60, count: 100 },
        },
      );

      const deadline = performance.now() + 10_000;
      while (performance.now() < deadline) {
        const state = await job.getState();
        if (state === "failed") {
          throw new Error("Worker failed the smoke job.");
        }
        if (state === "completed") {
          const result = (await queue.getJob(jobId))?.returnvalue;
          if (result?.jobId !== jobId || result.processed !== true) {
            throw new Error("Worker returned an unexpected smoke result.");
          }
          console.log(`Worker processed job ${jobId}.`);
          return;
        }
        await delay(150);
      }
      throw new Error("Worker smoke deadline expired.");
    } finally {
      await queue.close();
    }
  } finally {
    connection.disconnect();
  }
}

verifyWorker().catch((error: unknown) => {
  console.error(
    error instanceof ConfigurationError
      ? error.message
      : "Worker verification did not complete successfully.",
  );
  process.exitCode = 1;
});
