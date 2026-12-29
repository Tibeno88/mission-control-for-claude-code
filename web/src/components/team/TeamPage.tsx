import { lazy, Suspense, useState } from "react";
import { fmtEventTime, projectName } from "../../lib/format";
import { useTeam } from "../../lib/useTeam";
import {
  LEAD,
  type AgentMessage,
  type FleetSession,
  type TeamPayload,
} from "../../types";
import { agentColor, isPair, messageKey, TeamTimeline } from "./TeamTimeline";

// Reports are markdown; the libs load only when a message is opened.
const Markdown = lazy(() =>
  import("../tasks/Markdown").then((m) => ({ default: m.Markdown })),
);

type Route = "all" | "lead" | "pair";

const ROUTES: Array<{ value: Route; label: string }> = [
  { value: "all", label: "TOUS" },
  { value: "lead", label: "VIA LE LEAD" },
  { value: "pair", label: "ENTRE AGENTS" },
];

function kindLabel(m: AgentMessage): string {
  if (m.kind === "idle") return "FIN DE TÂCHE";
  if (m.protocol) return "PROTOCOLE";
  return m.kind === "received" && m.from === LEAD ? "CONSIGNE" : "MESSAGE";
}

function preview(m: AgentMessage): string {
  const text = m.summary ?? m.text.replace(/\s+/g, " ").trim();
  return text.length > 110 ? `${text.slice(0, 109)}…` : text;
}

interface TeamPageProps {
  fleet: FleetSession[];
  selectedId: string | null;
}

export function TeamPage({ fleet, selectedId }: TeamPageProps) {
  const teams = fleet.filter((s) => (s.teamMembers?.length ?? 0) > 0);
  const [chosen, setChosen] = useState<string | null>(null);
  const sessionId =
    teams.find((s) => s.sessionId === chosen)?.sessionId ??
    teams.find((s) => s.sessionId === selectedId)?.sessionId ??
    teams[0]?.sessionId ??
    null;
  const { team, error } = useTeam(sessionId);
  const [route, setRoute] = useState<Route>("all");
  const [hideIdle, setHideIdle] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  if (teams.length === 0) {
    return (
      <section className="team-empty mono" aria-label="Équipe">
        <h2>TEAM</h2>
        <p>
          Aucune session avec équipe (Claude Teams) parmi les sessions suivies.
        </p>
      </section>
    );
  }

  const messages = (team?.messages ?? []).filter(
    (m) => route === "all" || (route === "pair") === isPair(m),
  );
  const feed = hideIdle ? messages.filter((m) => m.kind !== "idle") : messages;
  const selected = messages.find((m) => messageKey(m) === selectedKey) ?? null;
  const pairCount = (team?.messages ?? []).filter(isPair).length;

  return (
    <section className="team-page" aria-label="Équipe">
      <header className="team-bar">
        <h2>TEAM · PIPELINE</h2>
        <select
          className="team-select mono"
          aria-label="Session"
          value={sessionId ?? ""}
          onChange={(e) => setChosen(e.target.value)}
        >
          {teams.map((s) => (
            <option key={s.sessionId} value={s.sessionId}>
              {projectName(s)} · {s.sessionId.slice(0, 8)}
            </option>
          ))}
        </select>
        <span className="team-chip mono">
          {team
            ? `${Math.max(team.members.length - 1, 0)} membres · ${team.messages.length} messages`
            : "…"}
        </span>
        <span
          className="team-chip mono"
          title="Messages dont ni l'émetteur ni le destinataire n'est le lead"
        >
          {pairCount} directs
        </span>
        <div
          className="team-routes"
          role="group"
          aria-label="Filtrer par trajet"
        >
          {ROUTES.map((r) => (
            <button
              key={r.value}
              type="button"
              className="view-tab"
              aria-pressed={route === r.value}
              onClick={() => setRoute(r.value)}
            >
              {r.label}
            </button>
          ))}
        </div>
        <label className="team-check mono">
          <input
            type="checkbox"
            checked={hideIdle}
            onChange={(e) => setHideIdle(e.target.checked)}
          />
          masquer les fins de tâche dans le fil
        </label>
      </header>

      {error && !team && (
        <p className="team-error mono" role="alert">
          Équipe illisible (serveur injoignable ou session inconnue).
        </p>
      )}

      {team && team.timeline.lanes.length === 0 && (
        <p className="team-empty mono">
          Aucun message inter-agents dans cette session.
        </p>
      )}

      {team && team.timeline.lanes.length > 0 && (
        <>
          <div className="team-scroll">
            <TeamTimeline
              key={team.timeline.start}
              team={team}
              messages={messages}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
            />
          </div>
          <Legend />
          <div className="team-cols">
            <Feed
              feed={feed}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
            />
            <Detail message={selected} team={team} />
          </div>
          <Matrix team={team} />
        </>
      )}
    </section>
  );
}

function Legend() {
  return (
    <p className="team-legend mono">
      <span>▬ actif</span>
      <span>┄ en attente</span>
      <span>◆ fin de tâche</span>
      <span>↓ via le lead</span>
      <span className="pair">⋮ direct entre agents</span>
    </p>
  );
}

function Feed({
  feed,
  selectedKey,
  onSelect,
}: {
  feed: AgentMessage[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
}) {
  return (
    <div className="team-panel">
      <h3>FIL DES MESSAGES</h3>
      <ol className="team-feed">
        {feed.map((m) => {
          const key = messageKey(m);
          return (
            <li key={key}>
              <button
                type="button"
                className={`team-row ${key === selectedKey ? "sel" : ""}`}
                aria-pressed={key === selectedKey}
                onClick={() => onSelect(key)}
              >
                <span className="mono">{fmtEventTime(m.ts)}</span>
                <span>
                  <b>{m.from}</b> → <b>{m.to}</b>
                  <br />
                  <span className="team-note">{preview(m)}</span>
                </span>
                <span className={`team-kind mono ${isPair(m) ? "pair" : ""}`}>
                  {isPair(m) ? "DIRECT" : kindLabel(m)}
                </span>
              </button>
            </li>
          );
        })}
        {feed.length === 0 && <li className="team-note mono">AUCUN MESSAGE</li>}
      </ol>
    </div>
  );
}

function Detail({
  message,
  team,
}: {
  message: AgentMessage | null;
  team: TeamPayload;
}) {
  const colorOf = (name: string): string =>
    agentColor(name, team.members.find((m) => m.name === name)?.color);
  return (
    <div className="team-panel" aria-live="polite">
      <h3>MESSAGE SÉLECTIONNÉ</h3>
      {!message ? (
        <p className="team-note mono">
          Clique une flèche, un losange ou une ligne du fil.
        </p>
      ) : (
        <>
          <dl className="team-meta mono">
            <dt>DE</dt>
            <dd>
              <i
                className="team-dot"
                style={{ background: colorOf(message.from) }}
              />
              {message.from}
            </dd>
            <dt>VERS</dt>
            <dd>
              <i
                className="team-dot"
                style={{ background: colorOf(message.to) }}
              />
              {message.to}
            </dd>
            <dt>TYPE</dt>
            <dd>{isPair(message) ? "ÉCHANGE DIRECT" : kindLabel(message)}</dd>
            <dt>HEURE</dt>
            <dd>{fmtEventTime(message.ts)}</dd>
            {message.summary && (
              <>
                <dt>RÉSUMÉ</dt>
                <dd>{message.summary}</dd>
              </>
            )}
          </dl>
          <div
            className="team-text markdown"
            tabIndex={0}
            aria-label="Texte du message"
          >
            <Suspense fallback={<pre>{message.text}</pre>}>
              <Markdown>{message.text}</Markdown>
            </Suspense>
          </div>
        </>
      )}
    </div>
  );
}

/** Who wrote to whom: direct (member to member) cells are the ones worth spotting. */
function Matrix({ team }: { team: TeamPayload }) {
  const names = team.members.map((m) => m.name);
  const counts = new Map<string, number>();
  for (const m of team.messages) {
    const key = `${m.from}>${m.to}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return (
    <div className="team-panel">
      <h3>
        QUI PARLE À QUI{" "}
        <span className="team-note">
          (lignes = émetteur, colonnes = destinataire)
        </span>
      </h3>
      <div className="team-scroll">
        <table className="team-matrix mono">
          <thead>
            <tr>
              <th />
              {names.map((n) => (
                <th key={n} scope="col">
                  {n}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {names.map((from) => (
              <tr key={from}>
                <th scope="row">{from}</th>
                {names.map((to) => {
                  const count = counts.get(`${from}>${to}`) ?? 0;
                  const direct = from !== LEAD && to !== LEAD && from !== to;
                  return (
                    <td
                      key={to}
                      className={`${count ? "on" : ""} ${count && direct ? "pair" : ""}`}
                    >
                      {count || "·"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
