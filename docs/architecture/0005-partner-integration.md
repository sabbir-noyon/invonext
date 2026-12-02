# Partner order integration

The simulator and InvoNext run as separate loopback processes. InvoNext accepts signed partner orders, validates connector mappings, and places a sales order in the connector's warehouse. It attempts a whole-order reservation and acknowledges the outcome asynchronously. An insufficient-stock order remains a draft for a local operator. External intake never dispatches stock.

## Webhook request

Send `POST /api/v1/webhooks/{connectorId}` with `Content-Type: application/json`, an identity-encoded body up to 32 KiB, and these headers.

| Header                 | Value                                                             |
| ---------------------- | ----------------------------------------------------------------- |
| `X-InvoNext-Event-Id`  | Connector-scoped token of up to 100 characters                    |
| `X-InvoNext-Timestamp` | Decimal Unix seconds within 300 seconds past or 30 seconds future |
| `X-InvoNext-Signature` | 64 hexadecimal characters of HMAC-SHA256                          |

Sign the UTF-8 prefix `invonext.webhook.v1\n{connectorId}\n{eventId}\n{timestamp}\n` followed by the exact wire bytes. The UUID in the prefix is lowercase. The JSON body contains only `externalOrderId` and `lines`. Each line has `externalSku` and integer `quantity`. A request can contain one to fifty distinct external SKU codes. Identifiers start with an alphanumeric character and may contain periods, underscores and hyphens. Per-line quantities range from one to one billion.

The API uses the signed connector to select the organization and warehouse. A fresh, correctly signed event receives 202 and a persistent receipt ID only after PostgreSQL commits the inbound event, processing intent and audit. An identical body under the same event ID returns the same receipt ID. Reusing the ID with different bytes returns 409. Keep the original bytes and sign with a fresh timestamp for a later retry. Malformed or oversized bodies, invalid security headers and unknown or inactive connectors are rejected. The route has an in-process admission budget of 240 requests per minute. Session-origin and JSON controls still apply to browser mutations. The webhook accepts machine requests without browser Origin or Cookie headers.

## Claims and order processing

The worker's dispatcher polls a bounded batch of pending PostgreSQL outbox rows using skip-locked row claims. It publishes to the existing BullMQ namespace using an outbox ID and a dispatch token. Enqueue and HTTP run outside business transactions. Expired dispatch or worker claims are recoverable. Consuming a job atomically replaces its dispatch token with a fenced processing token and counts a durable attempt. A stale Redis job cannot settle the row. Redis delivery is at least once.

One transaction locks the processing claim and the connector-scoped external order identity, resolves the active warehouse and SKUs, and uses the same sales reservation code as browser requests. The transaction commits the external order mapping, business outcome and connector-attributed audit with a pending acknowledgement. Original input order does not affect external order identity. A changed line set under a previously mapped external order is rejected. A savepoint reverts provisional stock writes on a later-line shortage while preserving the draft and its recorded outcome.

The dispatcher polls every 750 ms. Dispatch claims expire after eight seconds and worker claims after twenty. There are five worker attempts with exponential delays and jitter. Redis enqueue failures leave the durable row pending without consuming a worker attempt. Processing, retry and terminal state remain in PostgreSQL.

## Acknowledgement delivery

The worker sends `POST http://127.0.0.1:3322/acknowledgements` with `X-InvoNext-Connector-Id`, `X-InvoNext-Signature`, and a JSON body containing `id`, `eventId`, `externalOrderId`, `salesOrderId` (nullable) and `status`. Sign the exact JSON bytes after the UTF-8 prefix `invonext.ack.v1\n{connectorId}\n`. The acknowledgement ID is the stable outbox UUID. The worker requires HTTP 200 with an `X-InvoNext-Acknowledgement-Id` response header matching that ID. It allows 3.5 seconds for the response, retries timeouts, transient connection errors, 408, 425, 429 and 5xx, and treats redirects and other 4xx as terminal. The destination is fixed and redirects are never followed.

The simulator deduplicates accepted acknowledgement IDs and rejects conflicting bytes. It can accept before delaying its reply to exercise interrupted delivery. Its bounded receipt store lives for the duration of the simulator process. An external provider would need its own durable idempotency support to give equivalent replay behavior.

## Access and local setup

Owners, admins and inventory managers can read the connection and event workspace for their current organization. Order operators and viewers lack integration read access. No browser route returns credential material, the full inbound body, internal claim tokens or queue controls.

Build and migrate the isolated project first. Use two separately generated 32-byte base64url values. Supply `INTEGRATION_KEY` to API, worker and the local provision command through their environment or private environment files. Keep it available across restarts to decrypt existing connectors. Supply `PARTNER_CONNECTOR_SECRET` to provisioning and the simulator. Provisioning seals the connector secret with AES-256-GCM and binds it to the connector ID.

Set `INTEGRATION_CONNECTOR_CONFIG` to local JSON with `organizationId`, `warehouseId`, `name`, and `mappings` (an object from external code to internal SKU UUID). From the repository root:

```powershell
node --env-file=.env apps/api/dist/provision-connector.js
node --env-file=.env apps/api/dist/main.js
node --env-file=.env apps/api/dist/worker.js
```

Run the API and worker in separate terminals. Copy the returned connector ID into `PARTNER_CONNECTOR_ID` in the simulator environment. Start the simulator in another terminal, then submit an order with a separately launched sender:

```powershell
node apps/api/dist/partner-simulator.js serve
node apps/api/dist/partner-simulator.js send event-1 order-1 SKU-EXT:3
```

Use a configured external SKU and ensure its warehouse has stock for reservation. The sender prints the durable inbound receipt ID. View its progress under **Integrations**. Optional `PARTNER_ACK_RESPONSES` is a comma-separated sequence such as `503,200`. The final outcome repeats. Supported failure scenarios include a delayed timeout, accepted acknowledgement before a delayed response, permanent 422 and a relative 307. Use `npm run verify:phase-four` on the isolated local stack without a separately running worker or simulator. The suite manages those child processes and temporarily stops only the InvoNext Compose Redis service.
