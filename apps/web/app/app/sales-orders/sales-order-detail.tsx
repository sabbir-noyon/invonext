"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import { OrderRecords, OrderStatus } from "../purchase-orders/order-workspace";
import styles from "../purchase-orders/order-workspace.module.css";
import { referenceName } from "../reference-picker";
import { usePortalQuery } from "../use-portal-query";
import { SalesActions } from "./sales-actions";
import { canChangeSalesOrders, salesStatuses } from "./sales-data";
import type { SalesOrder } from "./sales-detail-data";
import { SalesForm } from "./sales-form";
import { SalesHistory } from "./sales-history";

export function SalesOrderDetail({ id }: { id: string }) {
  const { expire, session } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (notice) heading.current?.focus();
  }, [notice]);
  const path = `/sales-orders/${encodeURIComponent(id)}`;
  const {
    data: order,
    error,
    loading,
    reload,
  } = usePortalQuery<SalesOrder>(path, expire);
  const canWrite = canChangeSalesOrders(session.role);
  const quantities = new Intl.NumberFormat();

  return (
    <>
      <header className="workspace-heading">
        <div>
          <Link href="/app/sales-orders">Back to sales orders</Link>
          <h1 ref={heading} tabIndex={-1}>
            {order?.number ?? "Sales order"}
          </h1>
        </div>
        {order && (
          <OrderStatus
            status={order.status}
            label={salesStatuses[order.status]}
          />
        )}
      </header>
      <div role="status">{notice}</div>
      {loading && <p role="status">Loading sales order…</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={reload}>
            Try again
          </button>
        </>
      )}
      {order && (
        <>
          <div className={styles.detailGrid}>
            <section
              className={`workspace-panel ${styles.recordPanel}`}
              aria-labelledby="sales-order-lines"
            >
              <h2 id="sales-order-lines">Order lines</h2>
              {order.status === "DRAFT" && (
                <p className={styles.metadata}>
                  Available stock is unreserved stock at this warehouse.
                  Reserving checks the latest stock.
                </p>
              )}
              <OrderRecords
                label="Sales order lines"
                rowLabel="SKU"
                columns={[
                  { label: "Ordered", numeric: true },
                  ...(order.status === "DRAFT"
                    ? [
                        { label: "Available stock", numeric: true },
                        { label: "Current shortage", numeric: true },
                      ]
                    : [
                        { label: "Reserved for this order", numeric: true },
                        { label: "Fulfilled quantity", numeric: true },
                        { label: "Remaining to fulfill", numeric: true },
                      ]),
                ]}
                rows={order.lines.map((line) => ({
                  id: line.id,
                  title: referenceName(line.sku),
                  cells: [
                    quantities.format(line.orderedQuantity),
                    ...(order.status === "DRAFT"
                      ? [
                          quantities.format(line.availableQuantity),
                          quantities.format(
                            Math.max(
                              0,
                              line.orderedQuantity - line.availableQuantity,
                            ),
                          ),
                        ]
                      : [
                          quantities.format(
                            order.status === "RESERVED"
                              ? line.orderedQuantity
                              : 0,
                          ),
                          quantities.format(
                            order.status === "FULFILLED"
                              ? line.orderedQuantity
                              : 0,
                          ),
                          quantities.format(
                            order.status === "RESERVED"
                              ? line.orderedQuantity
                              : 0,
                          ),
                        ]),
                  ],
                }))}
              />
            </section>
            <section
              className={`workspace-panel ${styles.recordPanel}`}
              aria-labelledby="sales-summary"
            >
              <h2 id="sales-summary">Order summary</h2>
              <dl className={styles.facts}>
                <div>
                  <dt>Warehouse</dt>
                  <dd>{order.warehouse.name}</dd>
                </div>
                <div>
                  <dt>Lines</dt>
                  <dd>{quantities.format(order.lines.length)}</dd>
                </div>
                {order.status === "RESERVED" && (
                  <div>
                    <dt>Units reserved</dt>
                    <dd>
                      {quantities.format(
                        order.lines.reduce(
                          (total, line) => total + line.orderedQuantity,
                          0,
                        ),
                      )}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Created</dt>
                  <dd>
                    <time dateTime={order.createdAt}>
                      {displayDate(order.createdAt)}
                    </time>
                  </dd>
                </div>
              </dl>
              {!canWrite &&
                (order.status === "DRAFT" || order.status === "RESERVED") && (
                  <p>
                    View only. Sales order actions are available to Owners,
                    Admins and Order Operators.
                  </p>
                )}
              {canWrite && order.status === "DRAFT" && !editing && (
                <button type="button" onClick={() => setEditing(true)}>
                  Edit draft
                </button>
              )}
              {canWrite && !editing && (
                <SalesActions
                  order={order}
                  onChanged={(message) => {
                    setNotice(message);
                    reload();
                  }}
                  onRefresh={() => {
                    setNotice(undefined);
                    reload();
                  }}
                />
              )}
            </section>
          </div>
          {editing && canWrite && order.status === "DRAFT" && (
            <section
              className="workspace-panel"
              aria-labelledby="edit-sales-order"
            >
              <h2 id="edit-sales-order">Edit draft</h2>
              <SalesForm
                order={order}
                onSaved={() => {
                  setEditing(false);
                  setNotice("Draft saved.");
                  reload();
                }}
                onClose={() => setEditing(false)}
              />
            </section>
          )}
          <SalesHistory id={order.id} />
        </>
      )}
    </>
  );
}
