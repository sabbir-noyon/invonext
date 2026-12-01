# Sales orders and stock allocation

Each sales order belongs to one organization and one warehouse. A draft has up to fifty distinct SKUs and one to one billion units per line. It can be edited until it is reserved or cancelled. The order number stays the same through edits. A draft shows the current warehouse availability per SKU. Allocation rechecks availability in PostgreSQL when it runs.

| Current state | Supported operations                          |
| ------------- | --------------------------------------------- |
| Draft         | Edit, reserve the whole order, or cancel      |
| Reserved      | Fulfill the whole order or cancel and release |
| Fulfilled     | Read the order and its history                |
| Cancelled     | Read the order and its history                |

| Role              | Read sales orders and history | Create, edit, reserve, fulfill and cancel |
| ----------------- | ----------------------------- | ----------------------------------------- |
| Owner             | Yes                           | Yes                                       |
| Admin             | Yes                           | Yes                                       |
| Inventory Manager | Yes                           | No                                        |
| Order Operator    | Yes                           | Yes                                       |
| Viewer            | Yes                           | No                                        |

NestJS checks the session, current membership, role, trusted mutation origin and expected organization. Commands accept empty JSON and require an `Idempotency-Key` header. A successful command returns its immutable event. Repeating the same key, order and action returns that event. Using the key with a different order or action in the same organization returns 409. Failed commands roll back their key and can be retried. Conflicts return 409, with an explicit message for insufficient stock.

Commands take an advisory lock for the organization and key, then lock the tenant order. Reservation locks the warehouse and SKUs against archival. Balance mutations follow ascending SKU ID, matching receiving for the same warehouse. A conditional update reserves only when on hand minus reserved covers the requested quantity. Fulfillment and cancellation verify complete reservation records before applying conditional debits. These commands maintain balance, order, reservation/movement history and audit in one database transaction. The shared transaction wrapper bounds retries for deadlocks and serialization conflicts.

| Operation       | On hand   | Reserved                     | History                                       |
| --------------- | --------- | ---------------------------- | --------------------------------------------- |
| Receive         | Increases | Unchanged                    | Physical receipt movement                     |
| Reserve         | Unchanged | Increases                    | Immutable allocation rows and order event     |
| Cancel reserved | Unchanged | Decreases                    | Immutable cancellation event                  |
| Fulfill         | Decreases | Decreases by the same amount | Physical fulfillment movement and order event |

Reserved stock sums the allocations of orders currently reserved. On-hand stock sums receipts minus fulfillments. Both movement types store positive magnitudes and specify the direction by type. PostgreSQL binds each movement to exactly one matching receipt or fulfillment reservation. Balance constraints keep reserved between zero and on hand, so available stock cannot become negative. Signed integer balances retain the PostgreSQL ceiling of 2,147,483,647. Receipt overflow rejects the entire receipt transaction.

Warehouse and SKU archival excludes references held by a reserved order. Drafts with newly archived references can still be cancelled and cannot reserve. Historical references and immutable state events remain readable. Fulfillment is whole-order and one-warehouse. Reservation release does not reverse dispatch. Returns and adjustments are separate flows.
