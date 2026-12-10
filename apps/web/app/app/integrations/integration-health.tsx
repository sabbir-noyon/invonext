"use client";

import Link from "next/link";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import { usePortalQuery } from "../use-portal-query";
import styles from "./integration.module.css";

const healthLabels = {
  pending: "Pending",
  retryScheduled: "Retries scheduled",
  activeLeases: "Active leases",
  expiredLeases: "Expired leases",
  stranded: "Overdue work",
  unknownDeliveryOutcome: "Unconfirmed delivery",
  terminalFailure: "Terminal failures",
  received: "Received events",
  businessRejected: "Business rejections",
  completed: "Completed tasks",
} as const;

type Health = {
  checkedAt: string;
  windowStart: string;
  oldestEligibleAt: string | null;
  graceSeconds: number;
  counts: Record<keyof typeof healthLabels, number>;
};

export function IntegrationHealth() {
  const { session, expire } = useWorkspace();
  const { data, error, loading, reload } = usePortalQuery<Health>(
    "/operations/integration-health",
    expire,
    session.organization.id,
  );
  return (
    <section
      className={`workspace-panel ${styles.panel}`}
      aria-labelledby="integration-health"
    >
      <header className="workspace-heading">
        <div>
          <h2 id="integration-health">Integration health</h2>
          {data && (
            <p className={styles.note}>
              Current work as of{" "}
              <time dateTime={data.checkedAt}>
                {displayDate(data.checkedAt)}
              </time>
              . Historical totals since{" "}
              <time dateTime={data.windowStart}>
                {displayDate(data.windowStart)}
              </time>
              .
            </p>
          )}
        </div>
        <button type="button" disabled={loading} onClick={reload}>
          Refresh health
        </button>
      </header>
      {loading && <p role="status">Loading integration health…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <dl className={styles.healthGrid}>
            {(Object.keys(healthLabels) as (keyof typeof healthLabels)[]).map(
              (key) => (
                <div key={key}>
                  <dt>{healthLabels[key]}</dt>
                  <dd>{data.counts[key]?.toLocaleString()}</dd>
                </div>
              ),
            )}
          </dl>
          <p className={styles.note}>
            {data.oldestEligibleAt ? (
              <>
                Oldest eligible work since{" "}
                <time dateTime={data.oldestEligibleAt}>
                  {displayDate(data.oldestEligibleAt)}
                </time>
                .
              </>
            ) : (
              "No work currently eligible."
            )}
          </p>
          <div className="portal-actions">
            <Link href="/app/integrations/events?operation=failed">
              Investigate terminal failures
            </Link>
            <Link href="/app/integrations/events?operation=uncertain">
              Investigate unconfirmed delivery
            </Link>
          </div>
        </>
      )}
    </section>
  );
}
