import { Inject, Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { Redis } from "ioredis";
import type { readApiConfig } from "./config.js";
import { PrismaClient } from "./generated/prisma/client.js";
import { checkReadiness, type Readiness } from "./readiness.js";

export const apiConfig = Symbol("apiConfig");

@Injectable()
export class HealthService implements OnApplicationShutdown {
  private readonly database: PrismaClient;
  private readonly redis: Redis;
  private activeCheck: Promise<Readiness> | undefined;

  constructor(@Inject(apiConfig) config: ReturnType<typeof readApiConfig>) {
    const adapter = new PrismaPg({
      connectionString: config.databaseUrl,
      connectionTimeoutMillis: 1_000,
      statement_timeout: 1_000,
      query_timeout: 1_500,
      max: 1,
    });
    this.database = new PrismaClient({ adapter });
    this.redis = new Redis(config.redisUrl, {
      connectTimeout: 1_000,
      commandTimeout: 1_000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: () => 1_000,
    });
    this.redis.on("error", () => {
      // Readiness reports connection failures without exposing connection details.
    });
  }

  readiness(): Promise<Readiness> {
    this.activeCheck ??= checkReadiness(
      async () =>
        (await this.database.foundationCheckpoint.findUnique({
          where: { name: "phase-0" },
          select: { name: true },
        })) !== null,
      async () => (await this.redis.ping()) === "PONG",
    ).finally(() => {
      this.activeCheck = undefined;
    });
    return this.activeCheck;
  }

  async onApplicationShutdown(): Promise<void> {
    this.redis.disconnect();
    await this.database.$disconnect();
  }
}
