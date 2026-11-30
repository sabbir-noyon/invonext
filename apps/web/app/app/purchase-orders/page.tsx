"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import {
  displayDate,
  orderStatuses,
  type OrderStatus,
  type OrderSummary,
} from "./order-data";
import { OrderForm } from "./order-form";

export default function PurchaseOrdersPage() {
  const router = useRouter();
  const { expire, session } = useWorkspace();
  const [filters, setFilters] = useState({ q: "", status: "all", page: 1 });
  const [creating, setCreating] = useState(false);
  const query = new URLSearchParams({
    q: filters.q,
    status: filters.status,
    page: String(filters.page),
    limit: "10",
  });
  const { data, error, loading, reload } = usePortalQuery<
    Paginated<OrderSummary>
  >(`/purchase-orders?${query}`, expire);
  const canWrite = ["OWNER", "ADMIN", "INVENTORY_MANAGER"].includes(
    session.role,
  );

  function filter(event: FormEvent<HTMLFormElement>) {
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
      <h1>Purchase orders</h1>
      {canWrite && !creating && (
        <button type="button" onClick={() => setCreating(true)}>
          New purchase order
        </button>
      )}
      {creating && (
        <section aria-labelledby="new-order-heading">
          <h2 id="new-order-heading">New purchase order</h2>
          <OrderForm
            onSaved={(order) => {
              setCreating(false);
              reload();
              router.push(
                `/app/purchase-orders/${encodeURIComponent(order.id)}`,
              );
            }}
            onClose={() => setCreating(false)}
          />
        </section>
      )}
      <section aria-labelledby="order-results">
        <h2 id="order-results">Orders</h2>
        <form
          className="portal-actions"
          aria-label="Purchase order filters"
          onSubmit={filter}
        >
          <label>
            Search
            <input type="search" name="q" maxLength={100} />
          </label>
          <label>
            Status
            <select name="status">
              <option value="all">All</option>
              {Object.entries(orderStatuses).map(([value, label]) => (
                <option key={value} value={value as OrderStatus}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">Apply filters</button>
        </form>
        {loading && <p role="status">Loading purchase orders…</p>}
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
            {!data.items.length ? (
              <p>No matching purchase orders.</p>
            ) : (
              <ul className="record-list" aria-label="Purchase orders">
                {data.items.map((order) => (
                  <li key={order.id}>
                    <Link
                      href={`/app/purchase-orders/${encodeURIComponent(order.id)}`}
                    >
                      {order.number}
                    </Link>
                    <p>{orderStatuses[order.status]}</p>
                    <p>
                      {order.supplier.name} · {order.warehouse.name}
                    </p>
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
              label="Purchase order pages"
              onPage={(page) => setFilters({ ...filters, page })}
            />
          </>
        )}
      </section>
    </>
  );
}
