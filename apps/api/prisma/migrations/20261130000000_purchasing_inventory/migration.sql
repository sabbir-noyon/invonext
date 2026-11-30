BEGIN;

-- CreateEnum
CREATE TYPE "purchase_order_status" AS ENUM ('DRAFT', 'SUBMITTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "stock_movement_type" AS ENUM ('RECEIPT');

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "number" VARCHAR(32) NOT NULL,
    "supplier_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "status" "purchase_order_status" NOT NULL DEFAULT 'DRAFT',
    "currency" CHAR(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_order_lines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "sku_id" UUID NOT NULL,
    "ordered_quantity" INTEGER NOT NULL,
    "received_quantity" INTEGER NOT NULL DEFAULT 0,
    "unit_cost_minor" INTEGER,

    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_lines" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "purchase_order_line_id" UUID NOT NULL,
    "sku_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balances" (
    "organization_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "sku_id" UUID NOT NULL,
    "on_hand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sb_pkey" PRIMARY KEY ("organization_id","warehouse_id","sku_id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "sku_id" UUID NOT NULL,
    "receipt_line_id" UUID NOT NULL,
    "type" "stock_movement_type" NOT NULL DEFAULT 'RECEIPT',
    "quantity" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "po_org_history_idx" ON "purchase_orders"("organization_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "po_org_status_history_idx" ON "purchase_orders"("organization_id", "status", "created_at", "id");

-- CreateIndex
CREATE INDEX "po_supplier_idx" ON "purchase_orders"("organization_id", "supplier_id");

-- CreateIndex
CREATE INDEX "po_warehouse_idx" ON "purchase_orders"("organization_id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "po_org_id_key" ON "purchase_orders"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "po_org_id_warehouse_key" ON "purchase_orders"("organization_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "po_org_number_key" ON "purchase_orders"("organization_id", "number");

-- CreateIndex
CREATE INDEX "pol_sku_idx" ON "purchase_order_lines"("organization_id", "sku_id");

-- CreateIndex
CREATE UNIQUE INDEX "pol_order_sku_key" ON "purchase_order_lines"("organization_id", "purchase_order_id", "sku_id");

-- CreateIndex
CREATE UNIQUE INDEX "pol_receipt_parent_key" ON "purchase_order_lines"("organization_id", "purchase_order_id", "id", "sku_id");

-- CreateIndex
CREATE INDEX "gr_order_history_idx" ON "goods_receipts"("organization_id", "purchase_order_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "gr_actor_idx" ON "goods_receipts"("organization_id", "actor_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "gr_org_request_key" ON "goods_receipts"("organization_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "gr_line_parent_key" ON "goods_receipts"("organization_id", "purchase_order_id", "id", "warehouse_id");

-- CreateIndex
CREATE INDEX "grl_order_line_idx" ON "goods_receipt_lines"("organization_id", "purchase_order_id", "purchase_order_line_id", "sku_id");

-- CreateIndex
CREATE UNIQUE INDEX "grl_receipt_line_key" ON "goods_receipt_lines"("organization_id", "receipt_id", "purchase_order_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "grl_movement_parent_key" ON "goods_receipt_lines"("organization_id", "id", "warehouse_id", "sku_id", "quantity");

-- CreateIndex
CREATE INDEX "sb_sku_idx" ON "stock_balances"("organization_id", "sku_id");

-- CreateIndex
CREATE INDEX "sm_history_idx" ON "stock_movements"("organization_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "sm_warehouse_history_idx" ON "stock_movements"("organization_id", "warehouse_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "sm_sku_history_idx" ON "stock_movements"("organization_id", "sku_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sm_receipt_line_key" ON "stock_movements"("organization_id", "receipt_line_id");

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "po_supplier_fk" FOREIGN KEY ("organization_id", "supplier_id") REFERENCES "suppliers"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "po_warehouse_fk" FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_order_fk" FOREIGN KEY ("organization_id", "purchase_order_id") REFERENCES "purchase_orders"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_sku_fk" FOREIGN KEY ("organization_id", "sku_id") REFERENCES "skus"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "gr_order_warehouse_fk" FOREIGN KEY ("organization_id", "purchase_order_id", "warehouse_id") REFERENCES "purchase_orders"("organization_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "goods_receipts" ADD CONSTRAINT "gr_actor_fk" FOREIGN KEY ("organization_id", "actor_user_id") REFERENCES "memberships"("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "grl_receipt_fk" FOREIGN KEY ("organization_id", "purchase_order_id", "receipt_id", "warehouse_id") REFERENCES "goods_receipts"("organization_id", "purchase_order_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "grl_order_line_fk" FOREIGN KEY ("organization_id", "purchase_order_id", "purchase_order_line_id", "sku_id") REFERENCES "purchase_order_lines"("organization_id", "purchase_order_id", "id", "sku_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "sb_warehouse_fk" FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "sb_sku_fk" FOREIGN KEY ("organization_id", "sku_id") REFERENCES "skus"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_receipt_line_fk" FOREIGN KEY ("organization_id", "receipt_line_id", "warehouse_id", "sku_id", "quantity") REFERENCES "goods_receipt_lines"("organization_id", "id", "warehouse_id", "sku_id", "quantity") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_warehouse_fk" FOREIGN KEY ("organization_id", "warehouse_id") REFERENCES "warehouses"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_sku_fk" FOREIGN KEY ("organization_id", "sku_id") REFERENCES "skus"("organization_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "purchase_orders" ADD CONSTRAINT "po_currency_format" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_quantity_bounds" CHECK ("ordered_quantity" BETWEEN 1 AND 1000000000 AND "received_quantity" BETWEEN 0 AND "ordered_quantity");
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "pol_minor_cost_bounds" CHECK ("unit_cost_minor" IS NULL OR "unit_cost_minor" BETWEEN 0 AND 1000000000);
ALTER TABLE "goods_receipts" ADD CONSTRAINT "gr_idempotency_format" CHECK ("idempotency_key" ~ '^[A-Za-z0-9._-]{8,100}$' AND "request_hash" ~ '^[a-f0-9]{64}$');
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "grl_positive_quantity" CHECK ("quantity" BETWEEN 1 AND 1000000000);
ALTER TABLE "stock_balances" ADD CONSTRAINT "sb_quantity_bounds" CHECK ("on_hand" >= 0 AND "reserved" BETWEEN 0 AND "on_hand");
ALTER TABLE "stock_movements" ADD CONSTRAINT "sm_positive_receipt" CHECK ("quantity" BETWEEN 1 AND 1000000000);

CREATE FUNCTION reject_receiving_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Receiving history is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER gr_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "goods_receipts" FOR EACH STATEMENT EXECUTE FUNCTION reject_receiving_history_change();
CREATE TRIGGER grl_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "goods_receipt_lines" FOR EACH STATEMENT EXECUTE FUNCTION reject_receiving_history_change();
CREATE TRIGGER sm_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON "stock_movements" FOR EACH STATEMENT EXECUTE FUNCTION reject_receiving_history_change();

COMMIT;
