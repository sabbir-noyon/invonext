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
const sales = "/sales-orders";

type Session = { cookie: string; organizationId: string; userId: string };
type Reference = { id: string; name: string };
type Draft = {
  warehouseId: string;
  lines: { skuId: string; orderedQuantity: number }[];
};
type OrderSummary = {
  id: string;
  number: string;
  status: string;
  warehouseId: string;
  warehouse: Reference;
};
type Order = OrderSummary & {
  lines: {
    id: string;
    sku: Reference & { code: string };
    orderedQuantity: number;
    availableQuantity: number;
  }[];
};
type Page<T> = { items: T[]; page: number; limit: number; total: number };
type Event = {
  id: string;
  action: string;
  salesOrderId: string;
  fromStatus: string;
  toStatus: string;
  createdAt: string;
};
type Movement = {
  type: "RECEIPT" | "FULFILLMENT";
  quantity: number;
  receiptLine: unknown;
  fulfillmentReservation: { id: string; salesOrderId: string } | null;
};
type Action = "reserve" | "fulfill" | "cancel";
type Options = {
  method?: "POST" | "PATCH";
  session?: Session;
  body?: object;
  key?: string;
  from?: string | null;
  organization?: string | null;
  contentType?: string;
};
type Transaction = Prisma.TransactionClient;

async function request<T>(
  path: string,
  expected: number | readonly number[],
  options: Options = {},
) {
  const {
    method,
    session,
    body,
    key,
    from = origin,
    organization,
    contentType = "application/json",
  } = options;
  const headers: Record<string, string> = {};
  if (session) headers.Cookie = session.cookie;
  if (method) {
    if (from !== null) headers.Origin = from;
    headers["Content-Type"] = contentType;
    const selected =
      organization === undefined ? session?.organizationId : organization;
    if (selected) headers["X-InvoNext-Organization"] = selected;
    if (key !== undefined) headers["Idempotency-Key"] = key;
  }
  const response = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const allowed = typeof expected === "number" ? [expected] : expected;
  assert.ok(
    allowed.includes(response.status),
    `${method ?? "GET"} ${path} returned ${response.status}, expected ${allowed.join(" or ")}`,
  );
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  return {
    status: response.status,
    data: (await response.json()) as T,
    cookie: response.headers.getSetCookie()[0],
  };
}

async function account(
  db: Database,
  run: string,
  site: "a" | "b",
  role: Role,
): Promise<Session> {
  const email = `p3-${role.toLowerCase()}-${site}-${run}@example.invalid`;
  const password = randomBytes(24).toString("base64url");
  const ids = await provisionAccount(db, {
    email,
    password,
    role,
    name: "Sample " + role,
    slug: `p3-${run}-${site}`,
    organizationName: `Fictional orders ${site} ${run}`,
  });
  const signedIn = await request<{
    user: { id: string };
    organization: { id: string };
    role: Role;
  }>("/auth/sign-in", 200, { method: "POST", body: { email, password } });
  assert.equal(signedIn.data.user.id, ids.userId);
  assert.equal(signedIn.data.organization.id, ids.organizationId);
  assert.equal(signedIn.data.role, role);
  const cookie = signedIn.cookie?.split(";", 1)[0];
  assert.ok(
    cookie && /^invonext_session=[A-Za-z0-9_-]{43}$/.test(cookie),
    "Local session cookie is missing.",
  );
  return { ...ids, cookie };
}

async function create<T extends Reference>(
  resource: string,
  session: Session,
  body: object,
): Promise<T> {
  return (
    await request<T>("/" + resource, 201, { method: "POST", session, body })
  ).data;
}

function item(id: string, suffix = "") {
  return sales + "/" + id + suffix;
}

async function draft(
  session: Session,
  warehouseId: string,
  lines: Draft["lines"],
): Promise<Order> {
  return (
    await request<Order>(sales, 201, {
      method: "POST",
      session,
      body: { warehouseId, lines },
    })
  ).data;
}

async function detail(session: Session, id: string): Promise<Order> {
  return (await request<Order>(item(id), 200, { session })).data;
}

function action(
  session: Session,
  order: Order,
  name: Action,
  key: string | undefined,
  status: number | readonly number[] = 200,
  options: Options = {},
) {
  return request<Event>(item(order.id, "/" + name), status, {
    body: {},
    ...options,
    method: "POST",
    session,
    key,
  });
}

async function preparedReceipt(
  session: Session,
  supplierId: string,
  warehouseId: string,
  skuId: string,
  quantity: number,
) {
  const order = (
    await request<{ id: string; lines: { id: string }[] }>(
      "/purchase-orders",
      201,
      {
        method: "POST",
        session,
        body: {
          supplierId,
          warehouseId,
          lines: [{ skuId, orderedQuantity: quantity }],
        },
      },
    )
  ).data;
  await request("/purchase-orders/" + order.id + "/submit", 200, {
    method: "POST",
    session,
    body: {},
  });
  return (key: string) =>
    request("/purchase-orders/" + order.id + "/receipts", 201, {
      method: "POST",
      session,
      key,
      body: { lines: [{ purchaseOrderLineId: order.lines[0].id, quantity }] },
    });
}

async function seed(
  session: Session,
  supplierId: string,
  warehouseId: string,
  skuId: string,
  quantity: number,
  key: string,
) {
  await (
    await preparedReceipt(session, supplierId, warehouseId, skuId, quantity)
  )(key);
}

function snapshot(db: Database, organizationId: string) {
  const where = { organizationId };
  const orderBy = { id: "asc" as const };
  return db.$transaction(
    [
      db.salesOrder.findMany({ where, orderBy }),
      db.salesOrderLine.findMany({ where, orderBy }),
      db.salesReservation.findMany({ where, orderBy }),
      db.salesOrderEvent.findMany({ where, orderBy }),
      db.stockBalance.findMany({
        where,
        orderBy: [{ warehouseId: "asc" }, { skuId: "asc" }],
      }),
      db.stockMovement.findMany({ where, orderBy }),
      db.auditRecord.findMany({ where, orderBy }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
}

async function expectStock(
  db: Database,
  organizationId: string,
  warehouseId: string,
  skuId: string,
  onHand: number,
  reserved: number,
) {
  const stock = await db.stockBalance.findFirstOrThrow({
    where: { organizationId, warehouseId, skuId },
    select: { onHand: true, reserved: true },
  });
  assert.deepEqual(stock, { onHand, reserved });
}

function lockStock(
  tx: Transaction,
  organizationId: string,
  warehouseId: string,
  skuId: string,
) {
  return tx.$queryRaw`
    SELECT sku_id FROM stock_balances
    WHERE organization_id = ${organizationId}::uuid AND warehouse_id = ${warehouseId}::uuid
      AND sku_id = ${skuId}::uuid FOR UPDATE
  `;
}

async function overlap<T>(
  db: Database,
  lock: (tx: Transaction) => Promise<unknown>,
  queryPattern: string,
  send: () => Promise<T>,
): Promise<T> {
  let pending: Promise<T> | undefined;
  try {
    await db.$transaction(
      async (tx) => {
        await lock(tx);
        pending = send();
        void pending.catch(() => undefined);
        const deadline = performance.now() + 2_500;
        while (performance.now() < deadline) {
          const [waits] = await db.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE ${queryPattern}
        `;
          if (waits.count >= 2n) return;
          await delay(30);
        }
        throw new Error(
          "Both HTTP requests did not reach the expected PostgreSQL lock.",
        );
      },
      { timeout: 6_000 },
    );
  } catch (error) {
    await pending?.catch(() => undefined);
    throw error;
  }
  assert.ok(pending, "Concurrent requests did not start.");
  return pending;
}

function rejectsWrite(
  db: Database,
  state: string,
  write: (tx: Transaction) => Promise<unknown>,
) {
  return assert.rejects(
    db.$transaction(async (tx) => {
      await write(tx);
      throw new Error(
        "The verification statement unexpectedly succeeded and was rolled back.",
      );
    }),
    (error) => {
      if (
        typeof error !== "object" ||
        !error ||
        !("code" in error) ||
        error.code !== "P2010"
      )
        return false;
      const meta = (
        error as {
          meta?: {
            code?: string;
            driverAdapterError?: { cause?: { originalCode?: string } };
          };
        }
      ).meta;
      return (
        (meta?.driverAdapterError?.cause?.originalCode ?? meta?.code) === state
      );
    },
  );
}

test(
  "Phase 3 whole-order stock lifecycle against PostgreSQL",
  { timeout: 180_000 },
  async (t) => {
    const db = new Database(readLocalMigrationUrl());
    t.after(() => db.$disconnect());
    const run = randomBytes(5).toString("hex");
    const a = await account(db, run, "a", "OWNER");
    const b = await account(db, run, "b", "OWNER");
    const admin = await account(db, run, "a", "ADMIN");
    const operator = await account(db, run, "a", "ORDER_OPERATOR");
    const manager = await account(db, run, "a", "INVENTORY_MANAGER");
    const viewer = await account(db, run, "a", "VIEWER");
    const warehouse = await create("warehouses", a, {
      name: "North Annex 50% " + run,
    });
    const spare = await create("warehouses", a, { name: "North Spare " + run });
    const supplier = await create("suppliers", a, {
      name: "North Supplier " + run,
    });
    const product = await create("products", a, {
      name: "North Product " + run,
    });
    const foreignWarehouse = await create("warehouses", b, {
      name: "South Warehouse " + run,
    });
    const foreignSupplier = await create("suppliers", b, {
      name: "South Supplier " + run,
    });
    const foreignProduct = await create("products", b, {
      name: "South Product " + run,
    });
    const makeSku = (session: Session, productId: string, code: string) =>
      create("skus", session, { name: "Sample " + code, productId, code });
    const core = await makeSku(a, product.id, "CORE");
    const foreign = await makeSku(b, foreignProduct.id, "CORE");
    await seed(a, supplier.id, warehouse.id, core.id, 10, "stock-core-initial");
    await seed(
      b,
      foreignSupplier.id,
      foreignWarehouse.id,
      foreign.id,
      10,
      "stock-core-initial",
    );

    const original = await draft(operator, spare.id, [
      { skuId: core.id, orderedQuantity: 1 },
    ]);
    assert.match(original.number, /^SO-[0-9A-F]+$/);
    assert.equal(original.lines[0].availableQuantity, 0);
    const input = {
      warehouseId: warehouse.id,
      lines: [{ skuId: core.id, orderedQuantity: 2 }],
    };
    const order = (
      await request<Order>(item(original.id), 200, {
        method: "PATCH",
        session: admin,
        body: input,
      })
    ).data;
    assert.equal(order.number, original.number);
    assert.equal(order.status, "DRAFT");
    assert.notEqual(order.lines[0].id, original.lines[0].id);
    assert.equal(order.lines[0].availableQuantity, 10);
    assert.deepEqual(order.warehouse, {
      id: warehouse.id,
      name: warehouse.name,
    });
    const found = (
      await request<Page<OrderSummary>>(
        sales +
          "?q=%25&status=DRAFT&warehouseId=" +
          warehouse.id +
          "&limit=1&page=1",
        200,
        { session: manager },
      )
    ).data;
    assert.equal(found.total, 1);
    assert.equal(found.items[0]?.id, order.id);
    assert.ok(!Object.hasOwn(found.items[0], "lines"));
    for (const invalid of [
      "?status=received",
      "?warehouseId=wrong",
      "?page=0",
      "?limit=101",
    ]) {
      await request(sales + invalid, 400, { session: a });
    }

    const beforeA = await snapshot(db, a.organizationId);
    const beforeB = await snapshot(db, b.organizationId);
    await request(sales, 401);
    await request(item(order.id), 401);
    await request(item(order.id, "/history"), 401);
    await request(item(order.id), 404, { session: b });
    await request(item(order.id, "/history"), 404, { session: b });
    await request(item(order.id), 404, {
      method: "PATCH",
      session: b,
      body: {
        warehouseId: foreignWarehouse.id,
        lines: [{ skuId: foreign.id, orderedQuantity: 1 }],
      },
    });
    for (const name of ["reserve", "fulfill", "cancel"] as const) {
      await action(b, order, name, "cross-tenant-" + name, 404);
    }
    const foreignPage = (
      await request<Page<OrderSummary>>(sales + "?q=" + order.number, 200, {
        session: b,
      })
    ).data;
    assert.equal(foreignPage.total, 0);
    for (const session of [manager, viewer]) {
      await request(sales, 200, { session });
      await request(item(order.id), 200, { session });
      await request(item(order.id, "/history"), 200, { session });
      await request(sales, 403, { method: "POST", session, body: input });
      await request(item(order.id), 403, {
        method: "PATCH",
        session,
        body: input,
      });
      for (const name of ["reserve", "fulfill", "cancel"] as const) {
        await action(session, order, name, "forbidden-" + name, 403);
      }
    }
    for (const body of [
      { ...input, warehouseId: foreignWarehouse.id },
      { ...input, lines: [{ skuId: foreign.id, orderedQuantity: 1 }] },
    ]) {
      await request(sales, 404, { method: "POST", session: a, body });
      await request(item(order.id), 404, { method: "PATCH", session: a, body });
    }
    for (const lines of [
      [],
      Array.from({ length: 51 }, () => input.lines[0]),
      [input.lines[0], { ...input.lines[0], skuId: core.id.toUpperCase() }],
      ...[0, 0.5, 1_000_000_001].map((orderedQuantity) => [
        { skuId: core.id, orderedQuantity },
      ]),
    ]) {
      await request(sales, 400, {
        method: "POST",
        session: a,
        body: { ...input, lines },
      });
    }
    await request(sales, 400, {
      method: "POST",
      session: a,
      body: { ...input, organizationId: b.organizationId },
    });
    await action(a, order, "reserve", undefined, 400);
    await action(a, order, "reserve", "bad key", 400);
    await action(a, order, "reserve", "bad-body", 400, {
      body: { quantity: 2 },
    });
    await action(a, order, "reserve", "bad-origin", 403, {
      from: "https://outside.example.invalid",
    });
    await action(a, order, "reserve", "missing-origin", 403, { from: null });
    await action(a, order, "reserve", "bad-content-type", 415, {
      contentType: "text/plain",
    });
    await action(a, order, "reserve", "bad-organization", 409, {
      organization: b.organizationId,
    });
    await action(a, order, "reserve", "missing-organization", 409, {
      organization: null,
    });
    await action(a, order, "fulfill", "draft-fulfillment", 409);
    assert.deepEqual(await snapshot(db, a.organizationId), beforeA);
    assert.deepEqual(await snapshot(db, b.organizationId), beforeB);
    t.diagnostic(
      "Draft creation, replacement, filters and read availability passed. Two-tenant access checks, all five roles, invalid inputs and origin checks preserved both organizations' state.",
    );

    const seven = await draft(a, warehouse.id, [
      { skuId: core.id, orderedQuantity: 7 },
    ]);
    const six = await draft(admin, warehouse.id, [
      { skuId: core.id, orderedQuantity: 6 },
    ]);
    const competing = [
      { order: seven, quantity: 7, session: a, key: "reserve-seven" },
      { order: six, quantity: 6, session: operator, key: "reserve-six" },
    ];
    const results = await overlap(
      db,
      (tx) => lockStock(tx, a.organizationId, warehouse.id, core.id),
      "%UPDATE stock_balances%",
      () =>
        Promise.all(
          competing.map((attempt) =>
            action(
              attempt.session,
              attempt.order,
              "reserve",
              attempt.key,
              [200, 409],
            ),
          ),
        ),
    );
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
    const winnerIndex = results.findIndex(({ status }) => status === 200);
    const winner = competing[winnerIndex];
    const loser = competing[1 - winnerIndex];
    const reservation = results[winnerIndex].data;
    assert.equal(reservation.action, "RESERVE");
    assert.equal(reservation.salesOrderId, winner.order.id);
    assert.equal(reservation.fromStatus, "DRAFT");
    assert.equal(reservation.toStatus, "RESERVED");
    assert.equal((await detail(a, winner.order.id)).status, "RESERVED");
    assert.equal((await detail(a, loser.order.id)).status, "DRAFT");
    const reservations = await db.salesReservation.findMany({
      where: {
        organizationId: a.organizationId,
        salesOrderId: { in: [seven.id, six.id] },
      },
      select: { salesOrderId: true, quantity: true },
    });
    assert.deepEqual(reservations, [
      { salesOrderId: winner.order.id, quantity: winner.quantity },
    ]);
    await expectStock(
      db,
      a.organizationId,
      warehouse.id,
      core.id,
      10,
      winner.quantity,
    );
    assert.equal(
      (await detail(a, winner.order.id)).lines[0].availableQuantity,
      10 - winner.quantity,
    );
    t.diagnostic(
      "PostgreSQL observed both HTTP reservations blocked on the ten-unit balance. Exactly one of seven or six was reserved, with its full quantity and no change to on-hand stock.",
    );

    const beforeReplay = await snapshot(db, a.organizationId);
    assert.deepEqual(
      (await action(admin, winner.order, "reserve", winner.key)).data,
      reservation,
    );
    await action(a, winner.order, "reserve", "another-reserve-key", 409);
    await action(a, winner.order, "fulfill", winner.key, 409);
    await action(a, loser.order, "reserve", winner.key, 409);
    await action(a, loser.order, "fulfill", "cannot-fulfill-loser", 409);
    await request(item(winner.order.id), 409, {
      method: "PATCH",
      session: a,
      body: input,
    });
    assert.deepEqual(await snapshot(db, a.organizationId), beforeReplay);
    const foreignOrder = await draft(b, foreignWarehouse.id, [
      { skuId: foreign.id, orderedQuantity: 1 },
    ]);
    const unrelated = (await action(b, foreignOrder, "reserve", winner.key))
      .data;
    assert.notEqual(unrelated.id, reservation.id);
    await expectStock(
      db,
      b.organizationId,
      foreignWarehouse.id,
      foreign.id,
      10,
      1,
    );

    const dispatch = (
      await action(operator, winner.order, "fulfill", "dispatch-winner")
    ).data;
    assert.equal(dispatch.fromStatus, "RESERVED");
    assert.equal(dispatch.toStatus, "FULFILLED");
    assert.equal((await detail(a, winner.order.id)).status, "FULFILLED");
    await expectStock(
      db,
      a.organizationId,
      warehouse.id,
      core.id,
      10 - winner.quantity,
      0,
    );
    const afterDispatch = await snapshot(db, a.organizationId);
    assert.deepEqual(
      (await action(a, winner.order, "fulfill", "dispatch-winner")).data,
      dispatch,
    );
    assert.deepEqual(
      (await action(a, winner.order, "reserve", winner.key)).data,
      reservation,
    );
    await action(a, winner.order, "fulfill", "second-fulfillment", 409);
    await action(a, winner.order, "cancel", "cannot-cancel-sent", 409);
    assert.deepEqual(await snapshot(db, a.organizationId), afterDispatch);
    const history = (
      await request<Page<Event>>(
        item(winner.order.id, "/history?limit=1&page=1"),
        200,
        { session: viewer },
      )
    ).data;
    const historyBack = (
      await request<Page<Event>>(
        item(winner.order.id, "/history?limit=1&page=2"),
        200,
        { session: manager },
      )
    ).data;
    assert.equal(history.total, 2);
    assert.equal(history.items.length, 1);
    assert.equal(historyBack.items.length, 1);
    assert.deepEqual(
      [history.items[0], historyBack.items[0]].map(({ id }) => id).sort(),
      [reservation.id, dispatch.id].sort(),
    );
    await request(item(winner.order.id, "/history?limit=101"), 400, {
      session: a,
    });
    const dispatchAudits = await db.auditRecord.findMany({
      where: {
        organizationId: a.organizationId,
        entityId: winner.order.id,
        action: { in: ["sales_order.reserve", "sales_order.fulfill"] },
      },
      select: { action: true, actorUserId: true },
      orderBy: { action: "asc" },
    });
    assert.deepEqual(dispatchAudits, [
      { action: "sales_order.fulfill", actorUserId: operator.userId },
      { action: "sales_order.reserve", actorUserId: winner.session.userId },
    ]);
    const coreMovements = (
      await request<Page<Movement>>(
        "/stock/movements?warehouseId=" + warehouse.id + "&skuId=" + core.id,
        200,
        { session: viewer },
      )
    ).data;
    assert.equal(coreMovements.total, 2);
    const physicalDebit = coreMovements.items.find(
      ({ type }) => type === "FULFILLMENT",
    );
    assert.ok(physicalDebit?.fulfillmentReservation);
    assert.equal(
      physicalDebit.fulfillmentReservation.salesOrderId,
      winner.order.id,
    );
    assert.equal(physicalDebit.quantity, winner.quantity);
    assert.equal(physicalDebit.receiptLine, null);
    const physicalCredit = coreMovements.items.find(
      ({ type }) => type === "RECEIPT",
    );
    assert.ok(physicalCredit?.receiptLine);
    assert.equal(physicalCredit.fulfillmentReservation, null);
    assert.equal(physicalCredit.quantity, 10);
    assert.equal(
      (
        await request<Page<Movement>>(
          "/stock/movements?skuId=" + core.id,
          200,
          { session: b },
        )
      ).data.total,
      0,
    );
    t.diagnostic(
      "Fulfillment debited physical and reserved stock once and recorded the immutable event, movement and actor audits. Replays and conflicts preserved state, including after fulfillment. The same key worked separately in organization B.",
    );

    const cancelledDraftStock = await snapshot(db, a.organizationId);
    const draftCancelled = (
      await action(operator, order, "cancel", "cancel-draft")
    ).data;
    assert.equal(draftCancelled.fromStatus, "DRAFT");
    assert.equal(draftCancelled.toStatus, "CANCELLED");
    assert.equal((await detail(a, order.id)).status, "CANCELLED");
    assert.deepEqual(
      (await action(operator, order, "cancel", "cancel-draft")).data,
      draftCancelled,
    );
    await action(a, order, "reserve", "reserve-cancelled-draft", 409);
    await action(a, order, "fulfill", "fulfill-cancelled-draft", 409);
    const afterDraftCancel = await snapshot(db, a.organizationId);
    assert.deepEqual(afterDraftCancel[4], cancelledDraftStock[4]);
    assert.deepEqual(afterDraftCancel[5], cancelledDraftStock[5]);
    assert.equal(
      await db.salesReservation.count({
        where: { organizationId: a.organizationId, salesOrderId: order.id },
      }),
      0,
    );

    const compatible = await makeSku(a, product.id, "COMPATIBLE");
    await seed(
      a,
      supplier.id,
      warehouse.id,
      compatible.id,
      10,
      "stock-compatible",
    );
    const first = await draft(a, warehouse.id, [
      { skuId: compatible.id, orderedQuantity: 3 },
    ]);
    const second = await draft(admin, warehouse.id, [
      { skuId: compatible.id, orderedQuantity: 4 },
    ]);
    await overlap(
      db,
      (tx) => lockStock(tx, a.organizationId, warehouse.id, compatible.id),
      "%UPDATE stock_balances%",
      () =>
        Promise.all([
          action(a, first, "reserve", "compatible-first"),
          action(admin, second, "reserve", "compatible-second"),
        ]),
    );
    await expectStock(db, a.organizationId, warehouse.id, compatible.id, 10, 7);
    assert.equal((await detail(a, first.id)).status, "RESERVED");
    assert.equal((await detail(a, second.id)).status, "RESERVED");
    const cancel = (await action(a, first, "cancel", "release-reserved")).data;
    assert.equal(cancel.fromStatus, "RESERVED");
    assert.equal(cancel.toStatus, "CANCELLED");
    const afterRelease = await snapshot(db, a.organizationId);
    assert.deepEqual(
      (await action(a, first, "cancel", "release-reserved")).data,
      cancel,
    );
    await action(a, first, "cancel", "retry-with-new-key", 409);
    await action(a, first, "fulfill", "no-fulfill-cancelled", 409);
    assert.deepEqual(await snapshot(db, a.organizationId), afterRelease);
    await expectStock(db, a.organizationId, warehouse.id, compatible.id, 10, 4);
    assert.equal(
      await db.stockMovement.count({
        where: {
          organizationId: a.organizationId,
          skuId: compatible.id,
          type: "FULFILLMENT",
        },
      }),
      0,
    );
    assert.equal(
      await db.salesReservation.count({
        where: { organizationId: a.organizationId, salesOrderId: first.id },
      }),
      1,
    );
    t.diagnostic(
      "Two compatible reservations overlapped and both succeeded. Draft cancellation touched no stock. Reserved cancellation released only the requested quantity, preserved allocation history, and was repeat-safe.",
    );

    const blockedArchiveState = await snapshot(db, a.organizationId);
    for (const [resource, id] of [
      ["warehouses", warehouse.id],
      ["skus", compatible.id],
    ]) {
      await request("/" + resource + "/" + id + "/archive", 409, {
        method: "POST",
        session: a,
        body: {},
      });
      assert.equal(
        (
          await request<{ archivedAt: string | null }>(
            "/" + resource + "/" + id,
            200,
            { session: a },
          )
        ).data.archivedAt,
        null,
      );
    }
    assert.deepEqual(await snapshot(db, a.organizationId), blockedArchiveState);

    const inactive = await makeSku(a, product.id, "ARCHIVED");
    const obsolete = await draft(a, warehouse.id, [
      { skuId: inactive.id, orderedQuantity: 1 },
    ]);
    await request("/skus/" + inactive.id + "/archive", 200, {
      method: "POST",
      session: a,
      body: {},
    });
    const afterArchive = await snapshot(db, a.organizationId);
    await request(sales, 409, {
      method: "POST",
      session: a,
      body: {
        warehouseId: warehouse.id,
        lines: [{ skuId: inactive.id, orderedQuantity: 1 }],
      },
    });
    await action(a, obsolete, "reserve", "archived-reference", 409);
    assert.deepEqual(await snapshot(db, a.organizationId), afterArchive);
    await action(a, obsolete, "cancel", "archive-draft-cancel");

    const duplicateSku = await makeSku(a, product.id, "DUPLICATE");
    await seed(
      a,
      supplier.id,
      warehouse.id,
      duplicateSku.id,
      5,
      "stock-duplicate",
    );
    const duplicate = await draft(a, warehouse.id, [
      { skuId: duplicateSku.id, orderedQuantity: 3 },
    ]);
    const replays = await Promise.all([
      action(a, duplicate, "reserve", "parallel-duplicate"),
      action(admin, duplicate, "reserve", "parallel-duplicate"),
    ]);
    assert.deepEqual(replays[0].data, replays[1].data);
    await expectStock(
      db,
      a.organizationId,
      warehouse.id,
      duplicateSku.id,
      5,
      3,
    );
    assert.equal(
      await db.salesReservation.count({
        where: { organizationId: a.organizationId, salesOrderId: duplicate.id },
      }),
      1,
    );
    assert.equal(
      await db.salesOrderEvent.count({
        where: { organizationId: a.organizationId, salesOrderId: duplicate.id },
      }),
      1,
    );
    assert.equal(
      await db.auditRecord.count({
        where: {
          organizationId: a.organizationId,
          entityId: duplicate.id,
          action: "sales_order.reserve",
        },
      }),
      1,
    );

    const multilineSkus = [
      await makeSku(a, product.id, "MULTI-ONE"),
      await makeSku(a, product.id, "MULTI-TWO"),
    ].sort((left, right) => (left.id < right.id ? -1 : 1));
    const [early, late] = multilineSkus;
    await seed(a, supplier.id, warehouse.id, early.id, 5, "stock-multi-early");
    await seed(a, supplier.id, warehouse.id, late.id, 4, "stock-multi-late");
    const incomplete = await draft(a, warehouse.id, [
      { skuId: late.id, orderedQuantity: 6 },
      { skuId: early.id, orderedQuantity: 2 },
    ]);
    const beforeRollback = await snapshot(db, a.organizationId);
    const rejection = await action(
      a,
      incomplete,
      "reserve",
      "multiline-rollback",
      409,
    );
    assert.match(
      JSON.stringify(rejection.data),
      /insufficient available stock/i,
    );
    assert.deepEqual(await snapshot(db, a.organizationId), beforeRollback);
    await expectStock(db, a.organizationId, warehouse.id, early.id, 5, 0);
    await expectStock(db, a.organizationId, warehouse.id, late.id, 4, 0);
    await request(item(incomplete.id), 200, {
      method: "PATCH",
      session: operator,
      body: {
        warehouseId: warehouse.id,
        lines: [
          { skuId: early.id, orderedQuantity: 2 },
          { skuId: late.id, orderedQuantity: 4 },
        ],
      },
    });
    await action(a, incomplete, "reserve", "multiline-rollback");
    await expectStock(db, a.organizationId, warehouse.id, early.id, 5, 2);
    await expectStock(db, a.organizationId, warehouse.id, late.id, 4, 4);
    await action(admin, incomplete, "fulfill", "multiline-fulfill");
    await expectStock(db, a.organizationId, warehouse.id, early.id, 3, 0);
    await expectStock(db, a.organizationId, warehouse.id, late.id, 0, 0);
    assert.equal(
      await db.stockMovement.count({
        where: {
          organizationId: a.organizationId,
          type: "FULFILLMENT",
          fulfillmentReservation: { salesOrderId: incomplete.id },
        },
      }),
      2,
    );
    t.diagnostic(
      "Parallel duplicate commands returned one reservation event and audit. Insufficient stock on the later SKU reversed the earlier eligible stock update and left no saved key. A corrected multiline retry reserved and fulfilled every line.",
    );

    const terminalSku = await makeSku(a, product.id, "TERMINAL");
    await seed(
      a,
      supplier.id,
      warehouse.id,
      terminalSku.id,
      10,
      "stock-terminal",
    );
    const terminal = await draft(a, warehouse.id, [
      { skuId: terminalSku.id, orderedQuantity: 6 },
    ]);
    await action(a, terminal, "reserve", "terminal-reserve");
    const terminalRace = await overlap(
      db,
      (tx) => tx.$queryRaw`
      SELECT id FROM sales_orders WHERE organization_id = ${a.organizationId}::uuid
        AND id = ${terminal.id}::uuid FOR UPDATE
    `,
      "%FROM sales_orders%FOR UPDATE%",
      () =>
        Promise.all([
          action(a, terminal, "cancel", "terminal-cancel", [200, 409]),
          action(operator, terminal, "fulfill", "terminal-fulfill", [200, 409]),
        ]),
    );
    assert.deepEqual(
      terminalRace.map(({ status }) => status).sort(),
      [200, 409],
    );
    const fulfilled = terminalRace[1].status === 200;
    assert.equal(
      (await detail(a, terminal.id)).status,
      fulfilled ? "FULFILLED" : "CANCELLED",
    );
    await expectStock(
      db,
      a.organizationId,
      warehouse.id,
      terminalSku.id,
      fulfilled ? 4 : 10,
      0,
    );
    assert.equal(
      await db.stockMovement.count({
        where: {
          organizationId: a.organizationId,
          skuId: terminalSku.id,
          type: "FULFILLMENT",
        },
      }),
      fulfilled ? 1 : 0,
    );
    assert.equal(
      await db.salesOrderEvent.count({
        where: { organizationId: a.organizationId, salesOrderId: terminal.id },
      }),
      2,
    );
    const terminalSnapshot = await snapshot(db, a.organizationId);
    assert.deepEqual(
      (
        await action(
          a,
          terminal,
          fulfilled ? "fulfill" : "cancel",
          fulfilled ? "terminal-fulfill" : "terminal-cancel",
        )
      ).data,
      terminalRace[fulfilled ? 1 : 0].data,
    );
    await action(
      a,
      terminal,
      fulfilled ? "cancel" : "fulfill",
      fulfilled ? "terminal-cancel" : "terminal-fulfill",
      409,
    );
    assert.deepEqual(await snapshot(db, a.organizationId), terminalSnapshot);

    const incomingSku = await makeSku(a, product.id, "INCOMING");
    await seed(
      a,
      supplier.id,
      warehouse.id,
      incomingSku.id,
      4,
      "stock-incoming",
    );
    const incoming = await preparedReceipt(
      a,
      supplier.id,
      warehouse.id,
      incomingSku.id,
      5,
    );
    const outgoing = await draft(operator, warehouse.id, [
      { skuId: incomingSku.id, orderedQuantity: 3 },
    ]);
    await overlap(
      db,
      (tx) => lockStock(tx, a.organizationId, warehouse.id, incomingSku.id),
      "%stock_balances%",
      () =>
        Promise.all([
          incoming("incoming-concurrent"),
          action(operator, outgoing, "reserve", "outgoing-concurrent"),
        ]),
    );
    assert.equal((await detail(a, outgoing.id)).status, "RESERVED");
    await expectStock(db, a.organizationId, warehouse.id, incomingSku.id, 9, 3);
    assert.equal((await detail(a, outgoing.id)).lines[0].availableQuantity, 6);
    t.diagnostic(
      "Cancellation and fulfillment overlapped on one order and only one terminal transition committed. Receiving and reservation overlapped on one balance and preserved the receipt credit and reserved quantity.",
    );

    const immutableReservation = await db.salesReservation.findFirstOrThrow({
      where: {
        organizationId: a.organizationId,
        salesOrderId: winner.order.id,
      },
    });
    await rejectsWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE sales_reservations SET quantity = quantity WHERE id = ${immutableReservation.id}::uuid
      AND organization_id = ${a.organizationId}::uuid
  `,
    );
    await rejectsWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE sales_order_events SET action = action WHERE id = ${dispatch.id}::uuid
      AND organization_id = ${a.organizationId}::uuid
  `,
    );
    await rejectsWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE stock_movements SET quantity = quantity
    WHERE fulfillment_reservation_id = ${immutableReservation.id}::uuid AND organization_id = ${a.organizationId}::uuid
  `,
    );
    await rejectsWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE stock_balances SET reserved = on_hand + 1
    WHERE organization_id = ${a.organizationId}::uuid AND warehouse_id = ${warehouse.id}::uuid AND sku_id = ${core.id}::uuid
  `,
    );
    await rejectsWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    UPDATE stock_balances SET on_hand = -1
    WHERE organization_id = ${a.organizationId}::uuid AND warehouse_id = ${warehouse.id}::uuid AND sku_id = ${core.id}::uuid
  `,
    );
    await rejectsWrite(
      db,
      "23503",
      (tx) => tx.$executeRaw`
    INSERT INTO sales_order_lines (id, organization_id, sales_order_id, sku_id, ordered_quantity)
    VALUES (${randomUUID()}::uuid, ${a.organizationId}::uuid, ${winner.order.id}::uuid, ${foreign.id}::uuid, 1)
  `,
    );
    await rejectsWrite(
      db,
      "23514",
      (tx) => tx.$executeRaw`
    INSERT INTO sales_order_events (id, organization_id, sales_order_id, actor_user_id, action, from_status, to_status, idempotency_key)
    VALUES (${randomUUID()}::uuid, ${a.organizationId}::uuid, ${loser.order.id}::uuid, ${a.userId}::uuid,
      'FULFILL', 'DRAFT', 'FULFILLED', 'invalid-transition')
  `,
    );
    await rejectsWrite(
      db,
      "23505",
      (tx) => tx.$executeRaw`
    INSERT INTO stock_movements (id, organization_id, warehouse_id, sku_id, fulfillment_reservation_id, quantity, type)
    VALUES (${randomUUID()}::uuid, ${a.organizationId}::uuid, ${warehouse.id}::uuid, ${core.id}::uuid,
      ${immutableReservation.id}::uuid, ${immutableReservation.quantity}, 'FULFILLMENT')
  `,
    );
    for (const { organizationId } of [a, b]) {
      const balances = await db.stockBalance.findMany({
        where: { organizationId },
      });
      const physical = await db.$queryRaw<
        { warehouseId: string; skuId: string; total: bigint }[]
      >`
      SELECT warehouse_id AS "warehouseId", sku_id AS "skuId",
        SUM(CASE type WHEN 'RECEIPT' THEN quantity WHEN 'FULFILLMENT' THEN -quantity END)::bigint AS total
      FROM stock_movements WHERE organization_id = ${organizationId}::uuid
      GROUP BY warehouse_id, sku_id
    `;
      const allocations = await db.$queryRaw<
        { warehouseId: string; skuId: string; total: bigint }[]
      >`
      SELECT r.warehouse_id AS "warehouseId", r.sku_id AS "skuId", SUM(r.quantity)::bigint AS total
      FROM sales_reservations r
      JOIN sales_orders o ON o.organization_id = r.organization_id AND o.id = r.sales_order_id
      WHERE r.organization_id = ${organizationId}::uuid AND o.status = 'RESERVED'
      GROUP BY r.warehouse_id, r.sku_id
    `;
      const key = (warehouseId: string, skuId: string) =>
        warehouseId + ":" + skuId;
      const byStock = new Map(
        balances.map((row) => [key(row.warehouseId, row.skuId), row]),
      );
      const quantities = new Map(
        physical.map((row) => [key(row.warehouseId, row.skuId), row.total]),
      );
      const reserved = new Map(
        allocations.map((row) => [key(row.warehouseId, row.skuId), row.total]),
      );
      assert.equal(byStock.size, quantities.size);
      for (const [id, stock] of byStock) {
        assert.equal(BigInt(stock.onHand), quantities.get(id));
        assert.equal(BigInt(stock.reserved), reserved.get(id) ?? 0n);
        assert.ok(stock.onHand >= stock.reserved && stock.reserved >= 0);
      }
      for (const id of reserved.keys()) {
        assert.ok(
          byStock.has(id),
          "An active reservation has no stock balance.",
        );
      }
    }
    t.diagnostic(
      "PostgreSQL constrained tenant references, stock bounds and transitions, blocked changes to history, and allowed only one fulfillment movement per reservation. In both organizations all balances matched receipt credits minus fulfillment debits and the sum of active reservations.",
    );
  },
);
