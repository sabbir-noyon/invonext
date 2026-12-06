"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
import { referenceName } from "../reference-picker";
import { usePortalQuery } from "../use-portal-query";
import { displayDate, orderStatuses, type PurchaseOrder } from "./order-data";
import { OrderForm } from "./order-form";
import {
  OrderConfirmation,
  OrderRecords,
  OrderStatus,
} from "./order-workspace";
import styles from "./order-workspace.module.css";
import { ReceiptHistory, ReceiveOrder } from "./receiving";

export function OrderDetail({ id }: { id: string }) {
  const { expire, session } = useWorkspace();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (notice) heading.current?.focus();
  }, [notice]);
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
  const hasCosts = order?.lines.some((line) => line.unitCostMinor !== null);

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
      <header className="workspace-heading">
        <div>
          <Link href="/app/purchase-orders">Back to purchase orders</Link>
          <h1 ref={heading} tabIndex={-1}>
            {order?.number ?? "Purchase order"}
          </h1>
        </div>
        {order && (
          <OrderStatus
            status={order.status}
            label={orderStatuses[order.status]}
          />
        )}
      </header>
      <div role="status">{notice}</div>
      {!confirming && <div role="alert">{problem}</div>}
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
          <div className={styles.detailGrid}>
            <section
              className={`workspace-panel ${styles.recordPanel}`}
              aria-labelledby="order-lines"
            >
              <h2 id="order-lines">Order lines</h2>
              <OrderRecords
                label="Purchase order lines"
                rowLabel="SKU"
                columns={[
                  { label: "Ordered", numeric: true },
                  { label: "Received", numeric: true },
                  { label: "Remaining", numeric: true },
                  ...(hasCosts ? [{ label: "Unit cost", numeric: true }] : []),
                ]}
                rows={order.lines.map((line) => ({
                  id: line.id,
                  title: referenceName(line.sku),
                  cells: [
                    quantities.format(line.orderedQuantity),
                    quantities.format(line.receivedQuantity),
                    quantities.format(
                      line.orderedQuantity - line.receivedQuantity,
                    ),
                    line.unitCostMinor === null
                      ? "—"
                      : `${quantities.format(line.unitCostMinor)} ${order.currency} minor units`,
                  ],
                }))}
              />
            </section>
            <section
              className={`workspace-panel ${styles.recordPanel}`}
              aria-labelledby="purchase-summary"
            >
              <h2 id="purchase-summary">Order summary</h2>
              <dl className={styles.facts}>
                <div>
                  <dt>Supplier</dt>
                  <dd>{order.supplier.name}</dd>
                </div>
                <div>
                  <dt>Warehouse</dt>
                  <dd>{order.warehouse.name}</dd>
                </div>
                <div>
                  <dt>Lines</dt>
                  <dd>{quantities.format(order.lines.length)}</dd>
                </div>
                <div>
                  <dt>Units received</dt>
                  <dd>
                    {quantities.format(
                      order.lines.reduce(
                        (total, line) => total + line.receivedQuantity,
                        0,
                      ),
                    )}
                  </dd>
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
              {canWrite && !editing && (draft || canCancel) && (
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
              <OrderConfirmation
                open={confirming}
                title="Cancel purchase order"
                confirmLabel="Confirm cancellation"
                dismissLabel="Keep order"
                busy={pending}
                problem={problem}
                onConfirm={() => void transition("cancel")}
                onDismiss={() => setConfirming(false)}
              >
                Cancel this purchase order?
              </OrderConfirmation>
            </section>
          </div>
          {editing && (
            <section className="workspace-panel" aria-labelledby="edit-order">
              <h2 id="edit-order">Edit draft</h2>
              <OrderForm
                order={order}
                onSaved={() => complete("Draft saved.")}
                onClose={() => setEditing(false)}
              />
            </section>
          )}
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
