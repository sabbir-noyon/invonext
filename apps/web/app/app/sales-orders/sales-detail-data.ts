import type { Reference } from "../reference-picker";
import type { SalesSummary } from "./sales-data";

export type SalesOrderLine = {
  id: string;
  sku: Reference & { code: string };
  orderedQuantity: number;
  availableQuantity: number;
};

export type SalesOrder = SalesSummary & { lines: SalesOrderLine[] };
