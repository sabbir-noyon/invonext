export type SalesAction = "reserve" | "fulfill" | "cancel";

const attempts = new Map<string, string>();

export function startSalesAction(scope: string, action: SalesAction) {
  const slot = `invonext:sales-action:${scope}:${action}`;
  let key = attempts.get(slot);
  if (!key) {
    try {
      key = sessionStorage.getItem(slot) ?? undefined;
    } catch {
      // Retain this page's retry key when browser storage is unavailable.
    }
  }
  key ??= crypto.randomUUID();
  attempts.set(slot, key);
  try {
    sessionStorage.setItem(slot, key);
  } catch {
    // The in-memory key still supports retries on this page.
  }
  return { slot, key };
}

export function confirmSalesAction(slot: string) {
  attempts.delete(slot);
  try {
    sessionStorage.removeItem(slot);
  } catch {
    // The in-memory retry key is already cleared.
  }
}
