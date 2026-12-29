import fsp from "node:fs/promises";
import path from "node:path";
import { parseLine } from "./jsonl.js";
import { LEAD, memberName } from "./teammate.js";
import type { AgentMessage, TeamMember } from "./types.js";

export { LEAD, memberName } from "./teammate.js";

/** One transcript and who it belongs to: the lead, or a teammate by name. */
export interface TeamSource {
  owner: string;
  lines: string[];
}

export interface TeamData {
  members: TeamMember[];
  messages: AgentMessage[];
}

/**
 * A SendMessage and the envelope its recipient received are the same message within this
 * window; wide enough for a teammate that reads it after a long task (delivery is queued).
 */
const MERGE_WINDOW_MS = 30 * 60_000;
/** Bounds the response: a teammate's end-of-task report can be a full document. */
const TEXT_MAX = 20_000;

/**
 * Members reach the lead as "team-lead" but are told it is "main" in their roster
 * reminder, so a SendMessage may target either.
 * shortcut: only "main" is aliased; add others if a real transcript shows one.
 */
const ALIASES: Record<string, string> = { main: LEAD };

/** A recipient may carry a ` [ref]` suffix (e.g. "qa [3fa9c1]"): it is not part of the name. */
function canon(name: string): string {
  const bare = name.replace(/\s*\[[^\]]*\]$/, "");
  return ALIASES[bare] ?? bare;
}

function cap(text: string): string {
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX)}…` : text;
}

function norm(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** `idle_notification` JSON carried as an envelope body: the teammate finished its task. */
function idleReport(body: string): { ts?: string; result: string } | undefined {
  if (!body.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (parsed.type !== "idle_notification") return undefined;
    return {
      ts: typeof parsed.timestamp === "string" ? parsed.timestamp : undefined,
      result: typeof parsed.result === "string" ? parsed.result : "",
    };
  } catch {
    return undefined;
  }
}

/** Type of a JSON protocol body other than a task report, e.g. a shutdown request. */
function protocolType(body: string): string | undefined {
  if (!body.startsWith("{")) return undefined;
  try {
    const type = (JSON.parse(body) as Record<string, unknown>).type;
    return typeof type === "string" ? type : undefined;
  } catch {
    return undefined;
  }
}

function earliest(messages: AgentMessage[], name: string): string {
  return messages
    .filter((m) => m.from === name || m.to === name)
    .reduce((min, m) => (m.ts < min ? m.ts : min), "￿");
}

/**
 * Merges the transcripts of a session's lead and teammates into one message list.
 * The same message shows up in the sender's file (SendMessage) and in the
 * recipient's (envelope), so the two are paired; repeated lines are dropped first.
 */
export function collectTeam(sources: TeamSource[]): TeamData {
  const sent = new Map<string, AgentMessage>();
  const received = new Map<string, AgentMessage>();
  const colors = new Map<string, string>();
  const named = new Set<string>();
  const lastSeen = new Map<string, string>();

  for (const { owner, lines } of sources) {
    if (owner !== LEAD) named.add(owner);
    for (const line of lines) {
      const entry = parseLine(line);
      const seen = entry?.timestamp;
      if (seen && seen > (lastSeen.get(owner) ?? "")) lastSeen.set(owner, seen);
      if (!entry || (entry.type !== "assistant" && entry.type !== "user"))
        continue;
      // A line without a time cannot be placed on the timeline.
      const ts = entry.timestamp;
      if (!ts) continue;
      for (const call of entry.sentMessages ?? []) {
        if (sent.has(call.toolId)) continue;
        sent.set(call.toolId, {
          id: call.toolId,
          ts,
          from: owner,
          to: canon(call.to),
          kind: "send",
          ...(call.summary ? { summary: call.summary } : {}),
          text: cap(call.message),
        });
      }
      (entry.teammateMessages ?? []).forEach((envelope, index) => {
        const from = canon(envelope.from);
        if (envelope.color) colors.set(from, envelope.color);
        if (from !== LEAD) named.add(from);
        const key = `${owner}|${entry.uuid ?? ts}#${index}#${from}`;
        if (received.has(key)) return;
        const idle = idleReport(envelope.body);
        const protocol = idle ? undefined : protocolType(envelope.body);
        received.set(
          key,
          idle
            ? {
                id: key,
                ts: idle.ts ?? ts,
                from,
                to: owner,
                kind: "idle",
                text: cap(idle.result),
              }
            : {
                id: key,
                ts,
                from,
                to: owner,
                kind: "received",
                ...(envelope.summary ? { summary: envelope.summary } : {}),
                ...(protocol ? { protocol } : {}),
                text: cap(envelope.body),
              },
        );
      });
    }
  }

  const unmatched = [...sent.values()].map((message) => ({
    message,
    used: false,
  }));
  const messages: AgentMessage[] = [];
  for (const incoming of received.values()) {
    if (incoming.kind === "idle") {
      messages.push(incoming);
      continue;
    }
    let best: { slot: (typeof unmatched)[number]; gap: number } | undefined;
    for (const slot of unmatched) {
      const candidate = slot.message;
      if (
        slot.used ||
        candidate.from !== incoming.from ||
        candidate.to !== incoming.to ||
        norm(candidate.text) !== norm(incoming.text)
      )
        continue;
      const gap = Math.abs(Date.parse(candidate.ts) - Date.parse(incoming.ts));
      if (gap <= MERGE_WINDOW_MS && (!best || gap < best.gap))
        best = { slot, gap };
    }
    if (best) best.slot.used = true;
    else messages.push(incoming);
  }
  // A paired send replaces its reception: the send time is the true event time.
  for (const slot of unmatched) messages.push(slot.message);
  messages.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  // No named teammate and no envelope from one: only classic sub-agents, not a team.
  if (named.size === 0) return { members: [], messages };
  const names = [...named].sort((a, b) =>
    earliest(messages, a).localeCompare(earliest(messages, b)),
  );
  return {
    members: [
      { name: LEAD },
      ...names.map((name) => ({
        name,
        ...(colors.get(name) ? { color: colors.get(name) } : {}),
        ...(lastSeen.get(name) ? { lastSeen: lastSeen.get(name) } : {}),
      })),
    ],
    messages,
  };
}

async function readLines(file: string): Promise<string[]> {
  try {
    return (await fsp.readFile(file, "utf8")).split("\n").filter(Boolean);
  } catch {
    return []; // transcript gone or unreadable: treat as empty rather than fail the whole page
  }
}

/**
 * Messages of one session, read on demand from the lead transcript and the
 * `subagents/agent-a<name>-<hex>.jsonl` files of its named teammates.
 * ponytail: re-reads every file on each call (~100 ms for 12 files / 28 MB, measured); cache by (path, size, mtime) if this gets slow.
 */
export async function readTeam(
  transcriptPath: string,
  sessionId: string,
): Promise<TeamData> {
  const subDir = path.join(path.dirname(transcriptPath), sessionId, "subagents");
  const files = await fsp.readdir(subDir).catch(() => [] as string[]);
  const sources: TeamSource[] = [
    { owner: LEAD, lines: await readLines(transcriptPath) },
  ];
  for (const file of files) {
    const owner = memberName(file.replace(/^agent-/, "").replace(/\.jsonl$/, ""));
    if (owner && file.endsWith(".jsonl"))
      sources.push({ owner, lines: await readLines(path.join(subDir, file)) });
  }
  return collectTeam(sources);
}

/** A follow-on turn still without report after this long never existed. */
const PHANTOM_MS = 10 * 60_000;

export interface TimelineSegment {
  from: string;
  to: string;
  /** No end-of-task report yet: the agent may still be working. */
  open?: boolean;
}

export interface TimelineLane {
  name: string;
  color?: string;
  segments: TimelineSegment[];
}

export interface Timeline {
  start: string;
  end: string;
  lanes: TimelineLane[];
}

/**
 * A teammate is active from a message addressed to it until its next end-of-task report.
 * A message that arrives mid-task is queued: it starts a follow-on turn right after the
 * next report (seen on a real session: two instructions, two reports).
 * shortcut: a follow-on turn is drawn only once its own report arrives, never as open,
 * because a message absorbed mid-turn would otherwise leave a phantom active bar.
 */
function activeSegments(
  name: string,
  messages: AgentMessage[],
  seen: string,
): TimelineSegment[] {
  const segments: TimelineSegment[] = [];
  let openFrom: string | undefined;
  let queued = 0;
  let followOn = false;
  for (const message of messages) {
    // A protocol message (e.g. shutdown_request) is not work: it starts no turn.
    if (message.to === name && !message.protocol) {
      const phantom =
        followOn &&
        openFrom !== undefined &&
        Date.parse(message.ts) - Date.parse(openFrom) > PHANTOM_MS;
      if (openFrom === undefined || phantom) {
        openFrom = message.ts;
        followOn = false;
      } else queued += 1;
    } else if (message.from === name && message.kind === "idle" && openFrom) {
      segments.push({ from: openFrom, to: message.ts });
      followOn = queued > 0;
      openFrom = followOn ? message.ts : undefined;
      if (followOn) queued -= 1;
    }
  }
  if (openFrom && !followOn) {
    const to = seen > openFrom ? seen : openFrom;
    segments.push({ from: openFrom, to, open: true });
  }
  return segments;
}

/** Lanes and active periods for the team page; the web side only draws them. */
export function buildTimeline({ members, messages }: TeamData): Timeline {
  if (members.length === 0 || messages.length === 0)
    return { start: "", end: "", lanes: [] };
  const ordered = [...messages].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const start = ordered[0]!.ts;
  const end = ordered[ordered.length - 1]!.ts;
  const lanes = members.map((member): TimelineLane => ({
    name: member.name,
    ...(member.color ? { color: member.color } : {}),
    segments:
      member.name === LEAD
        ? [{ from: start, to: end }]
        : activeSegments(member.name, ordered, member.lastSeen ?? end),
  }));
  // A working agent can be past the last message: the frieze and the lead follow it.
  const last = lanes
    .flatMap((lane) => lane.segments)
    .reduce((max, s) => (s.to > max ? s.to : max), end);
  for (const lane of lanes)
    if (lane.name === LEAD) lane.segments = [{ from: start, to: last }];
  return { start, end: last, lanes };
}
