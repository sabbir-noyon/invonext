"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { roleLabels, type Session } from "../portal-api";
import { AppearanceControl } from "../theme";

const catalog = [
  ["/app/products", "Products"],
  ["/app/skus", "SKUs"],
  ["/app/warehouses", "Warehouses"],
  ["/app/suppliers", "Suppliers"],
] as const;

const modules = [
  ["/app/purchase-orders", "Purchasing"],
  ["/app/sales-orders", "Sales"],
  ["/app/stock", "Stock"],
] as const;

function isCurrent(path: string, url: string) {
  return path === url || (url !== "/app" && path.startsWith(`${url}/`));
}

export function PortalShell({
  session,
  accountActions,
  children,
}: {
  session: Session;
  accountActions: ReactNode;
  children: ReactNode;
}) {
  const path = usePathname();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const catalogTrigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLElement>(null);
  const account = useRef<HTMLDetailsElement>(null);
  const accountTrigger = useRef<HTMLElement>(null);
  const currentOrganization = useRef(session.organization.id);
  const integrations = ["OWNER", "ADMIN", "INVENTORY_MANAGER"].includes(
    session.role,
  );

  useEffect(() => {
    if (currentOrganization.current === session.organization.id) return;
    currentOrganization.current = session.organization.id;
    if (account.current?.open) {
      account.current.open = false;
      accountTrigger.current?.focus();
    }
  }, [session.organization.id]);

  function closeForNavigation() {
    setNavigationOpen(false);
    setCatalogOpen(false);
    if (account.current) account.current.open = false;
    content.current?.focus({ preventScroll: true });
  }

  function closeOnEscape(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Escape") return;
    if (catalogOpen) {
      event.preventDefault();
      setCatalogOpen(false);
      catalogTrigger.current?.focus();
    } else if (navigationOpen) {
      event.preventDefault();
      setNavigationOpen(false);
      navigationTrigger.current?.focus();
    }
  }

  function moduleLink(url: string, label: string) {
    return (
      <Link
        key={url}
        href={url}
        aria-current={isCurrent(path, url) ? "page" : undefined}
        onClick={closeForNavigation}
      >
        {label}
      </Link>
    );
  }

  return (
    <div className="portal-frame">
      <a href="#workspace-content" className="portal-skip-link">
        Skip to content
      </a>
      <header className="portal-masthead">
        <div className="portal-masthead-content">
          <Link
            className="portal-brand"
            href="/app"
            onClick={closeForNavigation}
          >
            <span className="package-mark" aria-hidden="true" />
            InvoNext
          </Link>
          <div className="portal-identity">
            <strong>{session.organization.name}</strong>
            <span>
              {session.user.name} · {roleLabels[session.role]}
            </span>
          </div>
          <details
            className="portal-account-menu"
            ref={account}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !account.current?.open) return;
              event.preventDefault();
              account.current.open = false;
              accountTrigger.current?.focus();
            }}
            onBlur={(event) => {
              if (
                event.relatedTarget &&
                !event.currentTarget.contains(event.relatedTarget)
              )
                event.currentTarget.open = false;
            }}
          >
            <summary ref={accountTrigger}>Account</summary>
            <div className="portal-actions portal-account">
              <AppearanceControl />
              {accountActions}
            </div>
          </details>
        </div>
      </header>
      <div className="portal-module-band" onKeyDown={closeOnEscape}>
        <div className="portal-module-content">
          <button
            type="button"
            className="portal-module-trigger"
            ref={navigationTrigger}
            aria-expanded={navigationOpen}
            aria-controls="workspace-navigation"
            onClick={() => {
              setNavigationOpen(!navigationOpen);
              setCatalogOpen(false);
            }}
          >
            Modules
          </button>
          <nav
            id="workspace-navigation"
            className="portal-modules"
            data-open={navigationOpen}
            aria-label="Workspace"
          >
            {moduleLink("/app", "Overview")}
            <div
              className="portal-catalog"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  setCatalogOpen(false);
              }}
            >
              <button
                type="button"
                ref={catalogTrigger}
                data-current={catalog.some(([url]) => isCurrent(path, url))}
                aria-controls="catalog-navigation"
                aria-expanded={catalogOpen}
                onClick={() => setCatalogOpen(!catalogOpen)}
              >
                Catalog
              </button>
              <div
                className="portal-catalog-links"
                id="catalog-navigation"
                hidden={!catalogOpen}
              >
                {catalog.map(([url, label]) => moduleLink(url, label))}
              </div>
            </div>
            {modules.map(([url, label]) => moduleLink(url, label))}
            {integrations && moduleLink("/app/integrations", "Integrations")}
            {moduleLink("/app/reports", "Reports")}
            {["OWNER", "ADMIN"].includes(session.role) &&
              moduleLink("/app/admin", "Administration")}
          </nav>
        </div>
      </div>
      <main
        id="workspace-content"
        className="workspace"
        tabIndex={-1}
        ref={content}
      >
        {children}
      </main>
    </div>
  );
}
