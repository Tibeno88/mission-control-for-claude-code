import { useState } from "react";
import { fmtEventTime } from "../lib/format";
import { useHistory } from "../lib/useHistory";
import type { FleetSession, DigestSession } from "../types";

const COLLAPSED_PROMPTS = 3;

interface HistoryViewProps {
  selectedId: string | null;
  onSelect: (session: FleetSession) => void;
}

function SessionRow({
  entry,
  selected,
  onSelect,
}: {
  entry: DigestSession;
  selected: boolean;
  onSelect: (session: FleetSession) => void;
}) {
  const [open, setOpen] = useState(false);
  const { session, prompts } = entry;
  const shown = open ? prompts : prompts.slice(0, COLLAPSED_PROMPTS);
  const more = entry.promptCount - shown.length;
  const first = prompts[0]?.ts;
  const last = prompts.at(-1)?.ts;

  return (
    <li className={`hist-session ${selected ? "selected" : ""}`}>
      <button
        type="button"
        className="hist-session-head"
        onClick={() => onSelect(session)}
        aria-label={`Ouvrir la session ${entry.title}`}
      >
        <span className={`status-dot ${session.status}`} aria-hidden="true" />
        <span className="hist-title">{entry.title}</span>
        <span className="hist-meta mono">
          {first && fmtEventTime(first).slice(0, 5)}
          {last && last !== first && `–${fmtEventTime(last).slice(0, 5)}`} ·{" "}
          {entry.promptCount} prompt{entry.promptCount > 1 ? "s" : ""}
        </span>
      </button>
      <ul className="hist-prompts">
        {shown.map((prompt) => (
          <li key={prompt.ts + prompt.text}>
            <span className="mono hist-time">
              {fmtEventTime(prompt.ts).slice(0, 5)}
            </span>{" "}
            {prompt.text}
          </li>
        ))}
      </ul>
      {(more > 0 || open) && (
        <button
          type="button"
          className="hist-more mono"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "RÉDUIRE" : `+${more}`}
        </button>
      )}
    </li>
  );
}

export function HistoryView({ selectedId, onSelect }: HistoryViewProps) {
  const [days, setDays] = useState(1);
  const { data, error } = useHistory(days, true);
  const maxDays = data?.maxDays ?? 7;

  return (
    <section className="history" aria-label="Historique des sessions">
      <div className="hist-bar">
        <div className="view-tabs" role="group" aria-label="Période">
          {Array.from({ length: maxDays }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              className={`view-tab ${days === n ? "active" : ""}`}
              aria-pressed={days === n}
              onClick={() => setDays(n)}
            >
              {n}J
            </button>
          ))}
        </div>
        {data && (
          <span className="mono hist-totals">
            {data.totals.sessions} SESSIONS · {data.totals.projects} PROJETS ·{" "}
            {data.totals.prompts} PROMPTS
          </span>
        )}
      </div>

      {error && <p className="mono hist-note">HISTORIQUE INDISPONIBLE</p>}
      {data && data.daysList.length === 0 && (
        <p className="mono hist-note">AUCUN PROMPT SUR LA PÉRIODE</p>
      )}
      {data?.daysList.map((day) => (
        <div key={day.date} className="hist-day">
          <h2 className="hist-day-title mono">{day.date}</h2>
          {day.projects.map((project) => (
            <div key={project.project} className="hist-project">
              <h3 className="hist-project-title">{project.project}</h3>
              <ul className="hist-sessions">
                {project.sessions.map((entry) => (
                  <SessionRow
                    key={entry.session.sessionId}
                    entry={entry}
                    selected={entry.session.sessionId === selectedId}
                    onSelect={onSelect}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}
