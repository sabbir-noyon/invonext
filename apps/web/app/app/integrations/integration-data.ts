export const eventLabels = {
  PENDING: "Pending",
  RESERVED: "Reserved",
  INSUFFICIENT_STOCK: "Insufficient stock",
  REJECTED: "Rejected",
} as const;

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
  }[];
  attemptHistoryTruncated: boolean;
};
