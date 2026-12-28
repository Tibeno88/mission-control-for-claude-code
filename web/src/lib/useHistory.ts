import { useEffect, useState } from "react";
import type { DigestResponse } from "../types";

const REFRESH_MS = 30_000;

/** Prompt digest of the last `days` days; polls while `enabled`. */
export function useHistory(days: number, enabled: boolean) {
  const [data, setData] = useState<DigestResponse | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = (): void => {
      fetch(`/api/history?days=${days}`)
        .then((res) => {
          if (!res.ok) throw new Error(String(res.status));
          return res.json() as Promise<DigestResponse>;
        })
        .then((json) => {
          if (cancelled) return;
          setData(json);
          setError(false);
        })
        .catch(() => {
          if (!cancelled) setError(true);
        });
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [days, enabled]);

  return { data, error };
}
