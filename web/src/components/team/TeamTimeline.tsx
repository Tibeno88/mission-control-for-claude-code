import { useState } from "react";
import { fmtEventTime, tsToMs } from "../../lib/format";
import { timeScale, type Span } from "../../lib/timeScale";
import { LEAD, type AgentMessage, type TeamPayload } from "../../types";

const WIDTH = 1100;
const LABEL_W = 150;
const PAD_R = 30;
const TOP = 36;
const LANE_H = 50;
const BAR_H = 18;
const TICKS = 5;
const MIN_DRAG_PX = 5;
/** Narrowest selectable window. */
const MIN_WINDOW_MS = 1000;

// Identity colours: the `color` attribute teammates carry in their messages.
const AGENT_COLORS: Record<string, string> = {
  blue: "#4aa3ff",
  green: "#5fd6a0",
  yellow: "#e8d36a",
  purple: "#a58bf2",
  orange: "#f0a060",
  pink: "#f08fc0",
  cyan: "#5fe0e0",
  red: "#ff8a8a",
};

export function agentColor(name: string, color?: string): string {
  if (name === LEAD) return "var(--accent)";
  return (color && AGENT_COLORS[color]) || "var(--text-dim)";
}

/** Stable identity of a message across refreshes (the payload is rebuilt each poll). */
export function messageKey(m: AgentMessage): string {
  return m.id;
}

export function isPair(m: AgentMessage): boolean {
  return m.from !== LEAD && m.to !== LEAD;
}

/** "23/12 09:53:14", the date only when the session covers several days. */
function fmtTick(ms: number, withDate: boolean): string {
  const date = new Date(ms);
  const time = fmtEventTime(date.toISOString());
  if (!withDate) return time;
  const day = date.toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
  });
  return `${day} ${time}`;
}

/** Pointer x converted to viewBox units. */
function viewBoxX(event: React.PointerEvent<SVGSVGElement>): number {
  const box = event.currentTarget.getBoundingClientRect();
  const px = ((event.clientX - box.left) * WIDTH) / box.width;
  return Math.min(Math.max(px, LABEL_W), WIDTH - PAD_R);
}

interface TeamTimelineProps {
  team: TeamPayload;
  messages: AgentMessage[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
}

export function TeamTimeline({
  team,
  messages,
  selectedKey,
  onSelect,
}: TeamTimelineProps) {
  const { start, end, lanes } = team.timeline;
  const full: Span = [tsToMs(start), Math.max(tsToMs(end), tsToMs(start) + 1)];
  const [view, setView] = useState<Span | null>(null);
  const [drag, setDrag] = useState<Span | null>(null);
  const shown = view ?? full;
  const [from, to] = shown;
  const height = TOP + lanes.length * LANE_H + 10;
  // The lead is busy from start to end: counting it would hide every idle period.
  const busy: Span[] = [
    ...lanes
      .filter((lane) => lane.name !== LEAD)
      .flatMap((lane) =>
        lane.segments.map((s): Span => [tsToMs(s.from), tsToMs(s.to)]),
      ),
    ...team.messages.map((m): Span => [tsToMs(m.ts), tsToMs(m.ts)]),
  ];
  const scale = timeScale(busy, shown, [LABEL_W, WIDTH - PAD_R]);
  const x = (ts: string): number => scale.x(tsToMs(ts));
  const inView = (a: string, b: string): boolean =>
    tsToMs(b) >= from && tsToMs(a) <= to;
  const withDate =
    new Date(full[0]).toDateString() !== new Date(full[1]).toDateString();

  /** Keeps a requested window inside the session; the whole session means no zoom. */
  const zoom = (a: number, b: number): void => {
    const span = Math.max(b - a, MIN_WINDOW_MS);
    if (span >= full[1] - full[0]) return setView(null);
    const left = Math.min(Math.max(a, full[0]), full[1] - span);
    if (busy.some(([s, e]) => e >= left && s <= left + span))
      setView([left, left + span]);
  };
  // Buttons move in whole-session pixels: in raw time they would land in idle days.
  const whole = timeScale(busy, full, [LABEL_W, WIDTH - PAD_R]);
  const [left, right] = [whole.x(from), whole.x(to)];
  const w = right - left;
  const step = (l: number, r: number): void =>
    zoom(whole.at(left + l * w), whole.at(right + r * w));
  // a pan keeps its width: the shift itself is bounded, not each end
  const pan = (ratio: number): void => {
    const d = Math.min(
      Math.max(ratio * w, LABEL_W - left),
      WIDTH - PAD_R - right,
    );
    step(d / w, d / w);
  };
  const controls = [
    { label: "◀", title: "Reculer", run: () => pan(-0.5) },
    { label: "▶", title: "Avancer", run: () => pan(0.5) },
    { label: "+", title: "Zoom avant", run: () => step(0.25, -0.25) },
    { label: "−", title: "Zoom arrière", run: () => step(-0.5, 0.5) },
    { label: "TOUT", title: "Voir toute la session", run: () => setView(null) },
  ];
  const laneIndex = new Map(lanes.map((lane, index) => [lane.name, index]));
  const colors = new Map(
    lanes.map((lane) => [lane.name, agentColor(lane.name, lane.color)]),
  );
  const cy = (name: string): number | undefined => {
    const index = laneIndex.get(name);
    return index === undefined ? undefined : TOP + index * LANE_H + LANE_H / 2;
  };

  return (
    <>
      <div className="tl-zoom mono">
        <span>
          {fmtTick(from, withDate)} → {fmtTick(to, withDate)}
        </span>
        {controls.map((c) => (
          <button
            key={c.title}
            type="button"
            className="view-tab"
            title={c.title}
            aria-label={c.title}
            onClick={c.run}
          >
            {c.label}
          </button>
        ))}
        <span className="team-note">glisser sur la frise pour zoomer</span>
      </div>
      <svg
        className="tl"
        onPointerDown={(event) => {
          // a click on a message selects it, it does not start a zoom
          if (event.button !== 0 || (event.target as Element).closest(".tl-msg"))
            return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const px = viewBoxX(event);
          setDrag([px, px]);
        }}
        onPointerMove={(event) => {
          if (drag) setDrag([drag[0], viewBoxX(event)]);
        }}
        onPointerUp={(event) => {
          if (!drag) return;
          const [a, b] = [drag[0], viewBoxX(event)].sort((m, n) => m - n) as Span;
          setDrag(null);
          if (b - a < MIN_DRAG_PX) return;
          // a bound inside a folded period snaps to its edge on the selected side
          const first = scale.breaks.find(([p, q]) => a > p && a < q)?.[1] ?? a;
          const last = scale.breaks.find(([p, q]) => b > p && b < q)?.[0] ?? b;
          if (first < last) zoom(scale.at(first), scale.at(last));
        }}
        onPointerCancel={() => setDrag(null)}
        onDoubleClick={(event) => {
        if (!(event.target as Element).closest(".tl-msg")) setView(null);
      }}
        viewBox={`0 0 ${WIDTH} ${height}`}
        role="group"
        aria-label={`Frise de l'équipe : ${lanes.length} agents, ${messages.length} messages`}
      >
        <defs>
          <marker
            id="tl-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0 0L10 5L0 10z" fill="context-stroke" />
          </marker>
        </defs>

        {Array.from({ length: TICKS + 1 }, (_, i) => {
          const tick = LABEL_W + ((WIDTH - LABEL_W - PAD_R) * i) / TICKS;
          // inside a folded period the interpolated time would be meaningless
          if (scale.breaks.some(([a, b]) => tick > a && tick < b)) return null;
          return (
            <g key={i}>
              <line
                className="tl-grid"
                x1={tick}
                x2={tick}
                y1={TOP - 8}
                y2={height - 6}
              />
              <text
                x={tick}
                y={TOP - 16}
                textAnchor={i === TICKS ? "end" : "middle"}
              >
                {fmtTick(scale.at(tick), withDate)}
              </text>
            </g>
          );
        })}

        {lanes.map((lane, index) => {
          const y = TOP + index * LANE_H + LANE_H / 2;
          const color = colors.get(lane.name);
          const first = lane.segments[0];
          const last = lane.segments[lane.segments.length - 1];
          return (
            <g key={lane.name} style={{ color }}>
              <rect
                className="tl-lane"
                x={0}
                y={y - LANE_H / 2 + 1}
                width={WIDTH}
                height={LANE_H - 2}
                rx={10}
              />
              <circle cx={14} cy={y} r={5} fill="currentColor" />
              <text className="tl-name" x={28} y={y + 4}>
                {lane.name}
              </text>
              {first && last && lane.name !== LEAD && inView(first.from, last.to) && (
                <line
                  className="tl-wait"
                  x1={x(first.from)}
                  x2={x(last.to)}
                  y1={y}
                  y2={y}
                />
              )}
              {lane.segments.filter((s) => inView(s.from, s.to)).map((segment) => {
                const x1 = x(segment.from);
                return (
                  <rect
                    key={segment.from}
                    className={`tl-bar ${segment.open ? "open" : ""} ${lane.name === LEAD ? "lead" : ""}`}
                    x={x1}
                    y={y - BAR_H / 2}
                    width={Math.max(x(segment.to) - x1, 4)}
                    height={BAR_H}
                    rx={BAR_H / 2}
                  />
                );
              })}
            </g>
          );
        })}

        {scale.breaks.map(([a, b]) => (
          <rect
            key={a}
            className="tl-break"
            x={a + 3}
            y={TOP - 8}
            width={Math.max(b - a - 6, 1)}
            height={height - TOP + 2}
          >
            <title>{`Temps mort réduit : ${fmtTick(scale.at(a), withDate)} → ${fmtTick(scale.at(b), withDate)}`}</title>
          </rect>
        ))}

        {messages.filter((m) => inView(m.ts, m.ts)).map((message) => {
          const key = messageKey(message);
          const selected = key === selectedKey;
          const px = x(message.ts);
          const label = `${message.from} vers ${message.to}, ${fmtEventTime(message.ts)}`;
          const handlers = {
            role: "button",
            tabIndex: 0,
            "aria-label": label,
            "aria-pressed": selected,
            onClick: () => onSelect(key),
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(key);
              }
            },
          };
          if (message.kind === "idle") {
            const y = cy(message.from);
            if (y === undefined) return null;
            return (
              <g
                key={key}
                className={`tl-msg ${selected ? "sel" : ""}`}
                style={{ color: colors.get(message.from) }}
                {...handlers}
              >
                <title>{`${label} · fin de tâche`}</title>
                <polygon
                  points={`${px},${y - 7} ${px + 7},${y} ${px},${y + 7} ${px - 7},${y}`}
                />
              </g>
            );
          }
          const y1 = cy(message.from);
          const y2 = cy(message.to);
          if (y1 === undefined || y2 === undefined || y1 === y2) return null;
          const dir = Math.sign(y2 - y1);
          const d = `M${px} ${y1 + dir * 9}V${y2 - dir * 11}`;
          return (
            <g
              key={key}
              className={`tl-msg tl-arrow ${isPair(message) ? "pair" : ""} ${selected ? "sel" : ""}`}
              style={{ color: colors.get(message.from) }}
              {...handlers}
            >
              <title>{`${label}${isPair(message) ? " · échange direct" : ""}`}</title>
              <path className="tl-hit" d={d} />
              <path className="tl-line" d={d} markerEnd="url(#tl-arrow)" />
            </g>
          );
        })}

        {drag && (
          <rect
            className="tl-brush"
            x={Math.min(...drag)}
            y={TOP - 8}
            width={Math.abs(drag[1] - drag[0])}
            height={height - TOP + 2}
          />
        )}
      </svg>
    </>
  );
}
