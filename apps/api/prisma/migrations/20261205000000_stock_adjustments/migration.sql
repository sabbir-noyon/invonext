BEGIN;

ALTER TYPE "stock_movement_type" ADD VALUE 'ADJUSTMENT';

CREATE TABLE "stock_adjustments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "sku_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "magnitude" INTEGER NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_adjustments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sa_quantity_bounds" CHECK (
      "quantity" BETWEEN -1000000000 AND 1000000000
      AND "quantity" <> 0
      AND "magnitude" = abs("quantity"::bigint)
    ),
    CONSTRAINT "sa_reason_present" CHECK ("reason" ~ '[^[:space:]]'),
    CONSTRAINT "sa_request_format" CHECK (
      "idempotency_key" ~ '^[A-Za-z0-9._-]{8,100}$'
      AND "request_hash" ~ '^[a-f0-9]{64}$'
    )
);

CREATE UNIQUE INDEX "sa_request_key" ON "stock_adjustments"("organization_id", "idempotency_key");
CREATE UNIQUE INDEX "sa_movement_parent_key" ON "stock_adjustments"("organization_id", "id", "warehouse_id", "sku_id", "magnitude");
CREATE INDEX "sa_warehouse_idx" ON "stock_adjustments"("organization_id", "warehouse_id");
CREATE INDEX "sa_sku_idx" ON "stock_adjustments"("organization_id", "sku_id");
CREATE INDEX "sa_actor_idx" ON "stock_adjustments"("organization_id", "actor_user_id");

ALTER TABLE "stock_adjustments" ADD CONSTRAINT "sa_warehouse_fk"
  FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "sa_sku_fk"
  FOREIGN KEY ("organization_id", "sku_id") REFERENCES "skus"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "sa_actor_fk"
  FOREIGN KEY ("organization_id", "actor_user_id") REFERENCES "memberships"("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "stock_movements" ADD COLUMN "adjustment_id" UUID;
CREATE UNIQUE INDEX "sm_adjustment_key" ON "stock_movements"("organization_id", "adjustment_id");
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_adjustment_fk"
  FOREIGN KEY ("organization_id", "adjustment_id", "warehouse_id", "sku_id", "quantity")
  REFERENCES "stock_adjustments"("organization_id", "id", "warehouse_id", "sku_id", "magnitude") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "stock_movements" DROP CONSTRAINT "sm_movement_source";
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_movement_source" CHECK (
  ("type"::text = 'RECEIPT' AND "receipt_line_id" IS NOT NULL AND "fulfillment_reservation_id" IS NULL AND "adjustment_id" IS NULL)
  OR ("type"::text = 'FULFILLMENT' AND "receipt_line_id" IS NULL AND "fulfillment_reservation_id" IS NOT NULL AND "adjustment_id" IS NULL)
  OR ("type"::text = 'ADJUSTMENT' AND "receipt_line_id" IS NULL AND "fulfillment_reservation_id" IS NULL AND "adjustment_id" IS NOT NULL)
);

CREATE FUNCTION reject_stock_adjustment_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Stock adjustments are immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER sa_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON "stock_adjustments" FOR EACH STATEMENT EXECUTE FUNCTION reject_stock_adjustment_change();

COMMIT;
