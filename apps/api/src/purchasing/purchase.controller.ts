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
  defaultLimit,
  draftValues,
  emptyBody,
  maxLines,
  maxQuantity,
  maxUnitCost,
  orderListOptions,
  orderStatuses,
  pageLimit,
  pageMaximum,
} from "./input.js";
import { PurchaseService } from "./purchase.service.js";

const uuid = { type: "string", format: "uuid" };
const text = { type: "string" };
const timestamp = { type: "string", format: "date-time" };
const currency = {
  type: "string",
  pattern: "^[A-Za-z]{3}$",
  nullable: true,
  description: "Supported ISO currency code. Stored in uppercase.",
};
const quantity = { type: "integer", minimum: 1, maximum: maxQuantity };
const unitCost = {
  type: "integer",
  minimum: 0,
  maximum: maxUnitCost,
  nullable: true,
};
const status = { type: "string", enum: [...orderStatuses] };

const simpleReference = {
  type: "object",
  required: ["id", "name"],
  properties: { id: uuid, name: text },
};
const summaryFields = {
  id: uuid,
  number: text,
  status,
  supplierId: uuid,
  warehouseId: uuid,
  currency,
  supplier: simpleReference,
  warehouse: simpleReference,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const lineValues = {
  skuId: uuid,
  orderedQuantity: quantity,
  unitCostMinor: unitCost,
};
const detailLineFields = {
  ...lineValues,
  id: uuid,
  sku: {
    ...simpleReference,
    required: [...simpleReference.required, "code"],
    properties: { ...simpleReference.properties, code: text },
  },
  receivedQuantity: { type: "integer", minimum: 0, maximum: maxQuantity },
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
        required: Object.keys(detailLineFields),
        properties: detailLineFields,
      },
    },
  },
};
const draftSchema = {
  type: "object",
  additionalProperties: false,
  required: ["supplierId", "warehouseId", "lines"],
  properties: {
    supplierId: uuid,
    warehouseId: uuid,
    currency: {
      ...currency,
      description: "Required if any line includes a unit cost.",
    },
    lines: {
      type: "array",
      minItems: 1,
      maxItems: maxLines,
      description: "Each SKU may appear only once.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["skuId", "orderedQuantity"],
        properties: lineValues,
      },
    },
  },
};

function writeContract() {
  return applyDecorators(
    ApiHeader({
      name: "X-InvoNext-Organization",
      required: true,
      schema: uuid,
      description: "The organization ID selected in the current session.",
    }),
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

function transitionContract() {
  return applyDecorators(
    writeContract(),
    ApiParam({ name: "id", schema: uuid }),
    ApiBody({ schema: { type: "object", additionalProperties: false } }),
    ApiOkResponse({
      description: "The order changed status.",
      schema: detailSchema,
    }),
  );
}

@ApiTags("Purchase orders")
@ApiCookieAuth("session")
@ApiUnauthorizedResponse({
  description: "A valid session with an active membership is required.",
})
@UseGuards(SessionGuard)
@Controller("purchase-orders")
export class PurchaseController {
  constructor(private readonly purchasing: PurchaseService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiQuery({ name: "warehouseId", required: false, schema: uuid })
  @ApiQuery({
    name: "q",
    required: false,
    schema: { type: "string", maxLength: 100 },
  })
  @ApiQuery({
    name: "status",
    required: false,
    enum: [...orderStatuses, "all"],
  })
  @ApiQuery({
    name: "page",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: pageMaximum, default: 1 },
  })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: {
      type: "integer",
      minimum: 1,
      maximum: pageLimit,
      default: defaultLimit,
    },
  })
  @ApiOkResponse({
    description: "A page of purchase orders in the current organization.",
    schema: {
      type: "object",
      required: ["items", "page", "limit", "total"],
      properties: {
        items: { type: "array", items: summarySchema },
        page: { type: "integer" },
        limit: { type: "integer" },
        total: { type: "integer" },
      },
    },
  })
  @ApiBadRequestResponse({ description: "The query contains invalid fields." })
  list(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.purchasing.list(principal, orderListOptions(query));
  }

  @Get(":id")
  @Header("Cache-Control", "no-store")
  @ApiParam({ name: "id", schema: uuid })
  @ApiOkResponse({
    description: "The purchase order and its lines.",
    schema: detailSchema,
  })
  @ApiBadRequestResponse({ description: "The identifier is invalid." })
  @ApiNotFoundResponse({ description: "The purchase order was not found." })
  detail(@Principal() principal: SessionPrincipal, @Param("id") id: unknown) {
    return this.purchasing.detail(principal, resourceId(id));
  }

  @Post()
  @Header("Cache-Control", "no-store")
  @writeContract()
  @ApiBody({ schema: draftSchema })
  @ApiCreatedResponse({
    description: "The purchase order draft was created.",
    schema: detailSchema,
  })
  create(
    @Principal() principal: SessionPrincipal,
    @Body() body: unknown,
    @Headers("x-invonext-organization") organizationHeader: unknown,
  ) {
    assertExpectedOrganization(principal, organizationHeader);
    return this.purchasing.create(principal, draftValues(body));
  }

  @Patch(":id")
  @Header("Cache-Control", "no-store")
  @writeContract()
  @ApiParam({ name: "id", schema: uuid })
  @ApiBody({ schema: draftSchema })
  @ApiOkResponse({
    description: "The draft order has replacement lines.",
    schema: detailSchema,
  })
  update(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") organizationHeader: unknown,
  ) {
    assertExpectedOrganization(principal, organizationHeader);
    return this.purchasing.update(principal, resourceId(id), draftValues(body));
  }

  @Post(":id/submit")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @transitionContract()
  submit(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") organizationHeader: unknown,
  ) {
    assertExpectedOrganization(principal, organizationHeader);
    emptyBody(body);
    return this.purchasing.transition(principal, resourceId(id), "submit");
  }

  @Post(":id/cancel")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @transitionContract()
  cancel(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") organizationHeader: unknown,
  ) {
    assertExpectedOrganization(principal, organizationHeader);
    emptyBody(body);
    return this.purchasing.transition(principal, resourceId(id), "cancel");
  }
}
