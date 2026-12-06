import { useState, type KeyboardEvent } from "react";
import {
  defaultFilters,
  maxPage,
  useCollection,
  type Resource,
} from "./catalog-data";
import { useWorkspace } from "./portal-session";

export type Reference = {
  id: string;
  name: string;
  code?: string;
  archivedAt?: string | null;
};

export function referenceName(reference: Reference) {
  return reference.code
    ? `${reference.code} · ${reference.name}`
    : reference.name;
}

export function ReferencePicker({
  resource,
  label,
  value,
  onChange,
  required = false,
  includeArchived = false,
  compact = false,
  disabled,
}: {
  resource: Extract<Resource, "suppliers" | "warehouses" | "skus">;
  label: string;
  value: Reference | null;
  onChange: (value: Reference | null) => void;
  required?: boolean;
  includeArchived?: boolean;
  compact?: boolean;
  disabled?: boolean;
}) {
  const { expire } = useWorkspace();
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({
    ...defaultFilters,
    status: includeArchived ? "all" : defaultFilters.status,
  } as typeof defaultFilters);
  const { data, loading, error, reload } = useCollection(
    resource,
    filters,
    expire,
  );
  const items: Reference[] = data?.items ?? [];
  const options =
    value && !items.some(({ id }) => id === value.id)
      ? [value, ...items]
      : items;

  function applySearch() {
    setFilters({ ...filters, q: search.trim(), page: 1 });
    reload();
  }

  function searchOnEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      applySearch();
    }
  }

  const lookup = (
    <div className="portal-actions">
      <label>
        {label} search
        <input
          type="search"
          value={search}
          maxLength={100}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={searchOnEnter}
        />
      </label>
      <button type="button" onClick={applySearch}>
        Search {resource}
      </button>
    </div>
  );
  return (
    <fieldset
      disabled={disabled}
      className={
        compact
          ? "reference-picker reference-picker-compact"
          : "reference-picker"
      }
    >
      {!compact && <legend>{label} options</legend>}
      {!compact && lookup}
      <label>
        {label}
        <select
          value={value?.id ?? ""}
          onChange={(event) =>
            onChange(
              options.find(({ id }) => id === event.target.value) ?? null,
            )
          }
          required={required}
        >
          <option value="">{required ? `Choose a ${label}` : "Any"}</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {referenceName(option)}
              {option.archivedAt ? " (archived)" : ""}
            </option>
          ))}
        </select>
      </label>
      {compact && (
        <details className="reference-search">
          <summary>Find {resource}</summary>
          {lookup}
        </details>
      )}
      {loading && <p role="status">Loading {resource}…</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" onClick={reload}>
            Retry {resource}
          </button>
        </>
      )}
      {data && data.items.length === 0 && <p>No matching {resource}.</p>}
      {data && (data.page > 1 || data.total > data.limit) && (
        <div className="portal-actions">
          <button
            type="button"
            disabled={data.page <= 1}
            onClick={() => setFilters({ ...filters, page: data.page - 1 })}
          >
            Previous {resource}
          </button>
          <span>Page {data.page}</span>
          <button
            type="button"
            disabled={
              data.page >= maxPage || data.page * data.limit >= data.total
            }
            onClick={() => setFilters({ ...filters, page: data.page + 1 })}
          >
            Next {resource}
          </button>
        </div>
      )}
    </fieldset>
  );
}
