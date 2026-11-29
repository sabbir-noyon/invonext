import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Database } from "../database.js";
import type { Prisma, Role } from "../generated/prisma/client.js";
import { LoginBudget } from "./login-budget.js";
import { verifyPassword } from "./password.js";
import {
  newSessionToken,
  sessionLifetimeMs,
  tokenDigest,
} from "./session-cookie.js";

export interface SessionPrincipal {
  userId: string;
  organizationId: string;
  role: Role;
  sessionId: string;
}

interface OrganizationView {
  id: string;
  name: string;
  slug: string;
}

interface MembershipView extends OrganizationView {
  role: Role;
}

export interface SessionView {
  user: { id: string; email: string; name: string };
  organization: OrganizationView;
  role: Role;
  organizations: MembershipView[];
}

interface IssuedSession {
  token: string;
  expiresAt: Date;
  view: SessionView;
}

type AuditAction =
  | "AUTH_SIGN_IN"
  | "AUTH_ORGANIZATION_SWITCH"
  | "AUTH_SIGN_OUT"
  | "AUTH_SESSION_REVOKED";

const userFields = { id: true, email: true, name: true } as const;
const organizationFields = { id: true, name: true, slug: true } as const;
const auditSessionFields = {
  id: true,
  userId: true,
  organizationId: true,
} as const;
const predecessorGraceMs = 30_000;
const sessionFields = {
  ...auditSessionFields,
  membership: { select: { role: true } },
} as const;

function view(
  user: SessionView["user"],
  selected: MembershipView,
  organizations: MembershipView[],
): SessionView {
  const { role, ...organization } = selected;
  return { user, organization, role, organizations };
}

function activeAt(now: Date) {
  return { expiresAt: { gt: now }, revokedAt: null };
}

async function organizationsFor(
  db: Prisma.TransactionClient,
  userId: string,
): Promise<MembershipView[]> {
  const memberships = await db.membership.findMany({
    where: { userId },
    orderBy: { organization: { slug: "asc" } },
    select: { role: true, organization: { select: organizationFields } },
  });
  return memberships.map(({ role, organization }) => ({
    ...organization,
    role,
  }));
}

async function audit(
  db: Prisma.TransactionClient,
  session: { id: string; organizationId: string; userId: string },
  action: AuditAction,
): Promise<void> {
  await db.auditRecord.create({
    data: {
      organizationId: session.organizationId,
      actorUserId: session.userId,
      entityType: "SESSION",
      entityId: session.id,
      action,
    },
  });
}

async function revokeActive(
  db: Prisma.TransactionClient,
  id: string,
  now: Date,
): Promise<boolean> {
  const result = await db.session.updateMany({
    where: { id, ...activeAt(now) },
    data: { revokedAt: now },
  });
  return result.count === 1;
}

async function lockFamily(
  db: Prisma.TransactionClient,
  familyId: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id
    FROM session_families
    WHERE id = ${familyId}::uuid
    FOR UPDATE
  `;
  return rows.length === 1;
}

async function retireCookie(
  db: Prisma.TransactionClient,
  token: string,
  action: "AUTH_SIGN_OUT" | "AUTH_SESSION_REVOKED",
): Promise<void> {
  const where = { tokenHash: tokenDigest(token) };
  const family = await db.session.findUnique({
    where,
    select: { familyId: true },
  });
  if (!family || !(await lockFamily(db, family.familyId))) {
    return;
  }

  const presented = await db.session.findUnique({
    where,
    select: { userId: true, expiresAt: true, revokedAt: true },
  });
  const now = new Date();
  if (!presented || presented.expiresAt <= now) {
    return;
  }
  if (presented.revokedAt !== null) {
    const elapsed = now.getTime() - presented.revokedAt.getTime();
    if (elapsed < 0 || elapsed > predecessorGraceMs) {
      return;
    }
  }

  // A recent predecessor can end a family, but can never authenticate or rotate it.
  const current = await db.session.findFirst({
    where: {
      familyId: family.familyId,
      userId: presented.userId,
      ...activeAt(now),
    },
    select: auditSessionFields,
  });
  if (current && (await revokeActive(db, current.id, now))) {
    await audit(db, current, action);
  }
}

async function issue(
  db: Prisma.TransactionClient,
  user: SessionView["user"],
  selected: MembershipView,
  organizations: MembershipView[],
  familyId: string,
  expiresAt: Date,
  action: "AUTH_SIGN_IN" | "AUTH_ORGANIZATION_SWITCH",
): Promise<IssuedSession> {
  const token = newSessionToken();
  const session = await db.session.create({
    data: {
      tokenHash: tokenDigest(token),
      organizationId: selected.id,
      userId: user.id,
      familyId,
      expiresAt,
    },
    select: auditSessionFields,
  });
  await audit(db, session, action);
  return { token, expiresAt, view: view(user, selected, organizations) };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly budget: LoginBudget,
  ) {}

  async signIn(
    email: string,
    password: string,
    source: string,
    previousToken: string | undefined,
  ): Promise<IssuedSession> {
    const user = await this.budget.run(source, email, async () => {
      const candidate = await this.db.user.findUnique({
        where: { email },
        select: { id: true, passwordHash: true },
      });
      if (
        !(await verifyPassword(password, candidate?.passwordHash)) ||
        candidate === null
      ) {
        throw new UnauthorizedException("Invalid credentials.");
      }
      return candidate;
    });

    return this.db.$transaction(
      async (db) => {
        const currentUser = await db.user.findFirst({
          where: { id: user.id, passwordHash: user.passwordHash },
          select: userFields,
        });
        const organizations = await organizationsFor(db, user.id);
        const selected = organizations[0];
        if (!currentUser || !selected) {
          throw new UnauthorizedException("Invalid credentials.");
        }

        if (previousToken) {
          await retireCookie(db, previousToken, "AUTH_SESSION_REVOKED");
        }
        const family = await db.sessionFamily.create({
          data: {},
          select: { id: true },
        });
        return issue(
          db,
          currentUser,
          selected,
          organizations,
          family.id,
          new Date(Date.now() + sessionLifetimeMs),
          "AUTH_SIGN_IN",
        );
      },
      { isolationLevel: "ReadCommitted" },
    );
  }

  async authenticate(token: string): Promise<SessionPrincipal> {
    const session = await this.db.session.findFirst({
      where: { tokenHash: tokenDigest(token), ...activeAt(new Date()) },
      select: sessionFields,
    });
    if (!session) {
      throw new UnauthorizedException("Session required.");
    }
    return {
      userId: session.userId,
      organizationId: session.organizationId,
      role: session.membership.role,
      sessionId: session.id,
    };
  }

  async session(principal: SessionPrincipal): Promise<SessionView> {
    const [user, organizations] = await Promise.all([
      this.db.user.findUnique({
        where: { id: principal.userId },
        select: userFields,
      }),
      organizationsFor(this.db, principal.userId),
    ]);
    const selected = organizations.find(
      ({ id }) => id === principal.organizationId,
    );
    if (!user || !selected) {
      throw new UnauthorizedException("Session required.");
    }
    return view(user, selected, organizations);
  }

  async switchOrganization(
    principal: SessionPrincipal,
    organizationId: string,
  ): Promise<IssuedSession> {
    return this.db.$transaction(
      async (db) => {
        const identity = {
          id: principal.sessionId,
          userId: principal.userId,
          organizationId: principal.organizationId,
        };
        const family = await db.session.findFirst({
          where: identity,
          select: { familyId: true },
        });
        if (!family || !(await lockFamily(db, family.familyId))) {
          throw new UnauthorizedException("Session required.");
        }

        const session = await db.session.findFirst({
          where: {
            ...identity,
            familyId: family.familyId,
            ...activeAt(new Date()),
          },
          select: {
            id: true,
            expiresAt: true,
            membership: { select: { user: { select: userFields } } },
          },
        });
        if (!session) {
          throw new UnauthorizedException("Session required.");
        }
        const organizations = await organizationsFor(db, principal.userId);
        const selected = organizations.find(({ id }) => id === organizationId);
        if (!selected) {
          throw new ForbiddenException("Organization access denied.");
        }
        if (!(await revokeActive(db, session.id, new Date()))) {
          throw new UnauthorizedException("Session required.");
        }
        return issue(
          db,
          session.membership.user,
          selected,
          organizations,
          family.familyId,
          session.expiresAt,
          "AUTH_ORGANIZATION_SWITCH",
        );
      },
      { isolationLevel: "ReadCommitted" },
    );
  }

  async signOut(token: string | undefined): Promise<void> {
    if (token) {
      await this.db.$transaction(
        (db) => retireCookie(db, token, "AUTH_SIGN_OUT"),
        {
          isolationLevel: "ReadCommitted",
        },
      );
    }
  }
}
