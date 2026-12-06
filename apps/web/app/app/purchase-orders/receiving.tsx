import { useState, type FormEvent } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import styles from "./order-workspace.module.css";
import {
  boundedInteger,
  displayDate,
  type PurchaseOrder,
  type Receipt,
} from "./order-data";
import {
  acknowledgeReceiptAttempt,
  getReceiptAttempt,
} from "./receipt-attempt";

export function ReceiveOrder({
  order,
  onReceived,
}: {
  order: PurchaseOrder;
  onReceived: () => void;
}) {
  const { expire, session } = useWorkspace();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const remaining = order.lines.filter(
    ({ orderedQuantity, receivedQuantity }) =>
      orderedQuantity > receivedQuantity,
  );

  async function receive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const values = new FormData(event.currentTarget);
    const lines = [];

    for (const line of remaining) {
      const value = String(values.get(line.id) ?? "").trim();
      if (!value) continue;
      const quantity = boundedInteger(
        value,
        1,
        line.orderedQuantity - line.receivedQuantity,
      );
      if (quantity === null) {
        setProblem(
          `Enter a whole quantity from 1 to the remaining quantity for ${line.sku.code}.`,
        );
        return;
      }
      lines.push({ purchaseOrderLineId: line.id, quantity });
    }

    if (!lines.length) {
      setProblem("Enter a quantity for at least one line.");
      return;
    }

    setSaving(true);
    setProblem(undefined);
    try {
      const scope = `${session.user.id}:${session.organization.id}:${order.id}`;
      const attempt = await getReceiptAttempt(scope, lines);
      await requestJson<Receipt>(
        `/purchase-orders/${encodeURIComponent(order.id)}/receipts`,
        {
          mutation: {
            method: "POST",
            body: { lines },
            organizationId: session.organization.id,
            idempotencyKey: attempt.key,
          },
        },
      );
      acknowledgeReceiptAttempt(attempt.slot);
      onReceived();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else if (error instanceof ApiError && error.status < 500)
        setProblem(messageFor(error));
      else
        setProblem(
          "The receipt could not be confirmed. Retry with the same quantities to check it.",
        );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      className={`workspace-panel ${styles.recordPanel}`}
      aria-labelledby="receive-order"
    >
      <h2 id="receive-order">Receive order</h2>
      <p>
        Enter the quantity received for each applicable line. Leave other lines
        blank.
      </p>
      <form className="portal-form" method="post" onSubmit={receive}>
        {remaining.map((line) => (
          <label key={line.id}>
            Received quantity for {line.sku.code}
            <input
              name={line.id}
              inputMode="numeric"
              pattern="[0-9]+"
              maxLength={10}
              disabled={saving}
            />
            <small>
              {line.orderedQuantity - line.receivedQuantity} remaining
            </small>
          </label>
        ))}
        <div role="alert">{problem}</div>
        <button className="primary-action" type="submit" disabled={saving}>
          {saving ? "Recording receipt…" : "Record receipt"}
        </button>
      </form>
    </section>
  );
}

export function ReceiptHistory({ order }: { order: PurchaseOrder }) {
  const { expire } = useWorkspace();
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = usePortalQuery<Paginated<Receipt>>(
    `/purchase-orders/${encodeURIComponent(order.id)}/receipts?page=${page}&limit=10`,
    expire,
  );
  const lines = new Map(order.lines.map((line) => [line.id, line.sku]));

  return (
    <section
      className={`workspace-panel ${styles.recordPanel}`}
      aria-labelledby="receipt-history"
    >
      <h2 id="receipt-history">Receipt history</h2>
      {loading && <p role="status">Loading receipts…</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={reload}>
            Try receipts again
          </button>
        </>
      )}
      {data && (
        <>
          {data.items.length === 0 ? (
            <p className={styles.empty}>No receipts recorded.</p>
          ) : (
            <ol className={styles.timeline} role="list">
              {data.items.map((receipt) => (
                <li key={receipt.id}>
                  <strong>Receipt {receipt.id}</strong>
                  <p className={styles.metadata}>
                    <time dateTime={receipt.createdAt}>
                      {displayDate(receipt.createdAt)}
                    </time>
                  </p>
                  <ul className={styles.receiptItems} role="list">
                    {receipt.lines.map((line) => (
                      <li key={line.id}>
                        {lines.get(line.purchaseOrderLineId)?.code ??
                          line.skuId}{" "}
                        · {line.quantity} received
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          )}
          <Pagination data={data} label="Receipt pages" onPage={setPage} />
        </>
      )}
    </section>
  );
}
