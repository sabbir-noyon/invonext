export type Role =
  "OWNER" | "ADMIN" | "INVENTORY_MANAGER" | "ORDER_OPERATOR" | "VIEWER";

type Organization = { id: string; name: string; slug: string };

export type Session = {
  user: { id: string; email: string; name: string };
  organization: Organization;
  role: Role;
  organizations: (Organization & { role: Role })[];
};

export const roleLabels: Record<Role, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  INVENTORY_MANAGER: "Inventory Manager",
  ORDER_OPERATOR: "Order Operator",
  VIEWER: "Viewer",
};

export function openSessionChannel() {
  if (typeof BroadcastChannel === "function") {
    return new BroadcastChannel("invonext-session");
  }
}

export function notifySessionChange() {
  const channel = openSessionChannel();
  channel?.postMessage("changed");
  channel?.close();
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ApiOptions = {
  signal?: AbortSignal;
  organizationId?: string;
  mutation?: {
    method: "POST" | "PATCH";
    body: object;
    organizationId?: string;
    idempotencyKey?: string;
  };
};

async function request(
  path: string,
  { signal, mutation, organizationId }: ApiOptions,
): Promise<Response> {
  const timeout = mutation ? undefined : AbortSignal.timeout(10000);
  const response = await fetch(`/api/v1${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal:
      signal && timeout
        ? AbortSignal.any([signal, timeout])
        : (signal ?? timeout),
    ...(organizationId &&
      !mutation && {
        headers: { "X-InvoNext-Organization": organizationId },
      }),
    ...(mutation && {
      method: mutation.method,
      headers: {
        "Content-Type": "application/json",
        ...(mutation.organizationId && {
          "X-InvoNext-Organization": mutation.organizationId,
        }),
        ...(mutation.idempotencyKey && {
          "Idempotency-Key": mutation.idempotencyKey,
        }),
      },
      body: JSON.stringify(mutation.body),
    }),
  });

  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    const message =
      payload &&
      typeof payload === "object" &&
      "error" in payload &&
      payload.error &&
      typeof payload.error === "object" &&
      "message" in payload.error &&
      typeof payload.error.message === "string"
        ? payload.error.message
        : "The request could not be completed.";
    throw new ApiError(response.status, message);
  }

  return response;
}

export async function requestJson<T>(
  path: string,
  options: ApiOptions = {},
): Promise<T> {
  return (await request(path, options)).json() as Promise<T>;
}

export async function signOut() {
  await request("/auth/sign-out", {
    mutation: { method: "POST", body: {} },
  });
}

export function messageFor(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return "Your session has expired. Sign in again.";
    if (error.status === 403)
      return "You do not have permission for this action.";
    if (error.status === 429) return "Too many requests. Wait and try again.";
    if ([400, 404, 409].includes(error.status)) return error.message;
  }
  return "The service could not complete this request. Try again.";
}
