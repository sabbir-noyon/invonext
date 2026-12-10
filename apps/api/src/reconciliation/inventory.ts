import { Prisma } from "../generated/prisma/client.js";

export type InventoryKey = { warehouseId: string; skuId: string };

export type InventoryEvidence = InventoryKey & {
  onHand: number | null;
  reserved: number | null;
  available: string | null;
  ledger: string;
  allocated: string;
  invalidMovementId: string | null;
  missingReceiptLineId: string | null;
  invalidReservationId: string | null;
  missingReservationLineId: string | null;
  missingAdjustmentId: string | null;
};

export function inventoryPage(
  tx: Prisma.TransactionClient,
  organizationId: string,
  limit: number,
  cursor?: InventoryKey,
) {
  return tx.$queryRaw<InventoryEvidence[]>(
    inventoryPageStatement(organizationId, limit, cursor),
  );
}

export function inventoryPageStatement(
  organizationId: string,
  limit: number,
  cursor?: InventoryKey,
) {
  const after = cursor
    ? Prisma.sql`AND (warehouse_id, sku_id) > (${cursor.warehouseId}::uuid, ${cursor.skuId}::uuid)`
    : Prisma.empty;
  return Prisma.sql`
    WITH scope AS (
      SELECT ${organizationId}::uuid AS org
    ), pairs AS MATERIALIZED (
      SELECT warehouse_id, sku_id FROM (
        (SELECT warehouse_id, sku_id FROM stock_balances
         WHERE organization_id = (SELECT org FROM scope) ${after}
         ORDER BY warehouse_id, sku_id LIMIT ${limit})
        UNION
        (SELECT DISTINCT warehouse_id, sku_id FROM stock_movements
         WHERE organization_id = (SELECT org FROM scope) ${after}
         ORDER BY warehouse_id, sku_id LIMIT ${limit})
        UNION
        (SELECT DISTINCT warehouse_id, sku_id FROM sales_reservations
         WHERE organization_id = (SELECT org FROM scope) ${after}
         ORDER BY warehouse_id, sku_id LIMIT ${limit})
        UNION
        (SELECT DISTINCT warehouse_id, sku_id FROM goods_receipt_lines
         WHERE organization_id = (SELECT org FROM scope) ${after}
         ORDER BY warehouse_id, sku_id LIMIT ${limit})
        UNION
        (SELECT DISTINCT warehouse_id, sku_id FROM stock_adjustments
         WHERE organization_id = (SELECT org FROM scope) ${after}
         ORDER BY warehouse_id, sku_id LIMIT ${limit})
        UNION
        (SELECT DISTINCT warehouse_id, sku_id
         FROM (
           SELECT o.warehouse_id, l.sku_id
           FROM sales_orders o
           JOIN sales_order_lines l ON (l.organization_id,l.sales_order_id) = (o.organization_id,o.id)
           WHERE o.organization_id = (SELECT org FROM scope)
             AND o.status IN ('RESERVED','FULFILLED')
             AND NOT EXISTS (SELECT 1 FROM sales_reservations r
               WHERE (r.organization_id,r.sales_order_id,r.sales_order_line_id) = (o.organization_id,o.id,l.id))
         ) missing_lines
         WHERE TRUE ${after}
         ORDER BY warehouse_id, sku_id LIMIT ${limit})
      ) candidates ORDER BY warehouse_id, sku_id LIMIT ${limit}
    )
    SELECT p.warehouse_id AS "warehouseId", p.sku_id AS "skuId",
      b.on_hand AS "onHand", b.reserved,
      (b.on_hand::bigint - b.reserved::bigint)::text AS available,
      ledger.quantity AS ledger, reservations.quantity AS allocated,
      ledger.invalid AS "invalidMovementId", reservations.invalid AS "invalidReservationId",
      missing_reservation.id AS "missingReservationLineId",
      missing_receipt.id AS "missingReceiptLineId", missing_adjustment.id AS "missingAdjustmentId"
    FROM pairs p CROSS JOIN scope s
    LEFT JOIN stock_balances b ON (b.organization_id,b.warehouse_id,b.sku_id) = (s.org,p.warehouse_id,p.sku_id)
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(CASE m.type
        WHEN 'RECEIPT' THEN m.quantity
        WHEN 'FULFILLMENT' THEN -m.quantity::bigint
        WHEN 'ADJUSTMENT' THEN a.quantity END), 0)::text AS quantity,
        MIN(m.id::text) FILTER (WHERE m.quantity <= 0 OR CASE m.type
          WHEN 'RECEIPT' THEN r.id IS NULL OR gr.id IS NULL OR po.id IS NULL OR pol.id IS NULL
            OR r.quantity <> m.quantity OR m.fulfillment_reservation_id IS NOT NULL OR m.adjustment_id IS NOT NULL
          WHEN 'FULFILLMENT' THEN sr.id IS NULL OR o.status IS DISTINCT FROM 'FULFILLED'
            OR sr.quantity <> m.quantity OR m.receipt_line_id IS NOT NULL OR m.adjustment_id IS NOT NULL
          WHEN 'ADJUSTMENT' THEN a.id IS NULL OR a.magnitude <> m.quantity OR abs(a.quantity::bigint) <> m.quantity
            OR m.receipt_line_id IS NOT NULL OR m.fulfillment_reservation_id IS NOT NULL
          ELSE TRUE END) AS invalid
      FROM stock_movements m
      LEFT JOIN goods_receipt_lines r ON (r.organization_id,r.id,r.warehouse_id,r.sku_id) = (s.org,m.receipt_line_id,p.warehouse_id,p.sku_id)
      LEFT JOIN goods_receipts gr ON (gr.organization_id,gr.id,gr.purchase_order_id,gr.warehouse_id) = (s.org,r.receipt_id,r.purchase_order_id,p.warehouse_id)
      LEFT JOIN purchase_orders po ON (po.organization_id,po.id,po.warehouse_id) = (s.org,r.purchase_order_id,p.warehouse_id)
      LEFT JOIN purchase_order_lines pol ON (pol.organization_id,pol.purchase_order_id,pol.id,pol.sku_id) = (s.org,r.purchase_order_id,r.purchase_order_line_id,p.sku_id)
      LEFT JOIN sales_reservations sr ON (sr.organization_id,sr.id,sr.warehouse_id,sr.sku_id) = (s.org,m.fulfillment_reservation_id,p.warehouse_id,p.sku_id)
      LEFT JOIN sales_orders o ON (o.organization_id,o.id,o.warehouse_id) = (s.org,sr.sales_order_id,p.warehouse_id)
      LEFT JOIN stock_adjustments a ON (a.organization_id,a.id,a.warehouse_id,a.sku_id) = (s.org,m.adjustment_id,p.warehouse_id,p.sku_id)
      WHERE (m.organization_id,m.warehouse_id,m.sku_id) = (s.org,p.warehouse_id,p.sku_id)
    ) ledger
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(r.quantity) FILTER (WHERE o.status = 'RESERVED'), 0)::text AS quantity,
        MIN(r.id::text) FILTER (WHERE r.quantity <= 0 OR o.id IS NULL OR ol.id IS NULL
          OR o.status = 'DRAFT' OR (o.status = 'FULFILLED' AND m.id IS NULL)
          OR (o.status <> 'FULFILLED' AND m.id IS NOT NULL)) AS invalid
      FROM sales_reservations r
      LEFT JOIN sales_orders o ON (o.organization_id,o.id,o.warehouse_id) = (s.org,r.sales_order_id,p.warehouse_id)
      LEFT JOIN sales_order_lines ol ON (ol.organization_id,ol.id,ol.sales_order_id,ol.sku_id,ol.ordered_quantity) = (s.org,r.sales_order_line_id,r.sales_order_id,p.sku_id,r.quantity)
      LEFT JOIN stock_movements m ON (m.organization_id,m.fulfillment_reservation_id,m.warehouse_id,m.sku_id,m.quantity) = (s.org,r.id,p.warehouse_id,p.sku_id,r.quantity)
        AND m.type = 'FULFILLMENT'
      WHERE (r.organization_id,r.warehouse_id,r.sku_id) = (s.org,p.warehouse_id,p.sku_id)
    ) reservations
    LEFT JOIN LATERAL (
      SELECT l.id FROM sales_orders o
      JOIN sales_order_lines l ON (l.organization_id,l.sales_order_id) = (o.organization_id,o.id)
      WHERE (o.organization_id,o.warehouse_id,l.sku_id) = (s.org,p.warehouse_id,p.sku_id)
        AND o.status IN ('RESERVED','FULFILLED')
        AND NOT EXISTS (SELECT 1 FROM sales_reservations r
          WHERE (r.organization_id,r.sales_order_id,r.sales_order_line_id) = (s.org,o.id,l.id))
      ORDER BY l.id LIMIT 1
    ) missing_reservation ON TRUE
    LEFT JOIN LATERAL (
      SELECT r.id FROM goods_receipt_lines r
      WHERE (r.organization_id,r.warehouse_id,r.sku_id) = (s.org,p.warehouse_id,p.sku_id)
        AND NOT EXISTS (SELECT 1 FROM stock_movements m
          WHERE (m.organization_id,m.receipt_line_id,m.warehouse_id,m.sku_id,m.quantity) = (s.org,r.id,p.warehouse_id,p.sku_id,r.quantity)
            AND m.type = 'RECEIPT')
      ORDER BY r.id LIMIT 1
    ) missing_receipt ON TRUE
    LEFT JOIN LATERAL (
      SELECT a.id FROM stock_adjustments a
      WHERE (a.organization_id,a.warehouse_id,a.sku_id) = (s.org,p.warehouse_id,p.sku_id)
        AND NOT EXISTS (SELECT 1 FROM stock_movements m
          WHERE (m.organization_id,m.adjustment_id,m.warehouse_id,m.sku_id,m.quantity) = (s.org,a.id,p.warehouse_id,p.sku_id,a.magnitude)
            AND m.type = 'ADJUSTMENT')
      ORDER BY a.id LIMIT 1
    ) missing_adjustment ON TRUE
    ORDER BY p.warehouse_id,p.sku_id
  `;
}
