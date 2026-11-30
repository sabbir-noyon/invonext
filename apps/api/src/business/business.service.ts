import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { SessionPrincipal } from "../auth/index.js";
import { Database } from "../database.js";
import { Prisma } from "../generated/prisma/client.js";
import { assertCatalogReferenceCanArchive } from "../phase-two.js";
import type {
  ListOptions,
  ProductCreate,
  ProductPatch,
  Resource,
  SkuCreate,
  SkuPatch,
  SupplierCreate,
  SupplierPatch,
  WarehouseCreate,
  WarehousePatch,
} from "./input.js";

const baseSelect = {
  id: true,
  name: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const productSelect = { ...baseSelect, description: true } as const;
const skuSelect = { ...baseSelect, code: true, productId: true } as const;
const warehouseSelect = { ...baseSelect, location: true } as const;
const supplierSelect = { ...baseSelect, email: true } as const;

const entityTypes = {
  products: "product",
  skus: "sku",
  warehouses: "warehouse",
  suppliers: "supplier",
} as const;

type Transaction = Prisma.TransactionClient;
type Mutation<T> = { record: T; changed: boolean };
type ActiveScope = { organizationId: string; id: string; archivedAt: null };

function lookupKey(organizationId: string, id: string) {
  return { organizationId_id: { organizationId, id } };
}

function requireRecord<T>(record: T | null | undefined): T {
  if (!record) {
    throw new NotFoundException("Resource not found.");
  }
  return record;
}

function requireActive(archivedAt: Date | null): void {
  if (archivedAt !== null) {
    throw new ConflictException("Archived resources cannot be changed.");
  }
}

function authorizeWrite(principal: SessionPrincipal, resource: Resource): void {
  if (principal.role === "OWNER" || principal.role === "ADMIN") {
    return;
  }
  if (principal.role === "INVENTORY_MANAGER" && resource !== "suppliers") {
    return;
  }
  throw new ForbiddenException("This membership cannot change the resource.");
}

async function lockProduct(
  tx: Transaction,
  organizationId: string,
  id: string,
) {
  const [row] = await tx.$queryRaw<{ archivedAt: Date | null }[]>`
    SELECT archived_at AS "archivedAt"
    FROM products
    WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
    FOR UPDATE
  `;
  return requireRecord(row);
}

@Injectable()
export class BusinessService {
  constructor(private readonly db: Database) {}

  private async page<T>(
    items: Prisma.PrismaPromise<T[]>,
    count: Prisma.PrismaPromise<number>,
    { page, limit }: ListOptions,
  ) {
    const [rows, total] = await this.db.$transaction([items, count], {
      isolationLevel: "RepeatableRead",
    });
    return { items: rows, page, limit, total };
  }

  list(
    resource: Resource,
    { organizationId }: SessionPrincipal,
    options: ListOptions,
  ) {
    const archivedAt =
      options.status === "active"
        ? null
        : options.status === "archived"
          ? { not: null }
          : undefined;
    const scope = { organizationId, archivedAt };
    const q = options.q?.replace(/[\\%_]/g, (character) => "\\" + character);
    const match = q ? { contains: q, mode: "insensitive" as const } : undefined;
    const args = {
      skip: (options.page - 1) * options.limit,
      take: options.limit,
      orderBy: [{ name: "asc" as const }, { id: "asc" as const }],
    };

    switch (resource) {
      case "products": {
        const where = {
          ...scope,
          OR: match ? [{ name: match }, { description: match }] : undefined,
        };
        return this.page(
          this.db.product.findMany({ ...args, where, select: productSelect }),
          this.db.product.count({ where }),
          options,
        );
      }
      case "skus": {
        const where = {
          ...scope,
          OR: match ? [{ name: match }, { code: match }] : undefined,
        };
        return this.page(
          this.db.sku.findMany({ ...args, where, select: skuSelect }),
          this.db.sku.count({ where }),
          options,
        );
      }
      case "warehouses": {
        const where = {
          ...scope,
          OR: match ? [{ name: match }, { location: match }] : undefined,
        };
        return this.page(
          this.db.warehouse.findMany({
            ...args,
            where,
            select: warehouseSelect,
          }),
          this.db.warehouse.count({ where }),
          options,
        );
      }
      case "suppliers": {
        const where = {
          ...scope,
          OR: match ? [{ name: match }, { email: match }] : undefined,
        };
        return this.page(
          this.db.supplier.findMany({ ...args, where, select: supplierSelect }),
          this.db.supplier.count({ where }),
          options,
        );
      }
    }
  }

  private async find(
    tx: Transaction,
    resource: Resource,
    organizationId: string,
    id: string,
  ) {
    const where = lookupKey(organizationId, id);
    switch (resource) {
      case "products":
        return requireRecord(
          await tx.product.findUnique({ where, select: productSelect }),
        );
      case "skus":
        return requireRecord(
          await tx.sku.findUnique({ where, select: skuSelect }),
        );
      case "warehouses":
        return requireRecord(
          await tx.warehouse.findUnique({ where, select: warehouseSelect }),
        );
      case "suppliers":
        return requireRecord(
          await tx.supplier.findUnique({ where, select: supplierSelect }),
        );
    }
  }

  get(resource: Resource, { organizationId }: SessionPrincipal, id: string) {
    return this.find(this.db, resource, organizationId, id);
  }

  private async mutate<T extends { id: string }>(
    principal: SessionPrincipal,
    resource: Resource,
    operation: "create" | "update" | "archive",
    run: (tx: Transaction) => Promise<Mutation<T>>,
  ): Promise<T> {
    authorizeWrite(principal, resource);
    try {
      return await this.db.$transaction(
        async (tx) => {
          const { record, changed } = await run(tx);
          if (changed) {
            const entityType = entityTypes[resource];
            await tx.auditRecord.create({
              data: {
                organizationId: principal.organizationId,
                actorUserId: principal.userId,
                action: entityType + "." + operation,
                entityType,
                entityId: record.id,
              },
            });
          }
          return record;
        },
        { isolationLevel: "ReadCommitted" },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (
          error.code === "P2002" &&
          resource === "skus" &&
          operation === "create"
        ) {
          throw new ConflictException("This SKU code is already in use.");
        }
        if (error.code === "P2003" || error.code === "P2034") {
          throw new ConflictException(
            "The request conflicts with the current resource state.",
          );
        }
      }
      throw error;
    }
  }

  private create<T extends { id: string }>(
    principal: SessionPrincipal,
    resource: Resource,
    run: (tx: Transaction, organizationId: string) => Promise<T>,
  ) {
    return this.mutate(principal, resource, "create", async (tx) => ({
      record: await run(tx, principal.organizationId),
      changed: true,
    }));
  }

  createProduct(principal: SessionPrincipal, data: ProductCreate) {
    return this.create(principal, "products", (tx, organizationId) =>
      tx.product.create({
        data: { ...data, organizationId },
        select: productSelect,
      }),
    );
  }

  createSku(principal: SessionPrincipal, data: SkuCreate) {
    return this.create(principal, "skus", async (tx, organizationId) => {
      const product = await lockProduct(tx, organizationId, data.productId);
      requireActive(product.archivedAt);
      return tx.sku.create({
        data: { ...data, organizationId },
        select: skuSelect,
      });
    });
  }

  createWarehouse(principal: SessionPrincipal, data: WarehouseCreate) {
    return this.create(principal, "warehouses", (tx, organizationId) =>
      tx.warehouse.create({
        data: { ...data, organizationId },
        select: warehouseSelect,
      }),
    );
  }

  createSupplier(principal: SessionPrincipal, data: SupplierCreate) {
    return this.create(principal, "suppliers", (tx, organizationId) =>
      tx.supplier.create({
        data: { ...data, organizationId },
        select: supplierSelect,
      }),
    );
  }

  private update<T extends { id: string }>(
    principal: SessionPrincipal,
    resource: Resource,
    id: string,
    run: (tx: Transaction, where: ActiveScope) => Promise<T[]>,
  ) {
    return this.mutate(principal, resource, "update", async (tx) => {
      const [record] = await run(tx, {
        organizationId: principal.organizationId,
        id,
        archivedAt: null,
      });
      if (!record) {
        const current = await this.find(
          tx,
          resource,
          principal.organizationId,
          id,
        );
        requireActive(current.archivedAt);
        throw new ConflictException(
          "The resource changed while being updated.",
        );
      }
      return { record, changed: true };
    });
  }

  updateProduct(principal: SessionPrincipal, id: string, data: ProductPatch) {
    return this.update(principal, "products", id, (tx, where) =>
      tx.product.updateManyAndReturn({ where, data, select: productSelect }),
    );
  }

  updateSku(principal: SessionPrincipal, id: string, data: SkuPatch) {
    return this.update(principal, "skus", id, (tx, where) =>
      tx.sku.updateManyAndReturn({ where, data, select: skuSelect }),
    );
  }

  updateWarehouse(
    principal: SessionPrincipal,
    id: string,
    data: WarehousePatch,
  ) {
    return this.update(principal, "warehouses", id, (tx, where) =>
      tx.warehouse.updateManyAndReturn({
        where,
        data,
        select: warehouseSelect,
      }),
    );
  }

  updateSupplier(principal: SessionPrincipal, id: string, data: SupplierPatch) {
    return this.update(principal, "suppliers", id, (tx, where) =>
      tx.supplier.updateManyAndReturn({ where, data, select: supplierSelect }),
    );
  }

  archive(principal: SessionPrincipal, resource: Resource, id: string) {
    return this.mutate(principal, resource, "archive", async (tx) => {
      const { organizationId } = principal;
      const [record] = await this.archiveActive(
        tx,
        resource,
        organizationId,
        id,
      );
      return record
        ? { record, changed: true }
        : {
            record: await this.find(tx, resource, organizationId, id),
            changed: false,
          };
    });
  }

  private async archiveActive(
    tx: Transaction,
    resource: Resource,
    organizationId: string,
    id: string,
  ) {
    const where = { organizationId, id, archivedAt: null };
    const data = { archivedAt: new Date() };
    if (resource !== "products") {
      await assertCatalogReferenceCanArchive(tx, organizationId, resource, id);
    }
    switch (resource) {
      case "products": {
        const product = await lockProduct(tx, organizationId, id);
        if (product.archivedAt !== null) {
          return [];
        }
        const activeSku = await tx.sku.findFirst({
          where: { organizationId, productId: id, archivedAt: null },
          select: { id: true },
        });
        if (activeSku) {
          throw new ConflictException(
            "Archive the active SKUs before archiving this product.",
          );
        }
        return tx.product.updateManyAndReturn({
          where,
          data,
          select: productSelect,
        });
      }
      case "skus":
        return tx.sku.updateManyAndReturn({ where, data, select: skuSelect });
      case "warehouses":
        return tx.warehouse.updateManyAndReturn({
          where,
          data,
          select: warehouseSelect,
        });
      case "suppliers":
        return tx.supplier.updateManyAndReturn({
          where,
          data,
          select: supplierSelect,
        });
    }
  }
}
