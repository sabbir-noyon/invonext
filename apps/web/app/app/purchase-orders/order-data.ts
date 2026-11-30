import type { Reference } from "../reference-picker";

export const orderStatuses = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  PARTIALLY_RECEIVED: "Partially received",
  RECEIVED: "Received",
  CANCELLED: "Cancelled",
} as const;

export type OrderStatus = keyof typeof orderStatuses;

export type OrderSummary = {
  id: string;
  number: string;
  status: OrderStatus;
  supplierId: string;
  warehouseId: string;
  currency: string | null;
  supplier: Reference;
  warehouse: Reference;
  createdAt: string;
  updatedAt: string;
};

export type OrderLine = {
  id: string;
  skuId: string;
  sku: Reference & { code: string };
  orderedQuantity: number;
  receivedQuantity: number;
  unitCostMinor: number | null;
};

export type PurchaseOrder = OrderSummary & { lines: OrderLine[] };

export type Receipt = {
  id: string;
  purchaseOrderId: string;
  createdAt: string;
  lines: {
    id: string;
    purchaseOrderLineId: string;
    skuId: string;
    quantity: number;
  }[];
};

export const maxOrderLines = 50;
export const maxAmount = 1_000_000_000;

export function boundedInteger(value: string, min: number, max = maxAmount) {
  if (!/^\d{1,10}$/.test(value)) return null;
  const result = Number(value);
  return result >= min && result <= max ? result : null;
}

export function displayDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
