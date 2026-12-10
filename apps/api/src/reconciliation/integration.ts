import { Prisma } from "../generated/prisma/client.js";

export type Intent = {
  id: string;
  attempts: number;
  generation: number;
  cycleStartAttempt: number;
  availableAt: string;
  leaseUntil: string | null;
  completedAt: string | null;
  failedAt: string | null;
  deliveryUncertain: boolean;
  attemptId: string | null;
  attemptStatus: string | null;
};

export type IntegrationKey = { createdAt: Date; id: string };
export type IntegrationEvidence = IntegrationKey & {
  connectorId: string;
  connectorExists: boolean;
  status: string;
  outcomeCode: string | null;
  processedAt: Date | null;
  salesOrderId: string | null;
  mappedEventId: string | null;
  mappedStatus: string | null;
  mappedOrderExists: boolean;
  process: Intent | null;
  ack: Intent | null;
};

export const graceSeconds = 120;

export function integrationPage(
  tx: Prisma.TransactionClient,
  organizationId: string,
  limit: number,
  cursor?: IntegrationKey,
) {
  return tx.$queryRaw<IntegrationEvidence[]>(
    integrationPageStatement(organizationId, limit, cursor),
  );
}

export function integrationPageStatement(
  organizationId: string,
  limit: number,
  cursor?: IntegrationKey,
) {
  const after = cursor
    ? Prisma.sql`AND (created_at, id) > (${cursor.createdAt}, ${cursor.id}::uuid)`
    : Prisma.empty;
  return Prisma.sql`
    WITH receipts AS MATERIALIZED (
      SELECT id, organization_id, connector_id, external_order_id, status, outcome_code, processed_at, created_at
      FROM inbound_events
      WHERE organization_id = ${organizationId}::uuid ${after}
      ORDER BY created_at, id LIMIT ${limit}
    )
    SELECT e.id, e.connector_id AS "connectorId", c.id IS NOT NULL AS "connectorExists",
      e.created_at AS "createdAt", e.processed_at AS "processedAt", e.status::text AS status,
      e.outcome_code AS "outcomeCode", source.id AS "mappedEventId", source.status::text AS "mappedStatus",
      ref.sales_order_id AS "salesOrderId", orders.id IS NOT NULL AS "mappedOrderExists",
      intents.process, intents.ack
    FROM receipts e
    LEFT JOIN integration_connectors c ON (c.organization_id,c.id) = (e.organization_id,e.connector_id)
    LEFT JOIN external_order_references ref ON (ref.organization_id,ref.connector_id,ref.external_order_id) = (e.organization_id,e.connector_id,e.external_order_id)
    LEFT JOIN inbound_events source ON (source.organization_id,source.connector_id,source.id,source.external_order_id) = (e.organization_id,e.connector_id,ref.inbound_event_id,e.external_order_id)
    LEFT JOIN sales_orders orders ON (orders.organization_id,orders.id) = (e.organization_id,ref.sales_order_id)
    CROSS JOIN LATERAL (
      SELECT (jsonb_agg(detail) FILTER (WHERE kind = 'PROCESS'))->0 AS process,
             (jsonb_agg(detail) FILTER (WHERE kind = 'ACK'))->0 AS ack
      FROM (
        SELECT o.kind, jsonb_build_object(
          'id', o.id, 'attempts', o.attempts, 'generation', o.generation, 'cycleStartAttempt', o.cycle_start_attempt,
          'availableAt', o.available_at, 'leaseUntil', o.lease_until, 'completedAt', o.completed_at, 'failedAt', o.failed_at,
          'deliveryUncertain', o.delivery_uncertain, 'attemptId', a.id, 'attemptStatus', a.status) AS detail
        FROM outbox_events o
        LEFT JOIN integration_attempts a ON (a.organization_id,a.connector_id,a.outbox_event_id,a.generation,a.number) =
          (o.organization_id,o.connector_id,o.id,o.generation,o.attempts) AND o.attempts > o.cycle_start_attempt
        WHERE (o.organization_id,o.connector_id,o.inbound_event_id) = (e.organization_id,e.connector_id,e.id)
      ) qualified
    ) intents
    ORDER BY e.created_at, e.id
  `;
}

type HealthCounts = {
  pending: number;
  retryScheduled: number;
  terminalFailure: number;
  activeLeases: number;
  expiredLeases: number;
  stranded: number;
  completed: number;
  received: number;
  businessRejected: number;
  unknownDeliveryOutcome: number;
};

export async function integrationCounts(
  tx: Prisma.TransactionClient,
  organizationId: string,
  now: Date,
) {
  const windowStart = new Date(now.getTime() - 86_400_000);
  const overdue = new Date(now.getTime() - graceSeconds * 1_000);
  const [snapshot] = await tx.$queryRaw<
    (HealthCounts & { oldestEligibleAt: Date | null })[]
  >`
    WITH scope AS (
      SELECT ${organizationId}::uuid AS org, ${now}::timestamptz AS checked,
        ${windowStart}::timestamptz AS window_start, ${overdue}::timestamptz AS overdue
    ), live AS (
      SELECT
        count(*) FILTER (WHERE o.available_at <= s.checked AND (o.lease_until IS NULL OR o.lease_until <= s.checked))::int AS pending,
        count(*) FILTER (WHERE o.available_at > s.checked AND o.attempts > o.cycle_start_attempt)::int AS retry_scheduled,
        count(*) FILTER (WHERE o.lease_until > s.checked)::int AS active_leases,
        count(*) FILTER (WHERE o.lease_until <= s.checked)::int AS expired_leases,
        count(*) FILTER (WHERE GREATEST(o.available_at,o.lease_until) <= s.overdue)::int AS stranded,
        min(GREATEST(o.available_at,o.lease_until)) FILTER (WHERE GREATEST(o.available_at,o.lease_until) <= s.checked) AS oldest_eligible_at
      FROM outbox_events o CROSS JOIN scope s
      WHERE o.organization_id = s.org AND o.completed_at IS NULL AND o.failed_at IS NULL
    ), terminal AS (
      SELECT
        count(*) FILTER (WHERE o.completed_at >= s.window_start)::int AS completed,
        count(*) FILTER (WHERE o.failed_at >= s.window_start)::int AS terminal_failure,
        count(*) FILTER (WHERE o.kind = 'ACK' AND o.delivery_uncertain AND o.failed_at >= s.window_start)::int AS unknown_delivery_outcome
      FROM outbox_events o CROSS JOIN scope s
      WHERE o.organization_id = s.org AND (o.completed_at >= s.window_start OR o.failed_at >= s.window_start)
    ), receipts AS (
      SELECT (SELECT count(*)::int FROM inbound_events e WHERE e.organization_id = s.org AND e.created_at >= s.window_start) AS received,
        (SELECT count(*)::int FROM inbound_events e WHERE e.organization_id = s.org AND e.processed_at >= s.window_start
          AND e.status IN ('REJECTED','INSUFFICIENT_STOCK')) AS rejected
      FROM scope s
    )
    SELECT live.pending, live.retry_scheduled AS "retryScheduled", live.active_leases AS "activeLeases",
      live.expired_leases AS "expiredLeases", live.stranded, live.oldest_eligible_at AS "oldestEligibleAt",
      terminal.completed, terminal.terminal_failure AS "terminalFailure", terminal.unknown_delivery_outcome AS "unknownDeliveryOutcome",
      receipts.received, receipts.rejected AS "businessRejected"
    FROM live CROSS JOIN terminal CROSS JOIN receipts
  `;
  const { oldestEligibleAt, ...counts } = snapshot;
  return { windowStart, oldestEligibleAt, counts };
}
