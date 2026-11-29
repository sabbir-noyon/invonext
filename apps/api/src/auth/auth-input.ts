import { BadRequestException } from "@nestjs/common";
import { isPasswordInput } from "./password.js";

const emailFormat = /^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u;
const uuidFormat = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function normalizeAuthEmail(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const email = value.trim().toLowerCase();
  return email.length <= 254 && emailFormat.test(email) ? email : undefined;
}

function readBody(
  body: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    Object.keys(body).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(body, key))
  ) {
    throw new BadRequestException("Invalid request body.");
  }
  return body as Record<string, unknown>;
}

export function readSignIn(body: unknown): { email: string; password: string } {
  const fields = readBody(body, ["email", "password"]);
  const email = normalizeAuthEmail(fields.email);
  if (!email || !isPasswordInput(fields.password)) {
    throw new BadRequestException("Invalid credentials format.");
  }
  return { email, password: fields.password };
}

export function readOrganization(body: unknown): string {
  const { organizationId } = readBody(body, ["organizationId"]);
  if (typeof organizationId !== "string" || !uuidFormat.test(organizationId)) {
    throw new BadRequestException("Invalid organization identifier.");
  }
  return organizationId.toLowerCase();
}

export function readSignOut(body: unknown): void {
  readBody(body, []);
}
