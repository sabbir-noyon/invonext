import { BadRequestException } from "@nestjs/common";
import { resourceId } from "../business/input.js";

export const salesStatuses = [
  "DRAFT",
  "RESERVED",
  "FULFILLED",
  "CANCELLED",
] as const;
export const salesMaxLines = 50;
export const salesMaxQuantity = 1_000_000_000;
export const salesMaxSearchLength = 100;
export const salesDefaultLimit = 20;
export const salesMaxLimit = 100;
export const salesMaxPage = 10_000;

type SalesStatus = (typeof salesStatuses)[number];

export interface SalesDraft {
  warehouseId: string;
  lines: { skuId: string; orderedQuantity: number }[];
}

export interface SalesListOptions {
  q?: string;
  status: SalesStatus | "all";
  warehouseId?: string;
  page: number;
  limit: number;
}

function fields(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException("Expected an object.");
  }
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new BadRequestException("Request contains an unsupported field.");
  }
  return value as Record<string, unknown>;
}

export function readSalesDraft(body: unknown): SalesDraft {
  const { warehouseId, lines } = fields(body, ["warehouseId", "lines"]);
  const warehouse = resourceId(warehouseId).toLowerCase();
  if (
    !Array.isArray(lines) ||
    lines.length < 1 ||
    lines.length > salesMaxLines
  ) {
    throw new BadRequestException(
      "Provide between one and fifty sales order lines.",
    );
  }
  const seen = new Set<string>();
  return {
    warehouseId: warehouse,
    lines: lines.map((value: unknown) => {
      const { skuId, orderedQuantity } = fields(value, [
        "skuId",
        "orderedQuantity",
      ]);
      const sku = resourceId(skuId).toLowerCase();
      if (seen.has(sku)) {
        throw new BadRequestException(
          "Each SKU may appear only once per sales order.",
        );
      }
      if (
        typeof orderedQuantity !== "number" ||
        !Number.isSafeInteger(orderedQuantity) ||
        orderedQuantity < 1 ||
        orderedQuantity > salesMaxQuantity
      ) {
        throw new BadRequestException("The ordered quantity is out of range.");
      }
      seen.add(sku);
      return { skuId: sku, orderedQuantity };
    }),
  };
}

function queryInteger(
  value: unknown,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "string" && /^\d{1,5}$/.test(value)) {
    const number = Number(value);
    if (number >= 1 && number <= maximum) {
      return number;
    }
  }
  throw new BadRequestException("Pagination is out of range.");
}

export function readSalesList(query: unknown): SalesListOptions {
  const { q, status, warehouseId, page, limit } = fields(query, [
    "q",
    "status",
    "warehouseId",
    "page",
    "limit",
  ]);
  if (
    q !== undefined &&
    (typeof q !== "string" ||
      q.length > salesMaxSearchLength ||
      q.includes("\u0000"))
  ) {
    throw new BadRequestException("The search text is invalid.");
  }
  const filter =
    status === undefined || status === "all"
      ? "all"
      : salesStatuses.find((value) => value === status);
  if (!filter) {
    throw new BadRequestException("Invalid sales order status.");
  }
  return {
    q: q?.trim(),
    status: filter,
    warehouseId:
      warehouseId === undefined
        ? undefined
        : resourceId(warehouseId).toLowerCase(),
    page: queryInteger(page, 1, salesMaxPage),
    limit: queryInteger(limit, salesDefaultLimit, salesMaxLimit),
  };
}
