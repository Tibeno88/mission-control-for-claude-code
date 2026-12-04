import { lazy, Suspense, useEffect, useRef, useState } from "react";

// Markdown libs load only when a prompt is actually opened.
const Markdown = lazy(() =>
  import("./tasks/Markdown").then((m) => ({ default: m.Markdown })),
);

interface SubAgentPromptDialogProps {
  sessionId: string;
  agentId: string;
  type?: string;
  onClose: () => void;
}

type PromptState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; prompt: string };

export function SubAgentPromptDialog({
  sessionId,
  agentId,
  type,
  onClose,
}: SubAgentPromptDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const downOnBackdrop = useRef(false);
  const [state, setState] = useState<PromptState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);

  // Native <dialog>: focus trap and Escape come for free.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let disposed = false;
    setState({ status: "loading" });
    const load = async (): Promise<void> => {
      try {
        const response = await fetch(
          `/api/sessions/${sessionId}/subagents/${agentId}/prompt`,
        );
        if (!response.ok) {
          const message =
            response.status === 404
              ? "Prompt introuvable dans le transcript du sous-agent."
              : `Erreur serveur (${response.status}).`;
          if (!disposed) setState({ status: "error", message });
          return;
        }
        const data: unknown = await response.json();
        const prompt = (data as { prompt?: unknown } | null)?.prompt;
        if (typeof prompt !== "string") throw new TypeError("bad payload");
        if (!disposed) setState({ status: "ready", prompt });
      } catch {
        if (!disposed)
          setState({
            status: "error",
            message: "Réponse invalide ou serveur injoignable.",
          });
      }
    };
    void load();
    return () => {
      disposed = true;
    };
  }, [sessionId, agentId, attempt]);

  const copy = (prompt: string): void => {
    navigator.clipboard
      ?.writeText(prompt)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {});
  };

  return (
    <dialog
      ref={dialogRef}
      className="task-modal"
      aria-label={`Prompt du sous-agent ${type ?? agentId}`}
      onClose={onClose}
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        // A text selection ending over the backdrop must not close the dialog.
        if (downOnBackdrop.current && e.target === e.currentTarget)
          e.currentTarget.close();
      }}
    >
      <header className="task-modal-head mono">
        <span>
          PROMPT · {type ?? "agent"} · {agentId}
        </span>
        <span className="subagent-prompt-actions">
          {state.status === "ready" && (
            <button
              type="button"
              className="copy-btn"
              onClick={() => copy(state.prompt)}
              aria-label="Copier le prompt"
              title="Copier le prompt"
            >
              {copied ? "✓" : "⧉"}
            </button>
          )}
          <button
            type="button"
            className="task-btn"
            onClick={() => dialogRef.current?.close()}
          >
            FERMER (Échap)
          </button>
        </span>
      </header>
      <div className="task-modal-body">
        {state.status === "loading" && (
          <p className="mono" role="status">
            Chargement…
          </p>
        )}
        {state.status === "error" && (
          <p className="task-error mono" role="alert">
            {state.message}{" "}
            <button
              type="button"
              className="task-btn"
              onClick={() => setAttempt((n) => n + 1)}
            >
              RÉESSAYER
            </button>
          </p>
        )}
        {state.status === "ready" && (
          <div
            className="task-result markdown subagent-prompt"
            tabIndex={0}
            aria-label="Prompt initial"
          >
            <Suspense
              fallback={
                <pre className="subagent-prompt-raw">{state.prompt}</pre>
              }
            >
              <Markdown>{state.prompt}</Markdown>
            </Suspense>
          </div>
        )}
      </div>
    </dialog>
  );
}
