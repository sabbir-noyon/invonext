"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useWorkspace } from "./portal-session";
import { Pagination } from "./pagination";
import { ReferencePicker, type Reference } from "./reference-picker";
import { FilterBar } from "./filter-bar";
import { usePortalQuery, type Paginated } from "./use-portal-query";
import styles from "./operations.module.css";

type Stock = { onHand: string; reserved: string; available: string };
type Datum = {
  date: string;
  received: string;
  dispatched: string;
  adjusted: string;
};
type Status = { status: string; count: number };
type Report = {
  warehouse: { id: string; name: string } | null;
  stock: Stock;
  warehouses: Paginated<Stock & { id: string; name: string }>;
  activity: {
    from: string;
    until: string;
    series: Datum[];
    receiptCount: number;
  };
  purchasing: Status[];
  sales: Status[];
};
const number = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const shortDate = new Intl.DateTimeFormat(undefined, {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
});
const formatDay = (value: string) => shortDate.format(new Date(value));
const units = (value: string) => number.format(BigInt(value));
const statusName: Record<string, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  PARTIALLY_RECEIVED: "Partially received",
  RECEIVED: "Received",
  RESERVED: "Reserved",
  FULFILLED: "Fulfilled",
  CANCELLED: "Cancelled",
};

function Activity({ activity }: { activity: Report["activity"] }) {
  const { series, from, until, receiptCount } = activity;
  const max = Math.max(
    1,
    ...series.flatMap(({ received, dispatched }) => [
      Number(received),
      Number(dispatched),
    ]),
  );
  const step = Math.max(1, Math.ceil(max / 4));
  return (
    <section className={styles.panel}>
      <div className={styles.panelTitle}>
        <h2>Physical stock movements</h2>
        <p>
          {formatDay(from)} to{" "}
          {formatDay(new Date(Date.parse(until) - 86400000).toISOString())} ·
          UTC · units
        </p>
      </div>
      <p className={styles.legend}>
        <span>Received</span>
        <span>Dispatched</span>
      </p>
      {series.length > 7 && (
        <p className={styles.scrollHint}>
          Scroll the chart to view more dates.
        </p>
      )}
      <div
        className={series.length > 7 ? styles.scroll : undefined}
        tabIndex={0}
        role="region"
        aria-label="Physical stock chart. Exact amounts are available below."
      >
        <div
          className={`${styles.plot} ${series.length === 7 ? styles.week : ""}`}
          aria-hidden="true"
          style={series.length > 7 ? { minWidth: 550 } : undefined}
        >
          <div className={styles.axis}>
            {[4, 3, 2, 1, 0].map((n) => (
              <span key={n}>{compact.format(n * step)}</span>
            ))}
          </div>
          <div className={styles.bars}>
            {series.map((e, i) => (
              <div key={e.date} className={styles.day}>
                <div className={styles.columns}>
                  <i
                    style={{
                      height: `${(100 * Number(e.received)) / (4 * step)}%`,
                    }}
                  />
                  <i
                    style={{
                      height: `${(100 * Number(e.dispatched)) / (4 * step)}%`,
                    }}
                  />
                </div>
                <span className={styles.tick}>
                  {series.length === 7 || i % Math.ceil(series.length / 5) === 0
                    ? formatDay(e.date)
                    : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <p className={styles.inset}>
        {number.format(receiptCount)} goods{" "}
        {receiptCount === 1 ? "receipt" : "receipts"} in this window
      </p>
      <details className={styles.inset}>
        <summary>View daily movement values</summary>
        <div
          className={`${styles.scroll} ${styles.dailyValues}`}
          role="region"
          aria-label="Daily movement values"
          tabIndex={0}
        >
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">UTC date</th>
                <th scope="col">Received</th>
                <th scope="col">Dispatched</th>
                <th scope="col">Net adjustment</th>
              </tr>
            </thead>
            <tbody>
              {series.map((e) => (
                <tr key={e.date}>
                  <th scope="row">{e.date}</th>
                  <td>{units(e.received)}</td>
                  <td>{units(e.dispatched)}</td>
                  <td>{units(e.adjusted)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function StatusReport({
  title,
  entries,
  href,
}: {
  title: string;
  entries: Status[];
  href: string;
}) {
  return (
    <section className={styles.panel}>
      <div className={styles.panelTitle}>
        <h2>{title}</h2>
        <p>Current status · selected warehouse scope</p>
      </div>
      {entries.length ? (
        <dl className={styles.states}>
          {entries.map(({ status, count }) => (
            <div key={status}>
              <dt>{statusName[status] ?? status}</dt>
              <dd>{number.format(count)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className={styles.inset}>No orders in this scope.</p>
      )}
      <p className={styles.inset}>
        <Link href={href}>Open {title.toLowerCase()}</Link>
      </p>
    </section>
  );
}

export function OperationsReport({ overview = false }: { overview?: boolean }) {
  const { expire } = useWorkspace();
  const [warehouse, setWarehouse] = useState<Reference | null>(null);
  const [days, setDays] = useState("7");
  const [filter, setFilter] = useState({ days: "7", warehouseId: "", page: 1 });
  const search = new URLSearchParams({
    days: filter.days,
    page: String(filter.page),
  });
  if (filter.warehouseId) search.set("warehouseId", filter.warehouseId);
  const { data, loading, error, reload } = usePortalQuery<Report>(
    `/operations/report?${search}`,
    expire,
  );
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilter({ days, warehouseId: warehouse?.id ?? "", page: 1 });
    reload();
  }
  const awaitingReceipt =
    data?.purchasing.find((e) => e.status === "SUBMITTED")?.count ?? 0;
  const partiallyReceived =
    data?.purchasing.find((e) => e.status === "PARTIALLY_RECEIVED")?.count ?? 0;
  const openSales =
    data?.sales.find((e) => e.status === "RESERVED")?.count ?? 0;
  const orderScope = data?.warehouse ? { warehouseId: data.warehouse.id } : {};
  return (
    <div className={styles.workspace}>
      <header className={styles.heading}>
        <div>
          <h1>{overview ? "Operations overview" : "Operations reports"}</h1>
          <p>Inventory position, order status and physical movements.</p>
        </div>
        <Link
          className={styles.primary}
          href={overview ? "/app/reports" : "/app/stock"}
        >
          {overview ? "Open reports" : "Open stock"}
        </Link>
      </header>
      {data && (
        <div className={styles.summary}>
          <dl className={styles.strip} aria-label="Inventory and open work">
            <div>
              <dt>On hand</dt>
              <dd>{units(data.stock.onHand)}</dd>
            </div>
            <div>
              <dt>Reserved</dt>
              <dd>{units(data.stock.reserved)}</dd>
            </div>
            <div>
              <dt>Available</dt>
              <dd>{units(data.stock.available)}</dd>
            </div>
            <div>
              <dt>Open operational work</dt>
              <dd>
                {number.format(awaitingReceipt + partiallyReceived + openSales)}
              </dd>
            </div>
          </dl>
          <p className={styles.scope}>
            Scope · {data.warehouse?.name ?? "All warehouses"} · current
            inventory and order status
          </p>
        </div>
      )}
      <FilterBar
        label="Show operations report filters"
        summary={`${filter.days} UTC days${data?.warehouse ? " · " + data.warehouse.name : ""}`}
      >
        <form
          className={styles.filters}
          onSubmit={apply}
          aria-label="Operations report filters"
        >
          <ReferencePicker
            resource="warehouses"
            label="Warehouse"
            value={warehouse}
            onChange={setWarehouse}
            compact
            includeArchived
          />
          <label>
            Movement window
            <select value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="7">7 UTC days</option>
              <option value="30">30 UTC days</option>
              <option value="90">90 UTC days</option>
            </select>
          </label>
          <button type="submit">Apply filters</button>
        </form>
      </FilterBar>
      {loading && <p role="status">Loading operations data…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button type="button" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {data && (
        <>
          <div className={styles.split}>
            <Activity activity={data.activity} />
            <section className={styles.panel}>
              <div className={styles.panelTitle}>
                <h2>Open operational work</h2>
              </div>
              <dl className={styles.states}>
                <div>
                  <dt>
                    <Link
                      href={{
                        pathname: "/app/purchase-orders",
                        query: { ...orderScope, status: "SUBMITTED" },
                      }}
                    >
                      Purchase orders awaiting receipt
                    </Link>
                  </dt>
                  <dd>{number.format(awaitingReceipt)}</dd>
                </div>
                <div>
                  <dt>
                    <Link
                      href={{
                        pathname: "/app/purchase-orders",
                        query: { ...orderScope, status: "PARTIALLY_RECEIVED" },
                      }}
                    >
                      Partially received purchase orders
                    </Link>
                  </dt>
                  <dd>{number.format(partiallyReceived)}</dd>
                </div>
                <div>
                  <dt>
                    <Link
                      href={{
                        pathname: "/app/sales-orders",
                        query: { ...orderScope, status: "RESERVED" },
                      }}
                    >
                      Reserved sales orders awaiting fulfillment
                    </Link>
                  </dt>
                  <dd>{number.format(openSales)}</dd>
                </div>
              </dl>
            </section>
          </div>
          <section className={styles.panel}>
            <div className={styles.panelTitle}>
              <h2>Warehouse position</h2>
              <p>Current physical and allocated units</p>
            </div>
            {data.warehouses.items.length ? (
              <div
                className={`${styles.scroll} ${styles.warehouseTable}`}
                role="region"
                aria-label="Warehouse balances"
                tabIndex={0}
              >
                <table className={`${styles.table} workspace-table`}>
                  <thead>
                    <tr>
                      <th scope="col">Warehouse</th>
                      <th scope="col">On hand</th>
                      <th scope="col">Reserved</th>
                      <th scope="col">Available</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.warehouses.items.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">{row.name}</th>
                        <td>{units(row.onHand)}</td>
                        <td>{units(row.reserved)}</td>
                        <td>{units(row.available)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.inset}>No warehouses on this page.</p>
            )}
            {data.warehouses.items.length > 0 && (
              <ul
                className={styles.warehouseCards}
                role="list"
                aria-label="Warehouse balances"
              >
                {data.warehouses.items.map((row) => (
                  <li key={row.id}>
                    <strong>{row.name}</strong>
                    <dl>
                      <div>
                        <dt>On hand</dt>
                        <dd>{units(row.onHand)}</dd>
                      </div>
                      <div>
                        <dt>Reserved</dt>
                        <dd>{units(row.reserved)}</dd>
                      </div>
                      <div>
                        <dt>Available</dt>
                        <dd>{units(row.available)}</dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            )}
            <Pagination
              data={data.warehouses}
              label="Warehouse report pages"
              onPage={(page) => setFilter({ ...filter, page })}
            />
          </section>
          <div className={styles.split}>
            <StatusReport
              title="Purchase orders"
              entries={data.purchasing}
              href="/app/purchase-orders"
            />
            <StatusReport
              title="Sales orders"
              entries={data.sales}
              href="/app/sales-orders"
            />
          </div>
        </>
      )}
    </div>
  );
}
