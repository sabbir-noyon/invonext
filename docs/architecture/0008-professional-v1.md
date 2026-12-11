# Professional V1 architecture

InvoNext gives operations teams a shared record of purchasing, stock, sales commitments and partner processing. The portal and API share a browser origin. The API owns session and tenant checks and all business commands. The worker executes durable database intents using the same domain services.

```mermaid
flowchart LR
  Browser --> Ingress["HTTPS ingress"]
  Ingress --> Next["Next.js portal and same-origin forwarding"]
  Next --> API["NestJS REST API"]
  API --> PG["PostgreSQL"]
  API --> Redis["Redis / BullMQ"]
  PG --> Worker["Dispatcher and worker"]
  Redis --> Worker
  Worker --> PG
  Worker --> Peer["Local HTTP partner simulator"]
  Peer --> Ingress
```

## Logical entity relationships

```mermaid
erDiagram
  ORGANIZATION ||--o{ MEMBERSHIP : includes
  USER ||--o{ MEMBERSHIP : holds
  MEMBERSHIP ||--o{ SESSION : authorizes
  SESSION_FAMILY ||--o{ SESSION : rotates
  ORGANIZATION ||--o{ PRODUCT : owns
  PRODUCT ||--o{ SKU : defines
  ORGANIZATION ||--o{ SUPPLIER : owns
  ORGANIZATION ||--o{ WAREHOUSE : owns
  WAREHOUSE ||--o{ STOCK_BALANCE : holds
  SKU ||--o{ STOCK_BALANCE : identifies
  SUPPLIER ||--o{ PURCHASE_ORDER : supplies
  WAREHOUSE ||--o{ PURCHASE_ORDER : receives
  PURCHASE_ORDER ||--o{ PURCHASE_LINE : orders
  PURCHASE_ORDER ||--o{ GOODS_RECEIPT : records
  GOODS_RECEIPT ||--o{ RECEIPT_LINE : contains
  SKU ||--o{ PURCHASE_LINE : identifies
  RECEIPT_LINE ||--o| STOCK_MOVEMENT : credits
  WAREHOUSE ||--o{ SALES_ORDER : dispatches
  SALES_ORDER ||--o{ SALES_LINE : contains
  SALES_LINE ||--o| SALES_RESERVATION : allocates
  SALES_RESERVATION ||--o| STOCK_MOVEMENT : debits
  STOCK_ADJUSTMENT ||--|| STOCK_MOVEMENT : records
  WAREHOUSE ||--o{ INTEGRATION_CONNECTOR : targets
  INTEGRATION_CONNECTOR ||--o{ INBOUND_EVENT : receives
  INTEGRATION_CONNECTOR ||--o{ EXTERNAL_SKU_REFERENCE : maps
  INBOUND_EVENT ||--o{ OUTBOX_EVENT : schedules
  INBOUND_EVENT ||--o| EXTERNAL_ORDER_REFERENCE : links
  OUTBOX_EVENT ||--o{ INTEGRATION_ATTEMPT : records
  OUTBOX_EVENT ||--o| INTEGRATION_RECOVERY : permits
  ORGANIZATION ||--o{ AUDIT_RECORD : retains
```

Business relationships use tenant-qualified identifiers, reinforced by composite PostgreSQL keys. System records include immutable receipts, movement history, lifecycle events, integration attempts and audit evidence. The Prisma schema and migration history define exact cardinalities, optionality and constraints.

## Operational flows

- **Purchasing.** Draft orders move to submitted, then partial or completed receipt. The receiving transaction locks the parent, validates cumulative line quantities, creates the receipt and movements, updates warehouse balances and records the actor. Order and quantity identity prevent cross-warehouse receipts.
- **Sales.** Orders move from draft to reserved, then fulfilled or cancelled. Reservation changes the reserved quantity. Fulfillment also debits physical stock, while cancellation releases remaining reservations. The current contract fulfills the whole order. Concurrent updates lock authoritative inventory rows in stable order.
- **Inventory.** On-hand quantity reconciles to signed physical movements. Reserved quantity reconciles to active line allocations. Available stock is on hand minus reserved. Manual adjustments include actor, reason, movement and stable command key. Their transaction refuses any debit that would consume reserved units.
- **Integrations.** The signed inbound request commits the original event and PROCESS intent together. The worker orders committed work, applies the business outcome and creates the ACK intent in a transaction. Partner confirmation is independent of order processing. ACK uses a stable UUID, verifies matching HTTP confirmation and preserves an unknown outcome when delivery is uncertain. Redis queues jobs and PostgreSQL records durable progress.
- **Recovery.** Owner and Admin may create one bounded recovery generation for an eligible failure. Historical attempts, audit and initial failure remain visible. An uncertain ACK requires evidence and investigation. Reconciliation examines tenant-scoped snapshots with bounded keysets and records findings without changes to inventory or delivery history.

Detailed contracts live in the [identity](0002-identity-boundary.md), [purchasing](0003-purchasing-inventory.md), [sales](0004-sales-orders.md), [partner protocol](0005-partner-integration.md), [operations](0006-operations-and-access.md), and [recovery](0007-integration-recovery.md) records.

The single-instance design keeps deployment and database transactions understandable. Redis queue state is recoverable from PostgreSQL intents. The fixed simulator endpoint and shared loopback authentication budget constrain the supported topology. Release verification exercises this topology with fictional records. Commercial provider conformance and distributed limits require separate verification.
