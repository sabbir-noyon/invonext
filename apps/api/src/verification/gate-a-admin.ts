import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  readApiConfig,
  readAppOrigin,
  readLocalMigrationUrl,
} from "../config.js";
import type { Database } from "../database.js";
import type { Role } from "../generated/prisma/client.js";
import { provisionAccount } from "../provision-account.js";

const api = "http://127.0.0.1:3321/api/v1";
type Account = {
  organizationId: string;
  userId: string;
  email: string;
  cookie: string;
};
type Page<T> = { items: T[]; page: number; limit: number; total: number };
type Member = {
  userId: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
};
type Audit = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  createdAt: string;
  actor: { type: "USER" | "CONNECTOR"; id: string };
};

async function call(
  method: "GET" | "POST" | "PATCH",
  path: string,
  account?: Account,
  options: {
    body?: object;
    expectedOrganization?: string;
    origin?: string;
  } = {},
) {
  return fetch(api + path, {
    method,
    headers: {
      ...(account && { Cookie: account.cookie }),
      ...(options.body !== undefined && {
        "Content-Type": "application/json",
        Origin: options.origin ?? readAppOrigin(),
      }),
      ...(options.body !== undefined &&
        account && {
          "X-InvoNext-Organization":
            options.expectedOrganization ?? account.organizationId,
        }),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
}

async function status(response: Response, expected: number) {
  assert.equal(
    response.status,
    expected,
    "Unexpected administration HTTP status.",
  );
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  await response.body?.cancel();
}

async function data<T>(response: Response, expected = 200): Promise<T> {
  assert.equal(
    response.status,
    expected,
    "Unexpected administration HTTP status.",
  );
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/);
  return response.json() as Promise<T>;
}

async function account(
  db: Database,
  slug: string,
  role: Role,
): Promise<Account> {
  const email = randomUUID() + "@example.invalid";
  const password = randomBytes(24).toString("base64url");
  const { organizationId, userId } = await provisionAccount(db, {
    email,
    password,
    role,
    name: "Fictional administration " + role,
    slug,
    organizationName: "Fictional administration " + slug,
  });
  const response = await call("POST", "/auth/sign-in", undefined, {
    body: { email, password },
  });
  assert.equal(response.status, 200, "Fictional account could not sign in.");
  const cookie = response.headers.getSetCookie()[0]?.split(";", 1)[0];
  assert.ok(cookie, "Fictional session cookie is missing.");
  await response.body?.cancel();
  return { organizationId, userId, email, cookie };
}

function roleChange(actor: Account, target: Account, role: Role) {
  return call("PATCH", "/admin/members/" + target.userId, actor, {
    body: { role },
  });
}

async function concurrentlyDemote(db: Database, a: Account, b: Account) {
  let pending: Promise<Response[]> | undefined;
  try {
    await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${a.organizationId}::uuid FOR UPDATE`;
        pending = Promise.all([
          roleChange(a, a, "ADMIN"),
          roleChange(b, b, "ADMIN"),
        ]);
        void pending.catch(() => undefined);

        const deadline = performance.now() + 2_600;
        do {
          const [{ count }] = await db.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query ILIKE '%SELECT id FROM organizations%FOR UPDATE%'
        `;
          if (count >= 2n) return;
          await delay(30);
        } while (performance.now() < deadline);
        throw new Error(
          "Both owner changes did not reach the organization lock.",
        );
      },
      { timeout: 6_000 },
    );
  } catch (error) {
    await pending?.catch(() => undefined);
    throw error;
  }
  assert.ok(pending, "Concurrent role requests were not started.");
  const responses = await pending;
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  for (const response of responses) await response.body?.cancel();
  assert.equal(
    await db.membership.count({
      where: { organizationId: a.organizationId, role: "OWNER" },
    }),
    1,
  );
}

export async function verifyAdmin(db: Database): Promise<void> {
  const config = readApiConfig();
  assert.equal(config.port, 3321);
  assert.equal(config.databaseUrl, readLocalMigrationUrl());
  assert.equal(readAppOrigin(), "http://127.0.0.1:3320");

  const tag = "gate-a-admin-" + randomUUID();
  const owner = await account(db, tag + "-a", "OWNER");
  const admin = await account(db, tag + "-a", "ADMIN");
  const formerViewer = await account(db, tag + "-a", "VIEWER");
  const outside = await account(db, tag + "-b", "OWNER");
  assert.notEqual(owner.organizationId, outside.organizationId);

  await status(await call("GET", "/admin/members"), 401);
  for (const route of ["organization", "members", "audit"]) {
    await status(await call("GET", "/admin/" + route, formerViewer), 403);
  }
  await status(await roleChange(owner, owner, "ADMIN"), 409);
  assert.equal(
    await db.membership.count({
      where: { organizationId: owner.organizationId, role: "OWNER" },
    }),
    1,
  );
  await status(await roleChange(admin, owner, "VIEWER"), 403);
  await status(await roleChange(admin, admin, "OWNER"), 403);
  await status(await roleChange(owner, outside, "VIEWER"), 404);

  const outsideSearch = new URLSearchParams({ q: outside.email, limit: "1" });
  const absent = await data<Page<Member>>(
    await call("GET", "/admin/members?" + outsideSearch, owner),
  );
  assert.deepEqual(absent, { items: [], page: 1, limit: 1, total: 0 });
  const members = await data<Page<Member>>(
    await call("GET", "/admin/members?limit=1&page=2", owner),
  );
  assert.equal(members.total, 3);
  assert.equal(members.page, 2);
  assert.equal(members.limit, 1);
  assert.equal(members.items.length, 1);
  assert.deepEqual(Object.keys(members.items[0]).sort(), [
    "createdAt",
    "email",
    "name",
    "role",
    "userId",
  ]);
  await status(await call("GET", "/admin/members?limit=101", owner), 400);

  const lowered = await data<Member>(
    await roleChange(admin, formerViewer, "ORDER_OPERATOR"),
  );
  assert.equal(lowered.role, "ORDER_OPERATOR");
  assert.equal(lowered.userId, formerViewer.userId);
  const rechecked = await data<{ role: Role }>(
    await call("GET", "/auth/session", formerViewer),
  );
  assert.equal(rechecked.role, "ORDER_OPERATOR");
  await status(await call("GET", "/admin/members", formerViewer), 403);
  await data<Member>(await roleChange(owner, formerViewer, "ADMIN"));
  await data<Page<Member>>(await call("GET", "/admin/members", formerViewer));
  await status(await roleChange(admin, formerViewer, "VIEWER"), 403);

  const name = "Fictional renamed organization " + tag;
  await status(
    await call("PATCH", "/admin/organization", admin, { body: { name } }),
    403,
  );
  await status(
    await call("PATCH", "/admin/organization", owner, {
      body: { name },
      expectedOrganization: outside.organizationId,
    }),
    409,
  );
  await status(
    await call("PATCH", "/admin/organization", owner, {
      body: { name },
      origin: "https://outside.example.invalid",
    }),
    403,
  );
  await status(
    await call("PATCH", "/admin/organization", owner, {
      body: { name, slug: "untrusted" },
    }),
    400,
  );
  const renamed = await data<{ id: string; name: string; slug: string }>(
    await call("PATCH", "/admin/organization", owner, { body: { name } }),
  );
  assert.deepEqual(renamed, {
    id: owner.organizationId,
    name,
    slug: tag + "-a",
  });
  const observed = await data<typeof renamed>(
    await call("GET", "/admin/organization", admin),
  );
  assert.deepEqual(observed, renamed);
  const outsider = await data<typeof renamed>(
    await call("GET", "/admin/organization", outside),
  );
  assert.equal(outsider.id, outside.organizationId);
  assert.notEqual(outsider.name, name);

  await data<Member>(await roleChange(owner, formerViewer, "OWNER"));
  await concurrentlyDemote(db, owner, formerViewer);
  const roleAudit = await data<Page<Audit>>(
    await call(
      "GET",
      "/admin/audit?action=membership.role.update&entityType=membership",
      admin,
    ),
  );
  assert.equal(roleAudit.total, 4);
  for (const event of roleAudit.items) {
    assert.deepEqual(Object.keys(event).sort(), [
      "action",
      "actor",
      "createdAt",
      "entityId",
      "entityType",
      "id",
    ]);
    assert.deepEqual(Object.keys(event.actor).sort(), ["id", "type"]);
    assert.equal(event.actor.type, "USER");
    assert.ok(
      [admin.userId, owner.userId, formerViewer.userId].includes(
        event.actor.id,
      ),
    );
    assert.ok([owner.userId, formerViewer.userId].includes(event.entityId));
  }
  const renameAudit = await data<Page<Audit>>(
    await call("GET", "/admin/audit?action=organization.update", admin),
  );
  assert.equal(renameAudit.total, 1);
  assert.equal(renameAudit.items[0].entityId, owner.organizationId);
  assert.deepEqual(renameAudit.items[0].actor, {
    type: "USER",
    id: owner.userId,
  });
  const foreignAudit = await data<Page<Audit>>(
    await call("GET", "/admin/audit?action=membership.role.update", outside),
  );
  assert.equal(foreignAudit.total, 0);
  console.log(
    "Administration isolation, membership permissions, the concurrent last-owner guard, live session roles, rename, and redacted audit verified.",
  );
}
