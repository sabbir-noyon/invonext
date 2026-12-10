export const eventLabels = {
  PENDING: "Pending",
  RESERVED: "Reserved",
  INSUFFICIENT_STOCK: "Insufficient stock",
  REJECTED: "Rejected",
} as const;

export const eventTones = {
  PENDING: "warning",
  RESERVED: "success",
  INSUFFICIENT_STOCK: "warning",
  REJECTED: "danger",
} as const;

export const connectorLabels = { active: "Active", inactive: "Inactive" };

export type IntegrationView = "connectors" | "events";
export type IntegrationFilters = {
  q: string;
  status: string;
  page: number;
  connectorId?: string;
  operation?: "failed" | "uncertain";
};
export type IntegrationSearch = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export function readIntegrationPage(value: string | string[] | undefined) {
  const selected = first(value);
  if (!selected || !/^\d{1,5}$/.test(selected)) return 1;
  const page = Number(selected);
  return page > 0 && page <= 10000 ? page : 1;
}

export function readIntegrationFilters(
  view: IntegrationView,
  search: IntegrationSearch,
): IntegrationFilters {
  const statuses = view === "connectors" ? connectorLabels : eventLabels;
  const status = first(search.status);
  const connectorId = view === "events" ? first(search.connectorId) : undefined;
  const operation = view === "events" ? first(search.operation) : undefined;
  return {
    q: (first(search.q) ?? "").replaceAll("\u0000", "").trim().slice(0, 100),
    status: status && Object.hasOwn(statuses, status) ? status : "all",
    page: readIntegrationPage(search.page),
    operation:
      operation === "failed" || operation === "uncertain"
        ? operation
        : undefined,
    connectorId:
      connectorId &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(connectorId)
        ? connectorId
        : undefined,
  };
}

export function integrationUrl(
  view: IntegrationView,
  filters: IntegrationFilters,
  eventId?: string,
  attemptPage = 1,
) {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status !== "all") params.set("status", filters.status);
  if (filters.page !== 1) params.set("page", String(filters.page));
  if (filters.connectorId) params.set("connectorId", filters.connectorId);
  if (filters.operation) params.set("operation", filters.operation);
  if (eventId && attemptPage > 1)
    params.set("attemptPage", String(attemptPage));
  const base =
    view === "events" ? "/app/integrations/events" : "/app/integrations";
  const path = eventId ? `${base}/${encodeURIComponent(eventId)}` : base;
  return params.size ? `${path}?${params}` : path;
}

export type Connector = {
  id: string;
  name: string;
  active: boolean;
  warehouseId: string;
  warehouse: { id: string; name: string };
  createdAt: string;
};

export type IntegrationEvent = {
  id: string;
  connectorId: string;
  connector: { id: string; name: string };
  externalEventId: string;
  externalOrderId: string;
  status: keyof typeof eventLabels;
  outcomeCode: string | null;
  createdAt: string;
  processedAt: string | null;
};

export const outboxLabels = {
  PROCESS: "Process order",
  ACK: "Send acknowledgment",
} as const;

export type OutboxEntry = {
  id: string;
  kind: keyof typeof outboxLabels;
  attempts: number;
  createdAt: string;
  availableAt: string;
  completedAt: string | null;
  failedAt: string | null;
  lastError: string | null;
  generation: number;
  deliveryUncertain: boolean;
  recoveryEligibility: string;
  canRecover: boolean;
  recoveryHistory: { id: string; generation: number; createdAt: string }[];
};

export type IntegrationEventDetail = IntegrationEvent & {
  externalOrderReference: {
    externalOrderId: string;
    salesOrderId: string | null;
    salesOrder: { id: string; number: string } | null;
  } | null;
  outbox: OutboxEntry[];
  attempts: {
    id: string;
    outboxEventId: string;
    number: number;
    status: string;
    code: string | null;
    createdAt: string;
    generation: number;
    deliveryUncertain: boolean;
  }[];
  attemptHistoryTruncated: boolean;
};
