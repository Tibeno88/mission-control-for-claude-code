import { useEffect, useState } from "react";
import type { TeamPayload } from "../types";

const REFRESH_MS = 5000;

/** Team members and messages of one session, refreshed while the page is open. */
export function useTeam(sessionId: string | null): {
  team: TeamPayload | null;
  error: boolean;
} {
  const [team, setTeam] = useState<TeamPayload | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setTeam(null);
    setError(false);
    if (!sessionId) return;
    let disposed = false;
    let loading = false; // the server re-reads every transcript: never overlap two requests
    const load = async (): Promise<void> => {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch(`/api/sessions/${sessionId}/team`);
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as TeamPayload;
        if (!disposed) {
          setTeam(data);
          setError(false);
        }
      } catch {
        // on garde le dernier état affiché, l'erreur est juste signalée
        if (!disposed) setError(true);
      } finally {
        loading = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [sessionId]);

  return { team, error };
}
