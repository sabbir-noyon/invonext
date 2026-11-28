# Foundation architecture

## Process and data boundaries

Use npm workspaces and strict TypeScript with Node.js 24. The Next.js App Router portal owns presentation. NestJS with Express owns the versioned API. A dedicated worker entry point in the API workspace uses BullMQ. Prisma with the PostgreSQL driver adapter owns database access in server-side code. The migration baseline records an application marker that readiness can query.

Local PostgreSQL and Redis run as isolated Compose services with named volumes and loopback-only host ports. The web, API and worker run as separate native processes. Build and static verification can run with Docker stopped. Live verification starts the two backing services and runs only the application processes needed for each check.

## Ingress and private responses

The browser uses a same-origin `/api/v1` path. A Next.js rewrite forwards that path to the configured API origin. The API exposes health and OpenAPI metadata. Readiness is uncached and reports dependency health without connection details.

Before introducing private routes, verify cookie forwarding and response headers through the intended HTTPS ingress. NestJS will own session creation and revocation, tenant authorization and CSRF checks for state-changing requests. Session cookies will use HttpOnly, Secure on HTTPS and a deliberate SameSite policy. Private responses and corresponding browser requests will opt out of shared caching.

## Inventory and delivery contracts

Future stock commands will use integer quantities and tenant-scoped keys. Available stock equals on-hand stock minus reserved stock. Reservation increments reserved stock. Release decrements it. Fulfillment decrements both quantities. Atomic PostgreSQL transactions, stable lock ordering, and an immutable stock movement ledger protect these invariants. Real concurrent verification will cover competing reservations.

PostgreSQL will own inbound event receipts, idempotency keys and the transactional outbox. Workers will process at-least-once delivery with database-enforced idempotency and bounded retries. The foundation queue smoke only verifies enqueue, consumption and completion through Redis.

## Verification

Use unit checks for configuration and dependency status behavior. Use the isolated PostgreSQL and Redis instances for migrations, readiness and worker completion, and a browser for the same-origin portal request. CI repeats the locked install, build and live dependency checks in its isolated runner.
