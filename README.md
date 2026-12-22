# InvoNext

InvoNext is a multi-organization operations platform for purchasing, warehouse inventory, sales orders and partner order processing. It tracks receipts and stock adjustments in an immutable ledger, reserves inventory before dispatch, and records integration delivery attempts and administrative actions.

## Workspace in use

The running application is shown with fictional business records.

The [public InvoNext project showcase](https://invonext-showcase.onrender.com/) presents the workflows
and architecture through application screenshots. See [local showcase setup](showcase/README.md) to
preview or update it.

![Operations overview with warehouse stock, open work and daily movements](docs/screenshots/overview-light.png)

- [Dark appearance](docs/screenshots/overview-dark.png) and [mobile overview](docs/screenshots/mobile-overview.png)
- [Warehouse stock](docs/screenshots/stock.png) and [purchase receipt history](docs/screenshots/purchase-detail.png)
- [Sales orders](docs/screenshots/sales.png) and [integration processing and delivery](docs/screenshots/integration.png)

## Requirements

- Node.js 24.22.3 and npm 11.19.1
- Docker Desktop with Linux containers for the Windows launcher, or Docker Engine and Docker Compose for the portable verification workflow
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

For everyday Windows use, the permanent fictional workspace uses its own PostgreSQL and Redis volumes. Build the application first using the commands above. Run these commands from the repository root.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\infra\workspace-local.ps1 -Action Start -Workspace Sample
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\infra\workspace-local.ps1 -Action Status -Workspace Sample
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\infra\workspace-local.ps1 -Action Credentials -Workspace Sample
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\infra\workspace-local.ps1 -Action Stop -Workspace Sample
```

Use `http://127.0.0.1:3320/sign-in`. The fictional sample business is Whitford Packaging & Distribution, displayed in the workspace as Whitford Packaging. The Credentials action identifies the sample Owner and the private local configuration file. Read only the indicated passphrase variable privately. The launcher retains workspace records through restarts. Use the optional `-WithIntegration` Start switch when the local worker and simulator are needed. Stop other InvoNext workspaces first because the approved loopback ports are shared.

Run one workspace command at a time. Wait for Start to finish and report HTTP readiness before running Status or Credentials. If Start fails, wait for it to exit, then run Status to see which services started. After addressing the reported issue, retry Start to reuse healthy services or run Stop to shut down the partial workspace and retain its data.

### Explicit isolated service setup

Use a separate checkout for the disposable verification project. Create a new ignored `.env` there with distinct local credentials and retain it for that project's volumes. The default Compose project `invonext-p02` is reserved for historical data. Keep it stopped and use the explicit disposable project name throughout this procedure.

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
docker compose -p invonext-p02-gate-a config --quiet
docker compose -p invonext-p02-gate-a up -d --wait --wait-timeout 90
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

PostgreSQL uses loopback port 55432 and Redis uses loopback port 56379. Stop native processes with Ctrl+C in their terminals. Run `docker compose -p invonext-p02-gate-a stop --timeout 45` from the disposable checkout to stop its data services while preserving volumes.

## Architecture

The Next.js portal forwards API requests to the NestJS application. The API and worker own business logic and data access. PostgreSQL stores durable state and Redis carries background work. See [architecture decisions](docs/architecture/0001-foundation.md).

- [Professional V1 architecture and ERD](docs/architecture/0008-professional-v1.md)
- [API, sessions and signed webhooks](docs/operations/api.md)
- [Health endpoints and frontend hosting configuration example](docs/operations/health.md)
- [HTTPS topology](infra/release/README.md), [security model](docs/operations/security.md) and [backup and restore](docs/operations/backup-restore.md)
- [Release verification map](docs/operations/verification.md) and [technical case study](docs/operations/case-study.md)

## Local accounts and workspace

Sign in at `http://127.0.0.1:3320/sign-in` with a locally provisioned account. An account can select among its memberships. The API checks permissions and scopes every private resource to the selected organization. See the [identity boundary and permission matrix](docs/architecture/0002-identity-boundary.md).

After building and migrating, an administrator of the isolated local database can provision a new account with `npm.cmd run db:provision`. Provide process-local environment variables `PROVISION_EMAIL`, `PROVISION_NAME`, `PROVISION_ORGANIZATION_SLUG`, `PROVISION_ORGANIZATION_NAME`, `PROVISION_ROLE` and `PROVISION_PASSWORD`. The password must have 12 or more characters and at most 512 UTF-8 bytes. Use a distinct password entered without echo, and clear it from the process environment after provisioning. The command can use an existing organization with the same name and slug or create it. An existing account is preserved. There is no public registration route.

`npm.cmd run verify:phase-one` uses the live local API and creates uniquely named fictional organizations and accounts in the isolated database. It covers cookie flags, authentication, authorization, tenant isolation, data constraints and archival. It requires the API and both data services running. Verification records persist so the database can be inspected after the run.

## Purchasing and stock

Use **Purchase orders** to create a draft for an active supplier, warehouse and one or more SKUs. Submit the draft before receiving. Each receipt updates the order, warehouse stock and movement history together. Use **Stock** to filter balances and receipt movements by warehouse and SKU. See the [purchasing and inventory rules](docs/architecture/0003-purchasing-inventory.md).

`npm.cmd run verify:phase-two` runs the purchasing and receiving checks against the isolated local API and PostgreSQL. It creates separate fictional records for concurrency, rollback and organization-isolation checks. The command requires the API and data services running.

## Sales orders

Use **Sales orders** to create a draft with one fulfillment warehouse, then reserve every line together. Fulfill a reserved order to dispatch its stock or cancel it to release the reservation. **Stock** shows both receipts and dispatches in the movement history. See the [sales order lifecycle and stock rules](docs/architecture/0004-sales-orders.md).

`npm.cmd run verify:phase-three` checks the sales lifecycle, concurrent allocation and stock reconciliation against the running isolated API and PostgreSQL.

## Partner integrations

The local partner simulator sends signed external orders and receives authenticated acknowledgements through real HTTP. Use **Integrations** to inspect inbound receipts, linked sales orders, delivery attempts and operational health. Owners and admins can investigate discrepancies and schedule one recovery cycle for eligible technical failures. See the [partner protocol and local setup](docs/architecture/0005-partner-integration.md) and the [recovery and reconciliation runbook](docs/architecture/0007-integration-recovery.md).

## Operations and administration

The operations overview and reports show current stock position, purchasing and sales status, and warehouse-scoped physical movement activity. The inventory workspace supports audited manual adjustments for authorized roles. Owners and admins can review organization members and redacted audit records. See [workspace boundaries and architecture diagrams](docs/architecture/0006-operations-and-access.md).

For local worker and recovery verification, use a separate checkout with an ignored `.env` and distinct credentials. The disposable Compose project gives PostgreSQL and Redis their own volumes. Confirm the approved loopback ports are available before starting it.

```powershell
docker compose -p invonext-p02-gate-a up -d --wait postgres redis
npm.cmd run db:migrate
# Build and start the API. Use an independent API process for each suite.
npm.cmd run verify:gate-a
# Restart the API with a fresh local INTEGRATION_KEY.
npm.cmd run verify:phase-four
# Restart the API with a fresh local INTEGRATION_KEY.
npm.cmd run verify:phase-five
docker compose -p invonext-p02-gate-a stop --timeout 45
```

The verification commands provision isolated fictional accounts and business data. Run the Phase 4 and Phase 5 suites without another worker or simulator. Their local guard checks the Compose project, named volumes and port bindings before starting child processes. When set to 1, `P02_SAVE_BROWSER_FIXTURE` for Phase 4 or `P02_SAVE_PHASE_FIVE_BROWSER_FIXTURE` for Phase 5 writes credentials for local browser verification under the ignored npm cache. Retire those accounts and remove the credential files after use. Keep private credentials and any business records out of Git.
