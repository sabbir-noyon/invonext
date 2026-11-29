import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { SessionCookie } from "../auth/session-cookie.js";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
} from "../config.js";
import { Database } from "../database.js";
import type { Role } from "../generated/prisma/enums.js";
import { provisionAccount } from "../provision-account.js";

const resources = ["products", "skus", "warehouses", "suppliers"] as const;
type Resource = (typeof resources)[number];
type Account = {
  userId: string;
  organizationId: string;
  email: string;
  password: string;
};
type Session = { cookie: string; organizationId: string; expiresAt: Date };
type SessionBody = {
  user: { id: string };
  organization: { id: string };
  role: Role;
  organizations: { id: string; role: Role }[];
};
type Row = {
  id: string;
  name: string;
  archivedAt: string | null;
  code?: string;
};
type Page = { items: Row[]; page: number; limit: number; total: number };

const apiPort = readApiConfig().port;
if (apiPort !== 3321)
  throw new Error("Verification requires the isolated API listener on 3321.");
const base = "http://127.0.0.1:3321/api/v1";
const origin = readAppOrigin();
if (origin !== "http://127.0.0.1:3320")
  throw new Error("Verification requires the isolated local portal origin.");

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH";
  session?: Session;
  body?: Record<string, unknown>;
  from?: string | null;
  contentType?: string;
  organizationId?: string | null;
}

async function request<T>(
  path: string,
  status: number | readonly number[],
  options: RequestOptions = {},
) {
  const {
    method = "GET",
    session,
    body,
    from = origin,
    contentType = "application/json",
    organizationId,
  } = options;
  const headers: Record<string, string> = {};
  if (session) headers.Cookie = session.cookie;
  if (method !== "GET") {
    if (from !== null) headers.Origin = from;
    headers["Content-Type"] = contentType;
    const expectedOrganization =
      organizationId === undefined ? session?.organizationId : organizationId;
    if (expectedOrganization)
      headers["X-InvoNext-Organization"] = expectedOrganization;
  }
  const response = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  const allowed = typeof status === "number" ? [status] : status;
  assert.ok(
    allowed.includes(response.status),
    method +
      " " +
      path +
      " returned " +
      response.status +
      ", expected " +
      allowed.join(" or "),
  );
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  return {
    status: response.status,
    data:
      response.status === 204
        ? (undefined as T)
        : ((await response.json()) as T),
    cookie: response.headers.getSetCookie()[0] ?? "",
  };
}

function expectSessionCookie(value: string) {
  assert.ok(
    /^invonext_session=[A-Za-z0-9_-]{43};/.test(value),
    "Opaque local session cookie is missing.",
  );
  assert.ok(/;\s*HttpOnly\b/i.test(value), "HttpOnly attribute missing.");
  assert.ok(
    /;\s*SameSite=Lax\b/i.test(value),
    "SameSite=Lax attribute missing.",
  );
  assert.ok(/;\s*Path=\/(?:;|$)/i.test(value), "Root path missing.");
  assert.ok(
    !/;\s*(Domain=|Secure\b)/i.test(value),
    "Unexpected local cookie flags.",
  );
  const maxAge = Number(/;\s*Max-Age=(\d+)/i.exec(value)?.[1]);
  assert.ok(maxAge > 0 && maxAge <= 28_800, "Finite cookie lifetime missing.");
  return value.split(";", 1)[0];
}

function cookieHash(cookie: string) {
  return createHash("sha256")
    .update(cookie.slice(cookie.indexOf("=") + 1), "ascii")
    .digest("hex");
}

async function login(
  db: Database,
  account: Account,
  role: Role,
  previous?: Session,
) {
  const response = await request<SessionBody>("/auth/sign-in", 200, {
    method: "POST",
    body: { email: account.email, password: account.password },
    session: previous,
  });
  assert.equal(response.data.user.id, account.userId);
  assert.equal(response.data.organization.id, account.organizationId);
  assert.equal(response.data.role, role);
  assert.ok(
    !("passwordHash" in response.data.user),
    "Private credentials appeared in the session view.",
  );
  const cookie = expectSessionCookie(response.cookie);
  const stored = await db.session.findUnique({
    where: { tokenHash: cookieHash(cookie) },
  });
  assert.ok(stored, "Session digest not found in PostgreSQL.");
  assert.equal(stored.organizationId, account.organizationId);
  assert.equal(stored.userId, account.userId);
  assert.equal(stored.revokedAt, null);
  return {
    cookie,
    organizationId: account.organizationId,
    expiresAt: stored.expiresAt,
  };
}

function business<T = Row>(
  resource: Resource,
  status: number | readonly number[],
  session: Session,
  options: RequestOptions = {},
  suffix = "",
) {
  return request<T>("/" + resource + suffix, status, { session, ...options });
}

function create(
  resource: Resource,
  session: Session,
  body: Record<string, unknown>,
  status = 201,
) {
  return business(resource, status, session, { method: "POST", body });
}

async function state(db: Database, organizationId: string) {
  const where = { organizationId };
  const orderBy = { id: "asc" as const };
  return Promise.all([
    db.product.findMany({ where, orderBy }),
    db.sku.findMany({ where, orderBy }),
    db.warehouse.findMany({ where, orderBy }),
    db.supplier.findMany({ where, orderBy }),
    db.auditRecord.findMany({ where, orderBy }),
  ]);
}

function queryCode(error: unknown, code: string) {
  if (!(
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2010"
  )) {
    return false;
  }
  const { meta } = error as {
    meta?: {
      code?: string;
      driverAdapterError?: { cause?: { originalCode?: string } };
    };
  };
  return (meta?.driverAdapterError?.cause?.originalCode ?? meta?.code) === code;
}

test("HTTPS session cookies are Secure and host-only", () => {
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = "https://invo.example.invalid";
  try {
    const cookie = new SessionCookie();
    const header = cookie.header("x".repeat(43), new Date(Date.now() + 60_000));
    assert.ok(/^__Host-invonext_session=/.test(header));
    assert.ok(/;\s*Secure\b/i.test(header));
    assert.ok(/;\s*HttpOnly\b/i.test(header));
    assert.ok(/;\s*SameSite=Lax\b/i.test(header));
    assert.ok(/;\s*Path=\/(?:;|$)/i.test(header));
    assert.ok(!/;\s*Domain=/i.test(header));
    assert.ok(/;\s*Max-Age=0\b/.test(cookie.clear()));
  } finally {
    if (previous === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = previous;
  }
});

test(
  "Phase 1 live access, tenant boundaries and core resources",
  { timeout: 120_000 },
  async (t) => {
    const db = new Database(readLocalMigrationUrl());
    t.after(() => db.$disconnect());
    const run = randomBytes(5).toString("hex");
    async function account(
      label: string,
      site: "a" | "b",
      role: Role,
    ): Promise<Account> {
      const email = label + "-" + run + "@example.invalid";
      const password = randomBytes(24).toString("base64url");
      const ids = await provisionAccount(db, {
        email,
        password,
        name: "Sample " + label,
        slug: "sample-" + run + "-" + site,
        organizationName: "Fictional Phase 1 " + site.toUpperCase() + " " + run,
        role,
      });
      return { ...ids, email, password };
    }

    const ownerA = await account("owner-a", "a", "OWNER");
    const ownerB = await account("owner-b", "b", "OWNER");
    const admin = await account("admin", "a", "ADMIN");
    const manager = await account("manager", "a", "INVENTORY_MANAGER");
    const operator = await account("operator", "a", "ORDER_OPERATOR");
    const viewer = await account("viewer", "a", "VIEWER");
    await db.membership.create({
      data: {
        userId: manager.userId,
        organizationId: ownerB.organizationId,
        role: "VIEWER",
      },
    });

    for (const resource of resources) await request("/" + resource, 401);
    await request("/auth/session", 401);
    const wrong = await request("/auth/sign-in", 401, {
      method: "POST",
      body: { email: ownerA.email, password: "incorrect-verification-input" },
    });
    const unknown = await request("/auth/sign-in", 401, {
      method: "POST",
      body: {
        email: "absent-" + run + "@example.invalid",
        password: "incorrect-verification-input",
      },
    });
    assert.deepEqual(wrong.data, unknown.data);
    for (let attempt = 0; attempt < 9; attempt++) {
      await request("/auth/sign-in", attempt < 8 ? 401 : 429, {
        method: "POST",
        body: {
          email: "limit-" + run + "@example.invalid",
          password: "incorrect-verification-input",
        },
      });
    }
    await request("/auth/sign-in", 403, {
      method: "POST",
      body: { email: ownerA.email, password: ownerA.password },
      from: "https://outside.example.invalid",
    });
    const previous = await login(db, ownerA, "OWNER");
    const a = await login(db, ownerA, "OWNER", previous);
    assert.ok(a.cookie !== previous.cookie, "Sign-in reused a cookie token.");
    await request("/auth/session", 401, { session: previous });
    const b = await login(db, ownerB, "OWNER");
    const adminSession = await login(db, admin, "ADMIN");
    const inventory = await login(db, manager, "INVENTORY_MANAGER");
    const order = await login(db, operator, "ORDER_OPERATOR");
    const readOnly = await login(db, viewer, "VIEWER");
    assert.equal(
      (await request<SessionBody>("/auth/session", 200, { session: a })).data
        .organization.id,
      ownerA.organizationId,
    );
    await request("/auth/organization", 403, {
      method: "POST",
      session: a,
      body: { organizationId: ownerB.organizationId },
    });
    t.diagnostic(
      "Authentication, throttling, local cookie flags, rotation and anonymous denial passed.",
    );

    const itemA = (
      await create("products", a, {
        name: "North Precision Fixture",
        description: "Literal 50% sample",
      })
    ).data;
    const itemB = (await create("products", b, { name: "South Fixture" })).data;
    const skuA = (
      await create("skus", a, {
        name: "North SKU",
        code: "fixture-1",
        productId: itemA.id,
      })
    ).data;
    assert.equal(skuA.code, "FIXTURE-1");
    await create(
      "skus",
      a,
      { name: "Duplicate code", code: "FIXTURE-1", productId: itemA.id },
      409,
    );
    const skuB = (
      await create("skus", b, {
        name: "South SKU",
        code: "FIXTURE-1",
        productId: itemB.id,
      })
    ).data;
    assert.equal(skuB.code, skuA.code);
    const warehouse = (
      await create("warehouses", inventory, {
        name: "North Storage",
        location: "Sample bay",
      })
    ).data;
    const supplier = (
      await create("suppliers", adminSession, {
        name: "North Supplier",
        email: "supplier@example.invalid",
      })
    ).data;
    await create("warehouses", b, { name: "South Storage" });
    await create("suppliers", b, { name: "South Supplier" });

    const shared = {
      products: itemA,
      skus: skuA,
      warehouses: warehouse,
      suppliers: supplier,
    };
    const before = await state(db, ownerA.organizationId);
    const beforeB = await state(db, ownerB.organizationId);
    for (const resource of resources) {
      const row = shared[resource];
      await business(resource, 404, b, {}, "/" + row.id);
      await business(
        resource,
        404,
        b,
        { method: "PATCH", body: { name: "Cross-organization edit" } },
        "/" + row.id,
      );
      await business(
        resource,
        404,
        b,
        { method: "POST", body: {} },
        "/" + row.id + "/archive",
      );
      const list = (
        await business<Page>(resource, 200, b, {}, "?q=North&status=all")
      ).data;
      assert.equal(list.total, 0, resource + " search leaked a record.");
      for (const session of [order, readOnly]) {
        await business(resource, 200, session);
        await business(
          resource,
          403,
          session,
          { method: "PATCH", body: { name: "Forbidden edit" } },
          "/" + row.id,
        );
      }
    }
    await create("suppliers", inventory, { name: "Forbidden supplier" }, 403);
    await create(
      "skus",
      b,
      { name: "Foreign relationship", code: "CROSS-1", productId: itemA.id },
      404,
    );
    await business("products", 403, a, {
      method: "POST",
      body: { name: "Cross-site edit" },
      from: "https://outside.example.invalid",
    });
    await business("products", 403, a, {
      method: "POST",
      body: { name: "No-origin edit" },
      from: null,
    });
    await business("products", 415, a, {
      method: "POST",
      body: { name: "Wrong type" },
      contentType: "text/plain",
    });
    await business("products", 409, a, {
      method: "POST",
      body: { name: "Stale organization" },
      organizationId: ownerB.organizationId,
    });
    await business("products", 409, a, {
      method: "POST",
      body: { name: "Missing organization" },
      organizationId: null,
    });
    await create(
      "products",
      a,
      { name: "Wrong scope", organizationId: ownerB.organizationId },
      400,
    );
    assert.deepEqual(await state(db, ownerA.organizationId), before);
    assert.deepEqual(await state(db, ownerB.organizationId), beforeB);
    t.diagnostic(
      "Cross-tenant reads, writes, relationship creation and search were denied. CSRF, stale context and role denials left PostgreSQL state unchanged.",
    );

    const foreignId = randomUUID();
    const rawInsert = (
      organizationId: string,
      productId: string,
      code: string,
    ) =>
      db.$executeRaw`INSERT INTO skus (id, organization_id, product_id, code, name, updated_at)
      VALUES (${foreignId}::uuid, ${organizationId}::uuid, ${productId}::uuid, ${code}, 'Fictional constraint check', now())`;
    await assert.rejects(
      rawInsert(ownerB.organizationId, itemA.id, "BAD-FK"),
      (error) => queryCode(error, "23503"),
    );
    await assert.rejects(
      rawInsert(ownerA.organizationId, itemA.id, "FIXTURE-1"),
      (error) => queryCode(error, "23505"),
    );
    await assert.rejects(
      rawInsert(ownerA.organizationId, itemA.id, "lowercase"),
      (error) => queryCode(error, "23514"),
    );
    t.diagnostic(
      "PostgreSQL rejected a cross-tenant foreign key, a duplicate tenant SKU and a non-normalized SKU directly.",
    );

    await create("products", inventory, { name: "North Second Fixture" });
    const page = (
      await business<Page>("products", 200, a, {}, "?q=north&limit=1&page=2")
    ).data;
    assert.equal(page.items.length, 1);
    assert.equal(page.total, 2);
    assert.equal(page.page, 2);
    assert.equal(page.limit, 1);
    assert.equal(
      (await business<Page>("products", 200, a, {}, "?q=%25")).data.total,
      1,
    );
    await business("products", 400, a, {}, "?limit=101");
    await business("products", 400, a, {}, "?page=0");
    await business("products", 400, a, {}, "?status=bogus");
    await create("warehouses", a, { name: " " }, 400);
    await create(
      "suppliers",
      adminSession,
      { name: "Invalid supplier", email: "invalid" },
      400,
    );
    await business(
      "skus",
      400,
      a,
      { method: "PATCH", body: { code: "EDITED" } },
      "/" + skuA.id,
    );

    for (const resource of resources) {
      const row = shared[resource];
      const changed = (
        await business(
          resource,
          200,
          a,
          { method: "PATCH", body: { name: row.name + " revised" } },
          "/" + row.id,
        )
      ).data;
      assert.equal(changed.name, row.name + " revised");
    }
    await business(
      "products",
      409,
      a,
      { method: "POST", body: {} },
      "/" + itemA.id + "/archive",
    );
    for (const resource of [
      "skus",
      "products",
      "warehouses",
      "suppliers",
    ] as const) {
      const row = shared[resource];
      const suffix = "/" + row.id + "/archive";
      assert.ok(
        (await business(resource, 200, a, { method: "POST", body: {} }, suffix))
          .data.archivedAt,
      );
      await business(resource, 200, a, { method: "POST", body: {} }, suffix);
      await business(
        resource,
        409,
        a,
        { method: "PATCH", body: { name: "Archived edit" } },
        "/" + row.id,
      );
      const current = (
        await business<Page>(resource, 200, a, {}, "?status=active")
      ).data;
      const archival = (
        await business<Page>(resource, 200, a, {}, "?status=archived")
      ).data;
      assert.ok(!current.items.some(({ id }) => id === row.id));
      assert.ok(archival.items.some(({ id }) => id === row.id));
      assert.equal(
        await db.auditRecord.count({
          where: {
            entityId: row.id,
            organizationId: a.organizationId,
            action: { endsWith: ".archive" },
          },
        }),
        1,
      );
    }
    await create(
      "skus",
      a,
      { name: "Archived parent", code: "NEW-CODE", productId: itemA.id },
      409,
    );
    const raceProduct = (
      await create("products", a, { name: "Fictional concurrent archive" })
    ).data;
    const [creation, archival] = await Promise.all([
      business("skus", [201, 409], a, {
        method: "POST",
        body: {
          name: "Concurrent SKU",
          code: "RACE-ONE",
          productId: raceProduct.id,
        },
      }),
      business(
        "products",
        [200, 409],
        a,
        { method: "POST", body: {} },
        "/" + raceProduct.id + "/archive",
      ),
    ]);
    assert.ok(
      (creation.status === 201 && archival.status === 409) ||
        (creation.status === 409 && archival.status === 200),
    );
    const raceParent = await db.product.findUniqueOrThrow({
      where: { id: raceProduct.id },
    });
    const activeChildren = await db.sku.count({
      where: {
        organizationId: a.organizationId,
        productId: raceProduct.id,
        archivedAt: null,
      },
    });
    assert.ok(!(raceParent.archivedAt && activeChildren > 0));
    t.diagnostic(
      "All four resources passed create, edit, scoped read, filtering and archival with single audit records.",
    );

    const switched = await request<SessionBody>("/auth/organization", 200, {
      method: "POST",
      session: inventory,
      body: { organizationId: ownerB.organizationId },
    });
    assert.equal(switched.data.role, "VIEWER");
    assert.equal(switched.data.organization.id, ownerB.organizationId);
    assert.equal(switched.data.organizations.length, 2);
    const switchedCookie = expectSessionCookie(switched.cookie);
    assert.ok(
      switchedCookie !== inventory.cookie,
      "Organization switch reused a cookie token.",
    );
    const switchedRecord = await db.session.findUniqueOrThrow({
      where: { tokenHash: cookieHash(switchedCookie) },
    });
    assert.equal(
      switchedRecord.expiresAt.getTime(),
      inventory.expiresAt.getTime(),
    );
    const switchedSession = {
      cookie: switchedCookie,
      organizationId: ownerB.organizationId,
      expiresAt: switchedRecord.expiresAt,
    };
    await request("/auth/session", 401, { session: inventory });
    await create(
      "products",
      switchedSession,
      { name: "Viewer in second organization" },
      403,
    );
    await db.membership.update({
      where: {
        organizationId_userId: {
          organizationId: ownerB.organizationId,
          userId: manager.userId,
        },
      },
      data: { role: "INVENTORY_MANAGER" },
    });
    const updatedRole = (
      await request<SessionBody>("/auth/session", 200, {
        session: switchedSession,
      })
    ).data.role;
    assert.equal(updatedRole, "INVENTORY_MANAGER");
    await create("products", switchedSession, {
      name: "Permitted after role change",
    });
    const logout = await request("/auth/sign-out", 204, {
      method: "POST",
      session: inventory,
      body: {},
    });
    assert.ok(
      /;\s*Max-Age=0\b/.test(logout.cookie),
      "Sign-out did not clear the cookie.",
    );
    await request("/auth/sign-out", 204, {
      method: "POST",
      session: switchedSession,
      body: {},
    });
    await request("/products", 401, { session: switchedSession });
    assert.ok(
      (await db.session.findUniqueOrThrow({ where: { id: switchedRecord.id } }))
        .revokedAt,
    );

    const racing = await login(db, manager, "INVENTORY_MANAGER");
    const [rotation] = await Promise.all([
      request<SessionBody>("/auth/organization", [200, 401], {
        method: "POST",
        session: racing,
        body: { organizationId: ownerB.organizationId },
      }),
      request("/auth/sign-out", 204, {
        method: "POST",
        session: racing,
        body: {},
      }),
    ]);
    await request("/auth/session", 401, { session: racing });
    if (rotation.status === 200) {
      await request("/auth/session", 401, {
        session: {
          cookie: expectSessionCookie(rotation.cookie),
          organizationId: ownerB.organizationId,
          expiresAt: racing.expiresAt,
        },
      });
    }

    const past = new Date(Date.now() - 60_000);
    await db.session.update({
      where: { tokenHash: cookieHash(readOnly.cookie) },
      data: { expiresAt: past, createdAt: new Date(past.getTime() - 1_000) },
    });
    await request("/auth/session", 401, { session: readOnly });
    await request("/warehouses", 401, { session: readOnly });
    const audited = await db.auditRecord.findMany({
      where: { actorUserId: manager.userId, action: { startsWith: "AUTH_" } },
      select: { action: true },
    });
    for (const action of [
      "AUTH_SIGN_IN",
      "AUTH_ORGANIZATION_SWITCH",
      "AUTH_SIGN_OUT",
    ]) {
      assert.ok(
        audited.some((entry) => entry.action === action),
        "Missing corresponding security record.",
      );
    }
    t.diagnostic(
      "Organization switch rotated the token without extending expiry. Current role, revocation, expiry and security audit passed.",
    );
  },
);
