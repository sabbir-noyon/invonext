import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
} from "../config.js";
import type { Database } from "../database.js";
import type { Prisma } from "../generated/prisma/client.js";
import type { Role } from "../generated/prisma/enums.js";
import { provisionAccount } from "../provision-account.js";

type Session = { organizationId: string; userId: string; cookie: string };
type Body = {
  warehouseId: string;
  skuId: string;
  quantity: number;
  reason: string;
};
type Adjustment = Body & { id: string; createdAt: string };
type Id = { id: string };
type Movement = {
  type: "ADJUSTMENT" | "RECEIPT" | "FULFILLMENT";
  quantity: number;
  delta: number;
  adjustment: { id: string; quantity: number; reason: string } | null;
  receiptLine: object | null;
  fulfillmentReservation: object | null;
};
type Options = {
  session?: Session;
  body?: object;
  key?: string;
  from?: string;
  organizationId?: string;
};

const base = "http://127.0.0.1:3321/api/v1";
const expectedOrigin = "http://127.0.0.1:3320";

async function request<T>(
  path: string,
  allowed: number | number[],
  options: Options = {},
) {
  const {
    session,
    body,
    key,
    from = expectedOrigin,
    organizationId = session?.organizationId,
  } = options;
  const headers: Record<string, string> = {};
  if (session) headers.Cookie = session.cookie;
  if (body) {
    headers.Origin = from;
    headers["Content-Type"] = "application/json";
    if (organizationId) headers["X-InvoNext-Organization"] = organizationId;
    if (key) headers["Idempotency-Key"] = key;
  }
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  const expected = Array.isArray(allowed) ? allowed : [allowed];
  assert.ok(
    expected.includes(response.status),
    `${path} returned ${response.status}; expected ${expected.join(" or ")}`,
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
  side: "a" | "b",
  role: Role,
): Promise<Session> {
  const email = `adjust-${role.toLowerCase()}-${side}-${run}@example.invalid`;
  const password = randomBytes(24).toString("base64url");
  const ids = await provisionAccount(db, {
    email,
    password,
    name: "Sample " + role,
    slug: `adjust-${side}-${run}`,
    organizationName: "Fictional stock " + side + " " + run,
    role,
  });
  const login = await request<{ user: Id; organization: Id; role: Role }>(
    "/auth/sign-in",
    200,
    { body: { email, password } },
  );
  assert.equal(login.data.user.id, ids.userId);
  assert.equal(login.data.organization.id, ids.organizationId);
  assert.equal(login.data.role, role);
  const cookie = login.cookie?.split(";", 1)[0];
  assert.ok(
    cookie && /^invonext_session=[A-Za-z0-9_-]{43}$/.test(cookie),
    "The local session cookie is missing.",
  );
  return { ...ids, cookie };
}

async function post<T = Id>(
  path: string,
  session: Session,
  body: object,
  key?: string,
) {
  return (await request<T>(path, 201, { session, body, key })).data;
}

function adjust(
  session: Session | undefined,
  body: Body,
  key: string | undefined,
  expected: number | number[] = 201,
  override: Options = {},
) {
  return request<Adjustment>("/stock/adjustments", expected, {
    session,
    body,
    key,
    ...override,
  });
}

async function fixture(session: Session, label: string) {
  const warehouse = await post("/warehouses", session, {
    name: "Sample warehouse " + label,
  });
  const product = await post("/products", session, {
    name: "Sample components " + label,
  });
  const sku = await post("/skus", session, {
    productId: product.id,
    name: "Sample unit " + label,
    code: "STOCK-" + label,
  });
  return { warehouseId: warehouse.id, skuId: sku.id, productId: product.id };
}

async function stock(
  db: Database,
  session: Session,
  location: Pick<Body, "warehouseId" | "skuId">,
  onHand: number,
  reserved: number,
) {
  const found = await db.stockBalance.findFirstOrThrow({
    where: {
      organizationId: session.organizationId,
      warehouseId: location.warehouseId,
      skuId: location.skuId,
    },
    select: { onHand: true, reserved: true },
  });
  assert.deepEqual(found, { onHand, reserved });
}

function snapshot(db: Database, organizationId: string) {
  const where = { organizationId };
  const orderBy = { id: "asc" as const };
  return db.$transaction(
    [
      db.stockBalance.findMany({
        where,
        orderBy: [{ warehouseId: "asc" }, { skuId: "asc" }],
      }),
      db.stockAdjustment.findMany({ where, orderBy }),
      db.stockMovement.findMany({ where, orderBy }),
      db.auditRecord.findMany({ where, orderBy }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
}

async function constrainedPost(
  db: Database,
  session: Session,
  where: Pick<Body, "warehouseId" | "skuId">,
) {
  type Result = Awaited<ReturnType<typeof adjust>>;
  let requests: Promise<Result[]> | undefined;
  try {
    await db.$transaction(
      async (tx) => {
        const [blocker] = await tx.$queryRaw<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw`
        SELECT sku_id FROM stock_balances
        WHERE organization_id = ${session.organizationId}::uuid
          AND warehouse_id = ${where.warehouseId}::uuid AND sku_id = ${where.skuId}::uuid
        FOR UPDATE
      `;
        requests = Promise.all(
          [-7, -6].map((quantity) =>
            adjust(
              session,
              { ...where, quantity, reason: "Counted variance" },
              "adjust-race-" + -quantity,
              [201, 409],
            ),
          ),
        );
        void requests.catch(() => undefined);
        const deadline = performance.now() + 2_500;
        while (performance.now() < deadline) {
          const [result] = await db.$queryRaw<{ count: bigint }[]>`
          WITH RECURSIVE balance_waiters(pid) AS (
            SELECT ${blocker.pid}::integer
            UNION
            SELECT activity.pid
            FROM pg_stat_activity AS activity
            JOIN balance_waiters AS blocked
              ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
            WHERE activity.datname = current_database()
              AND activity.wait_event_type = 'Lock'
              AND activity.query ILIKE '%UPDATE stock_balances%'
          )
          SELECT count(*) FROM balance_waiters WHERE pid <> ${blocker.pid}::integer
        `;
          if (result.count >= 2n) return;
          await delay(30);
        }
        throw new Error(
          "Both adjustments did not reach the PostgreSQL balance lock.",
        );
      },
      { timeout: 6_000 },
    );
  } catch (error) {
    await requests?.catch(() => undefined);
    throw error;
  }
  assert.ok(requests);
  return requests;
}

function rejectSql(
  db: Database,
  sqlState: string,
  run: (tx: Prisma.TransactionClient) => Promise<unknown>,
) {
  return assert.rejects(
    db.$transaction(async (tx) => {
      await run(tx);
      throw new Error(
        "The database accepted the invalid statement; its transaction was rolled back.",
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
      const { meta } = error as {
        meta?: {
          code?: string;
          driverAdapterError?: { cause?: { originalCode?: string } };
        };
      };
      return (
        (meta?.driverAdapterError?.cause?.originalCode ?? meta?.code) ===
        sqlState
      );
    },
  );
}

export async function verifyAdjustments(db: Database): Promise<void> {
  const config = readApiConfig();
  assert.equal(config.port, 3321);
  assert.equal(config.databaseUrl, readLocalMigrationUrl());
  assert.equal(readAppOrigin(), expectedOrigin);
  const run = randomBytes(5).toString("hex");
  const a = await account(db, run, "a", "OWNER");
  const b = await account(db, run, "b", "OWNER");
  const admin = await account(db, run, "a", "ADMIN");
  const manager = await account(db, run, "a", "INVENTORY_MANAGER");
  const viewer = await account(db, run, "a", "VIEWER");
  const operator = await account(db, run, "a", "ORDER_OPERATOR");
  const { warehouseId, skuId } = await fixture(a, "A");
  const foreign = await fixture(b, "B");
  const place = { warehouseId, skuId };
  const start: Body = { ...place, quantity: 10, reason: "  Opening count  " };

  const initialA = await snapshot(db, a.organizationId);
  const initialB = await snapshot(db, b.organizationId);
  await adjust(undefined, start, "deny-anonymous", 401);
  await adjust(viewer, start, "deny-viewer", 403);
  await adjust(operator, start, "deny-operator", 403);
  await adjust(a, start, "deny-origin", 403, {
    from: "https://outside.example.invalid",
  });
  await adjust(a, start, "deny-organization", 409, {
    organizationId: b.organizationId,
  });
  await adjust(a, start, undefined, 400);
  await adjust(
    a,
    { ...start, warehouseId: foreign.warehouseId },
    "deny-warehouse",
    404,
  );
  await adjust(a, { ...start, skuId: foreign.skuId }, "deny-foreign-sku", 404);
  await adjust(a, { ...start, quantity: -1 }, "deny-absent", 409);
  for (const quantity of [0, 0.5, 1_000_000_001, -1_000_000_001]) {
    await adjust(a, { ...start, quantity }, "deny-quantity", 400);
  }
  for (const reason of [" ", "control\u0001value", "x".repeat(501)]) {
    await adjust(a, { ...start, reason }, "deny-reason", 400);
  }
  assert.deepEqual(await snapshot(db, a.organizationId), initialA);
  assert.deepEqual(await snapshot(db, b.organizationId), initialB);

  const [first, repeat] = await Promise.all([
    adjust(a, start, "opening-count", [200, 201]),
    adjust(
      a,
      { ...start, reason: "Opening count" },
      "opening-count",
      [200, 201],
    ),
  ]);
  assert.deepEqual([first.status, repeat.status].sort(), [200, 201]);
  assert.deepEqual(first.data, repeat.data);
  assert.equal(first.data.reason, "Opening count");
  assert.equal(first.data.quantity, 10);
  const afterOpening = await snapshot(db, a.organizationId);
  await adjust(a, { ...start, quantity: 11 }, "opening-count", 409);
  assert.deepEqual(await snapshot(db, a.organizationId), afterOpening);
  await adjust(
    b,
    {
      warehouseId: foreign.warehouseId,
      skuId: foreign.skuId,
      quantity: 2,
      reason: "Independent count",
    },
    "opening-count",
  );
  await stock(db, b, foreign, 2, 0);
  await stock(db, a, place, 10, 0);

  const sales = await post("/sales-orders", a, {
    warehouseId,
    lines: [{ skuId, orderedQuantity: 6 }],
  });
  await request("/sales-orders/" + sales.id + "/reserve", 200, {
    session: a,
    body: {},
    key: "reserve-for-count",
  });
  const badFloor = await snapshot(db, a.organizationId);
  await adjust(
    manager,
    { ...place, quantity: -5, reason: "Below reserved" },
    "deny-reserved",
    409,
  );
  assert.deepEqual(await snapshot(db, a.organizationId), badFloor);
  const reduction = await adjust(
    manager,
    { ...place, quantity: -3, reason: "Count shortage" },
    "manager-reduction",
  );
  await adjust(
    admin,
    { ...place, quantity: 2, reason: "Count correction" },
    "admin-addition",
  );
  await adjust(
    manager,
    { ...place, quantity: -3, reason: "Counted six units" },
    "equal-reserved",
  );
  await stock(db, a, place, 6, 6);
  const audit = await db.auditRecord.findMany({
    where: {
      organizationId: a.organizationId,
      entityId: reduction.data.id,
      action: "stock_adjustment.create",
    },
    select: { actorUserId: true, actorConnectorId: true, entityType: true },
  });
  assert.deepEqual(audit, [
    {
      actorUserId: manager.userId,
      actorConnectorId: null,
      entityType: "stock_adjustment",
    },
  ]);

  const supplier = await post("/suppliers", a, { name: "Sample supplier" });
  const purchase = await post<Id & { lines: Id[] }>("/purchase-orders", a, {
    supplierId: supplier.id,
    warehouseId,
    lines: [{ skuId, orderedQuantity: 2 }],
  });
  await request("/purchase-orders/" + purchase.id + "/submit", 200, {
    session: a,
    body: {},
  });
  await post(
    "/purchase-orders/" + purchase.id + "/receipts",
    a,
    { lines: [{ purchaseOrderLineId: purchase.lines[0].id, quantity: 2 }] },
    "mixed-stock-receipt",
  );
  await request("/sales-orders/" + sales.id + "/fulfill", 200, {
    session: a,
    body: {},
    key: "mixed-stock-fulfill",
  });
  await stock(db, a, place, 2, 0);

  const ledger = (
    await request<{ items: Movement[]; total: number }>(
      `/stock/movements?warehouseId=${warehouseId}&skuId=${skuId}`,
      200,
      { session: viewer },
    )
  ).data;
  assert.equal(ledger.total, 6);
  assert.equal(
    ledger.items.reduce((sum, movement) => sum + movement.delta, 0),
    2,
  );
  const receipt = ledger.items.find(({ type }) => type === "RECEIPT");
  const fulfillment = ledger.items.find(({ type }) => type === "FULFILLMENT");
  assert.ok(receipt?.receiptLine);
  assert.ok(fulfillment?.fulfillmentReservation);
  assert.deepEqual(
    [receipt.quantity, receipt.delta, receipt.adjustment],
    [2, 2, null],
  );
  assert.deepEqual(
    [fulfillment.quantity, fulfillment.delta, fulfillment.adjustment],
    [6, -6, null],
  );
  const adjustment = ledger.items.find(
    ({ adjustment }) => adjustment?.id === reduction.data.id,
  );
  assert.ok(adjustment);
  assert.deepEqual(
    [adjustment.quantity, adjustment.delta, adjustment.adjustment],
    [3, -3, { id: reduction.data.id, quantity: -3, reason: "Count shortage" }],
  );
  assert.equal(
    (
      await request<{ total: number }>(
        `/stock/movements?warehouseId=${warehouseId}&skuId=${skuId}`,
        200,
        { session: b },
      )
    ).data.total,
    0,
  );

  const archive = await fixture(a, "ARCH");
  await request("/warehouses/" + archive.warehouseId + "/archive", 200, {
    session: a,
    body: {},
  });
  await request("/skus/" + archive.skuId + "/archive", 200, {
    session: a,
    body: {},
  });
  const afterArchive = await snapshot(db, a.organizationId);
  await adjust(
    a,
    { ...start, warehouseId: archive.warehouseId },
    "archived-warehouse",
    409,
  );
  await adjust(a, { ...start, skuId: archive.skuId }, "archived-sku", 409);
  assert.deepEqual(await snapshot(db, a.organizationId), afterArchive);

  const other = await fixture(a, "RACE");
  const racePlace = { warehouseId: other.warehouseId, skuId: other.skuId };
  await adjust(
    a,
    { ...racePlace, quantity: 10, reason: "Race opening count" },
    "race-opening",
  );
  const raced = await constrainedPost(db, a, racePlace);
  assert.deepEqual(raced.map(({ status }) => status).sort(), [201, 409]);
  const winner = raced.find(({ status }) => status === 201);
  assert.ok(winner);
  await stock(db, a, racePlace, 10 + winner.data.quantity, 0);
  assert.equal(
    await db.stockAdjustment.count({
      where: {
        organizationId: a.organizationId,
        skuId: racePlace.skuId,
        quantity: { lt: 0 },
      },
    }),
    1,
  );

  await rejectSql(
    db,
    "23514",
    (tx) => tx.$executeRaw`
    UPDATE stock_adjustments SET reason = reason WHERE id = ${first.data.id}::uuid
      AND organization_id = ${a.organizationId}::uuid
  `,
  );
  await rejectSql(
    db,
    "23514",
    (tx) => tx.$executeRaw`
    UPDATE stock_movements SET quantity = quantity WHERE adjustment_id = ${first.data.id}::uuid
      AND organization_id = ${a.organizationId}::uuid
  `,
  );
  await rejectSql(db, "23503", async (tx) => {
    const fabricated = await tx.stockAdjustment.create({
      data: {
        id: randomUUID(),
        organizationId: a.organizationId,
        actorUserId: a.userId,
        warehouseId,
        skuId,
        quantity: -3,
        magnitude: 3,
        reason: "Synthetic constraint check",
        idempotencyKey: "scope-fk-rejection",
        requestHash: "1".repeat(64),
      },
    });
    return tx.$executeRaw`
      INSERT INTO stock_movements (id, organization_id, warehouse_id, sku_id, type, quantity, adjustment_id)
      VALUES (${randomUUID()}::uuid, ${a.organizationId}::uuid, ${warehouseId}::uuid,
        ${skuId}::uuid, 'ADJUSTMENT', 4, ${fabricated.id}::uuid)
    `;
  });
  const [reconciliation] = await db.$queryRaw<{ total: bigint }[]>`
    SELECT SUM(CASE m.type WHEN 'RECEIPT' THEN m.quantity WHEN 'FULFILLMENT' THEN -m.quantity ELSE s.quantity END)::bigint AS total
    FROM stock_movements m
    LEFT JOIN stock_adjustments s ON s.id = m.adjustment_id AND s.organization_id = m.organization_id
    WHERE m.organization_id = ${a.organizationId}::uuid
      AND m.warehouse_id = ${warehouseId}::uuid AND m.sku_id = ${skuId}::uuid
  `;
  assert.equal(reconciliation.total, 2n);
}
