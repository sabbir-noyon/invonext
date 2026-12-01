import type { Role } from "../../portal-api";
import type { Reference } from "../reference-picker";

export const salesStatuses = {
  DRAFT: "Draft",
  RESERVED: "Reserved",
  FULFILLED: "Fulfilled",
  CANCELLED: "Cancelled",
} as const;

export type SalesStatus = keyof typeof salesStatuses;

export type SalesSummary = {
  id: string;
  number: string;
  status: SalesStatus;
  warehouseId: string;
  warehouse: Reference;
  createdAt: string;
  updatedAt: string;
};

export function canChangeSalesOrders(role: Role) {
  return role === "OWNER" || role === "ADMIN" || role === "ORDER_OPERATOR";
}
