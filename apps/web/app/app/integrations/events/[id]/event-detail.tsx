"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Pagination } from "../../../pagination";
import { useWorkspace } from "../../../portal-session";
import { displayDate } from "../../../purchase-orders/order-data";
import { usePortalQuery } from "../../../use-portal-query";
import {
  eventLabels,
  integrationUrl,
  outboxLabels,
  type IntegrationEventDetail,
  type IntegrationFilters,
} from "../../integration-data";

const attemptLabels: Record<string, string> = {
  STARTED: "Started",
  SUCCEEDED: "Succeeded",
  RETRY: "Retry scheduled",
  FAILED: "Failed",
  UNKNOWN: "Unknown",
};

function EventTime({ value }: { value: string }) {
  return <time dateTime={value}>{displayDate(value)}</time>;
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
    <>
      <p>
        <Link href={integrationUrl("events", returnFilters)}>
          Back to inbound events
        </Link>
      </p>
      <h1>{event ? `Event ${event.externalEventId}` : "Integration event"}</h1>
      {loading && <p role="status">Loading event…</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={reload}>
            Try again
          </button>
        </>
      )}
      {event && (
        <>
          <button type="button" onClick={reload}>
            Refresh event
          </button>
          <dl className="detail-facts">
            <div>
              <dt>Status</dt>
              <dd>{eventLabels[event.status]}</dd>
            </div>
            <div>
              <dt>Connector</dt>
              <dd>{event.connector.name}</dd>
            </div>
            <div>
              <dt>External order ID</dt>
              <dd>{event.externalOrderId}</dd>
            </div>
            <div>
              <dt>Received at</dt>
              <dd>
                <EventTime value={event.createdAt} />
              </dd>
            </div>
            {event.processedAt && (
              <div>
                <dt>Processed at</dt>
                <dd>
                  <EventTime value={event.processedAt} />
                </dd>
              </div>
            )}
            {event.outcomeCode && (
              <div>
                <dt>Outcome code</dt>
                <dd>{event.outcomeCode}</dd>
              </div>
            )}
            {order && (
              <div>
                <dt>Sales order</dt>
                <dd>
                  <Link
                    href={`/app/sales-orders/${encodeURIComponent(order.id)}`}
                  >
                    {order.number}
                  </Link>
                </dd>
              </div>
            )}
          </dl>
          {event.outcomeCode === "EXTERNAL_ORDER_CONFLICT" && (
            <p>
              This external order ID was already associated with another event.
            </p>
          )}
          <section aria-labelledby="integration-delivery">
            <h2 id="integration-delivery">Delivery tasks</h2>
            {event.outbox.length === 0 ? (
              <p>No delivery tasks recorded.</p>
            ) : (
              <ul className="record-list">
                {event.outbox.map((entry) => {
                  const latestAttempt = event.attempts.find(
                    (attempt) => attempt.outboxEventId === entry.id,
                  );
                  return (
                    <li key={entry.id}>
                      <strong>{outboxLabels[entry.kind]}</strong>
                      <p>
                        {entry.completedAt
                          ? entry.kind === "ACK"
                            ? "Acknowledgment confirmed"
                            : "Processed"
                          : entry.failedAt
                            ? entry.kind === "ACK"
                              ? "Delivery failed"
                              : "Processing failed"
                            : latestAttempt?.status === "STARTED"
                              ? "In progress"
                              : latestAttempt?.status === "RETRY"
                                ? "Retry scheduled"
                                : "Queued"}
                      </p>
                      <p>
                        {entry.attempts}{" "}
                        {entry.attempts === 1 ? "attempt" : "attempts"}
                      </p>
                      {entry.completedAt ? (
                        <p>
                          Completed at <EventTime value={entry.completedAt} />
                        </p>
                      ) : entry.failedAt ? (
                        <p>
                          Failed at <EventTime value={entry.failedAt} />
                        </p>
                      ) : (
                        <p>
                          Available from <EventTime value={entry.availableAt} />
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section aria-labelledby="integration-attempts">
            <h2 id="integration-attempts">Attempt history</h2>
            {event.attempts.length === 0 ? (
              <p>No attempts recorded.</p>
            ) : (
              <ul className="record-list">
                {event.attempts
                  .slice((page - 1) * limit, page * limit)
                  .map((attempt) => {
                    const kind = outboxById.get(attempt.outboxEventId);
                    return (
                      <li key={attempt.id}>
                        <strong>
                          {kind ? outboxLabels[kind] : "Delivery task"} ·
                          Attempt {attempt.number}
                        </strong>
                        <p>{attemptLabels[attempt.status] ?? "Unknown"}</p>
                        {attempt.code && <p>Result code {attempt.code}</p>}
                        <p>
                          <EventTime value={attempt.createdAt} />
                        </p>
                      </li>
                    );
                  })}
              </ul>
            )}
            {event.attemptHistoryTruncated && (
              <p>Showing the 20 most recent attempts.</p>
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
        </>
      )}
    </>
  );
}
