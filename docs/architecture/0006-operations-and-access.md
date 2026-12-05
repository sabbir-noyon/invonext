# Operations workspace and access boundaries

The workspace displays stock and workflow data for the active organization. NestJS derives that organization from the current session and reloads membership on authenticated access. The Next.js application uses same-origin routes. Browser mutations still require a trusted origin and an expected organization. Signed partner intake uses its separate raw-body authentication contract.

```mermaid
flowchart LR
  B[Browser workspace] --> N[Next.js same-origin routing]
  N --> A[NestJS trusted application API]
  P[Local partner simulator] -->|Signed webhook| A
  A --> D[(PostgreSQL)]
  W[Dispatcher and worker] --> D
  W <-->|Fenced jobs| R[(Redis and BullMQ)]
  W -->|Signed acknowledgement| P
```

## Inventory and reporting

The dashboard reads an organization or an explicitly selected warehouse. Current physical and reserved totals use the stock projection. Available equals on hand minus reserved. Warehouse results page independently of the total. Open work counts submitted and partially received purchase orders plus reserved sales orders for the same scope. The chart reports received and dispatched units per UTC day, with a numeric table that also shows signed net manual adjustments. Report sums are serialized as decimal strings for exact values. No financial valuation is inferred.

Authorized Owner, Admin and Inventory Manager can make a signed adjustment against an active warehouse and SKU. The request includes a reason, an expected organization and a stable idempotency key. The transaction locks active references and the stock key, verifies reserved stock remains covered, and writes adjustment, immutable movement and audit together. Receipt and fulfillment references remain intact. Warehouse and SKU identifiers are tenant-qualified.

```mermaid
erDiagram
  ORGANIZATION ||--o{ MEMBERSHIP : scopes
  ORGANIZATION ||--o{ WAREHOUSE : scopes
  ORGANIZATION ||--o{ SKU : scopes
  WAREHOUSE ||--o{ STOCK_BALANCE : locates
  SKU ||--o{ STOCK_BALANCE : counts
  MEMBERSHIP ||--o{ STOCK_ADJUSTMENT : records
  WAREHOUSE ||--o{ STOCK_ADJUSTMENT : locates
  SKU ||--o{ STOCK_ADJUSTMENT : changes
  STOCK_ADJUSTMENT ||--|| STOCK_MOVEMENT : posts
  GOODS_RECEIPT_LINE ||--o| STOCK_MOVEMENT : posts
  SALES_RESERVATION ||--o| STOCK_MOVEMENT : fulfills
```

## Administration and delivery

Owners and admins read members and redacted audit records for their active organization. Owners can change the organization name. Admins can change only lower roles to other lower roles. An organization lock serializes role changes. The API rechecks the actor under the lock and retains at least one owner. Requests from an already signed-in member use the new role when the next authenticated call resolves membership. The workspace refreshes its session when the acting user's role or organization name changes.

Appearance is controlled by a validated first-party preference cookie. Native CSS selects the system appearance before hydration. Route filters and page state survive integration event navigation, and event summaries separate receipt, order outcome and acknowledgement. The simulator deduplicates acknowledgements in the running process. Workers and outbox delivery are at least once.

```mermaid
sequenceDiagram
  participant P as Local partner
  participant A as API
  participant D as PostgreSQL
  participant R as Redis
  participant W as Worker
  P->>A: Signed order
  A->>D: Commit receipt, PROCESS and audit
  A-->>P: Durable receipt
  W->>D: Claim PROCESS lease
  W->>R: Publish fenced job
  R->>W: Deliver
  W->>D: Commit mapped order outcome and ACK
  W->>P: Send signed ACK with stable identity
  P-->>W: Confirm matching identity
  W->>D: Settle ACK under the current lease
```

Use the integration protocol guide for authentication, retry limits and setup. Advanced reconciliation, production provider features, invitation delivery and public provisioning are outside this workspace.
