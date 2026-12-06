"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, messageFor, requestJson } from "../portal-api";
import {
  defaultFilters,
  resources,
  useCollection,
  type CatalogItem,
  type Filters,
  type Resource,
} from "./catalog-data";
import { Pagination } from "./pagination";
import { useWorkspace } from "./portal-session";
import { ProductPicker } from "./product-picker";

type Editor =
  { mode: "create" } | { mode: "edit" | "archive"; item: CatalogItem };

function matchesStatus(
  value: FormDataEntryValue | null,
): value is Filters["status"] {
  return value === "active" || value === "archived" || value === "all";
}

function formText(values: FormData, key: string) {
  return String(values.get(key) ?? "").trim();
}

export function CatalogPage({ resource }: { resource: Resource }) {
  const { session, expire } = useWorkspace();
  const [filters, setFilters] = useState(defaultFilters);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const filtersForm = useRef<HTMLFormElement>(null);
  const openEditorButton = useRef<HTMLButtonElement | null>(null);
  const { data, error, loading, reload } = useCollection(
    resource,
    filters,
    expire,
  );
  const config = resources[resource];
  const canEdit =
    session.role === "OWNER" ||
    session.role === "ADMIN" ||
    (session.role === "INVENTORY_MANAGER" && resource !== "suppliers");
  const optional = "field" in config ? config : undefined;

  useEffect(() => {
    if (editor) editorHeading.current?.focus();
  }, [editor]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const status = values.get("status");
    if (!matchesStatus(status)) return;
    setFilters({ q: formText(values, "q"), status, page: 1 });
    reload();
  }

  function showEditor(nextEditor: Editor | null) {
    setProblem(undefined);
    setNotice(undefined);
    setEditor(nextEditor);
    if (!nextEditor) openEditorButton.current?.focus();
  }

  function resetFilters() {
    filtersForm.current?.reset();
    setFilters(defaultFilters);
    reload();
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || saving) return;

    const values = new FormData(event.currentTarget);
    const name = formText(values, "name");
    const editing = editor.mode === "edit";
    const archiving = editor.mode === "archive";
    if (!archiving && !name) {
      setProblem("Enter a name.");
      return;
    }

    const body: Record<string, string | null> = archiving ? {} : { name };
    if (!archiving && optional)
      body[optional.field] = formText(values, optional.field) || null;
    if (resource === "skus" && editor.mode === "create") {
      const code = formText(values, "code").toUpperCase();
      const productId = formText(values, "productId");
      if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(code) || !productId) {
        setProblem("Enter a valid SKU code and choose an active product.");
        return;
      }
      body.code = code;
      body.productId = productId;
    }

    let path = `/${resource}`;
    if (editor.mode !== "create")
      path += `/${encodeURIComponent(editor.item.id)}`;
    if (archiving) path += "/archive";

    setSaving(true);
    setProblem(undefined);
    try {
      await requestJson<CatalogItem>(path, {
        mutation: {
          method: editing ? "PATCH" : "POST",
          body,
          organizationId: session.organization.id,
        },
      });
      setEditor(null);
      setNotice(archiving ? "Archived." : "Saved.");
      reload();
    } catch (requestError) {
      if (requestError instanceof ApiError && requestError.status === 401)
        expire();
      else setProblem(messageFor(requestError));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <header className="workspace-heading">
        <h1>{config.title}</h1>
        {canEdit && (
          <button
            className="primary-action"
            type="button"
            disabled={saving}
            onClick={(event) => {
              openEditorButton.current = event.currentTarget;
              showEditor({ mode: "create" });
            }}
          >
            Add {config.singular}
          </button>
        )}
      </header>
      <form
        ref={filtersForm}
        className="portal-actions workspace-toolbar"
        aria-label="Collection filters"
        onSubmit={applyFilters}
      >
        <label>
          Search
          <input name="q" type="search" maxLength={100} />
        </label>
        <label>
          Status
          <select name="status" defaultValue="active">
            <option value="active">Active</option>
            <option value="archived">Archived</option>
            <option value="all">All</option>
          </select>
        </label>
        <button type="submit">Apply filters</button>
        {(filters.q || filters.status !== defaultFilters.status) && (
          <button type="button" onClick={resetFilters}>
            Reset filters
          </button>
        )}
      </form>

      <div role="status">{notice}</div>
      {editor && (
        <section className="workspace-panel" aria-labelledby="record-heading">
          <h2 id="record-heading" ref={editorHeading} tabIndex={-1}>
            {editor.mode === "archive"
              ? `Archive ${editor.item.name}`
              : `${editor.mode === "create" ? "Add" : "Edit"} ${config.singular}`}
          </h2>
          <form
            className="portal-form"
            key={
              editor.mode === "create"
                ? "create"
                : `${editor.mode}:${editor.item.id}`
            }
            method="post"
            aria-labelledby="record-heading"
            onSubmit={save}
          >
            {editor.mode === "archive" ? (
              <p>This record will move to the archived list.</p>
            ) : (
              <>
                <label>
                  Name
                  <input
                    name="name"
                    defaultValue={
                      editor.mode === "edit" ? editor.item.name : ""
                    }
                    maxLength={120}
                    disabled={saving}
                    required
                  />
                </label>
                {optional && (
                  <label>
                    {optional.label}
                    {optional.field === "description" ? (
                      <textarea
                        name="description"
                        defaultValue={
                          editor.mode === "edit"
                            ? (editor.item.description ?? "")
                            : ""
                        }
                        maxLength={optional.max}
                        disabled={saving}
                      />
                    ) : (
                      <input
                        name={optional.field}
                        type={optional.field === "email" ? "email" : "text"}
                        defaultValue={
                          editor.mode === "edit"
                            ? (editor.item[optional.field] ?? "")
                            : ""
                        }
                        maxLength={optional.max}
                        disabled={saving}
                      />
                    )}
                  </label>
                )}
                {resource === "skus" && editor.mode === "create" && (
                  <>
                    <label>
                      SKU code
                      <input
                        name="code"
                        inputMode="text"
                        maxLength={64}
                        disabled={saving}
                        required
                        aria-describedby="sku-code-help"
                      />
                    </label>
                    <p id="sku-code-help">
                      Start with a letter or number. Use letters, numbers, dots,
                      underscores and hyphens.
                    </p>
                    <ProductPicker disabled={saving} />
                  </>
                )}
              </>
            )}
            <div role="alert">{problem}</div>
            <div className="portal-actions">
              <button
                type="submit"
                disabled={saving}
                className={
                  editor.mode === "archive" ? undefined : "primary-action"
                }
              >
                {editor.mode === "archive" ? "Confirm archive" : "Save"}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => showEditor(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="workspace-panel" aria-labelledby="results-heading">
        <h2 id="results-heading">Results</h2>
        {loading && <p role="status">Loading {resource}…</p>}
        {error && (
          <>
            <p role="alert">{error}</p>
            <button type="button" onClick={reload}>
              Try again
            </button>
          </>
        )}
        {data && (
          <>
            {data.items.length === 0 ? (
              <p role="status">
                {filters.q || filters.status !== defaultFilters.status
                  ? "No matching records."
                  : `No active ${config.title.toLowerCase()}.`}
              </p>
            ) : (
              <ul className="record-list" aria-label={config.title}>
                {data.items.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{item.name}</strong>
                      <dl className="detail-facts">
                        {item.code && (
                          <div>
                            <dt>SKU code</dt>
                            <dd>{item.code}</dd>
                          </div>
                        )}
                        {optional && item[optional.field] && (
                          <div>
                            <dt>{optional.label}</dt>
                            <dd>{item[optional.field]}</dd>
                          </div>
                        )}
                        <div>
                          <dt>Status</dt>
                          <dd>{item.archivedAt ? "Archived" : "Active"}</dd>
                        </div>
                      </dl>
                    </div>
                    {canEdit && !item.archivedAt && (
                      <div className="portal-actions">
                        <button
                          type="button"
                          disabled={saving}
                          aria-label={`Edit ${item.name}`}
                          onClick={(event) => {
                            openEditorButton.current = event.currentTarget;
                            showEditor({ mode: "edit", item });
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          aria-label={`Archive ${item.name}`}
                          onClick={(event) => {
                            openEditorButton.current = event.currentTarget;
                            showEditor({ mode: "archive", item });
                          }}
                        >
                          Archive
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <Pagination
              data={data}
              label="Result pages"
              onPage={(page) => setFilters({ ...filters, page })}
            />
          </>
        )}
      </section>
    </>
  );
}
