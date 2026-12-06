import { useState } from "react";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import styles from "../purchase-orders/order-workspace.module.css";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import { salesStatuses, type SalesStatus } from "./sales-data";

const eventLabels = {
  RESERVE: "Reserved order",
  FULFILL: "Fulfilled order",
  CANCEL: "Cancelled order",
} as const;

export type SalesEvent = {
  id: string;
  salesOrderId: string;
  action: keyof typeof eventLabels;
  fromStatus: SalesStatus;
  toStatus: SalesStatus;
  createdAt: string;
};

export function SalesHistory({ id }: { id: string }) {
  const { expire } = useWorkspace();
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = usePortalQuery<
    Paginated<SalesEvent>
  >(
    `/sales-orders/${encodeURIComponent(id)}/history?page=${page}&limit=10`,
    expire,
  );

  return (
    <section
      className={`workspace-panel ${styles.recordPanel}`}
      aria-labelledby="sales-history"
    >
      <h2 id="sales-history">Order history</h2>
      {loading && <p role="status">Loading order history…</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={reload}>
            Try history again
          </button>
        </>
      )}
      {data && (
        <>
          {data.items.length === 0 ? (
            <p className={styles.empty}>No order actions recorded.</p>
          ) : (
            <ol className={styles.timeline} role="list">
              {data.items.map((event) => (
                <li key={event.id}>
                  <strong>{eventLabels[event.action]}</strong>
                  <p className={styles.metadata}>
                    {salesStatuses[event.fromStatus]} to{" "}
                    {salesStatuses[event.toStatus]}
                  </p>
                  <p className={styles.metadata}>
                    <time dateTime={event.createdAt}>
                      {displayDate(event.createdAt)}
                    </time>
                  </p>
                </li>
              ))}
            </ol>
          )}
          <Pagination
            data={data}
            label="Order history pages"
            onPage={setPage}
          />
        </>
      )}
    </section>
  );
}
