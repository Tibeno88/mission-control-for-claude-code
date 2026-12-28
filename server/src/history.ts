import { mergeFleet } from "./metrics.js";
import type { LiveSession } from "./sessions.js";
import type { TranscriptStore } from "./transcripts.js";
import type {
  FleetSession,
  DigestDay,
  DigestProject,
  DigestPrompt,
  DigestResponse,
  DigestSession,
} from "./types.js";

export const HISTORY_MAX_DAYS = 7;
const MAX_PROMPTS_PER_SESSION = 30;
// Shorter prompts ("ok", "oui", "continue") say nothing about the work done.
const MIN_TITLE_LEN = 15;

const pad = (n: number): string => String(n).padStart(2, "0");

function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function projectOf(session: FleetSession): string {
  const base = session.cwd?.split(/[\\/]/).filter(Boolean).pop();
  return base ?? session.projectSlug ?? "unknown";
}

/** Clamps a raw `days` value to [1, maxDays]; anything non-numeric means 1. */
export function clampDays(raw: number, scanDays: number): number {
  const max = Math.max(1, Math.min(HISTORY_MAX_DAYS, scanDays));
  return Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), max) : 1;
}

/**
 * User-prompt digest of the last `days` local calendar days (today included),
 * grouped day → project → session. Extractive only: no transcript analysis.
 */
export function buildHistory(
  store: TranscriptStore,
  live: LiveSession[],
  rawDays: number,
  scanDays: number,
  now = Date.now(),
): DigestResponse {
  const days = clampDays(rawDays, scanDays);
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  const from = start.getTime();
  const liveById = new Map(live.map((s) => [s.sessionId, s]));

  // date → project → sessions
  const byDay = new Map<string, Map<string, DigestSession[]>>();
  let promptTotal = 0;
  const sessionIds = new Set<string>();
  const projectNames = new Set<string>();

  for (const agg of store.sessions()) {
    const perDay = new Map<string, DigestPrompt[]>();
    for (const prompt of agg.promptLog) {
      const ms = Date.parse(prompt.ts);
      if (Number.isNaN(ms) || ms < from || ms > now) continue;
      const key = localDate(ms);
      const list = perDay.get(key) ?? [];
      list.push(prompt);
      perDay.set(key, list);
    }
    if (perDay.size === 0) continue;

    const session = mergeFleet(liveById.get(agg.sessionId), agg);
    const project = projectOf(session);
    sessionIds.add(agg.sessionId);
    projectNames.add(project);
    for (const [date, prompts] of perDay) {
      promptTotal += prompts.length;
      const title = (
        prompts.find((p) => p.text.length >= MIN_TITLE_LEN) ?? prompts[0]
      )?.text;
      const entry: DigestSession = {
        session,
        title: title ?? "",
        prompts: prompts.slice(0, MAX_PROMPTS_PER_SESSION),
        promptCount: prompts.length,
      };
      const projects = byDay.get(date) ?? new Map<string, DigestSession[]>();
      projects.set(project, [...(projects.get(project) ?? []), entry]);
      byDay.set(date, projects);
    }
  }

  const firstTs = (s: DigestSession): string => s.prompts[0]?.ts ?? "";
  const daysList: DigestDay[] = [...byDay.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, projects]) => ({
      date,
      projects: [...projects.entries()]
        .map(
          ([project, sessions]): DigestProject => ({
            project,
            sessions: sessions.sort((a, b) =>
              firstTs(b).localeCompare(firstTs(a)),
            ),
          }),
        )
        .sort((a, b) => a.project.localeCompare(b.project)),
    }));

  return {
    days,
    maxDays: Math.max(1, Math.min(HISTORY_MAX_DAYS, scanDays)),
    from,
    generatedAt: now,
    daysList,
    totals: {
      sessions: sessionIds.size,
      prompts: promptTotal,
      projects: projectNames.size,
    },
  };
}
