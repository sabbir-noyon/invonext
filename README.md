# InvoNext

InvoNext is an inventory, orders and integration platform. The foundation provides a web portal, API health checks, a PostgreSQL migration and a separate queue worker.

## Requirements

- Node.js 24.22.3 and npm 11.19.1
- Docker Engine and Docker Compose with Linux containers for local data services
- PowerShell for the Windows commands below

Use a PowerShell session with the pinned Node version on its PATH. If the version is already installed through NVM for Windows, the following selects it for this session.

```powershell
$invoNode = Join-Path $env:NVM_HOME 'installs\v24.22.3'
$env:Path = "$invoNode;$env:Path"
node --version
npm.cmd --version
```

## Build and verify

Run from the repository root. Docker can stay stopped throughout these commands.

```powershell
npm.cmd ci
npm.cmd run db:generate
npm.cmd run format:check
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

The Prisma client is generated locally and stays outside version control. The web build uses `http://127.0.0.1:3321` as its API origin by default. For a different upstream, set the server-side `INVONEXT_API_ORIGIN` before building the web workspace.

## Run locally

Create an ignored `.env` file for the local stack once. Keep the same values when reusing the local volumes.

```powershell
if (-not (Test-Path -LiteralPath .env)) {
  $localEnv = Get-Content -LiteralPath .env.example -Raw
  $localEnv = $localEnv.Replace('replace_with_a_local_database_password', [Guid]::NewGuid().ToString('N'))
  $localEnv = $localEnv.Replace('replace_with_a_local_queue_password', [Guid]::NewGuid().ToString('N'))
  Set-Content -LiteralPath .env -Value $localEnv -Encoding ascii
}
```

Start Docker Desktop, then start only the data services and apply the migration.

```powershell
docker compose config --quiet
docker compose up -d --wait --wait-timeout 90
npm.cmd run db:migrate
```

The migration command validates that its target is `invonext_p02` on `127.0.0.1:55432`.

Start the API and web in separate PowerShell sessions using the same Node version.

```powershell
npm.cmd run start:api
npm.cmd run start:web
```

Open the portal at `http://127.0.0.1:3320`. The portal checks readiness through its own origin. The API listens on `127.0.0.1:3321`. API routes are `/api/v1/health/live`, `/api/v1/health/ready`, and `/api/v1/openapi.json`. Readiness returns HTTP 503 if either dependency is unavailable.

For queue verification, start the worker in its own session and run the smoke command in another session. The worker can run independently of the web and API processes.

```powershell
npm.cmd run start:worker
npm.cmd run smoke:queue
```

On a memory-constrained host, run the worker check immediately after migration and stop the worker before starting the API and web. For browser verification, run one browser session against the prebuilt API and web.

PostgreSQL uses loopback port 55432 and Redis uses loopback port 56379. Stop native processes with Ctrl+C in their terminals. Run `docker compose stop` to stop the local data services while preserving volumes.

## Architecture

The Next.js portal forwards API requests to the NestJS application. The API and worker own business logic and data access. PostgreSQL stores durable state and Redis carries background work. See [architecture decisions](docs/architecture/0001-foundation.md).
