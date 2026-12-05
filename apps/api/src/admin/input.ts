import { BadRequestException } from "@nestjs/common";
import type { Role } from "../generated/prisma/client.js";

export const roles = [
  "OWNER",
  "ADMIN",
  "INVENTORY_MANAGER",
  "ORDER_OPERATOR",
  "VIEWER",
] as const satisfies readonly Role[];
export const maxPage = 10_000;
export const maxLimit = 100;
export const maxQuery = 100;

export type PageOptions = { page: number; limit: number };
export type MemberOptions = PageOptions & { q?: string };
export type AuditOptions = PageOptions & {
  action?: string;
  entityType?: string;
};

function fields(value: unknown, allowed: readonly string[]) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException("Expected an object.");
  }
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !allowed.includes(key))) {
    throw new BadRequestException("Request contains an unsupported field.");
  }
  return input;
}

function boundedInteger(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value === "string" && /^[0-9]{1,5}$/.test(value)) {
    const parsed = Number(value);
    if (parsed >= 1 && parsed <= max) return parsed;
  }
  throw new BadRequestException("Pagination is out of range.");
}

function pageOptions(input: Record<string, unknown>): PageOptions {
  return {
    page: boundedInteger(input.page, 1, maxPage),
    limit: boundedInteger(input.limit, 20, maxLimit),
  };
}

export function readOrganizationName(body: unknown): string {
  const { name } = fields(body, ["name"]);
  if (typeof name === "string" && !/\p{Cc}/u.test(name)) {
    const trimmed = name.trim();
    if (trimmed.length > 0 && trimmed.length <= 120) return trimmed;
  }
  throw new BadRequestException("Provide a valid organization name.");
}

export function readRole(body: unknown): Role {
  const { role } = fields(body, ["role"]);
  const value = roles.find((entry) => entry === role);
  if (value) return value;
  throw new BadRequestException("Provide a valid membership role.");
}

export function readMembers(query: unknown): MemberOptions {
  const input = fields(query, ["page", "limit", "q"]);
  const { q } = input;
  if (
    q !== undefined &&
    (typeof q !== "string" || q.length > maxQuery || q.includes("\u0000"))
  ) {
    throw new BadRequestException("The search text is invalid.");
  }
  return { ...pageOptions(input), q: q?.trim() };
}

function optionalCode(value: unknown, max: number): string | undefined {
  if (value === undefined || value === "") return;
  if (
    typeof value === "string" &&
    value.length <= max &&
    /^[A-Za-z0-9._-]+$/.test(value)
  ) {
    return value;
  }
  throw new BadRequestException("The audit filter is invalid.");
}

export function readAudit(query: unknown): AuditOptions {
  const input = fields(query, ["page", "limit", "action", "entityType"]);
  return {
    ...pageOptions(input),
    action: optionalCode(input.action, 64),
    entityType: optionalCode(input.entityType, 32),
  };
}
