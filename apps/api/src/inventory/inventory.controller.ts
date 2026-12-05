import type { ServerResponse } from "node:http";
import {
  applyDecorators,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "../auth/index.js";
import { assertExpectedOrganization } from "../phase-two.js";
import { AdjustmentService } from "./adjustment.service.js";
import {
  adjustmentInput,
  idempotencyKey,
  idempotencyKeyPattern,
  inventoryId,
  maxAdjustmentQuantity,
  maxAdjustmentReasonLength,
  maxLimit,
  maxPage,
  maxReceiptLines,
  maxReceiptQuantity,
  maxSearchLength,
  receiptHistoryOptions,
  receiptLines,
  stockOptions,
} from "./input.js";
import { InventoryService } from "./inventory.service.js";

const uuid = { type: "string", format: "uuid" };
const text = { type: "string" };
const timestamp = { type: "string", format: "date-time" };
const nonnegativeInteger = { type: "integer", minimum: 0 };
const receiptQuantity = {
  type: "integer",
  minimum: 1,
  maximum: maxReceiptQuantity,
};
const adjustmentQuantity = {
  type: "integer",
  minimum: -maxAdjustmentQuantity,
  maximum: maxAdjustmentQuantity,
  description: "Signed whole units. Zero is excluded.",
};
const adjustmentReason = {
  type: "string",
  minLength: 1,
  maxLength: maxAdjustmentReasonLength,
};
const adjustmentFields = {
  warehouseId: uuid,
  skuId: uuid,
  quantity: adjustmentQuantity,
  reason: adjustmentReason,
};
const adjustmentResponse = {
  type: "object",
  required: ["id", ...Object.keys(adjustmentFields), "createdAt"],
  properties: { id: uuid, ...adjustmentFields, createdAt: timestamp },
};

const receiptLineInputSchema = {
  type: "object",
  additionalProperties: false,
  required: ["purchaseOrderLineId", "quantity"],
  properties: { purchaseOrderLineId: uuid, quantity: receiptQuantity },
};

const receiptSchema = {
  type: "object",
  required: ["id", "purchaseOrderId", "createdAt", "lines"],
  properties: {
    id: uuid,
    purchaseOrderId: uuid,
    createdAt: timestamp,
    lines: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "purchaseOrderLineId", "skuId", "quantity"],
        properties: {
          id: uuid,
          purchaseOrderLineId: uuid,
          skuId: uuid,
          quantity: receiptQuantity,
        },
      },
    },
  },
};

const warehouseSchema = {
  type: "object",
  required: ["id", "name"],
  properties: { id: uuid, name: text },
};
const skuSchema = {
  type: "object",
  required: ["id", "code", "name"],
  properties: { id: uuid, code: text, name: text },
};
const stockFields = {
  warehouseId: uuid,
  skuId: uuid,
  warehouse: warehouseSchema,
  sku: skuSchema,
};

const balanceSchema = {
  type: "object",
  required: [
    ...Object.keys(stockFields),
    "onHand",
    "reserved",
    "available",
    "updatedAt",
  ],
  properties: {
    ...stockFields,
    onHand: nonnegativeInteger,
    reserved: nonnegativeInteger,
    available: nonnegativeInteger,
    updatedAt: timestamp,
  },
};

const movementSchema = {
  type: "object",
  required: [
    ...Object.keys(stockFields),
    "id",
    "type",
    "quantity",
    "createdAt",
    "receiptLine",
    "fulfillmentReservation",
    "adjustment",
    "delta",
  ],
  properties: {
    ...stockFields,
    id: uuid,
    type: { type: "string", enum: ["RECEIPT", "FULFILLMENT", "ADJUSTMENT"] },
    quantity: receiptQuantity,
    delta: adjustmentQuantity,
    createdAt: timestamp,
    receiptLine: {
      type: "object",
      nullable: true,
      required: ["receiptId", "purchaseOrderId"],
      properties: { receiptId: uuid, purchaseOrderId: uuid },
    },
    fulfillmentReservation: {
      type: "object",
      nullable: true,
      required: ["id", "salesOrderId"],
      properties: { id: uuid, salesOrderId: uuid },
    },
    adjustment: {
      type: "object",
      nullable: true,
      required: ["id", "quantity", "reason"],
      properties: {
        id: uuid,
        quantity: adjustmentQuantity,
        reason: adjustmentReason,
      },
    },
  },
};

function listResponse(
  items: typeof receiptSchema | typeof balanceSchema | typeof movementSchema,
) {
  return ApiOkResponse({
    schema: {
      type: "object",
      required: ["items", "page", "limit", "total"],
      properties: {
        items: { type: "array", items },
        page: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: maxLimit },
        total: nonnegativeInteger,
      },
    },
  });
}

function PageQuery() {
  return applyDecorators(
    ApiQuery({
      name: "page",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: maxPage, default: 1 },
    }),
    ApiQuery({
      name: "limit",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: maxLimit, default: 20 },
    }),
    ApiBadRequestResponse({ description: "Invalid list parameters." }),
  );
}

function StockQuery() {
  return applyDecorators(
    PageQuery(),
    ApiQuery({ name: "warehouseId", required: false, schema: uuid }),
    ApiQuery({ name: "skuId", required: false, schema: uuid }),
    ApiQuery({
      name: "q",
      required: false,
      schema: { type: "string", maxLength: maxSearchLength },
    }),
  );
}

@ApiTags("Goods receipts")
@ApiCookieAuth("session")
@ApiUnauthorizedResponse({ description: "An active session is required." })
@Controller("purchase-orders/:id/receipts")
@UseGuards(SessionGuard)
export class ReceiptsController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiParam({ name: "id", schema: uuid })
  @ApiNotFoundResponse({ description: "The purchase order was not found." })
  @PageQuery()
  @listResponse(receiptSchema)
  list(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Query() query: unknown,
  ) {
    return this.inventory.listReceipts(
      principal,
      inventoryId(id),
      receiptHistoryOptions(query),
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "no-store")
  @ApiParam({ name: "id", schema: uuid })
  @ApiHeader({
    name: "Idempotency-Key",
    description:
      "Use the same key when retrying the same receipt lines for this order.",
    required: true,
    schema: {
      type: "string",
      pattern: idempotencyKeyPattern.source,
      minLength: 8,
      maxLength: 100,
    },
  })
  @ApiHeader({
    name: "X-InvoNext-Organization",
    description: "The selected organization UUID must match the session.",
    required: true,
    schema: uuid,
  })
  @ApiBody({
    schema: {
      type: "object",
      required: ["lines"],
      additionalProperties: false,
      properties: {
        lines: {
          type: "array",
          minItems: 1,
          maxItems: maxReceiptLines,
          description: "Each purchase order line may appear once.",
          items: receiptLineInputSchema,
        },
      },
    },
  })
  @ApiCreatedResponse({
    description: "The receipt and stock changes were posted.",
    schema: receiptSchema,
  })
  @ApiOkResponse({
    description: "The same request was already posted.",
    schema: receiptSchema,
  })
  @ApiBadRequestResponse({
    description: "Invalid receipt input or idempotency key.",
  })
  @ApiForbiddenResponse({
    description: "The membership or request origin does not allow posting.",
  })
  @ApiNotFoundResponse({ description: "The purchase order was not found." })
  @ApiConflictResponse({
    description:
      "The request conflicts with the order, quantities, or idempotency key.",
  })
  async post(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
    @Headers("idempotency-key") key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    assertExpectedOrganization(principal, expectedOrganization);
    const { receipt, replayed } = await this.inventory.postReceipt(
      principal,
      inventoryId(id),
      idempotencyKey(key),
      receiptLines(body),
    );
    response.statusCode = replayed ? HttpStatus.OK : HttpStatus.CREATED;
    return receipt;
  }
}

@ApiTags("Stock")
@ApiCookieAuth("session")
@ApiUnauthorizedResponse({ description: "An active session is required." })
@Controller("stock")
@UseGuards(SessionGuard)
export class StockController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly adjustments: AdjustmentService,
  ) {}

  @Get("balances")
  @Header("Cache-Control", "no-store")
  @StockQuery()
  @listResponse(balanceSchema)
  balances(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.inventory.listBalances(principal, stockOptions(query));
  }

  @Get("movements")
  @Header("Cache-Control", "no-store")
  @StockQuery()
  @listResponse(movementSchema)
  movements(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.inventory.listMovements(principal, stockOptions(query));
  }

  @Post("adjustments")
  @HttpCode(HttpStatus.CREATED)
  @Header("Cache-Control", "no-store")
  @ApiHeader({
    name: "Idempotency-Key",
    description: "Reuse the same key for an identical adjustment.",
    required: true,
    schema: { type: "string", pattern: idempotencyKeyPattern.source },
  })
  @ApiHeader({
    name: "X-InvoNext-Organization",
    description: "The selected organization UUID must match the session.",
    required: true,
    schema: uuid,
  })
  @ApiBody({
    schema: {
      type: "object",
      additionalProperties: false,
      required: Object.keys(adjustmentFields),
      properties: adjustmentFields,
    },
  })
  @ApiCreatedResponse({
    description: "The adjustment was recorded.",
    schema: adjustmentResponse,
  })
  @ApiOkResponse({
    description: "The existing adjustment was returned.",
    schema: adjustmentResponse,
  })
  @ApiBadRequestResponse({
    description: "Invalid adjustment input or idempotency key.",
  })
  @ApiForbiddenResponse({
    description: "The membership or request origin does not allow adjustments.",
  })
  @ApiNotFoundResponse({ description: "The warehouse or SKU was not found." })
  @ApiConflictResponse({
    description:
      "The key, references, or available quantity prevent this adjustment.",
  })
  async adjust(
    @Principal() principal: SessionPrincipal,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
    @Headers("idempotency-key") key: unknown,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    assertExpectedOrganization(principal, expectedOrganization);
    const { adjustment, replayed } = await this.adjustments.post(
      principal,
      idempotencyKey(key),
      adjustmentInput(body),
    );
    response.statusCode = replayed ? HttpStatus.OK : HttpStatus.CREATED;
    return adjustment;
  }
}
