import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { ConfigurationError, readQueueConfig } from "./config.js";
import {
  smokeJob,
  smokeQueue,
  type SmokeData,
  type SmokeResult,
} from "./queue.js";

async function startWorker(): Promise<void> {
  const { prefix, redisUrl } = readQueueConfig();
  const connection = new Redis(redisUrl, {
    connectTimeout: 2_000,
    maxRetriesPerRequest: null,
  });
  connection.on("error", () => {
    // The worker reports connection errors without exposing connection details.
  });

  try {
    const worker = new Worker<SmokeData, SmokeResult>(
      smokeQueue,
      async (job) => {
        if (job.name !== smokeJob || !job.id) {
          throw new Error("Unsupported foundation job.");
        }
        return { jobId: job.id, processed: true };
      },
      { connection, prefix },
    );
    worker.on("error", () =>
      console.error("InvoNext worker could not reach or process the queue."),
    );
    worker.on("completed", (job) =>
      console.log(`InvoNext worker completed job ${job.id}.`),
    );

    const stop = () => {
      void worker
        .close()
        .catch(() => {
          console.error("InvoNext worker could not close cleanly.");
          process.exitCode = 1;
        })
        .finally(() => connection.disconnect());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);

    try {
      await worker.waitUntilReady();
      console.log("InvoNext worker connected to the queue.");
    } catch (error) {
      stop();
      throw error;
    }
  } catch (error) {
    connection.disconnect();
    throw error;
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
