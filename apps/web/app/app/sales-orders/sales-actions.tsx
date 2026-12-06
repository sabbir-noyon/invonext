import { useState } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
import { OrderConfirmation } from "../purchase-orders/order-workspace";
import styles from "../purchase-orders/order-workspace.module.css";
import {
  confirmSalesAction,
  startSalesAction,
  type SalesAction,
} from "./action-attempt";
import type { SalesEvent } from "./sales-history";
import type { SalesOrder } from "./sales-detail-data";

const notices: Record<SalesAction, string> = {
  reserve: "Sales order reserved.",
  fulfill: "Sales order fulfilled.",
  cancel: "Sales order cancelled.",
};

export function SalesActions({
  order,
  onChanged,
  onRefresh,
}: {
  order: SalesOrder;
  onChanged: (notice: string) => void;
  onRefresh: () => void;
}) {
  const { session, expire } = useWorkspace();
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState<"fulfill" | "cancel">();
  const [problem, setProblem] = useState<string>();

  async function transition(action: SalesAction) {
    if (pending) return;
    setPending(true);
    setProblem(undefined);
    try {
      const scope = `${session.user.id}:${session.organization.id}:${order.id}`;
      const attempt = startSalesAction(scope, action);
      await requestJson<SalesEvent>(
        `/sales-orders/${encodeURIComponent(order.id)}/${action}`,
        {
          signal: AbortSignal.timeout(30_000),
          mutation: {
            method: "POST",
            body: {},
            organizationId: session.organization.id,
            idempotencyKey: attempt.key,
          },
        },
      );
      confirmSalesAction(attempt.slot);
      setConfirming(undefined);
      onChanged(notices[action]);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else if (
        error instanceof ApiError &&
        error.status < 500 &&
        error.status !== 408
      )
        setProblem(messageFor(error));
      else
        setProblem(
          "The action could not be confirmed. Retry the same action or refresh the order to check its status.",
        );
    } finally {
      setPending(false);
    }
  }

  if (order.status !== "DRAFT" && order.status !== "RESERVED") return null;

  return (
    <div className={styles.actionsArea}>
      <div className="portal-actions">
        {order.status === "DRAFT" ? (
          <button
            type="button"
            disabled={pending}
            className="primary-action"
            onClick={() => void transition("reserve")}
          >
            Reserve order
          </button>
        ) : (
          <button
            type="button"
            disabled={pending}
            className="primary-action"
            onClick={() => setConfirming("fulfill")}
          >
            Fulfill order
          </button>
        )}
        <button
          type="button"
          disabled={pending}
          onClick={() => setConfirming("cancel")}
        >
          Cancel order
        </button>
      </div>
      <OrderConfirmation
        open={Boolean(confirming)}
        title={
          confirming === "fulfill"
            ? "Fulfill sales order"
            : "Cancel sales order"
        }
        confirmLabel={
          confirming === "fulfill"
            ? "Confirm fulfillment"
            : "Confirm cancellation"
        }
        dismissLabel="Back to order actions"
        busy={pending}
        problem={problem}
        onConfirm={() => {
          if (confirming) void transition(confirming);
        }}
        onDismiss={() => setConfirming(undefined)}
      >
        {confirming === "fulfill"
          ? "Fulfill every line and deduct its reserved stock?"
          : order.status === "RESERVED"
            ? "Cancel this order and release its reserved stock?"
            : "Cancel this draft order?"}
      </OrderConfirmation>
      {pending && !confirming && <p role="status">Updating order…</p>}
      {!confirming && <div role="alert">{problem}</div>}
      {problem && !confirming && (
        <button type="button" disabled={pending} onClick={onRefresh}>
          Refresh order status
        </button>
      )}
    </div>
  );
}
