"use client";

import Link from "next/link";
import { useState } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
import { referenceName } from "../reference-picker";
import { usePortalQuery } from "../use-portal-query";
import { displayDate, orderStatuses, type PurchaseOrder } from "./order-data";
import { OrderForm } from "./order-form";
import { ReceiptHistory, ReceiveOrder } from "./receiving";

export function OrderDetail({ id }: { id: string }) {
  const { expire, session } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const path = `/purchase-orders/${encodeURIComponent(id)}`;
  const {
    data: order,
    error,
    loading,
    reload,
  } = usePortalQuery<PurchaseOrder>(path, expire);
  const canWrite = ["OWNER", "ADMIN", "INVENTORY_MANAGER"].includes(
    session.role,
  );
  const draft = order?.status === "DRAFT";
  const canReceive =
    order?.status === "SUBMITTED" || order?.status === "PARTIALLY_RECEIVED";
  const canCancel = draft || order?.status === "SUBMITTED";
  const quantities = new Intl.NumberFormat();

  function complete(message: string) {
    setNotice(message);
    setProblem(undefined);
    setEditing(false);
    setConfirming(false);
    reload();
  }

  async function transition(action: "submit" | "cancel") {
    if (pending) return;
    setPending(true);
    setProblem(undefined);
    setNotice(undefined);
    try {
      await requestJson<PurchaseOrder>(`${path}/${action}`, {
        mutation: {
          method: "POST",
          body: {},
          organizationId: session.organization.id,
        },
      });
      complete(
        action === "submit"
          ? "Purchase order submitted."
          : "Purchase order cancelled.",
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setProblem(messageFor(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <p>
        <Link href="/app/purchase-orders">Back to purchase orders</Link>
      </p>
      <h1>{order?.number ?? "Purchase order"}</h1>
      <div role="status">{notice}</div>
      <div role="alert">{problem}</div>
      {loading && <p role="status">Loading purchase order…</p>}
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
              <dd>{orderStatuses[order.status]}</dd>
            </div>
            <div>
              <dt>Supplier</dt>
              <dd>{order.supplier.name}</dd>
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
            {order.currency && (
              <div>
                <dt>Currency</dt>
                <dd>{order.currency}</dd>
              </div>
            )}
          </dl>
          {!canWrite && (draft || canReceive) && (
            <p>
              View only. Owners, Admins and Inventory Managers can manage
              purchase orders and receipts.
            </p>
          )}
          {canWrite && !editing && !confirming && (draft || canCancel) && (
            <div className="portal-actions">
              {draft && (
                <>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => setEditing(true)}
                  >
                    Edit draft
                  </button>
                  <button
                    type="button"
                    className="primary-action"
                    disabled={pending}
                    onClick={() => void transition("submit")}
                  >
                    Submit order
                  </button>
                </>
              )}
              {canCancel && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setConfirming(true)}
                >
                  Cancel order
                </button>
              )}
            </div>
          )}
          {confirming && (
            <div>
              <p>Cancel this purchase order?</p>
              <div className="portal-actions">
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => void transition("cancel")}
                >
                  Confirm cancellation
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => setConfirming(false)}
                >
                  Keep order
                </button>
              </div>
            </div>
          )}
          {editing && (
            <section aria-labelledby="edit-order">
              <h2 id="edit-order">Edit draft</h2>
              <OrderForm
                order={order}
                onSaved={() => complete("Draft saved.")}
                onClose={() => setEditing(false)}
              />
            </section>
          )}
          <section aria-labelledby="order-lines">
            <h2 id="order-lines">Order lines</h2>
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
                      <dt>Received</dt>
                      <dd>{quantities.format(line.receivedQuantity)}</dd>
                    </div>
                    <div>
                      <dt>Remaining</dt>
                      <dd>
                        {quantities.format(
                          line.orderedQuantity - line.receivedQuantity,
                        )}
                      </dd>
                    </div>
                    {line.unitCostMinor !== null && (
                      <div>
                        <dt>Unit cost</dt>
                        <dd>
                          {quantities.format(line.unitCostMinor)}{" "}
                          {order.currency} minor units
                        </dd>
                      </div>
                    )}
                  </dl>
                </li>
              ))}
            </ul>
          </section>
          {canWrite && canReceive && !confirming && (
            <ReceiveOrder
              order={order}
              onReceived={() => complete("Receipt recorded.")}
            />
          )}
          <ReceiptHistory order={order} />
        </>
      )}
    </>
  );
}
