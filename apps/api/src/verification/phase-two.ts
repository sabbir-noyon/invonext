import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
} from "../config.js";
import { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { Role } from "../generated/prisma/enums.js";
import { provisionAccount } from "../provision-account.js";

const origin = readAppOrigin();
assert.equal(
  readApiConfig().port,
  3321,
  "Verification requires the isolated API port.",
);
assert.equal(
  origin,
  "http://127.0.0.1:3320",
  "Verification requires the local portal origin.",
);
const base = "http://127.0.0.1:3321/api/v1";
const orders = "/purchase-orders";
const maxOrderQuantity = 1_000_000_000;

type Session = { cookie: string; organizationId: string; userId: string };
type Row = { id: string; name: string };
type Sku = Row & { code: string };
type LineValues = {
  skuId: string;
  orderedQuantity: number;
  unitCostMinor?: number | null;
};
type Draft = {
  supplierId: string;
  warehouseId: string;
  currency?: string | null;
  lines: LineValues[];
};
type OrderLine = LineValues & {
  id: string;
  receivedQuantity: number;
  sku: Sku;
};
type OrderSummary = {
  id: string;
  number: string;
  status: string;
  currency: string | null;
  supplier: Row;
  warehouse: Row;
  supplierId: string;
  warehouseId: string;
};
type Order = OrderSummary & { lines: OrderLine[] };
type ReceiptLine = { purchaseOrderLineId: string; quantity: number };
type Receipt = {
  id: string;
  purchaseOrderId: string;
  lines: (ReceiptLine & { id: string; skuId: string })[];
};
type Balance = {
  warehouseId: string;
  skuId: string;
  onHand: number;
  reserved: number;
  available: number;
};
type Movement = {
  id: string;
  type: string;
  quantity: number;
  skuId: string;
  receiptLine: { receiptId: string; purchaseOrderId: string };
};
type Page<T> = { items: T[]; total: number; page: number; limit: number };

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH";
  session?: Session;
  body?: object;
  key?: string;
  from?: string | null;
  expectedOrganization?: string | null;
};

async function request<T>(
  path: string,
  expected: number | number[],
  options: RequestOptions = {},
) {
  const {
    method = "GET",
    session,
    body,
    key,
    from = origin,
    expectedOrganization,
  } = options;
  const headers: Record<string, string> = {};
  if (session) {
    headers.Cookie = session.cookie;
  }
  if (method !== "GET") {
    if (from !== null) headers.Origin = from;
    headers["Content-Type"] = "application/json";
    const organization =
      expectedOrganization === undefined
        ? session?.organizationId
        : expectedOrganization;
    if (organization) headers["X-InvoNext-Organization"] = organization;
    if (key !== undefined) headers["Idempotency-Key"] = key;
  }
  const response = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const statuses = typeof expected === "number" ? [expected] : expected;
  assert.ok(
    statuses.includes(response.status),
    `${method} ${path} returned ${response.status}, expected ${statuses.join(" or ")}`,
  );
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  return {
    data: (await response.json()) as T,
    status: response.status,
    setCookie: response.headers.getSetCookie()[0],
  };
}

async function account(
  db: Database,
  run: string,
  site: "a" | "b",
  role: Role,
): Promise<Session> {
  const email = `${role.toLowerCase()}-${site}-${run}@example.invalid`;
  const password = randomBytes(24).toString("base64url");
  const ids = await provisionAccount(db, {
    email,
    password,
    name: "Sample " + role,
    slug: `p2-${run}-${site}`,
    organizationName: `Fictional purchasing ${site} ${run}`,
    role,
  });
  const login = await request<{
    user: { id: string };
    organization: { id: string };
    role: Role;
  }>("/auth/sign-in", 200, { method: "POST", body: { email, password } });
  assert.equal(login.data.user.id, ids.userId);
  assert.equal(login.data.organization.id, ids.organizationId);
  assert.equal(login.data.role, role);
  const cookie = login.setCookie?.split(";", 1)[0];
  assert.ok(
    cookie && /^invonext_session=[A-Za-z0-9_-]{43}$/.test(cookie),
    "Local session cookie is missing.",
  );
  return { ...ids, cookie };
}

async function createRow<T extends Row>(
  resource: string,
  session: Session,
  body: object,
): Promise<T> {
  return (
    await request<T>("/" + resource, 201, { method: "POST", session, body })
  ).data;
}

async function createSku(
  session: Session,
  product: Row,
  suffix: string,
): Promise<Sku> {
  return createRow<Sku>("skus", session, {
    productId: product.id,
    code: suffix,
    name: "Sample " + suffix,
  });
}

function orderPath(id: string, suffix = "") {
  return orders + "/" + id + suffix;
}

function drafts(session: Session, body: Draft, status = 201) {
  return request<Order>(orders, status, { method: "POST", session, body });
}

function transition(
  session: Session,
  id: string,
  action: "submit" | "cancel",
  status = 200,
) {
  return request<Order>(orderPath(id, "/" + action), status, {
    method: "POST",
    session,
    body: {},
  });
}

async function submitted(session: Session, body: Draft): Promise<Order> {
  const draft = (await drafts(session, body)).data;
  return (await transition(session, draft.id, "submit")).data;
}

function receive(
  session: Session,
  order: Order,
  key: string | undefined,
  lines: ReceiptLine[],
  status: number | number[] = 201,
  options: RequestOptions = {},
) {
  return request<Receipt>(orderPath(order.id, "/receipts"), status, {
    ...options,
    method: "POST",
    session,
    key,
    body: { lines },
  });
}

function quantity(order: Order, skuId: string, amount: number): ReceiptLine {
  const line = order.lines.find((item) => item.skuId === skuId);
  assert.ok(line, "Expected order line for fixture SKU.");
  return { purchaseOrderLineId: line.id, quantity: amount };
}

async function detail(session: Session, order: Order): Promise<Order> {
  return (await request<Order>(orderPath(order.id), 200, { session })).data;
}

function snapshot(db: Database, organizationId: string) {
  const where = { organizationId };
  const orderBy = { id: "asc" as const };
  return db.$transaction(
    [
      db.purchaseOrder.findMany({ where, orderBy }),
      db.purchaseOrderLine.findMany({ where, orderBy }),
      db.goodsReceipt.findMany({ where, orderBy }),
      db.goodsReceiptLine.findMany({ where, orderBy }),
      db.stockMovement.findMany({ where, orderBy }),
      db.stockBalance.findMany({
        where,
        orderBy: [{ warehouseId: "asc" }, { skuId: "asc" }],
      }),
      db.auditRecord.findMany({ where, orderBy }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
}

function hasSqlState(error: unknown, state: string): boolean {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    error.code !== "P2010"
  ) {
    return false;
  }
  const { meta } = error as {
    meta?: {
      code?: string;
      driverAdapterError?: { cause?: { originalCode?: string } };
    };
  };
  return (
    (meta?.driverAdapterError?.cause?.originalCode ?? meta?.code) === state
  );
}

function rejectsDatabaseWrite(
  db: Database,
  state: string,
  work: (transaction: Prisma.TransactionClient) => Promise<unknown>,
) {
  return assert.rejects(
    db.$transaction(async (transaction) => {
      await work(transaction);
      throw new Error(
        "The database accepted the statement unexpectedly. Rolled back the verification transaction.",
      );
    }),
    (error) => hasSqlState(error, state),
  );
}

async function overlappingOrderRequests<T>(
  db: Database,
  organizationId: string,
  purchaseOrderId: string,
  requests: () => Promise<T>,
): Promise<T> {
  let pending: Promise<T> | undefined;
  try {
    await db.$transaction(
      async (transaction) => {
        await transaction.$queryRaw`
        SELECT id FROM purchase_orders
        WHERE organization_id = ${organizationId}::uuid
          AND id = ${purchaseOrderId}::uuid
        FOR UPDATE
      `;
        pending = requests();
        void pending.catch(() => undefined);
        const deadline = performance.now() + 2_500;
        while (performance.now() < deadline) {
          const [waits] = await db.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND query ILIKE ${"%FROM purchase_orders%"}
            AND query ILIKE ${"%FOR UPDATE%"}
        `;
          if (waits.count >= 2n) {
            return;
          }
          await delay(30);
        }
        throw new Error(
          "Two independent HTTP requests did not reach the order lock before the verification deadline.",
        );
      },
      { timeout: 6_000 },
    );
  } catch (error) {
    await pending?.catch(() => undefined);
    throw error;
  }
  assert.ok(pending, "The overlapping receipt requests did not start.");
  return pending;
}

test(
  "Phase 2 purchasing and receiving against PostgreSQL",
  { timeout: 180_000 },
  async (t) => {
    const db = new Database(readLocalMigrationUrl());
    t.after(() => db.$disconnect());
    const run = randomBytes(5).toString("hex");
    const a = await account(db, run, "a", "OWNER");
    const b = await account(db, run, "b", "OWNER");
    const admin = await account(db, run, "a", "ADMIN");
    const manager = await account(db, run, "a", "INVENTORY_MANAGER");
    const viewer = await account(db, run, "a", "VIEWER");
    const operator = await account(db, run, "a", "ORDER_OPERATOR");
    const supplierA = await createRow("suppliers", a, {
      name: "North 50% Supplier " + run,
    });
    const warehouseA = await createRow("warehouses", a, {
      name: "North Warehouse " + run,
    });
    const reserveWarehouseA = await createRow("warehouses", a, {
      name: "North Annex " + run,
    });
    const productA = await createRow("products", a, {
      name: "North Components " + run,
    });
    const skuA = await createSku(a, productA, "NORTH-A");
    const skuA2 = await createSku(a, productA, "NORTH-B");
    const supplierB = await createRow("suppliers", b, {
      name: "South Supplier " + run,
    });
    const warehouseB = await createRow("warehouses", b, {
      name: "South Warehouse " + run,
    });
    const productB = await createRow("products", b, {
      name: "South Components " + run,
    });
    const skuB = await createSku(b, productB, "SOUTH-A");
    const baseA = { supplierId: supplierA.id, warehouseId: warehouseA.id };
    const baseB = { supplierId: supplierB.id, warehouseId: warehouseB.id };
    const sourceA = {
      ...baseA,
      lines: [{ skuId: skuA.id, orderedQuantity: 5 }],
    };
    const sourceB = {
      ...baseB,
      lines: [{ skuId: skuB.id, orderedQuantity: 2 }],
    };

    await request(orders, 401);
    await request("/stock/balances", 401);
    await request("/stock/movements", 401);
    const original = (await drafts(admin, sourceA)).data;
    assert.match(original.number, /^PO-[0-9A-F]+$/);
    assert.equal(original.status, "DRAFT");
    assert.deepEqual(original.supplier, {
      id: supplierA.id,
      name: supplierA.name,
    });
    assert.deepEqual(original.warehouse, {
      id: warehouseA.id,
      name: warehouseA.name,
    });
    const revisedDraft = {
      ...sourceA,
      currency: "usd",
      lines: [
        { skuId: skuA.id, orderedQuantity: 5, unitCostMinor: 0 },
        { skuId: skuA2.id, orderedQuantity: 7, unitCostMinor: 1_250 },
      ],
    };
    const main = (
      await request<Order>(orderPath(original.id), 200, {
        method: "PATCH",
        session: manager,
        body: revisedDraft,
      })
    ).data;
    assert.equal(main.status, "DRAFT");
    assert.equal(main.number, original.number);
    assert.equal(main.currency, "USD");
    assert.equal(main.lines.length, 2);
    assert.ok(main.lines.every((line) => line.receivedQuantity === 0));
    assert.ok(main.lines.every((line) => line.id !== original.lines[0].id));
    assert.equal(
      main.lines.find((line) => line.skuId === skuA.id)?.unitCostMinor,
      0,
    );
    assert.equal(
      main.lines.find((line) => line.skuId === skuA2.id)?.unitCostMinor,
      1_250,
    );
    await receive(a, main, "draft-receipt", [quantity(main, skuA.id, 1)], 409);
    assert.equal(
      (await transition(manager, main.id, "submit")).data.status,
      "SUBMITTED",
    );
    await transition(a, main.id, "submit", 409);
    await request(orderPath(main.id), 409, {
      method: "PATCH",
      session: a,
      body: sourceA,
    });

    for (const initial of ["DRAFT", "SUBMITTED"]) {
      const draft = (await drafts(a, sourceA)).data;
      if (initial === "SUBMITTED") await transition(a, draft.id, "submit");
      assert.equal(
        (await transition(a, draft.id, "cancel")).data.status,
        "CANCELLED",
      );
      await transition(a, draft.id, "cancel", 409);
      await transition(a, draft.id, "submit", 409);
      await receive(
        a,
        draft,
        "cancelled-" + initial,
        [quantity(draft, skuA.id, 1)],
        409,
      );
    }

    const filtered = (
      await request<Page<OrderSummary>>(
        orders + "?status=SUBMITTED&q=%25&limit=1&page=1",
        200,
        { session: a },
      )
    ).data;
    assert.equal(filtered.page, 1);
    assert.equal(filtered.limit, 1);
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0]?.id, main.id);
    assert.ok(!Object.hasOwn(filtered.items[0], "lines"));
    for (const query of [
      "?page=0",
      "?limit=101",
      "?status=invalid",
      "?status=draft",
      "?warehouseId=invalid",
    ]) {
      await request(orders + query, 400, { session: a });
    }
    t.diagnostic(
      "Purchase orders passed stable numbering, draft replacement, minor-unit costs, filtering, submission and cancellation checks.",
    );

    const foreign = await submitted(b, sourceB);
    const another = await submitted(a, sourceA);
    const beforeA = await snapshot(db, a.organizationId);
    const beforeB = await snapshot(db, b.organizationId);
    await request(orderPath(main.id, "/receipts"), 401);
    await request(orderPath(main.id), 404, { session: b });
    await request(orderPath(main.id, "/receipts"), 404, { session: b });
    await request(orderPath(main.id), 404, {
      method: "PATCH",
      session: b,
      body: sourceB,
    });
    await transition(b, main.id, "submit", 404);
    await transition(b, main.id, "cancel", 404);
    await receive(b, main, "foreign-order", [quantity(main, skuA.id, 1)], 404);
    const foreignSearch = await request<Page<OrderSummary>>(
      orders + "?q=" + main.number,
      200,
      { session: b },
    );
    assert.equal(foreignSearch.data.total, 0);
    const ownWarehouse = await request<Page<OrderSummary>>(
      orders + "?status=SUBMITTED&warehouseId=" + warehouseB.id,
      200,
      { session: b },
    );
    assert.deepEqual(
      ownWarehouse.data.items.map(({ id }) => id),
      [foreign.id],
    );
    const foreignWarehouse = await request<Page<OrderSummary>>(
      orders + "?status=SUBMITTED&warehouseId=" + warehouseA.id,
      200,
      { session: b },
    );
    assert.equal(foreignWarehouse.data.total, 0);
    for (const session of [viewer, operator]) {
      await request(orders, 200, { session });
      await request(orderPath(main.id), 200, { session });
      await request(orderPath(main.id, "/receipts"), 200, { session });
      await request("/stock/balances", 200, { session });
      await request("/stock/movements", 200, { session });
      await drafts(session, sourceA, 403);
      await request(orderPath(main.id), 403, {
        method: "PATCH",
        session,
        body: sourceA,
      });
      await transition(session, main.id, "submit", 403);
      await transition(session, main.id, "cancel", 403);
      await receive(
        session,
        main,
        "forbidden-receipt",
        [quantity(main, skuA.id, 1)],
        403,
      );
    }
    for (const foreignDraft of [
      { ...sourceA, supplierId: supplierB.id },
      { ...sourceA, warehouseId: warehouseB.id },
      { ...sourceA, lines: [{ skuId: skuB.id, orderedQuantity: 5 }] },
    ]) {
      await drafts(a, foreignDraft, 404);
    }
    for (const invalidDraft of [
      { ...sourceA, lines: [] },
      { ...sourceA, lines: Array.from({ length: 51 }, () => sourceA.lines[0]) },
      {
        ...sourceA,
        lines: [
          { skuId: skuA.id, orderedQuantity: 1 },
          { skuId: skuA.id.toUpperCase(), orderedQuantity: 2 },
        ],
      },
      { ...sourceA, lines: [{ skuId: skuA.id, orderedQuantity: 0 }] },
      { ...sourceA, lines: [{ skuId: skuA.id, orderedQuantity: 1.5 }] },
      {
        ...sourceA,
        lines: [{ skuId: skuA.id, orderedQuantity: maxOrderQuantity + 1 }],
      },
      {
        ...sourceA,
        lines: [{ skuId: skuA.id, orderedQuantity: 1, unitCostMinor: 0 }],
      },
      { ...sourceA, currency: "zzz" },
      {
        ...sourceA,
        currency: "USD",
        lines: [{ skuId: skuA.id, orderedQuantity: 1, unitCostMinor: 0.5 }],
      },
      {
        ...sourceA,
        currency: "USD",
        lines: [{ skuId: skuA.id, orderedQuantity: 1, unitCostMinor: -1 }],
      },
      {
        ...sourceA,
        currency: "USD",
        lines: [
          {
            skuId: skuA.id,
            orderedQuantity: 1,
            unitCostMinor: maxOrderQuantity + 1,
          },
        ],
      },
    ]) {
      await drafts(a, invalidDraft, 400);
    }
    const validLine = quantity(main, skuA.id, 1);
    const validLines = [validLine];
    await receive(a, main, undefined, validLines, 400);
    await receive(a, main, "bad key", validLines, 400);
    await receive(a, main, "bad-receipt", [], 400);
    await receive(a, main, "duplicate-line", [validLine, validLine], 400);
    for (const invalid of [0, 0.5, maxOrderQuantity + 1]) {
      await receive(
        a,
        main,
        "invalid-quantity",
        [{ ...validLine, quantity: invalid }],
        400,
      );
    }
    await receive(
      a,
      main,
      "wrong-order-line",
      [quantity(another, skuA.id, 1)],
      409,
    );
    await receive(
      a,
      main,
      "too-many-units",
      [validLine, quantity(main, skuA2.id, 8)],
      409,
    );
    await receive(a, main, "foreign-origin", validLines, 403, {
      from: "https://outside.example.invalid",
    });
    await receive(a, main, "missing-origin", validLines, 403, { from: null });
    await receive(a, main, "stale-organization", validLines, 409, {
      expectedOrganization: b.organizationId,
    });
    await receive(a, main, "missing-organization", validLines, 409, {
      expectedOrganization: null,
    });
    assert.deepEqual(await snapshot(db, a.organizationId), beforeA);
    assert.deepEqual(await snapshot(db, b.organizationId), beforeB);
    t.diagnostic(
      "Tenant isolation, role restrictions, input validation, organization preconditions and origin checks left both organizations unchanged.",
    );

    const inactiveSupplier = await createRow("suppliers", a, {
      name: "Archived fixture supplier",
    });
    const inactiveWarehouse = await createRow("warehouses", a, {
      name: "Archived fixture warehouse",
    });
    const inactiveSku = await createSku(a, productA, "ARCHIVE-SKU");
    const inactiveReferences = [
      {
        resource: "suppliers",
        id: inactiveSupplier.id,
        body: { ...sourceA, supplierId: inactiveSupplier.id },
      },
      {
        resource: "warehouses",
        id: inactiveWarehouse.id,
        body: { ...sourceA, warehouseId: inactiveWarehouse.id },
      },
      {
        resource: "skus",
        id: inactiveSku.id,
        body: {
          ...baseA,
          lines: [{ skuId: inactiveSku.id, orderedQuantity: 1 }],
        },
      },
    ];
    for (const { resource, id, body } of inactiveReferences) {
      const active = await submitted(a, body);
      const draft = (await drafts(a, body)).data;
      const archivePath = "/" + resource + "/" + id + "/archive";
      const beforeBlockedArchive = await snapshot(db, a.organizationId);
      await request(archivePath, 409, { method: "POST", session: a, body: {} });
      const { data: reference } = await request<{ archivedAt: string | null }>(
        "/" + resource + "/" + id,
        200,
        { session: a },
      );
      assert.equal(reference.archivedAt, null);
      assert.deepEqual(
        await snapshot(db, a.organizationId),
        beforeBlockedArchive,
      );
      assert.equal(
        (await transition(a, active.id, "cancel")).data.status,
        "CANCELLED",
      );
      await request(archivePath, 200, { method: "POST", session: a, body: {} });
      const before = await snapshot(db, a.organizationId);
      await drafts(a, body, 409);
      await request(orderPath(draft.id), 409, {
        method: "PATCH",
        session: a,
        body,
      });
      await transition(a, draft.id, "submit", 409);
      assert.deepEqual(await snapshot(db, a.organizationId), before);
      assert.equal(
        (await transition(a, draft.id, "cancel")).data.status,
        "CANCELLED",
      );
    }
    t.diagnostic(
      "Open purchase orders blocked archival of their supplier, warehouse and SKU. Archived references then blocked creating, editing and submitting drafts. Draft cancellation remained available.",
    );

    const firstLines = [
      quantity(main, skuA.id, 2),
      quantity(main, skuA2.id, 3),
    ];
    const firstKey = "partial-start";
    const first = (await receive(manager, main, firstKey, firstLines)).data;
    assert.equal(first.purchaseOrderId, main.id);
    assert.equal(first.lines.length, 2);
    const partial = await detail(a, main);
    assert.equal(partial.status, "PARTIALLY_RECEIVED");
    assert.equal(
      partial.lines.find((line) => line.skuId === skuA.id)?.receivedQuantity,
      2,
    );
    assert.equal(
      partial.lines.find((line) => line.skuId === skuA2.id)?.receivedQuantity,
      3,
    );
    const beforeReplay = await snapshot(db, a.organizationId);
    assert.deepEqual(
      (await receive(a, main, firstKey, [...firstLines].reverse(), 200)).data,
      first,
    );
    await receive(a, main, firstKey, [validLine], 409);
    await receive(a, another, firstKey, [quantity(another, skuA.id, 2)], 409);
    await transition(a, main.id, "cancel", 409);
    assert.deepEqual(await snapshot(db, a.organizationId), beforeReplay);
    const independent = (
      await receive(b, foreign, firstKey, [quantity(foreign, skuB.id, 2)])
    ).data;
    assert.notEqual(independent.id, first.id);
    assert.equal((await detail(b, foreign)).status, "RECEIVED");
    await receive(admin, main, "partial-middle", [quantity(main, skuA.id, 2)]);
    assert.equal((await detail(a, main)).status, "PARTIALLY_RECEIVED");
    await receive(a, main, "partial-final", [
      quantity(main, skuA.id, 1),
      quantity(main, skuA2.id, 4),
    ]);
    const received = await detail(a, main);
    assert.equal(received.status, "RECEIVED");
    assert.ok(
      received.lines.every(
        (line) => line.receivedQuantity === line.orderedQuantity,
      ),
    );
    assert.deepEqual(
      (await receive(a, main, firstKey, firstLines, 200)).data,
      first,
    );
    await receive(a, main, "already-received", validLines, 409);
    await transition(a, main.id, "cancel", 409);
    const history = (
      await request<Page<Receipt>>(
        orderPath(main.id, "/receipts?limit=2&page=2"),
        200,
        { session: viewer },
      )
    ).data;
    assert.equal(history.total, 3);
    assert.equal(history.items.length, 1);
    assert.equal(history.items[0].id, first.id);
    const postedAudit = await db.auditRecord.count({
      where: {
        organizationId: a.organizationId,
        action: "goods_receipt.create",
        entityId: first.id,
      },
    });
    assert.equal(postedAudit, 1);
    t.diagnostic(
      "Three cumulative receipts completed one order. Canonical replay returned the original receipt, conflicts were atomic, and the same key worked independently in the second organization.",
    );

    const over = await submitted(a, sourceA);
    const contenders = await overlappingOrderRequests(
      db,
      a.organizationId,
      over.id,
      () =>
        Promise.all([
          receive(
            a,
            over,
            "concurrent-over-first",
            [quantity(over, skuA.id, 4)],
            [201, 409],
          ),
          receive(
            manager,
            over,
            "concurrent-over-second",
            [quantity(over, skuA.id, 4)],
            [201, 409],
          ),
        ]),
    );
    assert.deepEqual(contenders.map(({ status }) => status).sort(), [201, 409]);
    const overAfter = await detail(a, over);
    assert.equal(overAfter.status, "PARTIALLY_RECEIVED");
    assert.equal(overAfter.lines[0].receivedQuantity, 4);
    assert.equal(
      await db.goodsReceipt.count({
        where: { organizationId: a.organizationId, purchaseOrderId: over.id },
      }),
      1,
    );
    await transition(a, over.id, "cancel", 409);

    const duplicate = await submitted(a, {
      ...sourceA,
      lines: [{ skuId: skuA.id, orderedQuantity: 1 }],
    });
    const duplicateLines = [quantity(duplicate, skuA.id, 1)];
    const retries = await Promise.all([
      receive(a, duplicate, "concurrent-duplicate", duplicateLines, [200, 201]),
      receive(
        admin,
        duplicate,
        "concurrent-duplicate",
        duplicateLines,
        [200, 201],
      ),
    ]);
    assert.deepEqual(retries.map(({ status }) => status).sort(), [200, 201]);
    assert.deepEqual(retries[0].data, retries[1].data);
    assert.equal(
      await db.goodsReceipt.count({
        where: {
          organizationId: a.organizationId,
          purchaseOrderId: duplicate.id,
        },
      }),
      1,
    );
    assert.equal(
      await db.auditRecord.count({
        where: {
          organizationId: a.organizationId,
          entityId: retries[0].data.id,
        },
      }),
      1,
    );

    const annex = { ...baseA, warehouseId: reserveWarehouseA.id };
    const annexFirst = await submitted(a, {
      ...annex,
      lines: [{ skuId: skuA.id, orderedQuantity: 2 }],
    });
    const annexSecond = await submitted(a, {
      ...annex,
      lines: [{ skuId: skuA.id, orderedQuantity: 3 }],
    });
    await Promise.all([
      receive(a, annexFirst, "concurrent-stock-first", [
        quantity(annexFirst, skuA.id, 2),
      ]),
      receive(admin, annexSecond, "concurrent-stock-second", [
        quantity(annexSecond, skuA.id, 3),
      ]),
    ]);
    const stock = (
      await request<Page<Balance>>(
        "/stock/balances?warehouseId=" +
          reserveWarehouseA.id +
          "&skuId=" +
          skuA.id +
          "&q=Annex",
        200,
        { session: viewer },
      )
    ).data;
    assert.equal(stock.total, 1);
    assert.equal(stock.items[0].onHand, 5);
    assert.equal(stock.items[0].reserved, 0);
    assert.equal(stock.items[0].available, 5);
    const mainStock = (
      await request<Page<Balance>>(
        "/stock/balances?warehouseId=" + warehouseA.id + "&skuId=" + skuA.id,
        200,
        { session: a },
      )
    ).data;
    assert.equal(mainStock.items[0].onHand, 10);
    const movementPage = (
      await request<Page<Movement>>(
        "/stock/movements?warehouseId=" +
          reserveWarehouseA.id +
          "&skuId=" +
          skuA.id +
          "&limit=1",
        200,
        { session: operator },
      )
    ).data;
    assert.equal(movementPage.total, 2);
    assert.equal(movementPage.items.length, 1);
    assert.equal(movementPage.items[0].type, "RECEIPT");
    assert.ok(
      [annexFirst.id, annexSecond.id].includes(
        movementPage.items[0].receiptLine.purchaseOrderId,
      ),
    );
    for (const path of ["/stock/balances", "/stock/movements"]) {
      const outside = await request<Page<unknown>>(
        path + "?warehouseId=" + reserveWarehouseA.id + "&skuId=" + skuA.id,
        200,
        { session: b },
      );
      assert.equal(outside.data.total, 0);
      await request(path + "?warehouseId=invalid", 400, { session: b });
      await request(path + "?limit=101", 400, { session: b });
    }
    t.diagnostic(
      "PostgreSQL observed two overlapping receipt requests waiting on one order. One over-receipt failed, duplicate submission produced one receipt, and distinct orders added five units to one warehouse balance without affecting the other warehouse.",
    );

    const overflowSkus = [
      await createSku(a, productA, "ROLLBACK-A"),
      await createSku(a, productA, "ROLLBACK-B"),
    ].sort((left, right) => (left.id < right.id ? -1 : 1));
    const [firstSku, overflowSku] = overflowSkus;
    for (const attempt of [1, 2]) {
      const seed = await submitted(a, {
        ...baseA,
        lines: [{ skuId: overflowSku.id, orderedQuantity: maxOrderQuantity }],
      });
      await receive(a, seed, "rollback-seed-" + attempt, [
        quantity(seed, overflowSku.id, maxOrderQuantity),
      ]);
    }
    const overflowBalance = await db.stockBalance.findFirstOrThrow({
      where: {
        organizationId: a.organizationId,
        warehouseId: warehouseA.id,
        skuId: overflowSku.id,
      },
    });
    assert.equal(overflowBalance.onHand, 2_000_000_000);
    const overflowOrder = await submitted(a, {
      ...baseA,
      lines: [
        { skuId: firstSku.id, orderedQuantity: 1 },
        { skuId: overflowSku.id, orderedQuantity: maxOrderQuantity },
      ],
    });
    const beforeOverflow = await snapshot(db, a.organizationId);
    const overflowKey = "atomic-overflow";
    const smaller = quantity(overflowOrder, firstSku.id, 1);
    await receive(
      a,
      overflowOrder,
      overflowKey,
      [quantity(overflowOrder, overflowSku.id, maxOrderQuantity), smaller],
      409,
    );
    assert.deepEqual(await snapshot(db, a.organizationId), beforeOverflow);
    await receive(a, overflowOrder, overflowKey, [smaller]);
    assert.equal((await detail(a, overflowOrder)).status, "PARTIALLY_RECEIVED");
    t.diagnostic(
      "A real integer overflow on the later SKU rolled back the receipt, ledger, line progress and earlier stock writes. No audit entry persisted, and the failed idempotency key was available for a valid retry.",
    );

    await rejectsDatabaseWrite(
      db,
      "23503",
      (tx) => tx.$executeRaw`
    INSERT INTO purchase_orders (id, organization_id, number, supplier_id, warehouse_id, updated_at)
    VALUES (${randomUUID()}::uuid, ${a.organizationId}::uuid, ${"PO-" + run}, ${supplierB.id}::uuid, ${warehouseA.id}::uuid, now())
  `,
    );
    await rejectsDatabaseWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE purchase_order_lines
    SET received_quantity = ordered_quantity + 1
    WHERE id = ${main.lines[0].id}::uuid AND organization_id = ${a.organizationId}::uuid
  `,
    );
    await rejectsDatabaseWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE stock_balances SET reserved = on_hand + 1
    WHERE organization_id = ${a.organizationId}::uuid AND warehouse_id = ${warehouseA.id}::uuid AND sku_id = ${skuA.id}::uuid
  `,
    );
    await rejectsDatabaseWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE goods_receipts SET request_hash = request_hash
    WHERE organization_id = ${a.organizationId}::uuid AND id = ${first.id}::uuid
  `,
    );
    await rejectsDatabaseWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE goods_receipt_lines SET quantity = quantity
    WHERE organization_id = ${a.organizationId}::uuid AND id = ${first.lines[0].id}::uuid
  `,
    );
    await rejectsDatabaseWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE stock_movements SET quantity = quantity
    WHERE organization_id = ${a.organizationId}::uuid AND receipt_line_id = ${first.lines[0].id}::uuid
  `,
    );
    for (const { organizationId } of [a, b]) {
      const balances = await db.stockBalance.findMany({
        where: { organizationId },
      });
      const tally = await db.$queryRaw<
        { warehouseId: string; skuId: string; total: bigint }[]
      >`
      SELECT warehouse_id AS "warehouseId", sku_id AS "skuId", SUM(quantity)::bigint AS total
      FROM stock_movements WHERE organization_id = ${organizationId}::uuid
      GROUP BY warehouse_id, sku_id
    `;
      assert.equal(balances.length, tally.length);
      for (const balance of balances) {
        const total = tally.find(
          ({ warehouseId, skuId }) =>
            warehouseId === balance.warehouseId && skuId === balance.skuId,
        )?.total;
        assert.equal(total, BigInt(balance.onHand));
        assert.equal(balance.reserved, 0);
      }
    }
    t.diagnostic(
      "Direct PostgreSQL writes were rejected by the tenant FK, quantity checks and immutability triggers. Every balance in both organizations equaled its grouped SQL ledger sum.",
    );
  },
);
