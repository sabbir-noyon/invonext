# Purchasing and inventory

A purchase order has a stable tenant-scoped number and references a supplier, warehouse and one to fifty distinct SKUs. The API accepts whole quantities from 1 to 1,000,000,000. Optional unit costs are exact integers in the currency's minor unit with an explicit currency code. No currency conversions or floating-point totals are involved.

| Current status     | Allowed change                       |
| ------------------ | ------------------------------------ |
| Draft              | Edit, submit, or cancel              |
| Submitted          | Receive part, receive all, or cancel |
| Partially received | Receive more or finish receiving     |
| Received           | View orders and receipt history      |
| Cancelled          | View orders and receipt history      |

Editing replaces only draft lines. Submit and receive check that supplier, warehouse and SKUs remain active. A catalog record used by a submitted or partially received order cannot be archived. Received progress and history are preserved. Stock is warehouse-specific. There are no direct balance changes.

| Role              | Read purchasing and inventory | Manage purchase orders | Receive goods |
| ----------------- | ----------------------------- | ---------------------- | ------------- |
| Owner             | Yes                           | Yes                    | Yes           |
| Admin             | Yes                           | Yes                    | Yes           |
| Inventory Manager | Yes                           | Yes                    | Yes           |
| Order Operator    | Yes                           | No                     | No            |
| Viewer            | Yes                           | No                     | No            |

Every mutation uses the existing session, organization precondition and origin checks. Receiving accepts an Idempotency-Key header. The key is unique per organization. An identical order and canonical line payload returns the original receipt. Reuse with a different order, line or quantity returns 409.

The receiving transaction takes an advisory lock derived from organization and receipt key, then locks the order row. Draft edits, submission and cancellation use the same order row lock. Scoped supplier, warehouse and ordered SKU rows are share-locked against concurrent archival, with SKUs sorted by ID. The receipt, receipt lines, line quantities, order status, balance increments, ledger entries and audit entry commit together. The balance uses an atomic PostgreSQL upsert sorted by SKU ID. Serialization conflicts and deadlocks have bounded retries.

Inventory has one balance per organization, warehouse and SKU. On hand and reserved are nonnegative, and reserved cannot exceed on hand. Available is on hand minus reserved. Receipts increase on hand, preserving reserved. Composite foreign keys tie the receipt, order line, warehouse, SKU and movement quantity together. A unique movement identity prevents a second movement for a receipt line. PostgreSQL guards receipt and ledger history against changes and deletion. Order reservations and fulfillment are outside this capability.
