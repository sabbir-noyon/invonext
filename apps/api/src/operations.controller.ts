import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiCookieAuth, ApiQuery, ApiTags } from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "./auth/index.js";
import { resourceId } from "./business/input.js";
import { Database } from "./database.js";
import { Prisma } from "./generated/prisma/client.js";

type StockTotals = {
  onHand: string;
  reserved: string;
  available: string;
};
type WarehouseTotals = StockTotals & { id: string; name: string };
type Flow = {
  date: string;
  received: string;
  dispatched: string;
  adjusted: string;
};
type StatusTotals = { status: string; count: number };
const day = 86_400_000;

function options(query: unknown) {
  if (!query || typeof query !== "object" || Array.isArray(query))
    throw new BadRequestException();
  const {
    warehouseId,
    days = "7",
    page = "1",
    ...extra
  } = query as Record<string, unknown>;
  if (
    Object.keys(extra).length ||
    (days !== "7" && days !== "30" && days !== "90") ||
    typeof page !== "string" ||
    !/^[1-9]\d{0,3}$/.test(page)
  )
    throw new BadRequestException();
  return {
    warehouseId:
      warehouseId === undefined ? undefined : resourceId(warehouseId),
    days: Number(days),
    page: Number(page),
  };
}

@ApiTags("Operations reporting")
@ApiCookieAuth("session")
@UseGuards(SessionGuard)
@Controller("operations")
export class OperationsController {
  constructor(private readonly db: Database) {}

  @Get("report")
  @ApiQuery({ name: "warehouseId", required: false, type: String })
  @ApiQuery({ name: "days", required: false, enum: ["7", "30", "90"] })
  @ApiQuery({ name: "page", required: false, type: Number })
  async report(
    @Principal() principal: SessionPrincipal,
    @Query() query: unknown,
  ) {
    const { warehouseId, days, page } = options(query);
    const { organizationId } = principal;
    const now = new Date();
    const midnight = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
    );
    const from = new Date(midnight - (days - 1) * day);
    const until = new Date(midnight + day);
    const scoped = warehouseId
      ? Prisma.sql`AND warehouse_id = ${warehouseId}::uuid`
      : Prisma.empty;
    const scope = { organizationId, warehouseId };
    const limit = 20;
    return this.db.$transaction(
      async (tx) => {
        const warehouse = warehouseId
          ? await tx.warehouse.findFirst({
              where: { organizationId, id: warehouseId },
              select: { id: true, name: true },
            })
          : null;
        if (warehouseId && !warehouse) throw new NotFoundException();
        const [
          [stock],
          warehouses,
          [warehouseCount],
          flow,
          purchasing,
          sales,
          receiptCount,
        ] = await Promise.all([
          tx.$queryRaw<StockTotals[]>`
          SELECT COALESCE(SUM(on_hand),0)::text AS "onHand",
            COALESCE(SUM(reserved),0)::text AS reserved,
            COALESCE(SUM(on_hand-reserved),0)::text AS available
          FROM stock_balances WHERE organization_id=${organizationId}::uuid ${scoped}
        `,
          tx.$queryRaw<WarehouseTotals[]>`
          SELECT w.id,w.name,COALESCE(SUM(b.on_hand),0)::text AS "onHand",
            COALESCE(SUM(b.reserved),0)::text AS reserved,
            COALESCE(SUM(b.on_hand-b.reserved),0)::text AS available
          FROM warehouses w LEFT JOIN stock_balances b
            ON b.organization_id=w.organization_id AND b.warehouse_id=w.id
          WHERE w.organization_id=${organizationId}::uuid
          ${warehouseId ? Prisma.sql`AND w.id=${warehouseId}::uuid` : Prisma.empty}
          GROUP BY w.id,w.name ORDER BY w.name,w.id
          LIMIT ${limit} OFFSET ${(page - 1) * limit}
        `,
          tx.$queryRaw<{ count: number }[]>`
          SELECT COUNT(*)::int AS count FROM warehouses
          WHERE organization_id=${organizationId}::uuid
          ${warehouseId ? Prisma.sql`AND id=${warehouseId}::uuid` : Prisma.empty}
        `,
          tx.$queryRaw<Flow[]>`
          SELECT (created_at AT TIME ZONE 'UTC')::date::text AS date,
            COALESCE(SUM(quantity) FILTER (WHERE type::text='RECEIPT'),0)::text AS received,
            COALESCE(SUM(quantity) FILTER (WHERE type::text='FULFILLMENT'),0)::text AS dispatched,
            COALESCE(SUM((SELECT a.quantity FROM stock_adjustments a
              WHERE a.organization_id=stock_movements.organization_id AND a.id=adjustment_id)),0)::text AS adjusted
          FROM stock_movements WHERE organization_id=${organizationId}::uuid ${scoped}
            AND created_at >= ${from} AND created_at < ${until}
          GROUP BY 1 ORDER BY 1
        `,
          tx.purchaseOrder.groupBy({
            by: ["status"],
            where: scope,
            _count: { _all: true },
          }),
          tx.salesOrder.groupBy({
            by: ["status"],
            where: scope,
            _count: { _all: true },
          }),
          tx.goodsReceipt.count({
            where: { ...scope, createdAt: { gte: from, lt: until } },
          }),
        ]);
        const activity = new Map(flow.map((entry) => [entry.date, entry]));
        const series = Array.from({ length: days }, (_, index) => {
          const date = new Date(from.getTime() + index * day)
            .toISOString()
            .slice(0, 10);
          return (
            activity.get(date) ?? {
              date,
              received: "0",
              dispatched: "0",
              adjusted: "0",
            }
          );
        });
        const counts = (
          rows: { status: string; _count: { _all: number } }[],
        ): StatusTotals[] =>
          rows.map(({ status, _count }) => ({ status, count: _count._all }));
        return {
          warehouse,
          stock,
          warehouses: {
            items: warehouses,
            total: warehouseCount.count,
            page,
            limit,
          },
          activity: {
            from: from.toISOString(),
            until: until.toISOString(),
            series,
            receiptCount,
          },
          purchasing: counts(purchasing),
          sales: counts(sales),
        };
      },
      { isolationLevel: "RepeatableRead" },
    );
  }
}
