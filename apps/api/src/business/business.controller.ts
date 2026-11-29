import {
  applyDecorators,
  Body,
  Controller,
  ConflictException,
  Headers,
  Param,
  Query,
  UseGuards,
} from "@nestjs/common";
import {
  ApiCookieAuth,
  ApiTags,
  ApiUnauthorizedResponse,
} from "@nestjs/swagger";
import {
  Principal,
  SessionGuard,
  type SessionPrincipal,
} from "../auth/index.js";
import { BusinessService } from "./business.service.js";
import {
  archiveBody,
  listOptions,
  productCreate,
  productPatch,
  resourceId,
  skuCreate,
  skuPatch,
  supplierCreate,
  supplierPatch,
  warehouseCreate,
  warehousePatch,
  type Resource,
} from "./input.js";
import {
  ArchiveRoute,
  CreateRoute,
  ItemRoute,
  ListRoute,
  UpdateRoute,
} from "./routes.js";

function catalogController(resource: Resource, title: string) {
  return applyDecorators(
    Controller(resource),
    ApiTags(title),
    ApiCookieAuth("session"),
    UseGuards(SessionGuard),
    ApiUnauthorizedResponse({
      description: "A valid session with an active membership is required.",
    }),
  );
}

function requireOrganization(
  principal: SessionPrincipal,
  expected: unknown,
): void {
  if (expected !== principal.organizationId) {
    throw new ConflictException(
      "The selected organization changed. Refresh the current organization.",
    );
  }
}

@catalogController("products", "Products")
export class ProductsController {
  constructor(private readonly business: BusinessService) {}

  @ListRoute("products")
  list(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.business.list("products", principal, listOptions(query));
  }

  @ItemRoute("products")
  get(@Principal() principal: SessionPrincipal, @Param("id") id: unknown) {
    return this.business.get("products", principal, resourceId(id));
  }

  @CreateRoute("products")
  create(
    @Principal() principal: SessionPrincipal,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.createProduct(principal, productCreate(body));
  }

  @UpdateRoute("products")
  update(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.updateProduct(
      principal,
      resourceId(id),
      productPatch(body),
    );
  }

  @ArchiveRoute("products")
  archive(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    archiveBody(body);
    return this.business.archive(principal, "products", resourceId(id));
  }
}

@catalogController("skus", "SKUs")
export class SkusController {
  constructor(private readonly business: BusinessService) {}

  @ListRoute("skus")
  list(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.business.list("skus", principal, listOptions(query));
  }

  @ItemRoute("skus")
  get(@Principal() principal: SessionPrincipal, @Param("id") id: unknown) {
    return this.business.get("skus", principal, resourceId(id));
  }

  @CreateRoute("skus")
  create(
    @Principal() principal: SessionPrincipal,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.createSku(principal, skuCreate(body));
  }

  @UpdateRoute("skus")
  update(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.updateSku(principal, resourceId(id), skuPatch(body));
  }

  @ArchiveRoute("skus")
  archive(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    archiveBody(body);
    return this.business.archive(principal, "skus", resourceId(id));
  }
}

@catalogController("warehouses", "Warehouses")
export class WarehousesController {
  constructor(private readonly business: BusinessService) {}

  @ListRoute("warehouses")
  list(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.business.list("warehouses", principal, listOptions(query));
  }

  @ItemRoute("warehouses")
  get(@Principal() principal: SessionPrincipal, @Param("id") id: unknown) {
    return this.business.get("warehouses", principal, resourceId(id));
  }

  @CreateRoute("warehouses")
  create(
    @Principal() principal: SessionPrincipal,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.createWarehouse(principal, warehouseCreate(body));
  }

  @UpdateRoute("warehouses")
  update(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.updateWarehouse(
      principal,
      resourceId(id),
      warehousePatch(body),
    );
  }

  @ArchiveRoute("warehouses")
  archive(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    archiveBody(body);
    return this.business.archive(principal, "warehouses", resourceId(id));
  }
}

@catalogController("suppliers", "Suppliers")
export class SuppliersController {
  constructor(private readonly business: BusinessService) {}

  @ListRoute("suppliers")
  list(@Principal() principal: SessionPrincipal, @Query() query: unknown) {
    return this.business.list("suppliers", principal, listOptions(query));
  }

  @ItemRoute("suppliers")
  get(@Principal() principal: SessionPrincipal, @Param("id") id: unknown) {
    return this.business.get("suppliers", principal, resourceId(id));
  }

  @CreateRoute("suppliers")
  create(
    @Principal() principal: SessionPrincipal,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.createSupplier(principal, supplierCreate(body));
  }

  @UpdateRoute("suppliers")
  update(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    return this.business.updateSupplier(
      principal,
      resourceId(id),
      supplierPatch(body),
    );
  }

  @ArchiveRoute("suppliers")
  archive(
    @Principal() principal: SessionPrincipal,
    @Param("id") id: unknown,
    @Body() body: unknown,
    @Headers("x-invonext-organization") expectedOrganization: unknown,
  ) {
    requireOrganization(principal, expectedOrganization);
    archiveBody(body);
    return this.business.archive(principal, "suppliers", resourceId(id));
  }
}
