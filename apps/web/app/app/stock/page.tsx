"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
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
    <>
      <h1>Stock</h1>
      {["OWNER", "ADMIN", "INVENTORY_MANAGER"].includes(session.role) && (
        <button
          type="button"
          aria-expanded={showAdjustment}
          onClick={() => setShowAdjustment(!showAdjustment)}
        >
          {showAdjustment ? "Hide adjustment form" : "Adjust stock"}
        </button>
      )}
      <p role="status">{notice}</p>
      {showAdjustment && (
        <AdjustmentForm
          onRecorded={() => {
            setNotice("Stock adjustment recorded.");
            setShowAdjustment(false);
            setRevision((previous) => previous + 1);
          }}
        />
      )}
      <div className="portal-actions" aria-label="Stock views">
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
      <form
        className="portal-form stock-filters"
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
        />
        <ReferencePicker
          resource="skus"
          label="SKU"
          value={sku}
          onChange={setSku}
          includeArchived
        />
        <button type="submit">Apply filters</button>
      </form>
      <StockResults
        key={`${view}:${revision}`}
        view={view}
        filters={filters}
        onPage={(page) => setFilters({ ...filters, page })}
      />
    </>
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
    <section aria-labelledby="stock-results">
      <h2 id="stock-results">{views[view]}</h2>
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
            <p>No matching stock records.</p>
          ) : (
            <>
              {view === "balances" && (
                <div
                  className={`${styles.scroll} ${stockStyles.desktopBalances}`}
                  tabIndex={0}
                  role="region"
                  aria-label="Warehouse stock table"
                >
                  <table className={styles.table}>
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
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <ul
                className={`record-list ${view === "balances" ? stockStyles.mobileBalances : ""}`}
                aria-label={views[view]}
              >
                {data.items.map((entry) =>
                  "onHand" in entry ? (
                    <li key={`${entry.warehouseId}:${entry.skuId}`}>
                      <StockContext entry={entry} />
                      <dl className="detail-facts">
                        <div>
                          <dt>On hand</dt>
                          <dd>{entry.onHand}</dd>
                        </div>
                        <div>
                          <dt>Reserved</dt>
                          <dd>{entry.reserved}</dd>
                        </div>
                        <div>
                          <dt>Available</dt>
                          <dd>{entry.available}</dd>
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
                          <dd>
                            {entry.type === "RECEIPT"
                              ? "Receipt"
                              : entry.type === "FULFILLMENT"
                                ? "Fulfillment"
                                : "Adjustment"}
                          </dd>
                        </div>
                        <div>
                          <dt>Quantity</dt>
                          <dd>
                            {entry.delta >= 0 ? "+" : "−"}
                            {Math.abs(entry.delta)}
                          </dd>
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
                            {entry.type === "RECEIPT"
                              ? entry.receiptLine.receiptId
                              : entry.type === "FULFILLMENT"
                                ? entry.fulfillmentReservation.id
                                : entry.adjustment.reason}
                          </dd>
                        </div>
                      </dl>
                      {entry.type === "RECEIPT" ? (
                        <Link
                          href={`/app/purchase-orders/${encodeURIComponent(entry.receiptLine.purchaseOrderId)}`}
                        >
                          View purchase order
                        </Link>
                      ) : entry.type === "FULFILLMENT" ? (
                        <Link
                          href={`/app/sales-orders/${encodeURIComponent(entry.fulfillmentReservation.salesOrderId)}`}
                        >
                          View sales order
                        </Link>
                      ) : null}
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
