import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const [role, runId] = process.argv.slice(2);
const entries = {
  api: "apps/api/dist/main.js",
  worker: "apps/api/dist/worker.js",
  simulator: "apps/api/dist/partner-simulator.js",
  web: "node_modules/next/dist/bin/next",
};

if (
  !Object.hasOwn(entries, role) ||
  !/^[a-f0-9]{32}$/.test(runId ?? "") ||
  process.env.INVONEXT_WORKSPACE !== "Sample"
) {
  throw new Error(
    "This process must be started by the sample workspace launcher.",
  );
}

const request = join(
  root,
  ".npm-cache",
  "workspace-sample",
  `stop-${role}-${runId}`,
);
const entry = join(root, entries[role]);
const args =
  role === "web" ? ["start", "--hostname", "127.0.0.1", "--port", "3320"] : [];
if (role === "web") process.chdir(join(root, "apps", "web"));
if (role === "simulator") args.push("serve");
for (const key of [
  "SAMPLE_OWNER_PASSWORD",
  "POSTGRES_PASSWORD",
  "REDIS_PASSWORD",
]) {
  delete process.env[key];
}
if (role === "web" || role === "simulator") {
  for (const key of ["DATABASE_URL", "REDIS_URL", "INTEGRATION_KEY"]) {
    delete process.env[key];
  }
}
if (role !== "simulator") {
  delete process.env.PARTNER_CONNECTOR_SECRET;
}
process.argv = [process.execPath, entry, ...args];

const poll = setInterval(() => {
  if (!existsSync(request)) return;
  if (process.listenerCount("SIGTERM") === 0) return;
  clearInterval(poll);
  process.emit("SIGTERM", "SIGTERM");
}, 200);
poll.unref();

await import(pathToFileURL(entry).href);
