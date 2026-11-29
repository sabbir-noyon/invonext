import { ConfigurationError, readLocalMigrationUrl } from "./config.js";
import { Database } from "./database.js";
import { provisionAccount, readProvisionInput } from "./provision-account.js";

async function main() {
  const input = readProvisionInput(process.env);
  const db = new Database(readLocalMigrationUrl());
  try {
    await provisionAccount(db, input);
    console.log("Local organization membership created.");
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof ConfigurationError
      ? error.message
      : "Local provisioning failed. Check the settings, existing account, and database availability.",
  );
  process.exitCode = 1;
});
