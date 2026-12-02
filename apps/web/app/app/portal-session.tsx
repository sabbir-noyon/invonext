"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ApiError,
  messageFor,
  openSessionChannel,
  requestJson,
  roleLabels,
  signOut,
  type Session,
} from "../portal-api";

type WorkspaceContext = {
  session: Session;
  expire: () => void;
};

const workspaceContext = createContext<WorkspaceContext | null>(null);

type SessionState =
  | { status: "loading" | "sign-in" | "expired" }
  | { status: "error"; error: string }
  | { status: "ready"; session: Session };

const links = [
  ["/app", "Workspace"],
  ["/app/products", "Products"],
  ["/app/skus", "SKUs"],
  ["/app/warehouses", "Warehouses"],
  ["/app/suppliers", "Suppliers"],
  ["/app/purchase-orders", "Purchase orders"],
  ["/app/sales-orders", "Sales orders"],
  ["/app/stock", "Stock"],
  ["/app/integrations", "Integrations"],
] as const;

export function useWorkspace() {
  const context = useContext(workspaceContext);
  if (!context) throw new Error("Workspace session context is missing.");
  return context;
}

export function PortalSession({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const sessionChannel = useRef<BroadcastChannel | undefined>(undefined);

  const expire = useCallback(() => {
    setState({ status: "expired" });
  }, []);

  const refresh = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((previous) => previous + 1);
  }, []);

  useEffect(() => {
    const channel = openSessionChannel();
    if (!channel) return;

    sessionChannel.current = channel;
    channel.addEventListener("message", refresh);
    return () => {
      sessionChannel.current = undefined;
      channel.close();
    };
  }, [refresh]);

  useEffect(() => {
    const controller = new AbortController();

    async function loadSession() {
      try {
        const session = await requestJson<Session>("/auth/session", {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setState({ status: "ready", session });
      } catch (error) {
        if (controller.signal.aborted) return;

        if (error instanceof ApiError && error.status === 401) {
          setState({ status: "sign-in" });
        } else {
          setState({ status: "error", error: messageFor(error) });
        }
      }
    }

    void loadSession();
    return () => controller.abort();
  }, [attempt]);

  async function changeOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || state.status !== "ready") return;
    const organizationId = new FormData(event.currentTarget).get(
      "organizationId",
    );
    if (
      typeof organizationId !== "string" ||
      organizationId === state.session.organization.id
    )
      return;

    setPending(true);
    setProblem(undefined);
    try {
      const session = await requestJson<Session>("/auth/organization", {
        mutation: { method: "POST", body: { organizationId } },
      });
      setState({ status: "ready", session });
      sessionChannel.current?.postMessage("changed");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setProblem(messageFor(error));
    } finally {
      setPending(false);
    }
  }

  async function endSession() {
    if (pending) return;
    setPending(true);
    setProblem(undefined);
    try {
      await signOut();
      setState({ status: "sign-in" });
      sessionChannel.current?.postMessage("changed");
      router.replace("/sign-in");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setProblem(messageFor(error));
    } finally {
      setPending(false);
    }
  }

  if (state.status !== "ready") {
    return (
      <main>
        <h1>Workspace</h1>
        {state.status === "loading" && (
          <p role="status">Checking your session…</p>
        )}
        {state.status === "error" && (
          <>
            <p role="alert">{state.error}</p>
            <button type="button" onClick={refresh}>
              Try again
            </button>
          </>
        )}
        {(state.status === "sign-in" || state.status === "expired") && (
          <>
            <p role="status">
              {state.status === "expired"
                ? "Your session has expired."
                : "Sign in to access your workspace."}
            </p>
            <Link href="/sign-in">Sign in</Link>
          </>
        )}
      </main>
    );
  }

  const { session } = state;
  return (
    <main className="workspace">
      <header>
        <p>
          <Link href="/">InvoNext</Link>
        </p>
        <p>
          <strong>{session.organization.name}</strong>
          {" · "}
          {session.user.name} · {roleLabels[session.role]}
        </p>
        <div className="portal-actions">
          {session.organizations.length > 1 && (
            <form
              className="portal-actions"
              key={session.organization.id}
              method="post"
              onSubmit={changeOrganization}
            >
              <label>
                Organization
                <select
                  name="organizationId"
                  defaultValue={session.organization.id}
                  disabled={pending}
                >
                  {session.organizations.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" disabled={pending}>
                Switch organization
              </button>
            </form>
          )}
          <button
            type="button"
            disabled={pending}
            onClick={() => void endSession()}
          >
            Sign out
          </button>
        </div>
        <div role="alert">{problem}</div>
        <nav className="workspace-nav" aria-label="Workspace">
          {links.map(([url, label]) => (
            <Link
              key={url}
              href={url}
              aria-current={
                path === url || (url !== "/app" && path.startsWith(`${url}/`))
                  ? "page"
                  : undefined
              }
            >
              {label}
            </Link>
          ))}
        </nav>
      </header>
      {pending ? (
        <p role="status">Updating your session…</p>
      ) : (
        <workspaceContext.Provider
          key={session.organization.id}
          value={{ session, expire }}
        >
          {children}
        </workspaceContext.Provider>
      )}
    </main>
  );
}
