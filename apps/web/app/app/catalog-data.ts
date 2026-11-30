import { usePortalQuery, type Paginated } from "./use-portal-query";

export const resources = {
  products: {
    title: "Products",
    singular: "product",
    field: "description",
    label: "Description",
    max: 2000,
  },
  skus: { title: "SKUs", singular: "SKU" },
  warehouses: {
    title: "Warehouses",
    singular: "warehouse",
    field: "location",
    label: "Location",
    max: 200,
  },
  suppliers: {
    title: "Suppliers",
    singular: "supplier",
    field: "email",
    label: "Email",
    max: 254,
  },
} as const;

export type Resource = keyof typeof resources;

export type CatalogItem = {
  id: string;
  name: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  description?: string | null;
  code?: string;
  productId?: string;
  location?: string | null;
  email?: string | null;
};

export type Filters = {
  q: string;
  status: "active" | "archived" | "all";
  page: number;
};

export const defaultFilters: Filters = { q: "", status: "active", page: 1 };
export const maxPage = 10000;

export function useCollection(
  resource: Resource,
  filters: Filters,
  expire: () => void,
) {
  const query = new URLSearchParams({
    q: filters.q,
    status: filters.status,
    page: String(filters.page),
    limit: "10",
  });
  return usePortalQuery<Paginated<CatalogItem>>(
    `/${resource}?${query}`,
    expire,
  );
}
