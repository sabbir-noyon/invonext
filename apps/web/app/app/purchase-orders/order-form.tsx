"use client";

import { useState, type FormEvent } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
import {
  ReferencePicker,
  referenceName,
  type Reference,
} from "../reference-picker";
import {
  boundedInteger,
  maxOrderLines,
  type PurchaseOrder,
} from "./order-data";

type DraftLine = {
  sku: Reference;
  quantity: string;
  cost: string;
};

export function OrderForm({
  order,
  onSaved,
  onClose,
}: {
  order?: PurchaseOrder;
  onSaved: (value: PurchaseOrder) => void;
  onClose: () => void;
}) {
  const { expire, session } = useWorkspace();
  const [supplier, setSupplier] = useState<Reference | null>(
    order?.supplier ?? null,
  );
  const [warehouse, setWarehouse] = useState<Reference | null>(
    order?.warehouse ?? null,
  );
  const [sku, setSku] = useState<Reference | null>(null);
  const [lines, setLines] = useState<DraftLine[]>(
    () =>
      order?.lines.map((line) => ({
        sku: line.sku,
        quantity: String(line.orderedQuantity),
        cost: line.unitCostMinor === null ? "" : String(line.unitCostMinor),
      })) ?? [],
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string>();

  function addLine() {
    if (!sku || lines.length >= maxOrderLines) return;
    if (lines.some((line) => line.sku.id === sku.id)) {
      setProblem("This SKU is already on the order.");
      return;
    }
    setLines([...lines, { sku, quantity: "1", cost: "" }]);
    setProblem(undefined);
    setSku(null);
  }

  function editLine(
    id: string,
    values: Partial<Pick<DraftLine, "quantity" | "cost">>,
  ) {
    setLines((previous) =>
      previous.map((line) =>
        line.sku.id === id ? { ...line, ...values } : line,
      ),
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    const currency = String(form.get("currency") ?? "")
      .trim()
      .toUpperCase();

    if (!supplier || !warehouse || !lines.length) {
      setProblem("Choose a supplier and warehouse, then add at least one SKU.");
      return;
    }

    const orderLines = [];
    for (const line of lines) {
      const orderedQuantity = boundedInteger(line.quantity, 1);
      const unitCostMinor =
        line.cost === "" ? null : boundedInteger(line.cost, 0);
      if (
        orderedQuantity === null ||
        (line.cost !== "" && unitCostMinor === null)
      ) {
        setProblem(
          "Enter whole quantities of 1–1,000,000,000 and optional unit costs of 0–1,000,000,000.",
        );
        return;
      }
      orderLines.push({ skuId: line.sku.id, orderedQuantity, unitCostMinor });
    }

    if (
      (!currency &&
        orderLines.some(({ unitCostMinor }) => unitCostMinor !== null)) ||
      (currency && !Intl.supportedValuesOf("currency").includes(currency))
    ) {
      setProblem(
        "Enter a valid three-letter currency code when including unit costs.",
      );
      return;
    }

    setSaving(true);
    setProblem(undefined);
    try {
      const result = await requestJson<PurchaseOrder>(
        order
          ? `/purchase-orders/${encodeURIComponent(order.id)}`
          : "/purchase-orders",
        {
          mutation: {
            method: order ? "PATCH" : "POST",
            organizationId: session.organization.id,
            body: {
              supplierId: supplier.id,
              warehouseId: warehouse.id,
              currency: currency || null,
              lines: orderLines,
            },
          },
        },
      );
      onSaved(result);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setProblem(messageFor(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="portal-form order-form" method="post" onSubmit={save}>
      <ReferencePicker
        resource="suppliers"
        label="Supplier"
        value={supplier}
        onChange={setSupplier}
        required
        disabled={saving}
        compact
      />
      <ReferencePicker
        resource="warehouses"
        label="Warehouse"
        value={warehouse}
        onChange={setWarehouse}
        required
        disabled={saving}
        compact
      />
      <label>
        Currency
        <input
          name="currency"
          size={3}
          maxLength={3}
          defaultValue={order?.currency ?? ""}
          disabled={saving}
          aria-describedby="currency-hint"
        />
      </label>
      <small id="currency-hint">
        Three-letter code, required when a unit cost is entered.
      </small>
      <ReferencePicker
        resource="skus"
        label="SKU"
        value={sku}
        onChange={setSku}
        disabled={saving || lines.length >= maxOrderLines}
        compact
      />
      <button
        type="button"
        onClick={addLine}
        disabled={saving || !sku || lines.length >= maxOrderLines}
      >
        Add line
      </button>
      <div className="order-lines">
        {lines.map((line) => {
          const name = line.sku.code ?? line.sku.name;
          return (
            <fieldset
              key={line.sku.id}
              className="order-line"
              disabled={saving}
            >
              <legend>{referenceName(line.sku)}</legend>
              <label>
                {`Ordered quantity for ${name}`}
                <input
                  value={line.quantity}
                  inputMode="numeric"
                  pattern="[0-9]+"
                  maxLength={10}
                  onChange={(event) =>
                    editLine(line.sku.id, { quantity: event.target.value })
                  }
                  required
                />
              </label>
              <label>
                {`Unit cost in minor units for ${name}`}
                <input
                  value={line.cost}
                  inputMode="numeric"
                  pattern="[0-9]+"
                  maxLength={10}
                  onChange={(event) =>
                    editLine(line.sku.id, { cost: event.target.value })
                  }
                />
              </label>
              <button
                type="button"
                onClick={() =>
                  setLines(lines.filter(({ sku }) => sku.id !== line.sku.id))
                }
              >
                Remove {name}
              </button>
            </fieldset>
          );
        })}
      </div>
      <div role="alert">{problem}</div>
      <div className="portal-actions">
        <button type="submit" className="primary-action" disabled={saving}>
          {order ? "Save draft" : "Create draft"}
        </button>
        <button type="button" onClick={onClose} disabled={saving}>
          {order ? "Cancel edit" : "Close draft form"}
        </button>
      </div>
    </form>
  );
}
