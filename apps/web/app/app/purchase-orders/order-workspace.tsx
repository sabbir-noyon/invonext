import { useEffect, useId, useRef, type ReactNode } from "react";
import styles from "./order-workspace.module.css";

type Column = { label: string; numeric?: boolean };
type Row = { id: string; title: ReactNode; cells: ReactNode[] };

export function OrderRecords({
  label,
  rowLabel,
  columns,
  rows,
}: {
  label: string;
  rowLabel: string;
  columns: Column[];
  rows: Row[];
}) {
  const captionId = useId();

  return (
    <>
      <div className={styles.desktop}>
        <div
          className="table-scroll"
          role="region"
          aria-labelledby={captionId}
          tabIndex={0}
        >
          <table className="workspace-table">
            <caption className={styles.visuallyHidden} id={captionId}>
              {label}
            </caption>
            <thead>
              <tr>
                <th scope="col">{rowLabel}</th>
                {columns.map((column) => (
                  <th
                    key={column.label}
                    scope="col"
                    data-numeric={column.numeric || undefined}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.title}</th>
                  {columns.map((column, index) => (
                    <td
                      key={column.label}
                      data-numeric={column.numeric || undefined}
                    >
                      {row.cells[index]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ul className={styles.cards} role="list" aria-label={label}>
        {rows.map((row) => (
          <li key={row.id}>
            <strong>{row.title}</strong>
            <dl className={styles.facts}>
              {columns.map((column, index) => (
                <div key={column.label}>
                  <dt>{column.label}</dt>
                  <dd>{row.cells[index]}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

export function OrderStatus({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  const tone =
    status === "CANCELLED"
      ? "danger"
      : ["RECEIVED", "FULFILLED", "RESERVED"].includes(status)
        ? "success"
        : ["SUBMITTED", "PARTIALLY_RECEIVED"].includes(status)
          ? "warning"
          : "neutral";
  return (
    <span className="status-pill" data-tone={tone}>
      {label}
    </span>
  );
}

export function OrderConfirmation({
  open,
  title,
  children,
  confirmLabel,
  dismissLabel,
  busy,
  problem,
  onConfirm,
  onDismiss,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  dismissLabel: string;
  busy: boolean;
  problem?: string;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const current = dialog.current;
    if (open && current && !current.open) {
      current.showModal();
      dismiss.current?.focus();
    }
    if (!open && current?.open) current.close();
  }, [open]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={labelId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onDismiss}
    >
      <h2 id={labelId}>{title}</h2>
      <p id={descriptionId}>{children}</p>
      {busy && <p role="status">Updating order…</p>}
      {problem && <p role="alert">{problem}</p>}
      <div className={styles.dialogActions}>
        <button
          type="button"
          ref={dismiss}
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          {dismissLabel}
        </button>
        <button
          type="button"
          className="primary-action"
          disabled={busy}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
