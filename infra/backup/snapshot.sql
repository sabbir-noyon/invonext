BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL TIME ZONE 'UTC';

SELECT jsonb_build_object(
  'migrations', (SELECT jsonb_agg(migration_name ORDER BY migration_name)
    FROM public._prisma_migrations
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL),
  'incompleteMigrations', (SELECT count(*) FROM public._prisma_migrations
    WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL),
  'owners', (SELECT count(*) FROM public.memberships WHERE role = 'OWNER'),
  'sampleIdentity', EXISTS (
    SELECT 1 FROM public.foundation_checkpoints
    WHERE name = 'sample-workspace-v1'
  ) AND EXISTS (
    SELECT 1 FROM public.organizations WHERE slug = 'harbor-supply-sample'
  ),
  'unrevokedSessions', (SELECT count(*) FROM public.sessions WHERE revoked_at IS NULL),
  'openOutbox', (SELECT count(*) FROM public.outbox_events
    WHERE completed_at IS NULL AND failed_at IS NULL),
  'uncertainAcks', (SELECT count(*) FROM public.outbox_events WHERE delivery_uncertain),
  'validatedConstraints', (SELECT count(*) FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = 'public' AND c.convalidated),
  'invalidConstraints', (SELECT count(*) FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = 'public' AND NOT c.convalidated)
);

WITH movement_totals AS (
  SELECT m.organization_id, m.warehouse_id, m.sku_id,
    sum(CASE
      WHEN m.type = 'RECEIPT' THEN m.quantity::bigint
      WHEN m.type = 'FULFILLMENT' THEN -m.quantity::bigint
      WHEN m.type = 'ADJUSTMENT' THEN a.quantity::bigint
    END) AS quantity
  FROM public.stock_movements m
  LEFT JOIN public.stock_adjustments a
    ON (a.organization_id, a.id) = (m.organization_id, m.adjustment_id)
  GROUP BY m.organization_id, m.warehouse_id, m.sku_id
), active_reservations AS (
  SELECT r.organization_id, r.warehouse_id, r.sku_id, sum(r.quantity::bigint) AS quantity
  FROM public.sales_reservations r
  JOIN public.sales_orders o
    ON (o.organization_id, o.id) = (r.organization_id, r.sales_order_id)
  WHERE o.status = 'RESERVED'
  GROUP BY r.organization_id, r.warehouse_id, r.sku_id
)
SELECT jsonb_build_object(
  'ledgerMismatches', (SELECT count(*) FROM public.stock_balances b
    FULL OUTER JOIN movement_totals m USING (organization_id, warehouse_id, sku_id)
    WHERE b.on_hand IS NULL OR b.on_hand <> coalesce(m.quantity, 0)),
  'reservationMismatches', (SELECT count(*) FROM public.stock_balances b
    FULL OUTER JOIN active_reservations r USING (organization_id, warehouse_id, sku_id)
    WHERE b.reserved IS NULL OR b.reserved <> coalesce(r.quantity, 0)
      OR b.reserved < 0 OR b.reserved > b.on_hand),
  'receiptMovementsMissing', (SELECT count(*) FROM public.goods_receipt_lines r
    WHERE NOT EXISTS (SELECT 1 FROM public.stock_movements m
      WHERE (m.organization_id, m.receipt_line_id) = (r.organization_id, r.id)
        AND m.type = 'RECEIPT')),
  'adjustmentMovementsMissing', (SELECT count(*) FROM public.stock_adjustments a
    WHERE NOT EXISTS (SELECT 1 FROM public.stock_movements m
      WHERE (m.organization_id, m.adjustment_id) = (a.organization_id, a.id)
        AND m.type = 'ADJUSTMENT')),
  'salesReservationsMissing', (SELECT count(*) FROM public.sales_order_lines l
    JOIN public.sales_orders o ON (o.organization_id, o.id) = (l.organization_id, l.sales_order_id)
    WHERE o.status IN ('RESERVED', 'FULFILLED')
      AND NOT EXISTS (SELECT 1 FROM public.sales_reservations r
        WHERE (r.organization_id, r.sales_order_line_id) = (l.organization_id, l.id))),
  'fulfillmentMovementsMissing', (SELECT count(*) FROM public.sales_reservations r
    JOIN public.sales_orders o ON (o.organization_id, o.id) = (r.organization_id, r.sales_order_id)
    WHERE o.status = 'FULFILLED'
      AND NOT EXISTS (SELECT 1 FROM public.stock_movements m
        WHERE (m.organization_id, m.fulfillment_reservation_id) = (r.organization_id, r.id)
          AND m.type = 'FULFILLMENT')),
  'processOutboxMissing', (SELECT count(*) FROM public.inbound_events e
    WHERE NOT EXISTS (SELECT 1 FROM public.outbox_events o
      WHERE (o.organization_id, o.connector_id, o.inbound_event_id) = (e.organization_id, e.connector_id, e.id)
        AND o.kind = 'PROCESS')),
  'ackOutboxMissing', (SELECT count(*) FROM public.inbound_events e
    WHERE e.processed_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.outbox_events o
        WHERE (o.organization_id, o.connector_id, o.inbound_event_id) = (e.organization_id, e.connector_id, e.id)
          AND o.kind = 'ACK'))
);

SELECT format($report$
  SELECT jsonb_build_object(
    'table', %L,
    'rows', count(*),
    'sha256', encode(sha256(convert_to(
      coalesce(string_agg(fingerprint, '' ORDER BY fingerprint COLLATE "C"), ''), 'UTF8')), 'hex')
  )
  FROM (
    SELECT encode(sha256(convert_to(to_jsonb(rows)::text, 'UTF8')), 'hex') AS fingerprint
    FROM public.%I AS rows
  ) AS row_digests;
$report$, tablename, tablename)
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY tablename COLLATE "C"
\gexec

COMMIT;
