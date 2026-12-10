"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import { outboxLabels, type OutboxEntry } from "./integration-data";
import styles from "./integration.module.css";

const recoveryGuidance: Record<string, string> = {
  ELIGIBLE: "An Owner or Admin can schedule one additional recovery cycle.",
  DELIVERY_UNCERTAIN:
    "Confirm the outcome with the partner using the acknowledgement ID before intervening.",
  MANUAL_LIMIT: "The additional recovery cycle has already been used.",
  CONNECTOR_INACTIVE:
    "The connector must be active before recovery can proceed.",
  BUSINESS_OUTCOME: "Investigate the underlying outcome before intervening.",
  NOT_TERMINAL_FAILURE: "No additional recovery cycle is currently available.",
};

const fallbackKeys = new Map<string, string>();

async function recoveryIdentity(scope: string, reason: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(reason),
  );
  const hash = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  const slot = `invonext:recovery:${scope}:${hash}`;
  let key = fallbackKeys.get(slot);
  try {
    key ??= sessionStorage.getItem(slot) ?? undefined;
  } catch {
    // Keep the retry identity in memory when browser storage is unavailable.
  }
  key ??= crypto.randomUUID();
  fallbackKeys.set(slot, key);
  try {
    sessionStorage.setItem(slot, key);
  } catch {
    // The retry identity remains in memory.
  }
  return { slot, key };
}

export function RecoveryPanel({
  tasks,
  onRecovery,
}: {
  tasks: OutboxEntry[];
  onRecovery: () => void;
}) {
  const heading = useId();
  if (!tasks.length) return null;
  return (
    <section
      className={`workspace-panel ${styles.panel}`}
      aria-labelledby={heading}
    >
      <h2 id={heading}>Recovery and delivery</h2>
      <ul className={styles.taskList} role="list">
        {tasks.map((task) => (
          <li key={task.id}>
            <h3>{outboxLabels[task.kind]}</h3>
            <dl className={styles.facts}>
              {task.kind === "ACK" && (
                <div>
                  <dt>Acknowledgement ID</dt>
                  <dd className={styles.identifier}>{task.id}</dd>
                </div>
              )}
              <div>
                <dt>Cycle</dt>
                <dd>
                  {task.generation === 0 ? "Initial" : "Operator recovery"}
                </dd>
              </div>
              <div>
                <dt>Total attempts</dt>
                <dd>{task.attempts}</dd>
              </div>
              {task.lastError && (
                <div>
                  <dt>Latest result code</dt>
                  <dd className={styles.identifier}>{task.lastError}</dd>
                </div>
              )}
              {task.recoveryHistory?.map((entry) => (
                <div key={entry.id}>
                  <dt>Recovery scheduled</dt>
                  <dd>
                    <time dateTime={entry.createdAt}>
                      {displayDate(entry.createdAt)}
                    </time>
                  </dd>
                </div>
              ))}
            </dl>
            {task.deliveryUncertain && (
              <p>
                <span className="status-pill" data-tone="warning">
                  Delivery unconfirmed
                </span>
              </p>
            )}
            {task.failedAt && (
              <p className={styles.note}>
                {recoveryGuidance[task.recoveryEligibility]}
              </p>
            )}
            {task.canRecover && (
              <RecoveryAction task={task} onRecovery={onRecovery} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecoveryAction({
  task,
  onRecovery,
}: {
  task: OutboxEntry;
  onRecovery: () => void;
}) {
  const { session, expire } = useWorkspace();
  const heading = useId();
  const description = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");

  async function requestRecovery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const reason = String(
      new FormData(event.currentTarget).get("reason") ?? "",
    ).trim();
    if (!reason || /\p{Cc}/u.test(reason)) {
      setProblem("Enter a single-line recovery reason.");
      return;
    }

    setProblem("");
    inFlight.current = true;
    setPending(true);
    try {
      const { slot, key } = await recoveryIdentity(
        `${session.organization.id}:${session.user.id}:${task.id}`,
        reason,
      );
      await requestJson(
        `/integrations/outbox/${encodeURIComponent(task.id)}/recovery`,
        {
          signal: AbortSignal.timeout(15000),
          mutation: {
            method: "POST",
            body: { reason },
            organizationId: session.organization.id,
            idempotencyKey: key,
          },
        },
      );
      fallbackKeys.delete(slot);
      try {
        sessionStorage.removeItem(slot);
      } catch {
        // The in-memory retry identity is already cleared.
      }
      dialog.current?.close();
      onRecovery();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        dialog.current?.close();
        expire();
      } else {
        setProblem(
          error instanceof ApiError
            ? messageFor(error)
            : "The result could not be confirmed. Submit the same reason to check this request.",
        );
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => {
          setProblem("");
          dialog.current?.showModal();
          cancel.current?.focus();
        }}
      >
        Review recovery
      </button>
      <dialog
        ref={dialog}
        className={styles.recoveryDialog}
        aria-labelledby={heading}
        aria-describedby={description}
        onCancel={(event) => {
          if (inFlight.current) event.preventDefault();
        }}
        onClose={() => trigger.current?.focus()}
      >
        <h2 id={heading}>Schedule recovery</h2>
        <p id={description}>
          Schedule one additional cycle for this task. Its identity and earlier
          attempts are retained.
        </p>
        <form
          className="portal-form"
          onSubmit={(event) => void requestRecovery(event)}
        >
          <label>
            Recovery reason
            <input name="reason" required maxLength={500} readOnly={pending} />
          </label>
          {problem && <p role="alert">{problem}</p>}
          <div className="portal-actions">
            <button
              ref={cancel}
              type="button"
              disabled={pending}
              onClick={() => dialog.current?.close()}
            >
              Cancel
            </button>
            <button className="primary-action" type="submit" disabled={pending}>
              {pending ? "Scheduling…" : "Schedule recovery"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
