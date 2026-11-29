import { BadRequestException } from "@nestjs/common";

export type Resource = "products" | "skus" | "warehouses" | "suppliers";
export type ProductCreate = { name: string; description?: string | null };
export type SkuCreate = { name: string; code: string; productId: string };
export type WarehouseCreate = { name: string; location?: string | null };
export type SupplierCreate = { name: string; email?: string | null };
export type ProductPatch = Partial<ProductCreate>;
export type SkuPatch = { name?: string };
export type WarehousePatch = Partial<WarehouseCreate>;
export type SupplierPatch = Partial<SupplierCreate>;

export type ListOptions = {
  q?: string;
  status: "active" | "archived" | "all";
  page: number;
  limit: number;
};

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function invalid(message: string): never {
  throw new BadRequestException(message);
}

function fields(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return invalid("Expected an object.");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    return invalid("Request contains an unsupported field.");
  }
  return record;
}

function text(value: unknown, field: string, max: number, min = 0): string {
  if (typeof value !== "string") {
    return invalid(field + " must be text.");
  }
  const trimmed = value.trim();
  if (
    trimmed.length < min ||
    trimmed.length > max ||
    value.includes("\u0000")
  ) {
    return invalid(field + " has an invalid length or character.");
  }
  return trimmed;
}

function nullable(value: unknown, field: string, max: number): string | null {
  return value === null ? null : text(value, field, max);
}

function email(value: unknown): string | null {
  const address = nullable(value, "Email", 254);
  if (address === null) {
    return null;
  }

  const [local, domain, extra] = address.split("@");
  const localPattern =
    /^[A-Za-z0-9!#$%&'*+/=?^_{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_{|}~-]+)*$/;
  const domainPattern =
    /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
  if (
    extra !== undefined ||
    !local ||
    local.length > 64 ||
    !localPattern.test(local) ||
    !domain ||
    !domainPattern.test(domain)
  ) {
    return invalid("Email must be a valid email address.");
  }
  return address;
}

function name(value: unknown): string {
  const result = text(value, "Name", 120, 1);
  if (/\p{Cc}/u.test(result)) {
    return invalid("Name must not contain control characters.");
  }
  return result;
}

export function resourceId(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) {
    return invalid("Expected a UUID.");
  }
  return value;
}

function boundedInteger(
  value: unknown,
  label: string,
  fallback: number,
  max: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "string" || !/^[0-9]{1,5}$/.test(value)) {
    return invalid(label + " must be an integer.");
  }
  const number = Number(value);
  if (number < 1 || number > max) {
    return invalid(label + " is out of range.");
  }
  return number;
}

export function listOptions(query: unknown): ListOptions {
  const input = fields(query, ["q", "page", "limit", "status"]);
  const status = input.status === undefined ? "active" : input.status;
  if (status !== "active" && status !== "archived" && status !== "all") {
    return invalid("Status must be active, archived or all.");
  }
  return {
    q: input.q === undefined ? undefined : text(input.q, "Search", 100),
    status,
    page: boundedInteger(input.page, "Page", 1, 10_000),
    limit: boundedInteger(input.limit, "Limit", 20, 100),
  };
}

function editFields(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  const input = fields(value, allowed);
  if (Object.keys(input).length === 0) {
    return invalid("Provide at least one field to update.");
  }
  return input;
}

export function productCreate(body: unknown): ProductCreate {
  const input = fields(body, ["name", "description"]);
  return {
    name: name(input.name),
    description:
      input.description === undefined
        ? undefined
        : nullable(input.description, "Description", 2000),
  };
}

export function productPatch(body: unknown): ProductPatch {
  const input = editFields(body, ["name", "description"]);
  return {
    name: input.name === undefined ? undefined : name(input.name),
    description:
      input.description === undefined
        ? undefined
        : nullable(input.description, "Description", 2000),
  };
}

export function skuCreate(body: unknown): SkuCreate {
  const input = fields(body, ["name", "code", "productId"]);
  const code = text(input.code, "Code", 64, 1);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code)) {
    return invalid(
      "Code must begin with a letter or digit and may contain letters, digits, periods, underscores or hyphens.",
    );
  }
  return {
    name: name(input.name),
    code: code.toUpperCase(),
    productId: resourceId(input.productId),
  };
}

export function skuPatch(body: unknown): SkuPatch {
  return { name: name(editFields(body, ["name"]).name) };
}

export function warehouseCreate(body: unknown): WarehouseCreate {
  const input = fields(body, ["name", "location"]);
  return {
    name: name(input.name),
    location:
      input.location === undefined
        ? undefined
        : nullable(input.location, "Location", 200),
  };
}

export function warehousePatch(body: unknown): WarehousePatch {
  const input = editFields(body, ["name", "location"]);
  return {
    name: input.name === undefined ? undefined : name(input.name),
    location:
      input.location === undefined
        ? undefined
        : nullable(input.location, "Location", 200),
  };
}

export function supplierCreate(body: unknown): SupplierCreate {
  const input = fields(body, ["name", "email"]);
  return {
    name: name(input.name),
    email: input.email === undefined ? undefined : email(input.email),
  };
}

export function supplierPatch(body: unknown): SupplierPatch {
  const input = editFields(body, ["name", "email"]);
  return {
    name: input.name === undefined ? undefined : name(input.name),
    email: input.email === undefined ? undefined : email(input.email),
  };
}

export function archiveBody(body: unknown): void {
  if (body !== undefined) {
    fields(body, []);
  }
}
