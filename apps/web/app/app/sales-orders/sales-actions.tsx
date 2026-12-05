import { useState } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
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
    <section aria-labelledby="sales-actions">
      <h2 id="sales-actions">Order actions</h2>
      {confirming ? (
        <>
          <p>
            {confirming === "fulfill"
              ? "Fulfill every line and deduct its reserved stock?"
              : order.status === "RESERVED"
                ? "Cancel this order and release its reserved stock?"
                : "Cancel this draft order?"}
          </p>
          <div className="portal-actions">
            <button
              type="button"
              disabled={pending}
              className="primary-action"
              onClick={() => void transition(confirming)}
            >
              {confirming === "fulfill"
                ? "Confirm fulfillment"
                : "Confirm cancellation"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setConfirming(undefined)}
            >
              Back to order actions
            </button>
          </div>
        </>
      ) : (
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
      )}
      {pending && <p role="status">Updating order…</p>}
      <div role="alert">{problem}</div>
      {problem && (
        <button type="button" disabled={pending} onClick={onRefresh}>
          Refresh order status
        </button>
      )}
    </section>
  );
}
