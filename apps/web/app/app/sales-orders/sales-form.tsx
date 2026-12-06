"use client";

import { useState, type FormEvent } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
import { boundedInteger, maxOrderLines } from "../purchase-orders/order-data";
import {
  ReferencePicker,
  referenceName,
  type Reference,
} from "../reference-picker";
import type { SalesOrder } from "./sales-detail-data";

type DraftLine = { sku: Reference; quantity: string };

export function SalesForm({
  order,
  onSaved,
  onClose,
}: {
  order?: SalesOrder;
  onSaved: (order: SalesOrder) => void;
  onClose: () => void;
}) {
  const { expire, session } = useWorkspace();
  const [warehouse, setWarehouse] = useState<Reference | null>(
    order?.warehouse ?? null,
  );
  const [sku, setSku] = useState<Reference | null>(null);
  const [lines, setLines] = useState<DraftLine[]>(
    () =>
      order?.lines.map((line) => ({
        sku: line.sku,
        quantity: String(line.orderedQuantity),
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
    setLines([...lines, { sku, quantity: "1" }]);
    setSku(null);
    setProblem(undefined);
  }

  function editQuantity(id: string, quantity: string) {
    setLines((previous) =>
      previous.map((line) =>
        line.sku.id === id ? { ...line, quantity } : line,
      ),
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!warehouse || lines.length === 0) {
      setProblem("Choose a warehouse and add at least one SKU.");
      return;
    }

    const orderLines = [];
    for (const line of lines) {
      const orderedQuantity = boundedInteger(line.quantity, 1);
      if (orderedQuantity === null) {
        setProblem(
          "Enter a whole quantity from 1 to 1,000,000,000 for each line.",
        );
        return;
      }
      orderLines.push({ skuId: line.sku.id, orderedQuantity });
    }

    setSaving(true);
    setProblem(undefined);
    try {
      const result = await requestJson<SalesOrder>(
        order
          ? `/sales-orders/${encodeURIComponent(order.id)}`
          : "/sales-orders",
        {
          mutation: {
            method: order ? "PATCH" : "POST",
            organizationId: session.organization.id,
            body: { warehouseId: warehouse.id, lines: orderLines },
          },
        },
      );
      onSaved(result);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else if (!order && (!(error instanceof ApiError) || error.status >= 500))
        setProblem(
          "Draft creation could not be confirmed. Check the sales order list before creating another.",
        );
      else setProblem(messageFor(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="portal-form order-form" method="post" onSubmit={save}>
      <ReferencePicker
        resource="warehouses"
        label="Warehouse"
        value={warehouse}
        onChange={setWarehouse}
        required
        disabled={saving}
        compact
      />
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
      {lines.length >= maxOrderLines && (
        <p role="status">The order has the maximum of 50 lines.</p>
      )}
      {lines.length > 0 && (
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
                      editQuantity(line.sku.id, event.target.value)
                    }
                    required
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
      )}
      <div role="alert">{problem}</div>
      <div className="portal-actions">
        <button type="submit" className="primary-action" disabled={saving}>
          {order ? "Save draft" : "Create draft"}
        </button>
        <button type="button" onClick={onClose} disabled={saving}>
          {order ? "Cancel edit" : "Back to sales orders"}
        </button>
      </div>
    </form>
  );
}
