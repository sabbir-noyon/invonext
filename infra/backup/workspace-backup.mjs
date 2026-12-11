import { execFileSync, spawn } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import process from "node:process";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, URL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const windows = process.platform === "win32";
const context = windows ? "desktop-linux" : "default";
const limitBytes = 128 * 1024 * 1024;
const minimumFreeBytes = 2 * 1024 * 1024 * 1024;
const databaseName = "invonext_p02";
const image = "postgres:18.7-alpine";
const placements = {
  sample: { project: "invonext-p02-sample", user: "invonext_p02_sample" },
  restore: { project: "invonext-p02-restore", user: "invonext_p02_restore" },
};
const usage =
  "Usage: node infra/backup/workspace-backup.mjs inspect backup|restore, or backup|restore|verify|revoke-sessions <absolute-private-archive.dump>";
const manifestSuffix = ".manifest.json";
const desktopBinary =
  windows && process.env.LOCALAPPDATA
    ? join(
        process.env.LOCALAPPDATA,
        "Programs",
        "DockerDesktop",
        "resources",
        "bin",
        "docker.exe",
      )
    : null;
const docker =
  desktopBinary && existsSync(desktopBinary) ? desktopBinary : "docker";

class Decision extends Error {}

function requireCondition(condition, message) {
  if (!condition) throw new Decision(message);
}

function output(command, args, operation, options = {}) {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      windowsHide: true,
      input: options.input,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: options.timeout ?? 35_000,
      maxBuffer: 1024 * 1024,
    }).trim();
  } catch (error) {
    const code = error.status ?? error.code ?? "interrupted";
    throw new Decision(`${operation} failed (${code}).`);
  }
}

function dockerOutput(args, operation) {
  return output(docker, ["--context", context, ...args], operation);
}

function assertDockerContext() {
  const endpoint = output(
    docker,
    ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"],
    "Docker context inspection",
  );
  requireCondition(
    endpoint ===
      (windows
        ? "npipe:////./pipe/dockerDesktopLinuxEngine"
        : "unix:///var/run/docker.sock"),
    "The selected Docker context does not resolve to the supported local engine.",
  );
}

function inspectContainer(workspace) {
  const expected = placements[workspace];
  assertDockerContext();
  const ids = dockerOutput(
    [
      "ps",
      "--quiet",
      "--no-trunc",
      "--filter",
      `label=com.docker.compose.project=${expected.project}`,
      "--filter",
      "label=com.docker.compose.service=postgres",
    ],
    "PostgreSQL container selection",
  ).split(/\s+/);
  requireCondition(
    ids.length === 1 && /^[0-9a-f]{64}$/.test(ids[0]),
    `Expected one running PostgreSQL container for ${expected.project}.`,
  );
  const [id] = ids;
  const format = [
    "{{json .Config.Labels}}",
    "{{json .Config.Image}}",
    "{{json .State}}",
    "{{json .Mounts}}",
    "{{json .NetworkSettings.Ports}}",
  ].join("\n");
  const [labels, actualImage, state, mounts, ports] = dockerOutput(
    ["container", "inspect", "--format", format, id],
    "PostgreSQL container inspection",
  )
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const volume = `${expected.project}_postgres-data`;
  requireCondition(
    labels["com.docker.compose.project"] === expected.project &&
      labels["com.docker.compose.service"] === "postgres" &&
      actualImage === image &&
      state.Running &&
      state.Health?.Status === "healthy" &&
      mounts.length === 1 &&
      mounts[0].Name === volume &&
      mounts[0].Type === "volume" &&
      mounts[0].Destination === "/var/lib/postgresql" &&
      mounts[0].RW &&
      isDeepStrictEqual(ports, {
        "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "55432" }],
      }),
    `PostgreSQL container, image, health, mount or port did not match ${expected.project}.`,
  );
  const volumeLabels = JSON.parse(
    dockerOutput(
      ["volume", "inspect", "--format", "{{json .Labels}}", volume],
      "PostgreSQL volume inspection",
    ),
  );
  requireCondition(
    volumeLabels["com.docker.compose.project"] === expected.project &&
      volumeLabels["com.docker.compose.volume"] === "postgres-data",
    `Unexpected Compose volume labels on ${volume}.`,
  );
  return { ...expected, id, volume };
}

function toolArgs(container, tool, ...args) {
  return [
    "--context",
    context,
    "exec",
    "-i",
    container.id,
    tool,
    "--host=/var/run/postgresql",
    "--port=5432",
    `--username=${container.user}`,
    "--no-password",
    ...args,
  ];
}

function query(container, sql, operation) {
  const args = toolArgs(
    container,
    "psql",
    "-XqAt",
    "--set=ON_ERROR_STOP=1",
    `--dbname=${databaseName}`,
  );
  return output(docker, args, operation, { input: sql })
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
}

function identify(workspace) {
  const selection = inspectContainer(workspace);
  const [server] = query(
    selection,
    `SELECT jsonb_build_object(
      'name', current_database(), 'user', current_user,
      'version', current_setting('server_version_num')::int,
      'bytes', pg_database_size(current_database()),
      'clients', (SELECT count(*) FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND backend_type = 'client backend'),
      'objects', (SELECT count(*) FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema')
          AND n.nspname !~ '^pg_(temp|toast_temp)_')
        + (SELECT count(*) FROM pg_namespace
        WHERE nspname NOT IN ('public', 'pg_catalog', 'pg_toast', 'information_schema')
          AND nspname !~ '^pg_(temp|toast_temp)_')
        + (SELECT count(*) FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public')
        + (SELECT count(*) FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public')
        + (SELECT count(*) FROM pg_largeobject_metadata)
        + (SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql')
    );`,
    "PostgreSQL identity query",
  );
  requireCondition(
    server.name === databaseName &&
      server.user === selection.user &&
      server.version === 180007,
    "Database name, role or server version failed the workspace guard.",
  );
  return {
    ...selection,
    version: server.version,
    database: server.name,
    databaseBytes: server.bytes,
    connectedClients: server.clients,
    objects: server.objects,
  };
}

function requireQuiescent(target) {
  requireCondition(
    target.connectedClients === 0 && target.databaseBytes <= limitBytes,
    "Stop application clients first and keep this exercise within the 128 MiB database bound.",
  );
}

async function snapshot(target) {
  const sql = await readFile(
    new URL("./snapshot.sql", import.meta.url),
    "utf8",
  );
  const [summary, invariants, ...tables] = query(
    target,
    sql,
    "Read-only integrity snapshot",
  );
  const migrations = (
    await readdir(join(repo, "apps", "api", "prisma", "migrations"), {
      withFileTypes: true,
    })
  )
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  requireCondition(
    migrations.length > 0 &&
      isDeepStrictEqual(summary.migrations, migrations) &&
      summary.incompleteMigrations === 0 &&
      summary.sampleIdentity &&
      summary.owners > 0 &&
      summary.invalidConstraints === 0 &&
      Object.values(invariants).every((count) => count === 0),
    "Migration, sample identity, constraint or business integrity verification failed.",
  );
  return { summary, invariants, tables };
}

async function privateArchive(path, creating) {
  requireCondition(
    path && isAbsolute(path) && extname(path) === ".dump",
    "Provide an absolute .dump path in an existing private directory.",
  );
  const parent = await realpath(dirname(path));
  for (let ancestor = parent; ; ancestor = dirname(ancestor)) {
    requireCondition(
      !existsSync(join(ancestor, ".git")),
      "Keep the protected archive outside every Git worktree.",
    );
    if (dirname(ancestor) === ancestor) break;
  }
  const resolved = join(parent, basename(path));
  if (creating) {
    const capacity = await statfs(parent);
    requireCondition(
      capacity.bavail * capacity.bsize >= minimumFreeBytes,
      "The private destination requires at least 2 GiB of available disk space.",
    );
  }
  return resolved;
}

async function protectedFile(path) {
  const handle = await open(path, "wx", 0o600);
  await handle.close();
  if (windows) {
    const identity = output(
      "whoami",
      ["/user", "/fo", "csv", "/nh"],
      "Local owner identity lookup",
    ).match(/"(S-1-[0-9-]+)"$/);
    requireCondition(identity, "Could not verify the local owner's SID.");
    output(
      "icacls",
      [path, "/inheritance:r", "/grant:r", `*${identity[1]}:(F)`],
      "Private output permission setup",
    );
  }
}

async function fingerprint(path) {
  const info = await lstat(path);
  requireCondition(
    info.isFile() && info.size > 0 && info.size <= limitBytes,
    "Archive file is missing, empty, linked or exceeds the 128 MiB bound.",
  );
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { bytes: info.size, sha256: hash.digest("hex") };
}

async function runArchiveTool(args, operation, connect) {
  const child = spawn(docker, args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 120_000,
  });
  const completion = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(code)));
  });
  try {
    await Promise.all([completion, connect(child)]);
  } catch {
    child.kill();
    await completion.catch(() => undefined);
    throw new Decision(
      `${operation} did not complete. Inspect the current state before retrying.`,
    );
  }
}

async function backup(target, archive) {
  requireQuiescent(target);
  const before = await snapshot(target);
  requireCondition(
    before.summary.openOutbox === 0,
    "The sample archive exercise requires all source intents to be terminal.",
  );
  const manifestPath = archive + manifestSuffix;
  requireCondition(
    !existsSync(manifestPath),
    "The archive manifest path already exists.",
  );
  const started = Date.now();
  // A failed operation leaves the exclusive output without a manifest.
  await protectedFile(archive);
  await runArchiveTool(
    toolArgs(
      target,
      "pg_dump",
      "--format=custom",
      "--no-owner",
      "--no-acl",
      "--lock-wait-timeout=10s",
      `--dbname=${databaseName}`,
    ),
    "PostgreSQL backup",
    (child) => {
      child.stdin.end();
      return pipeline(
        child.stdout,
        createWriteStream(archive, { flags: "r+" }),
      );
    },
  );
  const data = await fingerprint(archive);
  const current = identify("sample");
  requireQuiescent(current);
  const after = await snapshot(current);
  requireCondition(
    current.id === target.id && isDeepStrictEqual(after, before),
    "The sample container or its database changed during backup.",
  );
  const manifest = {
    format: 1,
    project: target.project,
    volume: target.volume,
    database: target.database,
    serverVersion: target.version,
    startedAt: new Date(started).toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    ...data,
    snapshot: before,
  };
  await protectedFile(manifestPath);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", {
    flag: "r+",
    flush: true,
  });
  return manifest;
}

async function readManifest(archive, target) {
  const path = archive + manifestSuffix;
  const info = await lstat(path);
  requireCondition(
    info.isFile() && info.size > 0 && info.size <= 64 * 1024,
    "The private archive manifest is missing, invalid or too large.",
  );
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const data = await fingerprint(archive);
  requireCondition(
    manifest.format === 1 &&
      manifest.project === placements.sample.project &&
      manifest.volume === `${placements.sample.project}_postgres-data` &&
      manifest.volume !== target.volume &&
      manifest.database === target.database &&
      manifest.serverVersion === target.version &&
      manifest.sha256 === data.sha256 &&
      manifest.bytes === data.bytes &&
      manifest.snapshot?.summary?.openOutbox === 0 &&
      manifest.snapshot.summary.sampleIdentity,
    "Archive checksum, source identity, isolation or open-intent guard failed.",
  );
  return manifest;
}

async function verify(target, manifest) {
  requireQuiescent(target);
  const restored = await snapshot(target);
  requireCondition(
    isDeepStrictEqual(restored, manifest.snapshot),
    "Restored rows, fingerprints, migration state or reconciliation totals differ.",
  );
  return restored;
}

async function restore(target, archive, manifest) {
  requireQuiescent(target);
  requireCondition(
    target.objects === 0,
    "The restore target is not empty. Stop and reconcile its state before another restore.",
  );
  const started = Date.now();
  await runArchiveTool(
    toolArgs(
      target,
      "pg_restore",
      "--single-transaction",
      "--exit-on-error",
      "--no-owner",
      "--no-acl",
      `--dbname=${databaseName}`,
    ),
    "PostgreSQL restore",
    (child) => {
      child.stdout.resume();
      return pipeline(createReadStream(archive), child.stdin);
    },
  );
  const current = identify("restore");
  requireCondition(
    current.id === target.id,
    "The restore container changed before verification.",
  );
  return {
    durationMs: Date.now() - started,
    restored: await verify(current, manifest),
  };
}

async function revokeSessions(target, manifest) {
  await verify(target, manifest);
  const [result] = query(
    target,
    `WITH changed AS (
      UPDATE public.sessions SET revoked_at = CURRENT_TIMESTAMP
      WHERE revoked_at IS NULL RETURNING 1
    ) SELECT jsonb_build_object('revokedSessions', count(*)) FROM changed;`,
    "Restore-only session revocation",
  );
  return result;
}

async function main() {
  const [action, argument, ...rest] = process.argv.slice(2);
  requireCondition(rest.length === 0, usage);
  if (action === "inspect") {
    requireCondition(["backup", "restore"].includes(argument), usage);
    return identify(argument === "backup" ? "sample" : "restore");
  }
  requireCondition(
    ["backup", "restore", "verify", "revoke-sessions"].includes(action),
    usage,
  );
  const archive = await privateArchive(argument, action === "backup");
  // Serialize the lifecycle of the two approved databases on this workstation.
  const cache = join(repo, ".npm-cache");
  await mkdir(cache, { recursive: true });
  const lockPath = join(cache, "workspace-backup.lock");
  let lock;
  try {
    lock = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") {
      throw new Decision(
        "A backup or restore checkpoint is present. Reconcile database and process state first.",
      );
    }
    throw error;
  }
  try {
    await lock.writeFile(
      JSON.stringify({ action, pid: process.pid, startedAt: new Date() }),
    );
    const target = identify(action === "backup" ? "sample" : "restore");
    const identity = {
      project: target.project,
      volume: target.volume,
      database: target.database,
      postgresVersion: target.version,
      databaseBytes: target.databaseBytes,
    };
    if (action === "backup") {
      return { action, identity, result: await backup(target, archive) };
    }
    const manifest = await readManifest(archive, target);
    const result =
      action === "restore"
        ? await restore(target, archive, manifest)
        : action === "revoke-sessions"
          ? await revokeSessions(target, manifest)
          : await verify(target, manifest);
    return { action, identity, archiveSha256: manifest.sha256, result };
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error(
    error instanceof Decision
      ? error.message
      : `Backup operation stopped (${error.code ?? error.name ?? "error"}).`,
  );
  process.exitCode = 1;
}
