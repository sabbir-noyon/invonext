import { useEffect, useState } from "react";
import { ApiError, messageFor, requestJson } from "../portal-api";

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

type Collection = {
  items: CatalogItem[];
  page: number;
  limit: number;
  total: number;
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
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: Collection;
    error?: string;
  }>();

  const query = new URLSearchParams({
    q: filters.q,
    status: filters.status,
    page: String(filters.page),
    limit: "10",
  });
  const path = `/${resource}?${query}`;
  const key = `${revision}:${path}`;

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const data = await requestJson<Collection>(path, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setResult({ key, data });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setResult({ key, error: messageFor(error) });
      }
    }

    void load();
    return () => controller.abort();
  }, [expire, key, path]);

  const current = result?.key === key ? result : undefined;
  return {
    data: current?.data,
    error: current?.error,
    loading: current === undefined,
    reload: () => setRevision((previous) => previous + 1),
  };
}
