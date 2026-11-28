import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { defineConfig } from "prisma/config";
import { readLocalMigrationUrl } from "./src/config.ts";

const projectEnv = new URL("../../.env", import.meta.url);
if (existsSync(projectEnv)) {
  loadEnvFile(projectEnv);
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: {
    url: process.argv.includes("migrate", 2)
      ? readLocalMigrationUrl()
      : process.env.DATABASE_URL,
  },
});
