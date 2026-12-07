"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Pagination } from "../pagination";
import { orderLinkFilters } from "../order-link-filters";
import { useWorkspace } from "../portal-session";
import { ReferencePicker, type Reference } from "../reference-picker";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import { displayDate, orderStatuses, type OrderSummary } from "./order-data";
import { OrderForm } from "./order-form";
import { OrderRecords, OrderStatus } from "./order-workspace";
import styles from "./order-workspace.module.css";

export default function PurchaseOrdersPage() {
  const params = useSearchParams();
  const initial = orderLinkFilters(params, orderStatuses);
  return <PurchaseOrders key={params.toString()} initial={initial} />;
}

function PurchaseOrders({
  initial,
}: {
  initial: ReturnType<typeof orderLinkFilters>;
}) {
  const router = useRouter();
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
  const [creating, setCreating] = useState(false);
  const newOrderHeading = useRef<HTMLHeadingElement>(null);
  const [filterFormRevision, setFilterFormRevision] = useState(0);
  const query = new URLSearchParams({
    q: filters.q,
    status: filters.status,
    page: String(filters.page),
    limit: "10",
  });
  if (filters.warehouseId) query.set("warehouseId", filters.warehouseId);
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
      warehouseId: warehouse?.id ?? "",
      page: 1,
    });
    reload();
  }

  return (
    <>
      <header className="workspace-heading">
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
        <section
          className="workspace-panel"
          aria-labelledby="new-order-heading"
        >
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
      <section
        className={`workspace-panel ${styles.recordPanel}`}
        aria-labelledby="order-results"
      >
        <h2 id="order-results">Orders</h2>
        <form
          key={filterFormRevision}
          className={`portal-actions workspace-toolbar ${styles.filterToolbar}`}
          aria-label="Purchase order filters"
          onSubmit={filter}
        >
          <label>
            Search
            <input type="search" name="q" maxLength={100} />
          </label>
          <label>
            Status
            <select name="status" defaultValue={filters.status}>
              <option value="all">All</option>
              {Object.entries(orderStatuses).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <ReferencePicker
            resource="warehouses"
            label="Warehouse"
            value={warehouse}
            onChange={setWarehouse}
            includeArchived
            compact
          />
          <div className={styles.filterActions}>
            <button type="submit">Apply filters</button>
            {(filters.q || filters.warehouseId || filters.status !== "all") && (
              <button
                type="button"
                onClick={() => {
                  setWarehouse(null);
                  setFilters({
                    q: "",
                    status: "all",
                    warehouseId: "",
                    page: 1,
                  });
                  setFilterFormRevision((revision) => revision + 1);
                  reload();
                }}
              >
                Reset filters
              </button>
            )}
          </div>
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
              <p className={styles.empty}>
                {filters.q || filters.warehouseId || filters.status !== "all"
                  ? "No matching purchase orders."
                  : "No purchase orders yet."}
              </p>
            ) : (
              <OrderRecords
                label="Purchase orders"
                rowLabel="Order reference"
                columns={[
                  { label: "Status" },
                  { label: "Supplier" },
                  { label: "Warehouse" },
                  { label: "Created" },
                ]}
                rows={data.items.map((order) => ({
                  id: order.id,
                  title: (
                    <Link
                      href={`/app/purchase-orders/${encodeURIComponent(order.id)}`}
                    >
                      {order.number}
                    </Link>
                  ),
                  cells: [
                    <OrderStatus
                      status={order.status}
                      label={orderStatuses[order.status]}
                    />,
                    order.supplier.name,
                    order.warehouse.name,
                    <time dateTime={order.createdAt}>
                      {displayDate(order.createdAt)}
                    </time>,
                  ],
                }))}
              />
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
