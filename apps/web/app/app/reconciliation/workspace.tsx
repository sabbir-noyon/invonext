"use client";

import Link from "next/link";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import { usePortalQuery } from "../use-portal-query";
import styles from "../integrations/integration.module.css";

type Scope = "inventory" | "integration";
type Finding = {
  category: string;
  severity: "info" | "warning" | "critical";
  state: "mismatched" | "pending";
  detectedAt: string;
  recordIds: Record<string, string>;
  evidence: Record<string, string | number | boolean | null>;
  explanation: string;
  action: string;
};

type Reconciliation = {
  checkedAt: string;
  graceSeconds: number;
  checked: number;
  matched: number;
  mismatched: number;
  pending: number;
  nextCursor: string | null;
  items: Finding[];
};

const recordLabels: Record<string, string> = {
  warehouseId: "Warehouse ID",
  skuId: "SKU ID",
  movementId: "Movement ID",
  receiptLineId: "Receipt line ID",
  reservationId: "Reservation ID",
  adjustmentId: "Adjustment ID",
  eventId: "Inbound event ID",
  connectorId: "Connector ID",
  mappedEventId: "Mapped event ID",
  salesOrderId: "Sales order ID",
  outboxId: "Outbox operation ID",
  attemptId: "Attempt ID",
};

const recordRoutes: Record<string, string> = {
  eventId: "/app/integrations/events",
  mappedEventId: "/app/integrations/events",
  salesOrderId: "/app/sales-orders",
};

const evidenceLabels: Record<string, string> = {
  onHand: "On hand",
  reserved: "Reserved",
  available: "Available",
  ledger: "Physical ledger total",
  allocated: "Outstanding allocations",
  receiptStatus: "Receipt status",
  mappedReceiptStatus: "Mapped receipt status",
  generation: "Recovery generation",
  attemptCount: "Total attempts",
  lastAttemptStatus: "Latest attempt status",
  availableAt: "Available from",
  leaseUntil: "Lease expiry",
  completedAt: "Completed",
  failedAt: "Failed",
  deliveryUncertain: "Delivery unconfirmed",
};

const severityTones = {
  info: "neutral",
  warning: "warning",
  critical: "danger",
} as const;

function workspacePath(scope: Scope, cursor?: string) {
  const query = new URLSearchParams({ scope });
  if (cursor) query.set("cursor", cursor);
  return `/app/reconciliation?${query}`;
}

function evidenceValue(value: Finding["evidence"][string]) {
  if (value === null) return "Unavailable";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return value.toLocaleString();
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    return <time dateTime={value}>{displayDate(value)}</time>;
  }
  return value;
}

function FindingCard({ finding }: { finding: Finding }) {
  const {
    category,
    severity,
    state,
    detectedAt,
    recordIds,
    evidence,
    explanation,
    action,
  } = finding;
  return (
    <li className={`workspace-panel ${styles.panel}`}>
      <div className={styles.findingHeading}>
        <h3>{explanation}</h3>
        <span className="status-pill" data-tone={severityTones[severity]}>
          {state === "pending" ? "Pending" : "Mismatch"}
        </span>
      </div>
      <p className={styles.note}>
        <code className={styles.identifier}>{category}</code> ·{" "}
        {severity[0].toUpperCase() + severity.slice(1)}
      </p>
      <p>{action}</p>
      <details className={styles.findingEvidence}>
        <summary>Evidence and related records</summary>
        <dl className={styles.facts}>
          <div>
            <dt>Detected</dt>
            <dd>{evidenceValue(detectedAt)}</dd>
          </div>
          {Object.entries(recordIds)
            .filter(([key]) => Object.hasOwn(recordLabels, key))
            .map(([key, value]) => (
              <div key={key}>
                <dt>{recordLabels[key]}</dt>
                <dd className={styles.identifier}>
                  {recordRoutes[key] ? (
                    <Link
                      aria-label={`Open ${recordLabels[key]} ${value}`}
                      href={`${recordRoutes[key]}/${encodeURIComponent(value)}`}
                    >
                      {value}
                    </Link>
                  ) : (
                    value
                  )}
                </dd>
              </div>
            ))}
          {Object.entries(evidence)
            .filter(([key]) => Object.hasOwn(evidenceLabels, key))
            .map(([key, value]) => (
              <div key={key}>
                <dt>{evidenceLabels[key]}</dt>
                <dd>{evidenceValue(value)}</dd>
              </div>
            ))}
        </dl>
      </details>
    </li>
  );
}

export function ReconciliationWorkspace({
  scope,
  cursor,
}: {
  scope: Scope;
  cursor?: string;
}) {
  const { session, expire } = useWorkspace();
  const query = new URLSearchParams({ scope, limit: "15" });
  if (cursor) query.set("cursor", cursor);
  const { data, error, loading, reload } = usePortalQuery<Reconciliation>(
    `/operations/reconciliation?${query}`,
    expire,
    session.organization.id,
  );
  return (
    <div className={styles.screen}>
      <Link
        className={styles.crumb}
        href={scope === "inventory" ? "/app/stock" : "/app/integrations"}
      >
        {scope === "inventory" ? "Back to stock" : "Back to integrations"}
      </Link>
      <header className="workspace-heading">
        <div>
          <h1>Reconciliation</h1>
          <p className={styles.description}>
            Compare operational records and review discrepancies.
          </p>
        </div>
        <button type="button" disabled={loading} onClick={reload}>
          Refresh check
        </button>
      </header>
      {["OWNER", "ADMIN"].includes(session.role) && (
        <nav className="portal-actions" aria-label="Reconciliation scopes">
          <Link
            className={scope === "inventory" ? "primary-action" : undefined}
            aria-current={scope === "inventory" ? "page" : undefined}
            href={workspacePath("inventory")}
          >
            Inventory
          </Link>
          <Link
            className={scope === "integration" ? "primary-action" : undefined}
            aria-current={scope === "integration" ? "page" : undefined}
            href={workspacePath("integration")}
          >
            Integrations
          </Link>
        </nav>
      )}
      {loading && <p role="status">Checking records…</p>}
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <dl
            className={styles.summary}
            aria-label="Reconciliation page totals"
          >
            <div>
              <dt>Checked</dt>
              <dd>{data.checked.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Matched</dt>
              <dd>{data.matched.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Mismatched</dt>
              <dd>{data.mismatched.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Pending</dt>
              <dd>{data.pending.toLocaleString()}</dd>
            </div>
          </dl>
          <p className={styles.note}>
            Page checked{" "}
            <time dateTime={data.checkedAt}>{displayDate(data.checkedAt)}</time>
            .
            {scope === "integration" &&
              ` In-flight work has a ${data.graceSeconds}-second grace period.`}
          </p>
          <section
            className={styles.panel}
            aria-labelledby="reconciliation-findings"
          >
            <h2 id="reconciliation-findings">Findings</h2>
            {data.items.length ? (
              <ul className={styles.findingList} role="list">
                {data.items.map((finding) => (
                  <FindingCard
                    key={`${finding.category}:${Object.values(finding.recordIds).join(":")}`}
                    finding={finding}
                  />
                ))}
              </ul>
            ) : (
              <p>No findings for the records checked on this page.</p>
            )}
          </section>
          {(cursor || data.nextCursor) && (
            <nav className="portal-actions" aria-label="Reconciliation pages">
              {cursor && <Link href={workspacePath(scope)}>First page</Link>}
              {data.nextCursor && (
                <Link href={workspacePath(scope, data.nextCursor)}>
                  Next page
                </Link>
              )}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
