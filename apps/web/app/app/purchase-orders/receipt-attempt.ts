type ReceiptLineInput = { purchaseOrderLineId: string; quantity: number };

const activeAttempts = new Map<string, string>();

export async function getReceiptAttempt(
  scope: string,
  lines: ReceiptLineInput[],
) {
  const canonical = [...lines].sort((left, right) =>
    left.purchaseOrderLineId.localeCompare(right.purchaseOrderLineId),
  );
  const bytes = new TextEncoder().encode(JSON.stringify(canonical));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const fingerprint = Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  const slot = `invonext:receipt:${scope}:${fingerprint}`;

  let key = activeAttempts.get(slot);
  if (!key) {
    try {
      key = sessionStorage.getItem(slot) ?? undefined;
    } catch {
      // A current-page retry still works when browser storage is unavailable.
    }
  }
  key ??= crypto.randomUUID();
  activeAttempts.set(slot, key);
  try {
    sessionStorage.setItem(slot, key);
  } catch {
    // Keep the key in memory for this page.
  }
  return { slot, key };
}

export function acknowledgeReceiptAttempt(slot: string) {
  activeAttempts.delete(slot);
  try {
    sessionStorage.removeItem(slot);
  } catch {
    // The in-memory attempt is already cleared.
  }
}
