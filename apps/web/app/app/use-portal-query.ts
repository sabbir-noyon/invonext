import { useEffect, useState } from "react";
import { ApiError, messageFor, requestJson } from "../portal-api";

export type Paginated<Item> = {
  items: Item[];
  page: number;
  limit: number;
  total: number;
};

export function usePortalQuery<Data>(
  path: string,
  expire: () => void,
  organizationId?: string,
) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: Data;
    error?: string;
  }>();
  const key = `${revision}:${organizationId ?? ""}:${path}`;

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      try {
        const data = await requestJson<Data>(path, {
          signal: controller.signal,
          organizationId,
        });
        if (!controller.signal.aborted) setResult({ key, data });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setResult({ key, error: messageFor(error) });
      }
    }

    void load();
    return () => controller.abort();
  }, [expire, key, path, organizationId]);

  const current = result?.key === key ? result : undefined;
  return {
    data: current?.data,
    error: current?.error,
    loading: current === undefined,
    reload: () => setRevision((previous) => previous + 1),
  };
}
