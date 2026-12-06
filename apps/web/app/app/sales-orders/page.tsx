"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Pagination } from "../pagination";
import { orderLinkFilters } from "../order-link-filters";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import { ReferencePicker, type Reference } from "../reference-picker";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import {
  canChangeSalesOrders,
  salesStatuses,
  type SalesSummary,
} from "./sales-data";

export default function SalesOrdersPage() {
  const params = useSearchParams();
  const initial = orderLinkFilters(params, salesStatuses);
  return <SalesOrders key={params.toString()} initial={initial} />;
}

function SalesOrders({
  initial,
}: {
  initial: ReturnType<typeof orderLinkFilters>;
}) {
  const { expire, session } = useWorkspace();
  const [warehouse, setWarehouse] = useState<Reference | null>(
    initial.warehouse,
  );
  const [filters, setFilters] = useState({
    q: "",
    status: initial.status,
    warehouseId: initial.warehouse?.id ?? "",
    page: 1,
  });
  const query = new URLSearchParams({
    q: filters.q,
    status: filters.status,
    page: String(filters.page),
    limit: "10",
  });
  if (filters.warehouseId) query.set("warehouseId", filters.warehouseId);

  const { data, error, loading, reload } = usePortalQuery<
    Paginated<SalesSummary>
  >(`/sales-orders?${query}`, expire);

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setFilters({
      q: String(values.get("q") ?? "").trim(),
      status: String(values.get("status") ?? "all"),
      warehouseId: warehouse?.id ?? "",
      page: 1,
    });
    reload();
  }

  return (
    <>
      <h1>Sales orders</h1>
      {canChangeSalesOrders(session.role) && (
        <Link href="/app/sales-orders/new">New sales order</Link>
      )}
      <section aria-labelledby="sales-results">
        <h2 id="sales-results">Orders</h2>
        <form
          className="portal-form"
          aria-label="Sales order filters"
          onSubmit={filter}
        >
          <div className="portal-actions">
            <label>
              Search
              <input type="search" name="q" maxLength={100} />
            </label>
            <label>
              Status
              <select name="status" defaultValue={initial.status}>
                <option value="all">All</option>
                {Object.entries(salesStatuses).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <ReferencePicker
            resource="warehouses"
            label="Filter by warehouse"
            value={warehouse}
            onChange={setWarehouse}
            includeArchived
          />
          <button type="submit">Apply filters</button>
        </form>
        {loading && <p role="status">Loading sales orders…</p>}
        {error && (
          <>
            <p role="alert">{error}</p>
            <button type="button" onClick={reload}>
              Try orders again
            </button>
          </>
        )}
        {data && (
          <>
            {data.items.length === 0 ? (
              <p>No matching sales orders.</p>
            ) : (
              <ul className="record-list" aria-label="Sales orders">
                {data.items.map((order) => (
                  <li key={order.id}>
                    <Link
                      href={`/app/sales-orders/${encodeURIComponent(order.id)}`}
                    >
                      {order.number}
                    </Link>
                    <p>{salesStatuses[order.status]}</p>
                    <p>{order.warehouse.name}</p>
                    <p>
                      <time dateTime={order.createdAt}>
                        {displayDate(order.createdAt)}
                      </time>
                    </p>
                  </li>
                ))}
              </ul>
            )}
            <Pagination
              data={data}
              label="Sales order pages"
              onPage={(page) => setFilters({ ...filters, page })}
            />
          </>
        )}
      </section>
    </>
  );
}
