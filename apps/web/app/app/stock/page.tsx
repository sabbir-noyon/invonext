"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { FilterBar } from "../filter-bar";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { displayDate } from "../purchase-orders/order-data";
import {
  ReferencePicker,
  referenceName,
  type Reference,
} from "../reference-picker";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import { AdjustmentForm } from "./adjustment-form";
import styles from "../operations.module.css";
import stockStyles from "./stock.module.css";

type StockReference = {
  warehouseId: string;
  skuId: string;
  warehouse: Reference;
  sku: Reference & { code: string };
};

type Balance = StockReference & {
  onHand: number;
  reserved: number;
  available: number;
  updatedAt: string;
};

type Movement = StockReference & {
  id: string;
  quantity: number;
  delta: number;
  createdAt: string;
} & (
    | {
        type: "RECEIPT";
        receiptLine: { receiptId: string; purchaseOrderId: string };
      }
    | {
        type: "FULFILLMENT";
        fulfillmentReservation: { id: string; salesOrderId: string };
      }
    | {
        type: "ADJUSTMENT";
        adjustment: { id: string; quantity: number; reason: string };
      }
  );

type StockFilters = {
  warehouseId?: string;
  skuId?: string;
  q: string;
  page: number;
};

const views = { balances: "Balances", movements: "Movement history" } as const;
type View = keyof typeof views;

export default function StockPage() {
  const { session } = useWorkspace();
  const [showAdjustment, setShowAdjustment] = useState(false);
  const [notice, setNotice] = useState("");
  const adjustmentTrigger = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<View>("balances");
  const [warehouse, setWarehouse] = useState<Reference | null>(null);
  const [sku, setSku] = useState<Reference | null>(null);
  const [filters, setFilters] = useState<StockFilters>({ q: "", page: 1 });
  const [revision, setRevision] = useState(0);

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setFilters({
      warehouseId: warehouse?.id,
      skuId: sku?.id,
      q: String(values.get("q") ?? "").trim(),
      page: 1,
    });
    setRevision((previous) => previous + 1);
  }

  return (
    <div className={styles.workspace}>
      <header className="workspace-heading">
        <div>
          <h1>Stock</h1>
          <p>Warehouse quantities, availability and movement history.</p>
        </div>
        {["OWNER", "ADMIN", "INVENTORY_MANAGER"].includes(session.role) && (
          <div className="portal-actions">
            <Link href="/app/reconciliation?scope=inventory">
              Reconcile inventory
            </Link>
            <button
              className="primary-action"
              ref={adjustmentTrigger}
              type="button"
              aria-expanded={showAdjustment}
              onClick={() => setShowAdjustment(!showAdjustment)}
            >
              {showAdjustment ? "Hide adjustment form" : "Adjust stock"}
            </button>
          </div>
        )}
      </header>
      {notice && (
        <p className={stockStyles.notice} role="status">
          {notice}
        </p>
      )}
      {showAdjustment && (
        <AdjustmentForm
          onRecorded={() => {
            setNotice("Stock adjustment recorded.");
            setShowAdjustment(false);
            setRevision((previous) => previous + 1);
            adjustmentTrigger.current?.focus();
          }}
        />
      )}
      <div className={stockStyles.views} role="group" aria-label="Stock views">
        {Object.entries(views).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={view === value}
            onClick={() => {
              setView(value as View);
              setFilters((previous) => ({ ...previous, page: 1 }));
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <FilterBar
        label="Show stock filters"
        summary={
          filters.q || filters.warehouseId || filters.skuId
            ? "Filters applied"
            : "All warehouse stock"
        }
      >
        <form
          className={styles.filters}
          aria-label="Stock filters"
          onSubmit={filter}
        >
          <label>
            Search stock
            <input name="q" type="search" maxLength={100} />
          </label>
          <ReferencePicker
            resource="warehouses"
            label="Warehouse"
            value={warehouse}
            onChange={setWarehouse}
            includeArchived
            compact
          />
          <ReferencePicker
            resource="skus"
            label="SKU"
            value={sku}
            onChange={setSku}
            includeArchived
            compact
          />
          <button type="submit">Apply filters</button>
        </form>
      </FilterBar>
      <StockResults
        key={`${view}:${revision}`}
        view={view}
        filters={filters}
        onPage={(page) => setFilters({ ...filters, page })}
      />
    </div>
  );
}

function StockResults({
  view,
  filters,
  onPage,
}: {
  view: View;
  filters: StockFilters;
  onPage: (page: number) => void;
}) {
  const { expire } = useWorkspace();
  const params = new URLSearchParams({
    q: filters.q,
    page: String(filters.page),
    limit: "10",
  });
  if (filters.warehouseId) params.set("warehouseId", filters.warehouseId);
  if (filters.skuId) params.set("skuId", filters.skuId);
  const { data, error, loading, reload } = usePortalQuery<
    Paginated<Balance | Movement>
  >(`/stock/${view}?${params}`, expire);
  const balances =
    data?.items.filter((entry): entry is Balance => "onHand" in entry) ?? [];

  return (
    <section
      className={`${styles.panel} ${stockStyles.results}`}
      aria-labelledby="stock-results"
    >
      <div className={styles.panelTitle}>
        <h2 id="stock-results">{views[view]}</h2>
        {view === "balances" && (
          <p>Available units are on hand less reserved.</p>
        )}
      </div>
      {loading && <p role="status">Loading stock…</p>}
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
            <p className={styles.inset}>No matching stock records.</p>
          ) : (
            <>
              {view === "balances" && (
                <>
                  <BalanceSummary balances={balances} />
                  <div
                    className={`table-scroll ${stockStyles.desktopBalances}`}
                    tabIndex={0}
                    role="region"
                    aria-label="Warehouse stock table"
                  >
                    <table
                      className={`workspace-table ${stockStyles.balanceTable}`}
                    >
                      <caption className={stockStyles.caption}>
                        Filtered warehouse stock balances
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">SKU</th>
                          <th scope="col">Warehouse</th>
                          <th scope="col">On hand</th>
                          <th scope="col">Reserved</th>
                          <th scope="col">Available</th>
                          <th scope="col">Availability</th>
                        </tr>
                      </thead>
                      <tbody>
                        {balances.map((e) => (
                          <tr key={e.warehouseId + ":" + e.skuId}>
                            <th scope="row">{referenceName(e.sku)}</th>
                            <td>{e.warehouse.name}</td>
                            <td>{e.onHand.toLocaleString()}</td>
                            <td>{e.reserved.toLocaleString()}</td>
                            <td>{e.available.toLocaleString()}</td>
                            <td>
                              <Availability balance={e} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {view === "movements" && (
                <MovementTable
                  movements={data.items.filter(
                    (entry): entry is Movement => "delta" in entry,
                  )}
                />
              )}
              <ul
                className={`record-list ${stockStyles.mobileBalances}`}
                role="list"
                aria-label={views[view]}
              >
                {data.items.map((entry) =>
                  "onHand" in entry ? (
                    <li key={`${entry.warehouseId}:${entry.skuId}`}>
                      <StockContext entry={entry} />
                      <Availability balance={entry} />
                      <dl className="detail-facts">
                        <div>
                          <dt>On hand</dt>
                          <dd>{entry.onHand.toLocaleString()}</dd>
                        </div>
                        <div>
                          <dt>Reserved</dt>
                          <dd>{entry.reserved.toLocaleString()}</dd>
                        </div>
                        <div>
                          <dt>Available</dt>
                          <dd>{entry.available.toLocaleString()}</dd>
                        </div>
                        <div>
                          <dt>Updated</dt>
                          <dd>
                            <time dateTime={entry.updatedAt}>
                              {displayDate(entry.updatedAt)}
                            </time>
                          </dd>
                        </div>
                      </dl>
                    </li>
                  ) : (
                    <li key={entry.id}>
                      <StockContext entry={entry} />
                      <dl className="detail-facts">
                        <div>
                          <dt>Movement</dt>
                          <dd>{movementLabels[entry.type]}</dd>
                        </div>
                        <div>
                          <dt>Quantity</dt>
                          <dd>{movementQuantity(entry)}</dd>
                        </div>
                        <div>
                          <dt>Recorded</dt>
                          <dd>
                            <time dateTime={entry.createdAt}>
                              {displayDate(entry.createdAt)}
                            </time>
                          </dd>
                        </div>
                        <div>
                          <dt>
                            {entry.type === "RECEIPT"
                              ? "Receipt reference"
                              : entry.type === "FULFILLMENT"
                                ? "Reservation reference"
                                : "Adjustment reason"}
                          </dt>
                          <dd>
                            <MovementReference entry={entry} />
                          </dd>
                        </div>
                      </dl>
                    </li>
                  ),
                )}
              </ul>
            </>
          )}
          <Pagination data={data} label="Stock result pages" onPage={onPage} />
        </>
      )}
    </section>
  );
}

function StockContext({ entry }: { entry: StockReference }) {
  return (
    <>
      <strong>{referenceName(entry.sku)}</strong>
      <p>{entry.warehouse.name}</p>
    </>
  );
}

function Availability({ balance }: { balance: Balance }) {
  return (
    <span
      className="status-pill"
      data-tone={balance.available > 0 ? "success" : "neutral"}
    >
      {balance.available > 0
        ? "Available"
        : balance.reserved > 0
          ? "Fully allocated"
          : "No stock"}
    </span>
  );
}

function BalanceSummary({ balances }: { balances: Balance[] }) {
  return (
    <dl className={stockStyles.balanceSummary} aria-label="Units on this page">
      <div>
        <dt>On hand on this page</dt>
        <dd>
          {balances.reduce((sum, row) => sum + row.onHand, 0).toLocaleString()}
        </dd>
      </div>
      <div>
        <dt>Reserved on this page</dt>
        <dd>
          {balances
            .reduce((sum, row) => sum + row.reserved, 0)
            .toLocaleString()}
        </dd>
      </div>
      <div>
        <dt>Available on this page</dt>
        <dd>
          {balances
            .reduce((sum, row) => sum + row.available, 0)
            .toLocaleString()}
        </dd>
      </div>
    </dl>
  );
}

const movementLabels: Record<Movement["type"], string> = {
  RECEIPT: "Receipt",
  FULFILLMENT: "Fulfillment",
  ADJUSTMENT: "Adjustment",
};

function movementQuantity(entry: Movement) {
  return (
    (entry.delta >= 0 ? "+" : "−") + Math.abs(entry.delta).toLocaleString()
  );
}

function MovementReference({ entry }: { entry: Movement }) {
  if (entry.type === "RECEIPT") {
    return (
      <>
        <Link
          href={`/app/purchase-orders/${encodeURIComponent(entry.receiptLine.purchaseOrderId)}`}
        >
          View purchase order
        </Link>
        <small>Receipt {entry.receiptLine.receiptId}</small>
      </>
    );
  }
  if (entry.type === "FULFILLMENT") {
    return (
      <>
        <Link
          href={`/app/sales-orders/${encodeURIComponent(entry.fulfillmentReservation.salesOrderId)}`}
        >
          View sales order
        </Link>
        <small>Reservation {entry.fulfillmentReservation.id}</small>
      </>
    );
  }
  return entry.adjustment.reason;
}

function MovementTable({ movements }: { movements: Movement[] }) {
  return (
    <div
      className={`table-scroll ${stockStyles.desktopBalances}`}
      tabIndex={0}
      role="region"
      aria-label="Warehouse movement history"
    >
      <table className={`workspace-table ${stockStyles.movementTable}`}>
        <caption className={stockStyles.caption}>
          Filtered warehouse movements
        </caption>
        <thead>
          <tr>
            <th scope="col">SKU</th>
            <th scope="col">Warehouse</th>
            <th scope="col">Movement</th>
            <th scope="col">Quantity</th>
            <th scope="col">Recorded</th>
            <th scope="col">Reference</th>
          </tr>
        </thead>
        <tbody>
          {movements.map((entry) => (
            <tr key={entry.id}>
              <th scope="row">{referenceName(entry.sku)}</th>
              <td>{entry.warehouse.name}</td>
              <td>
                <span className="status-pill" data-tone="neutral">
                  {movementLabels[entry.type]}
                </span>
              </td>
              <td>{movementQuantity(entry)}</td>
              <td>
                <time dateTime={entry.createdAt}>
                  {displayDate(entry.createdAt)}
                </time>
              </td>
              <td>
                <MovementReference entry={entry} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
