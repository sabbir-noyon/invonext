import {
  Global,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

export class Database extends PrismaClient implements OnApplicationShutdown {
  constructor(connectionString: string) {
    super({
      adapter: new PrismaPg({
        connectionString,
        connectionTimeoutMillis: 1_500,
        statement_timeout: 4_000,
        idleTimeoutMillis: 10_000,
        max: 4,
      }),
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}

@Global()
@Module({})
export class DatabaseModule {
  static configure(connectionString: string): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [
        { provide: Database, useFactory: () => new Database(connectionString) },
      ],
      exports: [Database],
    };
  }
}
