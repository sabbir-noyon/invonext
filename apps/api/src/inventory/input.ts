import { BadRequestException } from "@nestjs/common";
import { resourceId } from "../business/input.js";

export const maxReceiptLines = 50;
export const maxReceiptQuantity = 1_000_000_000;
export const maxAdjustmentQuantity = 1_000_000_000;
export const maxAdjustmentReasonLength = 500;
export const maxPage = 10_000;
export const maxLimit = 100;
export const maxSearchLength = 100;
export const idempotencyKeyPattern = /^[A-Za-z0-9._-]{8,100}$/;

export type ReceiptLineInput = {
  purchaseOrderLineId: string;
  quantity: number;
};

export type AdjustmentInput = {
  warehouseId: string;
  skuId: string;
  quantity: number;
  reason: string;
};

export type PageOptions = { page: number; limit: number };
export type StockOptions = PageOptions & {
  warehouseId?: string;
  skuId?: string;
  q?: string;
};

function fields(value: unknown, allowed: readonly string[]) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BadRequestException("Expected an object.");
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    throw new BadRequestException("Request contains an unsupported field.");
  }
  return record;
}

export function inventoryId(value: unknown): string {
  return resourceId(value).toLowerCase();
}

export function idempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !idempotencyKeyPattern.test(value)) {
    throw new BadRequestException("Provide a valid idempotency key.");
  }
  return value;
}

export function receiptLines(body: unknown): ReceiptLineInput[] {
  const { lines } = fields(body, ["lines"]);
  if (
    !Array.isArray(lines) ||
    lines.length < 1 ||
    lines.length > maxReceiptLines
  ) {
    throw new BadRequestException(
      "Provide between one and fifty receipt lines.",
    );
  }

  const ids = new Set<string>();
  return lines.map((line) => {
    const { purchaseOrderLineId, quantity } = fields(line, [
      "purchaseOrderLineId",
      "quantity",
    ]);
    const lineId = inventoryId(purchaseOrderLineId);
    if (ids.has(lineId)) {
      throw new BadRequestException(
        "Each purchase order line may appear only once.",
      );
    }
    ids.add(lineId);
    if (
      typeof quantity !== "number" ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > maxReceiptQuantity
    ) {
      throw new BadRequestException("The receipt quantity is out of range.");
    }
    return { purchaseOrderLineId: lineId, quantity };
  });
}

export function adjustmentInput(body: unknown): AdjustmentInput {
  const { warehouseId, skuId, quantity, reason } = fields(body, [
    "warehouseId",
    "skuId",
    "quantity",
    "reason",
  ]);
  if (
    typeof quantity !== "number" ||
    !Number.isSafeInteger(quantity) ||
    quantity === 0 ||
    Math.abs(quantity) > maxAdjustmentQuantity
  ) {
    throw new BadRequestException(
      "The signed adjustment quantity is out of range.",
    );
  }
  const description = typeof reason === "string" ? reason.trim() : "";
  if (
    !description ||
    description.length > maxAdjustmentReasonLength ||
    /[\p{Cc}\p{Cs}]/u.test(description)
  ) {
    throw new BadRequestException("Provide a short adjustment reason.");
  }
  return {
    warehouseId: inventoryId(warehouseId),
    skuId: inventoryId(skuId),
    quantity,
    reason: description,
  };
}

function parseBound(value: unknown, fallback: number, max: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "string" && /^[0-9]{1,5}$/.test(value)) {
    const result = Number(value);
    if (result > 0 && result <= max) {
      return result;
    }
  }
  throw new BadRequestException("Pagination is out of range.");
}

function pageOptions(input: Record<string, unknown>): PageOptions {
  return {
    page: parseBound(input.page, 1, maxPage),
    limit: parseBound(input.limit, 20, maxLimit),
  };
}

export function receiptHistoryOptions(query: unknown): PageOptions {
  return pageOptions(fields(query, ["page", "limit"]));
}

export function stockOptions(query: unknown): StockOptions {
  const input = fields(query, ["page", "limit", "warehouseId", "skuId", "q"]);
  const { q, warehouseId, skuId } = input;
  if (
    q !== undefined &&
    (typeof q !== "string" ||
      q.trim().length > maxSearchLength ||
      q.includes("\u0000"))
  ) {
    throw new BadRequestException("The search text is invalid.");
  }
  return {
    ...pageOptions(input),
    warehouseId:
      warehouseId === undefined ? undefined : inventoryId(warehouseId),
    skuId: skuId === undefined ? undefined : inventoryId(skuId),
    q: q?.trim(),
  };
}
