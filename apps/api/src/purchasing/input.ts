import { BadRequestException } from "@nestjs/common";
import { resourceId } from "../business/input.js";

export const orderStatuses = [
  "DRAFT",
  "SUBMITTED",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CANCELLED",
] as const;
export const maxLines = 50;
export const maxQuantity = 1_000_000_000;
export const maxUnitCost = 1_000_000_000;
export const pageLimit = 100;
export const pageMaximum = 10_000;
export const defaultLimit = 20;

const currencies = new Set<string>(Intl.supportedValuesOf("currency"));
type OrderStatus = (typeof orderStatuses)[number];

export type DraftValues = {
  supplierId: string;
  warehouseId: string;
  currency: string | null;
  lines: {
    skuId: string;
    orderedQuantity: number;
    unitCostMinor: number | null;
  }[];
};

export type OrderListOptions = {
  q?: string;
  warehouseId?: string;
  status: OrderStatus | "all";
  page: number;
  limit: number;
};

function object(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException("Expected an object.");
  }
  if (Object.keys(value).some((key) => !keys.includes(key))) {
    throw new BadRequestException("Request contains an unsupported field.");
  }
  return value as Record<string, unknown>;
}

function integer(value: unknown, minimum: number, maximum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new BadRequestException("The integer is outside the accepted range.");
  }
  return value;
}

function currencyCode(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || !/^[A-Za-z]{3}$/.test(value)) {
    throw new BadRequestException(
      "Currency must be a valid three-letter code.",
    );
  }
  const code = value.toUpperCase();
  if (!currencies.has(code)) {
    throw new BadRequestException(
      "Currency must be a valid three-letter code.",
    );
  }
  return code;
}

export function draftValues(body: unknown): DraftValues {
  const input = object(body, [
    "supplierId",
    "warehouseId",
    "currency",
    "lines",
  ]);
  const supplierId = resourceId(input.supplierId).toLowerCase();
  const warehouseId = resourceId(input.warehouseId).toLowerCase();
  const currency = currencyCode(input.currency);
  if (
    !Array.isArray(input.lines) ||
    input.lines.length === 0 ||
    input.lines.length > maxLines
  ) {
    throw new BadRequestException(
      "Provide between one and fifty purchase order lines.",
    );
  }
  const seen = new Set<string>();
  const lines = input.lines.map((value: unknown) => {
    const line = object(value, ["skuId", "orderedQuantity", "unitCostMinor"]);
    const skuId = resourceId(line.skuId).toLowerCase();
    if (seen.has(skuId)) {
      throw new BadRequestException(
        "Each SKU may appear only once per purchase order.",
      );
    }
    seen.add(skuId);
    const orderedQuantity = integer(line.orderedQuantity, 1, maxQuantity);
    const unitCostMinor =
      line.unitCostMinor === undefined || line.unitCostMinor === null
        ? null
        : integer(line.unitCostMinor, 0, maxUnitCost);
    if (unitCostMinor !== null && currency === null) {
      throw new BadRequestException(
        "Currency is required when a line has a unit cost.",
      );
    }
    return { skuId, orderedQuantity, unitCostMinor };
  });
  return { supplierId, warehouseId, currency, lines };
}

function queryInteger(
  value: unknown,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "string" || !/^\d{1,5}$/.test(value)) {
    throw new BadRequestException("The page and limit must be integers.");
  }
  return integer(Number(value), 1, maximum);
}

export function orderListOptions(query: unknown): OrderListOptions {
  const input = object(query, ["q", "status", "warehouseId", "page", "limit"]);
  if (
    input.q !== undefined &&
    (typeof input.q !== "string" ||
      input.q.length > 100 ||
      input.q.includes("\u0000"))
  ) {
    throw new BadRequestException("Search must be at most 100 characters.");
  }
  const status =
    input.status === undefined || input.status === "all"
      ? "all"
      : orderStatuses.find((value) => value === input.status);
  if (status === undefined) {
    throw new BadRequestException("Invalid purchase order status.");
  }
  return {
    q: input.q?.trim(),
    warehouseId:
      input.warehouseId === undefined
        ? undefined
        : resourceId(input.warehouseId).toLowerCase(),
    status,
    page: queryInteger(input.page, 1, pageMaximum),
    limit: queryInteger(input.limit, defaultLimit, pageLimit),
  };
}

export function emptyBody(body: unknown): void {
  object(body, []);
}
