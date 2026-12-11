import { fmtEventTime, tsToMs } from "../../lib/format";
import { LEAD, type AgentMessage, type TeamPayload } from "../../types";

const WIDTH = 1100;
const LABEL_W = 150;
const PAD_R = 30;
const TOP = 36;
const LANE_H = 50;
const BAR_H = 18;
const TICKS = 5;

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
  const startMs = tsToMs(start);
  const spanMs = Math.max(tsToMs(end) - startMs, 1);
  const height = TOP + lanes.length * LANE_H + 10;
  const x = (ts: string): number =>
    LABEL_W + ((tsToMs(ts) - startMs) / spanMs) * (WIDTH - LABEL_W - PAD_R);
  const laneIndex = new Map(lanes.map((lane, index) => [lane.name, index]));
  const colors = new Map(
    lanes.map((lane) => [lane.name, agentColor(lane.name, lane.color)]),
  );
  const cy = (name: string): number | undefined => {
    const index = laneIndex.get(name);
    return index === undefined ? undefined : TOP + index * LANE_H + LANE_H / 2;
  };

  return (
    <svg
      className="tl"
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
        const ms = startMs + (spanMs * i) / TICKS;
        const tick = LABEL_W + ((WIDTH - LABEL_W - PAD_R) * i) / TICKS;
        return (
          <g key={i}>
            <line
              className="tl-grid"
              x1={tick}
              x2={tick}
              y1={TOP - 8}
              y2={height - 6}
            />
            <text x={tick} y={TOP - 16} textAnchor="middle">
              {fmtEventTime(new Date(ms).toISOString()).slice(0, 5)}
            </text>
          </g>
        );
      })}

      {lanes.map((lane, index) => {
        const y = TOP + index * LANE_H + LANE_H / 2;
        const color = colors.get(lane.name);
        const first = lane.segments[0];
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
            {first && lane.name !== LEAD && (
              <line
                className="tl-wait"
                x1={x(first.from)}
                x2={WIDTH - PAD_R}
                y1={y}
                y2={y}
              />
            )}
            {lane.segments.map((segment) => {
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

      {messages.map((message) => {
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
    </svg>
  );
}
