export type SessionStatus = "busy" | "waiting" | "idle" | "ended" | "missing";

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
}

export function emptyUsage(): UsageTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
  };
}

export function addUsage(target: UsageTotals, delta: UsageTotals): UsageTotals {
  return {
    inputTokens: target.inputTokens + delta.inputTokens,
    outputTokens: target.outputTokens + delta.outputTokens,
    cacheReadTokens: target.cacheReadTokens + delta.cacheReadTokens,
    cacheWrite5mTokens: target.cacheWrite5mTokens + delta.cacheWrite5mTokens,
    cacheWrite1hTokens: target.cacheWrite1hTokens + delta.cacheWrite1hTokens,
  };
}

/** Inverse of a usage contribution, used to retract a superseded streamed line. */
export function negateUsage(usage: UsageTotals): UsageTotals {
  return {
    inputTokens: -usage.inputTokens,
    outputTokens: -usage.outputTokens,
    cacheReadTokens: -usage.cacheReadTokens,
    cacheWrite5mTokens: -usage.cacheWrite5mTokens,
    cacheWrite1hTokens: -usage.cacheWrite1hTokens,
  };
}

export type ActivityKind =
  "user" | "assistant" | "tool_use" | "tool_result" | "system";

export interface ActivityEvent {
  ts: string;
  kind: ActivityKind;
  label: string;
  detail?: string;
}

/** Aggregated summary of one sub-agent (Task/Agent) spawned within a session. */
export interface SubAgentSummary {
  agentId: string;
  /** Attributed agent type, e.g. "Explore", "code-reviewer". */
  type?: string;
  models: string[];
  usage: UsageTotals;
  costUSD: number;
  firstTs?: string;
  lastTs?: string;
  /** Snippet of the task prompt handed to the sub-agent. */
  taskPrompt?: string;
}

/**
 * One message between two agents of a team ("team-lead" or a teammate name).
 * `idle` is a teammate's end-of-task report; `ts` is the event time, not the delivery time.
 */
export interface AgentMessage {
  /** Unique and stable across reads: the tool call id, or the receiving line id. */
  id: string;
  ts: string;
  from: string;
  to: string;
  kind: "send" | "received" | "idle";
  summary?: string;
  /** Type of a protocol message (shutdown_request, plan_approval_response…), not a task. */
  protocol?: string;
  text: string;
}

export interface TeamMember {
  name: string;
  /** Colour attribute of the teammate envelopes (identity only). */
  color?: string;
  /** Latest line of the member's own transcript: where a running bar ends. */
  lastSeen?: string;
}

/**
 * One live Plannotator UI server, mirrored from ~/.plannotator/sessions/(pid).json.
 * `claudeSessionId` is only set when the owning Claude session was resolved with
 * certainty (PID ancestry) — never guessed from the project name.
 */
export interface PlannotatorSessionInfo {
  pid: number;
  port: number;
  url: string;
  mode: string;
  project: string;
  label?: string;
  /** Epoch ms, normalised from Plannotator's ISO 8601 `startedAt`. */
  startedAt: number;
  claudeSessionId?: string;
}

/** Claude's end-of-turn recap sentence. */
export interface SessionRecap {
  ts: string;
  text: string;
}

export interface FleetSession {
  sessionId: string;
  /** Session title from the live registry — absent once the session ended. */
  name?: string;
  /** "derived" when Claude Code auto-generated `name`; absent when chosen. */
  nameSource?: string;
  kind?: string;
  agent?: string;
  status: SessionStatus;
  waitingFor?: string;
  pid?: number;
  cwd?: string;
  projectSlug?: string;
  gitBranch?: string;
  /** Started non-interactively (`claude -p`, entrypoint "sdk-cli"). */
  headless?: boolean;
  models: string[];
  startedAt?: number;
  statusUpdatedAt?: number;
  lastEventTs?: string;
  lastActivity?: ActivityEvent;
  /** Latest recap, dropped once a newer prompt starts. */
  recap?: SessionRecap;
  prompts: number;
  /** Advisor tool calls in this session, sub-agents included. */
  advisorCalls: number;
  usage: UsageTotals;
  costUSD: number;
  /** Per-sub-agent breakdown (usage/cost already included in `usage`/`costUSD`). */
  subAgents: SubAgentSummary[];
  /** Portion of `costUSD` attributable to sub-agents. */
  subAgentCostUSD: number;
  /** Plannotator UIs proven to belong to this session (empty/absent otherwise). */
  plannotator?: PlannotatorSessionInfo[];
  /** Named teammates (Claude Teams) seen in this session; absent when there are none. */
  teamMembers?: string[];
}

export interface HourPoint {
  hour: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUSD: number;
}

export interface PeriodStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUSD: number;
  sessions: number;
}

export interface GlobalMetrics {
  today: PeriodStats;
  last7d: PeriodStats;
  byProject: Array<{
    project: string;
    sessions: number;
    tokens: number;
    costUSD: number;
  }>;
  byModel: Array<{
    model: string;
    inputTokens: number;
    outputTokens: number;
    costUSD: number;
  }>;
  timeline24h: HourPoint[];
}

export interface DigestPrompt {
  ts: string;
  text: string;
}

export interface DigestSession {
  session: FleetSession;
  /** First meaningful prompt of the day. */
  title: string;
  /** Prompts of that day only (capped). */
  prompts: DigestPrompt[];
  /** Real count of that day's prompts, before the cap. */
  promptCount: number;
}

export interface DigestProject {
  project: string;
  sessions: DigestSession[];
}

export interface DigestDay {
  /** Local date, YYYY-MM-DD. */
  date: string;
  projects: DigestProject[];
}

export interface DigestResponse {
  days: number;
  maxDays: number;
  from: number;
  generatedAt: number;
  daysList: DigestDay[];
  totals: { sessions: number; prompts: number; projects: number };
}
