"use client";

import { useId, useState, type ReactNode } from "react";
import styles from "./operations.module.css";

export function FilterBar({
  label,
  summary,
  children,
}: {
  label: string;
  summary: string;
  children: ReactNode;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);

  return (
    <div className={styles.filterBar}>
      <button
        type="button"
        className={styles.filterToggle}
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <strong>Filters</strong>
        <span>{summary}</span>
      </button>
      <div id={id} className={styles.filterContent} data-expanded={expanded}>
        {children}
      </div>
    </div>
  );
}
