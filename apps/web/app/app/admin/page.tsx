"use client";

import { useState, type FormEvent } from "react";
import {
  ApiError,
  messageFor,
  notifySessionChange,
  requestJson,
  roleLabels,
  type Role,
} from "../../portal-api";
import { Pagination } from "../pagination";
import { useWorkspace } from "../portal-session";
import { usePortalQuery, type Paginated } from "../use-portal-query";
import styles from "../operations.module.css";

type Member = {
  userId: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string;
};
type Audit = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  createdAt: string;
  actor: { type: "USER" | "CONNECTOR"; id: string };
};
const delegated: Role[] = ["INVENTORY_MANAGER", "ORDER_OPERATOR", "VIEWER"];
const when = (date: string) => new Date(date).toLocaleString();

export default function Administration() {
  const { session, expire } = useWorkspace();
  const [tab, setTab] = useState<"members" | "audit">("members");
  return (
    <div className={styles.workspace}>
      <header className="workspace-heading">
        <div>
          <h1>Administration</h1>
          <p>Organization access and operational audit history.</p>
        </div>
      </header>
      {session.role !== "OWNER" && session.role !== "ADMIN" ? (
        <p role="alert">You do not have permission for this area.</p>
      ) : (
        <>
          <div
            className="portal-actions workspace-toolbar"
            aria-label="Administration views"
          >
            <button
              type="button"
              aria-pressed={tab === "members"}
              onClick={() => setTab("members")}
            >
              Organization and members
            </button>
            <button
              type="button"
              aria-pressed={tab === "audit"}
              onClick={() => setTab("audit")}
            >
              Audit history
            </button>
          </div>
          {tab === "members" ? <Members /> : <AuditHistory expire={expire} />}
        </>
      )}
    </div>
  );
}

function Members() {
  const { session, expire } = useWorkspace();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [changing, setChanging] = useState<{ member: Member; role: Role }>();
  const {
    data,
    loading,
    error: listError,
    reload,
  } = usePortalQuery<Paginated<Member>>(
    `/admin/members?${new URLSearchParams({ q: search, page: String(page) })}`,
    expire,
  );
  const owner = session.role === "OWNER";
  function allowed(member: Member) {
    return owner
      ? (Object.keys(roleLabels) as Role[])
      : delegated.includes(member.role)
        ? delegated
        : [];
  }
  async function update(path: string, body: object, success: string) {
    if (pending) return;
    setPending(true);
    setError("");
    setNotice("");
    try {
      await requestJson(path, {
        signal: AbortSignal.timeout(15000),
        mutation: {
          method: "PATCH",
          body,
          organizationId: session.organization.id,
        },
      });
      setChanging(undefined);
      setNotice(success);
      reload();
      if (
        path === "/admin/organization" ||
        path.endsWith("/" + session.user.id)
      )
        notifySessionChange();
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 401) expire();
      else setError(messageFor(problem));
    } finally {
      setPending(false);
    }
  }
  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name")).trim();
    if (name)
      void update(
        "/admin/organization",
        { name },
        "Organization name updated.",
      );
  }
  return (
    <>
      <section className={styles.panel}>
        <div className={styles.panelTitle}>
          <h2>Organization</h2>
          <p>
            {session.organization.name} · {session.organization.slug}
          </p>
        </div>
        {owner && (
          <form className={styles.filters} onSubmit={rename}>
            <label>
              Organization name
              <input
                name="name"
                defaultValue={session.organization.name}
                maxLength={120}
                required
              />
            </label>
            <button disabled={pending}>Save name</button>
          </form>
        )}
      </section>
      <section className={styles.panel}>
        <div className={styles.panelTitle}>
          <h2>Members</h2>
          <p>Members of {session.organization.name}</p>
        </div>
        <form
          className={styles.filters}
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(
              String(new FormData(e.currentTarget).get("search") ?? "").trim(),
            );
            reload();
          }}
        >
          <label>
            Find members
            <input name="search" type="search" maxLength={100} />
          </label>
          <button>Search</button>
        </form>
        <p className={styles.inset} role="status">
          {notice}
        </p>
        {(error || listError) && (
          <p className={styles.inset} role="alert">
            {error || listError}
          </p>
        )}
        {loading && (
          <p className={styles.inset} role="status">
            Loading members…
          </p>
        )}
        {data &&
          (!data.items.length ? (
            <p className={styles.inset}>No members match this search.</p>
          ) : (
            <div
              className="table-scroll"
              tabIndex={0}
              role="region"
              aria-label="Member records"
            >
              <table className="workspace-table">
                <thead>
                  <tr>
                    <th scope="col">Member</th>
                    <th scope="col">Role</th>
                    <th scope="col">Change access</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((member) => (
                    <tr key={member.userId}>
                      <th scope="row">
                        {member.name}
                        <br />
                        <small>{member.email}</small>
                      </th>
                      <td>{roleLabels[member.role]}</td>
                      <td>
                        {allowed(member).length > 0 && (
                          <button
                            type="button"
                            disabled={pending}
                            aria-label={`Change role for ${member.name}`}
                            onClick={() =>
                              setChanging({ member, role: member.role })
                            }
                          >
                            Change role
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        {data && (
          <Pagination data={data} label="Member pages" onPage={setPage} />
        )}
      </section>
      {changing && (
        <section className={styles.panel} aria-labelledby="role-change">
          <div className={styles.panelTitle}>
            <h2 id="role-change">Confirm role change</h2>
            <p>
              {changing.member.name} · {roleLabels[changing.member.role]}
            </p>
          </div>
          <form
            className={styles.filters}
            onSubmit={(e) => {
              e.preventDefault();
              void update(
                "/admin/members/" + changing.member.userId,
                { role: changing.role },
                "Member role updated.",
              );
            }}
          >
            <label>
              New role
              <select
                value={changing.role}
                onChange={(e) =>
                  setChanging({ ...changing, role: e.target.value as Role })
                }
              >
                {allowed(changing.member).map((r) => (
                  <option key={r} value={r}>
                    {roleLabels[r]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={pending}
              onClick={() => setChanging(undefined)}
            >
              Cancel
            </button>
            <button
              disabled={pending || changing.member.role === changing.role}
            >
              Save role
            </button>
          </form>
        </section>
      )}
    </>
  );
}

function AuditHistory({ expire }: { expire: () => void }) {
  const [filter, setFilter] = useState({ action: "", entityType: "", page: 1 });
  const params = new URLSearchParams({ page: String(filter.page) });
  if (filter.action) params.set("action", filter.action);
  if (filter.entityType) params.set("entityType", filter.entityType);
  const { data, error, loading, reload } = usePortalQuery<Paginated<Audit>>(
    `/admin/audit?${params}`,
    expire,
  );
  return (
    <section className={styles.panel}>
      <div className={styles.panelTitle}>
        <h2>Audit history</h2>
        <p>Redacted actions recorded in this organization.</p>
      </div>
      <form
        className={styles.filters}
        onSubmit={(e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          setFilter({
            action: String(values.get("action") ?? "").trim(),
            entityType: String(values.get("entityType") ?? "").trim(),
            page: 1,
          });
          reload();
        }}
      >
        <label>
          Action key
          <input name="action" maxLength={64} />
        </label>
        <label>
          Entity type
          <input name="entityType" maxLength={40} />
        </label>
        <button>Apply filters</button>
      </form>
      {loading && (
        <p className={styles.inset} role="status">
          Loading audit…
        </p>
      )}
      {error && (
        <div className={styles.inset} role="alert">
          {error} <button onClick={reload}>Try again</button>
        </div>
      )}
      {data &&
        (data.items.length ? (
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label="Audit records"
          >
            <table className="workspace-table">
              <thead>
                <tr>
                  <th scope="col">Action</th>
                  <th scope="col">Actor type</th>
                  <th scope="col">Record</th>
                  <th scope="col">Recorded</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((e) => (
                  <tr key={e.id}>
                    <th scope="row">{e.action}</th>
                    <td>
                      {e.actor.type === "USER" ? "Member" : "Connector"}{" "}
                      <code>{e.actor.id.slice(0, 8)}</code>
                    </td>
                    <td>
                      {e.entityType} <code>{e.entityId.slice(0, 8)}</code>
                    </td>
                    <td>
                      <time dateTime={e.createdAt}>{when(e.createdAt)}</time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.inset}>No audit records match these filters.</p>
        ))}
      {data && (
        <Pagination
          data={data}
          label="Audit pages"
          onPage={(page) => setFilter({ ...filter, page })}
        />
      )}
    </section>
  );
}
