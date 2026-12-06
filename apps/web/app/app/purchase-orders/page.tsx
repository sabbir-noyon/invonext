"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import { displayDate, orderStatuses, type OrderSummary } from "./order-data";
import { OrderForm } from "./order-form";

export default function PurchaseOrdersPage() {
  const router = useRouter();
  const { expire, session } = useWorkspace();
  const [filters, setFilters] = useState({ q: "", status: "all", page: 1 });
  const [creating, setCreating] = useState(false);
  const newOrderHeading = useRef<HTMLHeadingElement>(null);
  const filtersForm = useRef<HTMLFormElement>(null);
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

  useEffect(() => {
    if (creating) newOrderHeading.current?.focus();
  }, [creating]);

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
      <header>
        <h1>Purchase orders</h1>
        {canWrite && !creating && (
          <button
            type="button"
            className="primary-action"
            onClick={() => setCreating(true)}
          >
            New purchase order
          </button>
        )}
      </header>
      {creating && (
        <section aria-labelledby="new-order-heading">
          <h2 id="new-order-heading" ref={newOrderHeading} tabIndex={-1}>
            New purchase order
          </h2>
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
          ref={filtersForm}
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
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit">Apply filters</button>
          {(filters.q || filters.status !== "all") && (
            <button
              type="button"
              onClick={() => {
                filtersForm.current?.reset();
                setFilters({ q: "", status: "all", page: 1 });
                reload();
              }}
            >
              Reset filters
            </button>
          )}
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
              <p>
                {filters.q || filters.status !== "all"
                  ? "No matching purchase orders."
                  : "No purchase orders yet."}
              </p>
            ) : (
              <ul className="record-list" aria-label="Purchase orders">
                {data.items.map((order) => (
                  <li key={order.id}>
                    <Link
                      href={`/app/purchase-orders/${encodeURIComponent(order.id)}`}
                    >
                      {order.number}
                    </Link>
                    <dl className="detail-facts">
                      <div>
                        <dt>Status</dt>
                        <dd>{orderStatuses[order.status]}</dd>
                      </div>
                      <div>
                        <dt>Supplier</dt>
                        <dd>{order.supplier.name}</dd>
                      </div>
                      <div>
                        <dt>Warehouse</dt>
                        <dd>{order.warehouse.name}</dd>
                      </div>
                      <div>
                        <dt>Created</dt>
                        <dd>
                          <time dateTime={order.createdAt}>
                            {displayDate(order.createdAt)}
                          </time>
                        </dd>
                      </div>
                    </dl>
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
