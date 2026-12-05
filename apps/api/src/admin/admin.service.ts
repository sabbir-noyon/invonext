import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import type { SessionPrincipal } from "../auth/index.js";
import { Database } from "../database.js";
import type { Prisma, Role } from "../generated/prisma/client.js";
import { purchaseTransaction } from "../phase-two.js";
import type { AuditOptions, MemberOptions } from "./input.js";

type Transaction = Prisma.TransactionClient;

const organizationSelect = { id: true, slug: true, name: true } as const;
const memberSelect = {
  userId: true,
  role: true,
  createdAt: true,
  user: { select: { name: true, email: true } },
} as const;

function assertAdministrator(role: Role): void {
  if (role !== "OWNER" && role !== "ADMIN") throw new ForbiddenException();
}

function memberView({
  userId,
  role,
  createdAt,
  user,
}: Prisma.MembershipGetPayload<{ select: typeof memberSelect }>) {
  return { userId, role, createdAt, name: user.name, email: user.email };
}

async function lockActor(
  tx: Transaction,
  { organizationId, userId, sessionId }: SessionPrincipal,
): Promise<Role> {
  const [organization] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE
  `;
  if (!organization) throw new NotFoundException();

  const current = await tx.session.findFirst({
    where: {
      id: sessionId,
      organizationId,
      userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: { membership: { select: { role: true } } },
  });
  if (!current) throw new UnauthorizedException();

  const { role } = current.membership;
  assertAdministrator(role);
  return role;
}

@Injectable()
export class AdminService {
  constructor(private readonly db: Database) {}

  organization({ organizationId, role }: SessionPrincipal) {
    assertAdministrator(role);
    return this.db.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: organizationSelect,
    });
  }

  rename(principal: SessionPrincipal, name: string) {
    if (principal.role !== "OWNER") throw new ForbiddenException();
    const { organizationId, userId } = principal;
    return purchaseTransaction(this.db, async (tx) => {
      if ((await lockActor(tx, principal)) !== "OWNER")
        throw new ForbiddenException();
      const where = { id: organizationId };
      const current = await tx.organization.findUniqueOrThrow({
        where,
        select: organizationSelect,
      });
      if (current.name === name) return current;

      const changed = await tx.organization.update({
        where,
        data: { name },
        select: organizationSelect,
      });
      await tx.auditRecord.create({
        data: {
          organizationId,
          actorUserId: userId,
          action: "organization.update",
          entityType: "organization",
          entityId: organizationId,
        },
      });
      return changed;
    });
  }

  async members(
    { organizationId, role }: SessionPrincipal,
    { page, limit, q }: MemberOptions,
  ) {
    assertAdministrator(role);
    const literal = q?.replace(/[\\%_]/g, (character) => "\\" + character);
    const match = literal
      ? { contains: literal, mode: "insensitive" as const }
      : undefined;
    const where: Prisma.MembershipWhereInput = {
      organizationId,
      user: match ? { OR: [{ name: match }, { email: match }] } : undefined,
    };

    const [rows, total] = await this.db.$transaction(
      [
        this.db.membership.findMany({
          where,
          orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
          skip: (page - 1) * limit,
          take: limit,
          select: memberSelect,
        }),
        this.db.membership.count({ where }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    return { items: rows.map(memberView), page, limit, total };
  }

  changeRole(principal: SessionPrincipal, subjectId: string, nextRole: Role) {
    assertAdministrator(principal.role);
    const { organizationId, userId } = principal;
    return purchaseTransaction(this.db, async (tx) => {
      const actorRole = await lockActor(tx, principal);
      const where = {
        organizationId_userId: { organizationId, userId: subjectId },
      };
      const subject = await tx.membership.findUnique({
        where,
        select: memberSelect,
      });
      if (!subject) throw new NotFoundException();

      if (
        actorRole === "ADMIN" &&
        [subject.role, nextRole].some(
          (role) => role === "OWNER" || role === "ADMIN",
        )
      ) {
        throw new ForbiddenException();
      }
      if (subject.role === nextRole) return memberView(subject);
      if (subject.role === "OWNER" && nextRole !== "OWNER") {
        const owners = await tx.membership.count({
          where: { organizationId, role: "OWNER" },
        });
        if (owners <= 1)
          throw new ConflictException(
            "The organization needs at least one owner.",
          );
      }

      // Sessions resolve the current membership at authentication rather than storing a role claim.
      const changed = await tx.membership.update({
        where,
        data: { role: nextRole },
        select: memberSelect,
      });
      await tx.auditRecord.create({
        data: {
          organizationId,
          actorUserId: userId,
          action: "membership.role.update",
          entityType: "membership",
          entityId: subjectId,
        },
      });
      return memberView(changed);
    });
  }

  async audit(
    { organizationId, role }: SessionPrincipal,
    { page, limit, action, entityType }: AuditOptions,
  ) {
    assertAdministrator(role);
    const where = { organizationId, action, entityType };
    const [rows, total] = await this.db.$transaction(
      [
        this.db.auditRecord.findMany({
          where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          skip: (page - 1) * limit,
          take: limit,
          select: {
            id: true,
            action: true,
            entityType: true,
            entityId: true,
            createdAt: true,
            actorUserId: true,
            actorConnectorId: true,
          },
        }),
        this.db.auditRecord.count({ where }),
      ],
      { isolationLevel: "RepeatableRead" },
    );

    const items = rows.map(({ actorUserId, actorConnectorId, ...event }) => {
      if (actorUserId)
        return { ...event, actor: { type: "USER" as const, id: actorUserId } };
      if (actorConnectorId)
        return {
          ...event,
          actor: { type: "CONNECTOR" as const, id: actorConnectorId },
        };
      throw new Error("The audit event has no recorded actor.");
    });
    return { items, page, limit, total };
  }
}
