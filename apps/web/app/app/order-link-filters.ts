import type { Reference } from "./reference-picker";

export function orderLinkFilters(
  params: URLSearchParams | Pick<URLSearchParams, "get">,
  statuses: Readonly<Record<string, string>>,
) {
  const status = params.get("status");
  const warehouseId = params.get("warehouseId");
  const warehouse: Reference | null =
    warehouseId &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(warehouseId)
      ? { id: warehouseId.toLowerCase(), name: "Selected warehouse" }
      : null;
  return {
    status: status && Object.hasOwn(statuses, status) ? status : "all",
    warehouse,
  };
}
