import { useState, type KeyboardEvent } from "react";
import {
  defaultFilters,
  maxPage,
  useCollection,
  type CatalogItem,
} from "./catalog-data";
import { useWorkspace } from "./portal-session";

export function ProductPicker({ disabled }: { disabled: boolean }) {
  const { expire } = useWorkspace();
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(defaultFilters);
  const [selected, setSelected] = useState<CatalogItem | null>(null);
  const { data, error, loading, reload } = useCollection(
    "products",
    filters,
    expire,
  );
  const items = data?.items ?? [];
  const options =
    selected && !items.some(({ id }) => id === selected.id)
      ? [selected, ...items]
      : items;

  function searchProducts() {
    setFilters({ ...defaultFilters, q: search.trim() });
    reload();
  }

  function findWithEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      searchProducts();
    }
  }

  return (
    <fieldset disabled={disabled}>
      <legend>Select an active product</legend>
      <div className="portal-actions">
        <label>
          Find products
          <input
            type="search"
            value={search}
            maxLength={100}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={findWithEnter}
          />
        </label>
        <button type="button" onClick={searchProducts}>
          Search products
        </button>
      </div>
      <label>
        Product
        <select
          name="productId"
          value={selected?.id ?? ""}
          onChange={(event) => {
            setSelected(
              options.find(({ id }) => id === event.target.value) ?? null,
            );
          }}
          required
        >
          <option value="">Choose a product</option>
          {options.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {loading && <p role="status">Loading products…</p>}
      {error && <p role="alert">{error}</p>}
      {data && items.length === 0 && (
        <p role="status">No matching active products.</p>
      )}
      <div className="portal-actions">
        <button
          type="button"
          disabled={filters.page <= 1 || loading}
          onClick={() => setFilters({ ...filters, page: filters.page - 1 })}
        >
          Previous products
        </button>
        <button
          type="button"
          disabled={
            !data ||
            data.page >= maxPage ||
            data.page * data.limit >= data.total
          }
          onClick={() => setFilters({ ...filters, page: filters.page + 1 })}
        >
          Next products
        </button>
      </div>
    </fieldset>
  );
}
