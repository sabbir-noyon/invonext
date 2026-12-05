"use client";

import Link from "next/link";
import { useState } from "react";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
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
      <p>
        <Link href="/app/sales-orders">Back to sales orders</Link>
      </p>
      <h1>{order?.number ?? "Sales order"}</h1>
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
          <dl className="detail-facts">
            <div>
              <dt>Status</dt>
              <dd>{salesStatuses[order.status]}</dd>
            </div>
            <div>
              <dt>Warehouse</dt>
              <dd>{order.warehouse.name}</dd>
            </div>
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
                View only. Sales order actions are available to Owners, Admins
                and Order Operators.
              </p>
            )}
          {canWrite && order.status === "DRAFT" && !editing && (
            <button type="button" onClick={() => setEditing(true)}>
              Edit draft
            </button>
          )}
          {editing && canWrite && order.status === "DRAFT" && (
            <section aria-labelledby="edit-sales-order">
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
          <section aria-labelledby="sales-order-lines">
            <h2 id="sales-order-lines">Order lines</h2>
            <p>
              Available stock is the currently unreserved quantity at this
              warehouse. The reservation check uses the latest stock when you
              submit it.
            </p>
            <ul className="record-list">
              {order.lines.map((line) => (
                <li key={line.id}>
                  <strong>{referenceName(line.sku)}</strong>
                  <dl className="detail-facts">
                    <div>
                      <dt>Ordered</dt>
                      <dd>{quantities.format(line.orderedQuantity)}</dd>
                    </div>
                    <div>
                      <dt>Available stock</dt>
                      <dd>{quantities.format(line.availableQuantity)}</dd>
                    </div>
                    <div>
                      <dt>Reserved for this order</dt>
                      <dd>
                        {quantities.format(
                          order.status === "RESERVED"
                            ? line.orderedQuantity
                            : 0,
                        )}
                      </dd>
                    </div>
                    {order.status === "DRAFT" && (
                      <div>
                        <dt>Current shortage</dt>
                        <dd>
                          {quantities.format(
                            Math.max(
                              0,
                              line.orderedQuantity - line.availableQuantity,
                            ),
                          )}
                        </dd>
                      </div>
                    )}
                    {order.status === "FULFILLED" && (
                      <div>
                        <dt>Fulfilled quantity</dt>
                        <dd>{quantities.format(line.orderedQuantity)}</dd>
                      </div>
                    )}
                  </dl>
                </li>
              ))}
            </ul>
          </section>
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
          <SalesHistory id={order.id} />
        </>
      )}
    </>
  );
}
