"use client";

import { useRef, useState, type FormEvent } from "react";
import { ApiError, messageFor, requestJson } from "../../portal-api";
import { useWorkspace } from "../portal-session";
import { ReferencePicker, type Reference } from "../reference-picker";
import styles from "../operations.module.css";
import stockStyles from "./stock.module.css";

type Adjustment = {
  warehouseId: string;
  skuId: string;
  quantity: number;
  reason: string;
};

export function AdjustmentForm({ onRecorded }: { onRecorded: () => void }) {
  const { session, expire } = useWorkspace();
  const [warehouse, setWarehouse] = useState<Reference | null>(null);
  const [sku, setSku] = useState<Reference | null>(null);
  const [command, setCommand] = useState<Adjustment>();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [isConflict, setIsConflict] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const keys = useRef(new Map<string, string>());
  const form = useRef<HTMLFormElement>(null);

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const quantity = Number(values.get("quantity"));
    const reason = String(values.get("reason") ?? "").trim();
    if (
      !warehouse ||
      !sku ||
      !Number.isInteger(quantity) ||
      quantity === 0 ||
      Math.abs(quantity) > 1_000_000_000 ||
      !reason
    ) {
      setProblem(
        "Select a warehouse and SKU, enter a nonzero whole quantity and give a reason.",
      );
      return;
    }
    setProblem(undefined);
    setIsConflict(false);
    setCommand({ warehouseId: warehouse.id, skuId: sku.id, quantity, reason });
    dialog.current?.showModal();
  }

  async function confirm() {
    if (!command || pending) return;
    setPending(true);
    setProblem(undefined);
    setIsConflict(false);
    try {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(command)),
      );
      const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const slot = `adjustment:${session.organization.id}:${session.user.id}:${fingerprint}`;
      let key = keys.current.get(slot);
      try {
        key ??= sessionStorage.getItem(slot) ?? undefined;
      } catch {
        // The mounted form keeps the retry key when storage is unavailable.
      }
      key ??= crypto.randomUUID();
      keys.current.set(slot, key);
      try {
        sessionStorage.setItem(slot, key);
      } catch {
        // The key is already retained in memory.
      }
      await requestJson("/stock/adjustments", {
        signal: AbortSignal.timeout(30000),
        mutation: {
          method: "POST",
          body: command,
          organizationId: session.organization.id,
          idempotencyKey: key,
        },
      });
      keys.current.delete(slot);
      try {
        sessionStorage.removeItem(slot);
      } catch {
        // The in-memory attempt is already cleared.
      }
      dialog.current?.close();
      form.current?.reset();
      setCommand(undefined);
      onRecorded();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        dialog.current?.close();
        expire();
      } else {
        setIsConflict(error instanceof ApiError && error.status === 409);
        setProblem(
          error instanceof ApiError
            ? messageFor(error)
            : "The result could not be confirmed. Retry the same adjustment to check its outcome.",
        );
      }
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      className={`${styles.panel} ${stockStyles.adjustmentPanel}`}
      aria-labelledby="adjust-stock"
    >
      <h2 id="adjust-stock">Adjust stock</h2>
      <form
        className={`portal-form ${stockStyles.adjustmentForm}`}
        ref={form}
        onSubmit={prepare}
      >
        <ReferencePicker
          resource="warehouses"
          label="Adjustment warehouse"
          value={warehouse}
          onChange={setWarehouse}
          compact
          required
        />
        <ReferencePicker
          resource="skus"
          label="Adjustment SKU"
          value={sku}
          onChange={setSku}
          compact
          required
        />
        <label>
          Adjustment quantity
          <input
            name="quantity"
            type="number"
            min={-1000000000}
            max={1000000000}
            step={1}
            required
          />
        </label>
        <p>
          Enter a positive number to add stock or a negative number to remove
          stock. Changes cannot remove reserved units.
        </p>
        <label>
          Reason
          <textarea name="reason" maxLength={500} required />
        </label>
        <button type="submit" ref={reviewButton} className="primary-action">
          Review adjustment
        </button>
        {problem && !command && <p role="alert">{problem}</p>}
      </form>
      <dialog
        ref={dialog}
        className={stockStyles.dialog}
        aria-labelledby="confirm-adjustment"
        aria-describedby="confirm-adjustment-description"
        onCancel={(e) => {
          if (pending) e.preventDefault();
        }}
        onClose={() => {
          setCommand(undefined);
          setProblem(undefined);
          reviewButton.current?.focus();
        }}
      >
        <h2 id="confirm-adjustment">Confirm stock adjustment</h2>
        {command && (
          <p>
            {command.quantity > 0 ? "Add" : "Remove"}{" "}
            {Math.abs(command.quantity)} units of {sku?.name} at{" "}
            {warehouse?.name}.
          </p>
        )}
        <p id="confirm-adjustment-description">
          The movement and reason will be recorded in the inventory ledger.
        </p>
        {problem && (
          <div className={stockStyles.dialogFeedback} role="alert">
            <p>{problem}</p>
            {isConflict && (
              <p>
                Review the current balance and movement history before recording
                another adjustment.
              </p>
            )}
          </div>
        )}
        <div className={`portal-actions ${stockStyles.dialogActions}`}>
          <button
            type="button"
            disabled={pending}
            onClick={() => dialog.current?.close()}
            autoFocus
          >
            Back
          </button>
          <button
            type="button"
            className="primary-action"
            disabled={pending}
            onClick={() => void confirm()}
          >
            {pending ? "Recording…" : "Record adjustment"}
          </button>
        </div>
      </dialog>
    </section>
  );
}
