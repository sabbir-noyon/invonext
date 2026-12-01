BEGIN;

-- CreateEnum
CREATE TYPE "sales_order_status" AS ENUM ('DRAFT', 'RESERVED', 'FULFILLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "sales_order_action" AS ENUM ('RESERVE', 'FULFILL', 'CANCEL');

-- AlterEnum
ALTER TYPE "stock_movement_type" ADD VALUE 'FULFILLMENT';

-- AlterTable
ALTER TABLE "stock_movements" ADD COLUMN     "fulfillment_reservation_id" UUID,
ALTER COLUMN "receipt_line_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "sales_orders" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "number" VARCHAR(32) NOT NULL,
    "status" "sales_order_status" NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sales_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_order_lines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "sku_id" UUID NOT NULL,
    "ordered_quantity" INTEGER NOT NULL,

    CONSTRAINT "sales_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_reservations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "sales_order_line_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "sku_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_order_events" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "sales_order_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "action" "sales_order_action" NOT NULL,
    "from_status" "sales_order_status" NOT NULL,
    "to_status" "sales_order_status" NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_order_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "so_history_idx" ON "sales_orders"("organization_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "so_status_history_idx" ON "sales_orders"("organization_id", "status", "created_at", "id");

-- CreateIndex
CREATE INDEX "so_warehouse_history_idx" ON "sales_orders"("organization_id", "warehouse_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "so_org_id_key" ON "sales_orders"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "so_reservation_parent_key" ON "sales_orders"("organization_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "so_org_number_key" ON "sales_orders"("organization_id", "number");

-- CreateIndex
CREATE INDEX "sol_sku_idx" ON "sales_order_lines"("organization_id", "sku_id");

-- CreateIndex
CREATE UNIQUE INDEX "sol_order_sku_key" ON "sales_order_lines"("organization_id", "sales_order_id", "sku_id");

-- CreateIndex
CREATE UNIQUE INDEX "sol_reservation_parent_key" ON "sales_order_lines"("organization_id", "sales_order_id", "id", "sku_id", "ordered_quantity");

-- CreateIndex
CREATE INDEX "sr_inventory_idx" ON "sales_reservations"("organization_id", "warehouse_id", "sku_id", "sales_order_id");

-- CreateIndex
CREATE UNIQUE INDEX "sr_order_line_key" ON "sales_reservations"("organization_id", "sales_order_id", "sales_order_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "sr_movement_parent_key" ON "sales_reservations"("organization_id", "id", "warehouse_id", "sku_id", "quantity");

-- CreateIndex
CREATE INDEX "soe_history_idx" ON "sales_order_events"("organization_id", "sales_order_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "soe_actor_idx" ON "sales_order_events"("organization_id", "actor_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "soe_request_key" ON "sales_order_events"("organization_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "soe_order_action_key" ON "sales_order_events"("organization_id", "sales_order_id", "action");

-- CreateIndex
CREATE UNIQUE INDEX "sm_fulfillment_reservation_key" ON "stock_movements"("organization_id", "fulfillment_reservation_id");

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_fulfillment_reservation_fk" FOREIGN KEY ("organization_id", "fulfillment_reservation_id", "warehouse_id", "sku_id", "quantity") REFERENCES "sales_reservations"("organization_id", "id", "warehouse_id", "sku_id", "quantity") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "so_warehouse_fk" FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sol_order_fk" FOREIGN KEY ("organization_id", "sales_order_id") REFERENCES "sales_orders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sol_sku_fk" FOREIGN KEY ("organization_id", "sku_id") REFERENCES "skus"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_reservations" ADD CONSTRAINT "sr_order_warehouse_fk" FOREIGN KEY ("organization_id", "sales_order_id", "warehouse_id") REFERENCES "sales_orders"("organization_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_reservations" ADD CONSTRAINT "sr_order_line_fk" FOREIGN KEY ("organization_id", "sales_order_id", "sales_order_line_id", "sku_id", "quantity") REFERENCES "sales_order_lines"("organization_id", "sales_order_id", "id", "sku_id", "ordered_quantity") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_order_events" ADD CONSTRAINT "soe_order_fk" FOREIGN KEY ("organization_id", "sales_order_id") REFERENCES "sales_orders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales_order_events" ADD CONSTRAINT "soe_actor_fk" FOREIGN KEY ("organization_id", "actor_user_id") REFERENCES "memberships"("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "sales_order_lines"
  ADD CONSTRAINT "sol_quantity_bounds" CHECK ("ordered_quantity" BETWEEN 1 AND 1000000000);

ALTER TABLE "sales_order_events"
  ADD CONSTRAINT "soe_idempotency_format" CHECK ("idempotency_key" ~ '^[A-Za-z0-9._-]{8,100}$'),
  ADD CONSTRAINT "soe_valid_transition" CHECK (
    ("action" = 'RESERVE' AND "from_status" = 'DRAFT' AND "to_status" = 'RESERVED')
    OR ("action" = 'FULFILL' AND "from_status" = 'RESERVED' AND "to_status" = 'FULFILLED')
    OR ("action" = 'CANCEL' AND "from_status" IN ('DRAFT', 'RESERVED') AND "to_status" = 'CANCELLED')
  );

-- Compare labels as text so the new enum label can be declared and the check
-- installed within one transaction.
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_movement_source" CHECK (
  ("type"::text = 'RECEIPT' AND "receipt_line_id" IS NOT NULL AND "fulfillment_reservation_id" IS NULL)
  OR ("type"::text = 'FULFILLMENT' AND "receipt_line_id" IS NULL AND "fulfillment_reservation_id" IS NOT NULL)
);

CREATE FUNCTION reject_sales_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Sales history is immutable' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER sr_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON "sales_reservations" FOR EACH STATEMENT EXECUTE FUNCTION reject_sales_history_change();
CREATE TRIGGER soe_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON "sales_order_events" FOR EACH STATEMENT EXECUTE FUNCTION reject_sales_history_change();

COMMIT;
