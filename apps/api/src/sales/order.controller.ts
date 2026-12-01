import {
  applyDecorators,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  Patch,
  Post,
  Query,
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
  ApiUnsupportedMediaTypeResponse,
} from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "../auth/index.js";
import { resourceId } from "../business/input.js";
import { assertExpectedOrganization } from "../phase-two.js";
import {
  readSalesDraft,
  readSalesList,
  salesDefaultLimit,
  salesMaxLimit,
  salesMaxLines,
  salesMaxPage,
  salesMaxQuantity,
  salesMaxSearchLength,
  salesStatuses,
} from "./order-input.js";
import { OrderService } from "./order.service.js";

const uuid = { type: "string", format: "uuid" };
const text = { type: "string" };
const timestamp = { type: "string", format: "date-time" };
const quantity = { type: "integer", minimum: 1, maximum: salesMaxQuantity };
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
const summaryFields = {
  id: uuid,
  number: text,
  status: { type: "string", enum: [...salesStatuses] },
  warehouseId: uuid,
  warehouse: warehouseSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const summarySchema = {
  type: "object",
  required: Object.keys(summaryFields),
  properties: summaryFields,
};
const detailSchema = {
  ...summarySchema,
  required: [...summarySchema.required, "lines"],
  properties: {
    ...summaryFields,
    lines: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "sku", "orderedQuantity", "availableQuantity"],
        properties: {
          id: uuid,
          sku: skuSchema,
          orderedQuantity: quantity,
          availableQuantity: {
            type: "integer",
            minimum: 0,
            description:
              "The current unreserved quantity in the order warehouse.",
          },
        },
      },
    },
  },
};
const draftSchema = {
  type: "object",
  additionalProperties: false,
  required: ["warehouseId", "lines"],
  properties: {
    warehouseId: uuid,
    lines: {
      type: "array",
      minItems: 1,
      maxItems: salesMaxLines,
      description: "Each SKU may appear only once.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["skuId", "orderedQuantity"],
        properties: { skuId: uuid, orderedQuantity: quantity },
      },
    },
  },
};

function draftWrite() {
  return applyDecorators(
    ApiHeader({
      name: "X-InvoNext-Organization",
      required: true,
      schema: uuid,
      description: "The organization ID selected in the current session.",
    }),
    ApiBody({ schema: draftSchema }),
    ApiBadRequestResponse({
      description: "The request contains invalid fields.",
    }),
    ApiForbiddenResponse({
      description:
        "The membership or request origin does not allow this change.",
    }),
    ApiNotFoundResponse({
      description: "The order or an owned reference was not found.",
    }),
    ApiConflictResponse({
      description:
        "The order, selected organization or references have changed.",
    }),
    ApiUnsupportedMediaTypeResponse({
      description: "The request must be JSON.",
    }),
  );
}

@ApiTags("Sales orders")
@ApiCookieAuth("session")
@ApiUnauthorizedResponse({
  description: "A valid session with an active membership is required.",
})
@UseGuards(SessionGuard)
@Controller("sales-orders")
export class OrderController {
  constructor(private readonly orders: OrderService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiQuery({
    name: "q",
    required: false,
    schema: { type: "string", maxLength: salesMaxSearchLength },
  })
  @ApiQuery({
    name: "status",
    required: false,
    enum: [...salesStatuses, "all"],
    schema: { default: "all" },
  })
  @ApiQuery({ name: "warehouseId", required: false, schema: uuid })
  @ApiQuery({
    name: "page",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: salesMaxPage, default: 1 },
  })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: {
      type: "integer",
      minimum: 1,
      maximum: salesMaxLimit,
      default: salesDefaultLimit,
    },
  })
  @ApiOkResponse({
    description: "A page of sales orders in the current organization.",
    schema: {
      type: "object",
      required: ["items", "page", "limit", "total"],
      properties: {
        items: { type: "array", items: summarySchema },
        page: { type: "integer" },
        limit: { type: "integer" },
        total: { type: "integer", minimum: 0 },
      },
    },
  })
  @ApiBadRequestResponse({ description: "The query contains invalid fields." })
  list(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.orders.list(principal, readSalesList(query));
  }

  @Get(":id")
  @Header("Cache-Control", "no-store")
  @ApiParam({ name: "id", schema: uuid })
  @ApiOkResponse({
    description: "The sales order and its lines.",
    schema: detailSchema,
  })
  @ApiBadRequestResponse({ description: "The identifier is invalid." })
  @ApiNotFoundResponse({ description: "The sales order was not found." })
  detail(@Principal() principal: SessionPrincipal, @Param("id") id: unknown) {
    return this.orders.detail(principal, resourceId(id).toLowerCase());
  }

  @Post()
  @Header("Cache-Control", "no-store")
  @draftWrite()
  @ApiCreatedResponse({
    description: "The sales draft was created.",
    schema: detailSchema,
  })
  create(
    @Principal() principal: SessionPrincipal,
    @Body() body: unknown,
    @Headers("x-invonext-organization") organizationHeader: unknown,
  ) {
    assertExpectedOrganization(principal, organizationHeader);
    return this.orders.create(principal, readSalesDraft(body));
  }

  @Patch(":id")
  @Header("Cache-Control", "no-store")
  @draftWrite()
  @ApiParam({ name: "id", schema: uuid })
  @ApiOkResponse({
    description: "The draft has replacement lines.",
    schema: detailSchema,
  })
  update(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") organizationHeader: unknown,
  ) {
    assertExpectedOrganization(principal, organizationHeader);
    return this.orders.update(
      principal,
      resourceId(id).toLowerCase(),
      readSalesDraft(body),
    );
  }
}
