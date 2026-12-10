"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Pagination } from "../../../pagination";
import { useWorkspace } from "../../../portal-session";
import { displayDate } from "../../../purchase-orders/order-data";
import { usePortalQuery } from "../../../use-portal-query";
import {
  eventLabels,
  eventTones,
  integrationUrl,
  outboxLabels,
  type IntegrationEventDetail,
  type IntegrationFilters,
  type OutboxEntry,
} from "../../integration-data";
import styles from "../../integration.module.css";
import { RecoveryPanel } from "../../recovery-panel";

const attemptPresentation = {
  STARTED: { label: "Started", tone: "neutral" },
  SUCCEEDED: { label: "Succeeded", tone: "success" },
  RETRY: { label: "Retry scheduled", tone: "warning" },
  FAILED: { label: "Failed", tone: "danger" },
  UNKNOWN: { label: "Unknown", tone: "neutral" },
} as const;

function EventTime({ value }: { value: string }) {
  return <time dateTime={value}>{displayDate(value)}</time>;
}

function taskProgress(
  entry: OutboxEntry | undefined,
  attempts: IntegrationEventDetail["attempts"],
) {
  if (!entry) return { label: "Not queued", tone: "neutral" };
  if (entry.completedAt) {
    return {
      label: entry.kind === "ACK" ? "Acknowledgment confirmed" : "Processed",
      tone: "success",
    };
  }
  if (entry.failedAt) {
    return {
      label: entry.kind === "ACK" ? "Delivery failed" : "Processing failed",
      tone: "danger",
    };
  }
  const latestAttempt = attempts.find(
    ({ outboxEventId, generation }) =>
      outboxEventId === entry.id && generation === entry.generation,
  );
  if (latestAttempt?.status === "RETRY") {
    return { label: "Retry scheduled", tone: "warning" };
  }
  return latestAttempt?.status === "STARTED"
    ? { label: "In progress", tone: "neutral" }
    : { label: "Queued", tone: "neutral" };
}

function EventSummary({ event }: { event: IntegrationEventDetail }) {
  const processingTask = event.outbox.find(({ kind }) => kind === "PROCESS");
  const acknowledgmentTask = event.outbox.find(({ kind }) => kind === "ACK");
  const processing = taskProgress(processingTask, event.attempts);
  const acknowledgment = taskProgress(acknowledgmentTask, event.attempts);
  const outcome = processingTask?.failedAt
    ? processing
    : { label: eventLabels[event.status], tone: eventTones[event.status] };

  return (
    <dl className={styles.summary} aria-label="Event summary">
      <div>
        <dt>Webhook receipt</dt>
        <dd>Accepted</dd>
        <dd className={styles.note}>
          <EventTime value={event.createdAt} />
        </dd>
      </div>
      <div>
        <dt>Order outcome</dt>
        <dd>
          <span className="status-pill" data-tone={outcome.tone}>
            {outcome.label}
          </span>
        </dd>
        {processingTask && !processingTask.failedAt && (
          <dd className={styles.note}>{processing.label}</dd>
        )}
      </div>
      <div>
        <dt>Partner acknowledgment</dt>
        <dd>
          <span className="status-pill" data-tone={acknowledgment.tone}>
            {acknowledgment.label}
          </span>
        </dd>
        {acknowledgmentTask &&
          !acknowledgmentTask.completedAt &&
          !acknowledgmentTask.failedAt && (
            <dd className={styles.note}>
              Available from{" "}
              <EventTime value={acknowledgmentTask.availableAt} />
            </dd>
          )}
        {acknowledgmentTask?.deliveryUncertain && (
          <dd className={styles.note}>Delivery unconfirmed</dd>
        )}
      </div>
      <div>
        <dt>Acknowledgment attempts</dt>
        <dd>{acknowledgmentTask?.attempts ?? 0}</dd>
      </div>
    </dl>
  );
}

function EventTimeline({ event }: { event: IntegrationEventDetail }) {
  const entries = [
    { label: "Webhook receipt accepted", time: event.createdAt },
  ];
  if (event.processedAt) {
    entries.push({
      label: `Order outcome · ${eventLabels[event.status]}`,
      time: event.processedAt,
    });
  }
  for (const task of event.outbox) {
    if (task.kind === "PROCESS" && task.failedAt) {
      entries.push({ label: "Order processing failed", time: task.failedAt });
    }
    if (task.kind === "ACK") {
      if (task.completedAt)
        entries.push({
          label: "Partner confirmed acknowledgment",
          time: task.completedAt,
        });
      if (task.failedAt)
        entries.push({
          label: "Acknowledgment delivery stopped",
          time: task.failedAt,
        });
    }
  }
  entries.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  return (
    <section
      className={`workspace-panel ${styles.panel}`}
      aria-labelledby="integration-timeline"
    >
      <h2 id="integration-timeline">Event timeline</h2>
      <ol className={styles.timeline} role="list">
        {entries.map(({ label, time }) => (
          <li key={label}>
            <strong>{label}</strong>
            <span className={styles.note}>
              <EventTime value={time} />
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function EventDetail({
  id,
  returnFilters,
  attemptPage,
}: {
  id: string;
  returnFilters: IntegrationFilters;
  attemptPage: number;
}) {
  const router = useRouter();
  const { expire } = useWorkspace();
  const refreshButton = useRef<HTMLButtonElement>(null);
  const [recoveryNotice, setRecoveryNotice] = useState(false);
  const {
    data: event,
    error,
    loading,
    reload,
  } = usePortalQuery<IntegrationEventDetail>(
    `/integrations/events/${encodeURIComponent(id)}`,
    expire,
  );
  const order = event?.externalOrderReference?.salesOrder;
  const outboxById = new Map(event?.outbox.map(({ id, kind }) => [id, kind]));
  const limit = 5;
  const total = event?.attempts.length ?? 0;
  const page = Math.min(attemptPage, Math.max(1, Math.ceil(total / limit)));

  return (
    <div className={styles.screen}>
      <Link
        className={styles.crumb}
        href={integrationUrl("events", returnFilters)}
      >
        Back to inbound events
      </Link>
      <header className="workspace-heading">
        <div>
          <h1>Inbound event</h1>
          {event && (
            <p className={styles.description}>{event.connector.name}</p>
          )}
        </div>
        <button
          ref={refreshButton}
          type="button"
          aria-disabled={loading}
          onClick={() => {
            if (!loading) reload();
          }}
        >
          {error ? "Try again" : "Refresh event"}
        </button>
      </header>
      {recoveryNotice && (
        <p role="status">
          Recovery scheduled. Refresh the event to follow the outcome.
        </p>
      )}
      {loading && <p role="status">Loading event…</p>}
      {error && (
        <div className={`workspace-panel ${styles.panel}`}>
          <p role="alert">{error}</p>
        </div>
      )}
      {event && (
        <>
          <EventSummary event={event} />
          <RecoveryPanel
            tasks={event.outbox}
            onRecovery={() => {
              setRecoveryNotice(true);
              refreshButton.current?.focus();
              reload();
            }}
          />
          <div className={styles.split}>
            <section
              className={`workspace-panel ${styles.panel}`}
              aria-labelledby="integration-attempts"
            >
              <h2 id="integration-attempts">Attempt history</h2>
              {event.attempts.length === 0 ? (
                <p className={styles.note}>No attempts recorded.</p>
              ) : (
                <>
                  <p
                    className={styles.scrollHint}
                    id="integration-attempts-scroll"
                  >
                    Scroll the table to see all columns.
                  </p>
                  <div
                    className="table-scroll"
                    tabIndex={0}
                    role="region"
                    aria-labelledby="integration-attempts"
                    aria-describedby="integration-attempts-scroll"
                  >
                    <table
                      className={`workspace-table ${styles.table} ${styles.attemptTable}`}
                      aria-labelledby="integration-attempts"
                    >
                      <thead>
                        <tr>
                          <th scope="col">Task</th>
                          <th scope="col" data-numeric="">
                            Attempt
                          </th>
                          <th scope="col">Cycle</th>
                          <th scope="col">Result</th>
                          <th scope="col">Result code</th>
                          <th scope="col">Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {event.attempts
                          .slice((page - 1) * limit, page * limit)
                          .map((attempt) => {
                            const kind = outboxById.get(attempt.outboxEventId);
                            const result = Object.hasOwn(
                              attemptPresentation,
                              attempt.status,
                            )
                              ? attemptPresentation[
                                  attempt.status as keyof typeof attemptPresentation
                                ]
                              : attemptPresentation.UNKNOWN;
                            return (
                              <tr key={attempt.id}>
                                <th scope="row">
                                  {kind ? outboxLabels[kind] : "Delivery task"}
                                </th>
                                <td data-numeric="">{attempt.number}</td>
                                <td>
                                  {attempt.generation > 0
                                    ? "Recovery"
                                    : "Initial"}
                                </td>
                                <td className={styles.attemptResult}>
                                  <span
                                    className="status-pill"
                                    data-tone={result.tone}
                                  >
                                    {result.label}
                                  </span>
                                </td>
                                <td className={styles.identifier}>
                                  {attempt.code ?? "—"}
                                  {attempt.deliveryUncertain && (
                                    <div className={styles.note}>
                                      Unconfirmed delivery
                                    </div>
                                  )}
                                </td>
                                <td>
                                  <EventTime value={attempt.createdAt} />
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {event.attemptHistoryTruncated && (
                <p className={styles.note}>
                  Showing the 20 most recent attempts.
                </p>
              )}
              {total > limit && (
                <Pagination
                  data={{ page, limit, total }}
                  label="Attempt history pages"
                  onPage={(nextPage) =>
                    router.push(
                      integrationUrl("events", returnFilters, id, nextPage),
                      { scroll: false },
                    )
                  }
                />
              )}
            </section>

            <section
              className={`workspace-panel ${styles.panel}`}
              aria-labelledby="integration-records"
            >
              <h2 id="integration-records">Linked records</h2>
              <dl className={styles.facts}>
                <div>
                  <dt>Connector</dt>
                  <dd className={styles.identifier}>{event.connector.name}</dd>
                </div>
                <div>
                  <dt>External event ID</dt>
                  <dd className={styles.identifier}>{event.externalEventId}</dd>
                </div>
                <div>
                  <dt>External order ID</dt>
                  <dd className={styles.identifier}>{event.externalOrderId}</dd>
                </div>
                <div>
                  <dt>Sales order</dt>
                  <dd className={styles.identifier}>
                    {order ? (
                      <Link
                        href={`/app/sales-orders/${encodeURIComponent(order.id)}`}
                      >
                        {order.number}
                      </Link>
                    ) : (
                      "No linked sales order"
                    )}
                  </dd>
                </div>
                {event.outcomeCode && (
                  <div>
                    <dt>Outcome code</dt>
                    <dd className={styles.identifier}>{event.outcomeCode}</dd>
                  </div>
                )}
              </dl>
              {event.outcomeCode === "EXTERNAL_ORDER_CONFLICT" && (
                <p className={styles.note}>
                  This external order ID was already associated with another
                  event.
                </p>
              )}
            </section>
          </div>
          <EventTimeline event={event} />
        </>
      )}
    </div>
  );
}
