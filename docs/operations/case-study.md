# InvoNext engineering case study

Wholesale operations need to agree on what physically arrived, what has been promised to customers and what has been dispatched. InvoNext connects those workflows with an inventory ledger, warehouse-level reservations and a traceable partner delivery path.

## Inventory and concurrency

An invoice or order status alone cannot show available stock. The platform keeps on-hand quantity and reservations distinct. Purchasing receipts credit physical stock once, sales reservations reduce availability, and fulfillment produces immutable debit movements. Each business command records its actor and coordinates the affected rows in one PostgreSQL transaction. At ten available units, concurrent reservations of seven and six cannot both commit. Live tests hold the actual database lock to observe overlapping requests and verify the winning balance and audit.

## Durable partner work

The inbound response follows the committed receipt and PROCESS intent. This permits recovery when Redis publication is unavailable. Dispatch tokens and bounded work leases distinguish a delayed worker from the current owner of an attempt. The worker sends the same logical acknowledgement UUID across retries. When the peer accepts work and the response is lost, the operator can see that delivery is unconfirmed. Live verification restarts both the worker and the simulator and checks that the retained receipt prevents duplicate external acceptance.

## Recovery and operator visibility

The portal separates webhook receipt, business outcome and partner acknowledgement. Authorized recovery records an operator reason, one additional cycle and a stable command identity. Read-only reconciliation compares ledger and reservation totals and the integration records used to explain discrepancies. The service keeps investigation separate from corrective business changes because the relevant evidence can outlive any single delivery process.

## Scope and trade-offs

The release uses one application instance, one PostgreSQL authority and a dedicated worker. This supports deterministic local recovery and a compact operational setup. Lock coordination, API throttling, and bounded reconciliation windows are explicit. Verification covers live PostgreSQL and Redis, isolated fictional workflows, protocol faults, and responsive browser use. The local simulator and measured workloads do not establish external provider conformance or commercial performance.
