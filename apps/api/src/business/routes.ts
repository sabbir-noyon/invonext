import {
  applyDecorators,
  Get,
  Header,
  HttpCode,
  Patch,
  Post,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiParam,
  ApiQuery,
} from "@nestjs/swagger";
import type { Resource } from "./input.js";

const uuid = { type: "string", format: "uuid" };
const name = { type: "string", minLength: 1, maxLength: 120 };
const description = { type: "string", maxLength: 2000, nullable: true };
const code = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$",
};
const location = { type: "string", maxLength: 200, nullable: true };
const email = {
  type: "string",
  format: "email",
  maxLength: 254,
  nullable: true,
};
const timestamp = { type: "string", format: "date-time" };

function noStore() {
  return Header("Cache-Control", "no-store");
}

function organizationPrecondition() {
  return ApiHeader({
    name: "X-InvoNext-Organization",
    description:
      "The selected organization ID must match the authenticated session.",
    required: true,
    schema: uuid,
  });
}

const fields = {
  products: { description },
  skus: { code, productId: uuid },
  warehouses: { location },
  suppliers: { email },
};

function item(resource: Resource) {
  return {
    type: "object",
    required: [
      "id",
      "name",
      "archivedAt",
      "createdAt",
      "updatedAt",
      ...Object.keys(fields[resource]),
    ],
    additionalProperties: false,
    properties: {
      id: uuid,
      name,
      archivedAt: { ...timestamp, nullable: true },
      createdAt: timestamp,
      updatedAt: timestamp,
      ...fields[resource],
    },
  };
}

function itemId() {
  return ApiParam({ name: "id", schema: uuid });
}

function writeErrors() {
  return [
    ApiBadRequestResponse({
      description: "The request contains invalid fields.",
    }),
    ApiForbiddenResponse({
      description:
        "The membership or request origin does not allow this change.",
    }),
    ApiConflictResponse({
      description: "The change conflicts with the current resource state.",
    }),
  ];
}

export function ListRoute(resource: Resource) {
  return applyDecorators(
    Get(),
    noStore(),
    ApiQuery({
      name: "q",
      required: false,
      schema: { type: "string", maxLength: 100 },
    }),
    ApiQuery({
      name: "status",
      required: false,
      enum: ["active", "archived", "all"],
      schema: { default: "active" },
    }),
    ApiQuery({
      name: "page",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: 10000, default: 1 },
    }),
    ApiQuery({
      name: "limit",
      required: false,
      schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
    }),
    ApiOkResponse({
      description: "A page of resources in the current organization.",
      schema: {
        type: "object",
        required: ["items", "page", "limit", "total"],
        properties: {
          items: { type: "array", items: item(resource) },
          page: { type: "integer" },
          limit: { type: "integer" },
          total: { type: "integer" },
        },
      },
    }),
    ApiBadRequestResponse({
      description: "The query contains invalid fields.",
    }),
  );
}

export function ItemRoute(resource: Resource) {
  return applyDecorators(
    Get(":id"),
    noStore(),
    itemId(),
    ApiOkResponse({
      description: "The resource in the current organization.",
      schema: item(resource),
    }),
    ApiBadRequestResponse({ description: "The identifier is invalid." }),
    ApiNotFoundResponse({ description: "The resource was not found." }),
  );
}

export function CreateRoute(resource: Resource) {
  return applyDecorators(
    Post(),
    noStore(),
    organizationPrecondition(),
    ApiBody({
      schema: {
        type: "object",
        required:
          resource === "skus" ? ["name", "code", "productId"] : ["name"],
        additionalProperties: false,
        properties: { name, ...fields[resource] },
      },
    }),
    ApiCreatedResponse({
      description: "Resource created.",
      schema: item(resource),
    }),
    ...(resource === "skus"
      ? [ApiNotFoundResponse({ description: "The product was not found." })]
      : []),
    ...writeErrors(),
  );
}

export function UpdateRoute(resource: Resource) {
  return applyDecorators(
    Patch(":id"),
    noStore(),
    organizationPrecondition(),
    itemId(),
    ApiBody({
      schema: {
        type: "object",
        minProperties: 1,
        additionalProperties: false,
        properties:
          resource === "skus" ? { name } : { name, ...fields[resource] },
      },
    }),
    ApiOkResponse({ description: "Resource updated.", schema: item(resource) }),
    ApiNotFoundResponse({ description: "The resource was not found." }),
    ...writeErrors(),
  );
}

export function ArchiveRoute(resource: Resource) {
  return applyDecorators(
    Post(":id/archive"),
    HttpCode(200),
    noStore(),
    organizationPrecondition(),
    itemId(),
    ApiBody({
      required: false,
      schema: { type: "object", additionalProperties: false },
    }),
    ApiOkResponse({
      description: "Resource archived or already archived.",
      schema: item(resource),
    }),
    ApiNotFoundResponse({ description: "The resource was not found." }),
    ...writeErrors(),
  );
}
