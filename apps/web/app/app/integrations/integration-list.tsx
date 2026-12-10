"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import {
  connectorLabels,
  eventLabels,
  eventTones,
  integrationUrl,
  readIntegrationFilters,
  type Connector,
  type IntegrationEvent,
  type IntegrationFilters,
  type IntegrationView,
} from "./integration-data";
import styles from "./integration.module.css";
import { IntegrationHealth } from "./integration-health";

export function IntegrationList({
  view,
  filters,
}: {
  view: IntegrationView;
  filters: IntegrationFilters;
}) {
  const { expire, session } = useWorkspace();
  const router = useRouter();
  const { connectorId } = filters;
  const isConnectors = view === "connectors";
  const params = new URLSearchParams({
    q: filters.q,
    status: filters.status,
    page: String(filters.page),
    limit: "10",
  });
  if (connectorId) params.set("connectorId", connectorId);
  if (filters.operation) params.set("operation", filters.operation);
  const { data, error, loading, reload } = usePortalQuery<
    Paginated<Connector | IntegrationEvent>
  >(`/integrations/${view}?${params}`, expire);

  function navigate(next: IntegrationFilters) {
    const path = integrationUrl(view, next);
    if (path === integrationUrl(view, filters)) reload();
    else router.push(path, { scroll: false });
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    navigate(
      readIntegrationFilters(view, {
        connectorId,
        q: String(values.get("q") ?? ""),
        status: String(values.get("status") ?? ""),
        operation: String(values.get("operation") ?? ""),
      }),
    );
  }

  return (
    <div className={styles.screen}>
      {!isConnectors && (
        <Link className={styles.crumb} href="/app/integrations">
          Back to integrations
        </Link>
      )}
      <header className="workspace-heading">
        <div>
          <h1>{isConnectors ? "Integrations" : "Inbound events"}</h1>
          <p className={styles.description}>
            {isConnectors
              ? "Find partner connectors and open their event history."
              : "Review received events and their order processing outcomes."}
          </p>
        </div>
        <div className="portal-actions">
          {["OWNER", "ADMIN"].includes(session.role) && (
            <Link href="/app/reconciliation?scope=integration">
              Reconcile integrations
            </Link>
          )}
          {isConnectors && (
            <Link className="primary-action" href="/app/integrations/events">
              View inbound events
            </Link>
          )}
        </div>
      </header>
      {isConnectors && ["OWNER", "ADMIN"].includes(session.role) && (
        <IntegrationHealth />
      )}
      <section
        className={`workspace-panel ${styles.panel}`}
        aria-labelledby="integration-results"
      >
        <h2 id="integration-results">
          {isConnectors ? "Connectors" : "Events"}
        </h2>
        <form
          key={JSON.stringify([
            connectorId,
            filters.q,
            filters.status,
            filters.operation,
          ])}
          className={`portal-actions workspace-toolbar ${styles.filters}`}
          aria-label={isConnectors ? "Connector filters" : "Event filters"}
          onSubmit={applyFilters}
        >
          <label>
            {isConnectors ? "Connector name" : "External event or order ID"}
            <input
              type="search"
              name="q"
              maxLength={100}
              defaultValue={filters.q}
            />
          </label>
          <label>
            Status
            <select name="status" defaultValue={filters.status}>
              <option value="all">All</option>
              {Object.entries(isConnectors ? connectorLabels : eventLabels).map(
                ([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ),
              )}
            </select>
          </label>
          {!isConnectors && (
            <label>
              Operation status
              <select name="operation" defaultValue={filters.operation ?? ""}>
                <option value="">All operations</option>
                <option value="failed">Terminal failure</option>
                <option value="uncertain">Unconfirmed delivery</option>
              </select>
            </label>
          )}
          <button type="submit">Apply filters</button>
          {connectorId && (
            <Link
              href={integrationUrl(view, {
                ...filters,
                page: 1,
                connectorId: undefined,
              })}
            >
              Clear connector filter
            </Link>
          )}
          {(filters.q || filters.status !== "all" || filters.operation) && (
            <Link
              href={integrationUrl(view, {
                q: "",
                status: "all",
                page: 1,
                connectorId,
              })}
            >
              Reset filters
            </Link>
          )}
        </form>
        {loading && (
          <p role="status">
            {isConnectors ? "Loading connectors…" : "Loading events…"}
          </p>
        )}
        {error && (
          <>
            <p role="alert">{error}</p>
            <button type="button" onClick={reload}>
              Try again
            </button>
          </>
        )}
        {data && (
          <>
            {data.items.length === 0 ? (
              <p>
                {isConnectors
                  ? "No matching connectors."
                  : "No matching events."}
              </p>
            ) : (
              <>
                <p className={styles.scrollHint} id="integration-list-scroll">
                  Scroll the table to see all columns.
                </p>
                <div
                  className="table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-labelledby="integration-results"
                  aria-describedby="integration-list-scroll"
                >
                  <table
                    className={`workspace-table ${styles.table}`}
                    aria-labelledby="integration-results"
                  >
                    <thead>
                      <tr>
                        <th scope="col">
                          {isConnectors ? "Connector" : "Event ID"}
                        </th>
                        <th scope="col" className={styles.statusColumn}>
                          Status
                        </th>
                        <th scope="col">
                          {isConnectors ? "Warehouse" : "Connector"}
                        </th>
                        <th scope="col">
                          {isConnectors ? "Event history" : "External order ID"}
                        </th>
                        <th scope="col">
                          {isConnectors ? "Created" : "Received"}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((item) =>
                        "active" in item ? (
                          <tr key={item.id}>
                            <th scope="row">{item.name}</th>
                            <td className={styles.statusColumn}>
                              <span
                                className="status-pill"
                                data-tone={item.active ? "success" : "neutral"}
                              >
                                {item.active ? "Active" : "Inactive"}
                              </span>
                            </td>
                            <td>{item.warehouse.name}</td>
                            <td>
                              <Link
                                href={`/app/integrations/events?connectorId=${encodeURIComponent(item.id)}`}
                              >
                                View events for {item.name}
                              </Link>
                            </td>
                            <td>
                              <time dateTime={item.createdAt}>
                                {displayDate(item.createdAt)}
                              </time>
                            </td>
                          </tr>
                        ) : (
                          <tr key={item.id}>
                            <th className={styles.listId} scope="row">
                              <Link
                                href={integrationUrl(
                                  "events",
                                  filters,
                                  item.id,
                                )}
                              >
                                {item.externalEventId}
                              </Link>
                            </th>
                            <td className={styles.statusColumn}>
                              <span
                                className="status-pill"
                                data-tone={eventTones[item.status]}
                              >
                                {eventLabels[item.status]}
                              </span>
                            </td>
                            <td>{item.connector.name}</td>
                            <td className={styles.listId}>
                              {item.externalOrderId}
                            </td>
                            <td>
                              <time dateTime={item.createdAt}>
                                {displayDate(item.createdAt)}
                              </time>
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <Pagination
              data={data}
              label={isConnectors ? "Connector pages" : "Event pages"}
              onPage={(page) => navigate({ ...filters, page })}
            />
          </>
        )}
      </section>
    </div>
  );
}
