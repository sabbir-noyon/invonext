"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import {
  eventLabels,
  type Connector,
  type IntegrationEvent,
} from "./integration-data";

const connectorLabels = { active: "Active", inactive: "Inactive" };

export function IntegrationList({
  view,
  connectorId,
}: {
  view: "connectors" | "events";
  connectorId?: string;
}) {
  const { expire } = useWorkspace();
  const [filters, setFilters] = useState({ q: "", status: "all", page: 1 });
  const isConnectors = view === "connectors";
  const params = new URLSearchParams({
    q: filters.q,
    status: filters.status,
    page: String(filters.page),
    limit: "10",
  });
  if (connectorId) params.set("connectorId", connectorId);
  const { data, error, loading, reload } = usePortalQuery<
    Paginated<Connector | IntegrationEvent>
  >(`/integrations/${view}?${params}`, expire);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setFilters({
      q: String(values.get("q") ?? "").trim(),
      status: String(values.get("status") ?? "all"),
      page: 1,
    });
    reload();
  }

  return (
    <>
      {isConnectors ? (
        <>
          <h1>Integrations</h1>
          <p>
            <Link href="/app/integrations/events">View inbound events</Link>
          </p>
        </>
      ) : (
        <>
          <p>
            <Link href="/app/integrations">Back to integrations</Link>
          </p>
          <h1>Inbound events</h1>
          {connectorId && (
            <p>
              <Link href="/app/integrations/events">
                Clear connector filter
              </Link>
            </p>
          )}
        </>
      )}
      <section aria-labelledby="integration-results">
        <h2 id="integration-results">
          {isConnectors ? "Connectors" : "Events"}
        </h2>
        <form
          className="portal-actions"
          aria-label={isConnectors ? "Connector filters" : "Event filters"}
          onSubmit={applyFilters}
        >
          <label>
            {isConnectors ? "Connector name" : "External event or order ID"}
            <input type="search" name="q" maxLength={100} />
          </label>
          <label>
            Status
            <select name="status">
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
          <button type="submit">Apply filters</button>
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
              <ul className="record-list">
                {data.items.map((item) =>
                  "active" in item ? (
                    <li key={item.id}>
                      <strong>{item.name}</strong>
                      <p>
                        {item.active ? "Active" : "Inactive"} ·{" "}
                        {item.warehouse.name}
                      </p>
                      <Link
                        href={`/app/integrations/events?connectorId=${encodeURIComponent(item.id)}`}
                      >
                        View events for {item.name}
                      </Link>
                    </li>
                  ) : (
                    <li key={item.id}>
                      <Link
                        href={`/app/integrations/events/${encodeURIComponent(item.id)}`}
                      >
                        {item.externalEventId}
                      </Link>
                      <p>
                        {eventLabels[item.status]} · {item.connector.name}
                      </p>
                      <p>External order {item.externalOrderId}</p>
                      <p>
                        <time dateTime={item.createdAt}>
                          {displayDate(item.createdAt)}
                        </time>
                      </p>
                    </li>
                  ),
                )}
              </ul>
            )}
            <Pagination
              data={data}
              label={isConnectors ? "Connector pages" : "Event pages"}
              onPage={(page) => setFilters({ ...filters, page })}
            />
          </>
        )}
      </section>
    </>
  );
}
