import { EventEmitter } from "node:events";
import { createReadStream } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import chokidar, { type FSWatcher } from "chokidar";
import { parseLine, snippet, type ParsedEntry } from "./jsonl.js";
import { leadBrief } from "./teammate.js";
import type { PricingTable } from "./pricing.js";
import {
  addUsage,
  emptyUsage,
  negateUsage,
  type ActivityEvent,
  type SessionRecap,
  type UsageTotals,
} from "./types.js";

/**
 * One billable LLM request, emitted at ingestion time (not at backup time) so
 * the fact survives independently of the session it belongs to. `dedupeKey`
 * is always populated — falls back to a per-(session,agent) synthetic counter
 * when the source line carries no message id, so it can still satisfy a
 * NOT NULL/UNIQUE constraint downstream.
 */
/** "advisor": tokens of a model called by the executor through the advisor tool. */
export type UsageKind = "message" | "advisor";

export interface RequestEvent {
  sessionId: string;
  agentId?: string;
  projectSlug: string;
  model: string;
  ts: string;
  usage: UsageTotals;
  costUSD: number;
  rateInput?: number;
  rateOutput?: number;
  rateCacheRead?: number;
  rateCacheWrite5m?: number;
  rateCacheWrite1h?: number;
  pricingSource?: string;
  dedupeKey: string;
  kind: UsageKind;
}

/** A sub-agent id ends up in a file path: only plain identifiers are accepted. */
export const AGENT_ID_RE = /^[0-9a-zA-Z_-]{1,64}$/;

/** Running aggregate for one sub-agent transcript within a session. */
export interface SubAgentAgg {
  agentId: string;
  type?: string;
  models: Set<string>;
  usage: UsageTotals;
  costUSD: number;
  firstTs?: string;
  lastTs?: string;
  taskPrompt?: string;
}

export interface SessionAgg {
  sessionId: string;
  projectSlug: string;
  transcriptPath: string;
  cwd?: string;
  gitBranch?: string;
  entrypoint?: string;
  models: Set<string>;
  firstTs?: string;
  lastTs?: string;
  prompts: number;
  /** User prompts (snippets, chronological, capped) — feeds the history view. */
  promptLog: Array<{ ts: string; text: string }>;
  usage: UsageTotals;
  costUSD: number;
  lastActivity?: ActivityEvent;
  recap?: SessionRecap;
  /** Sub-agents (Task/Agent) spawned in this session, keyed by agentId. */
  subAgents: Map<string, SubAgentAgg>;
  /** Portion of `costUSD` contributed by sub-agents. */
  subAgentCostUSD: number;
  /** Advisor tool calls (counted per content block, not per usage key). */
  advisorCalls: number;
  /** Portion of `costUSD` contributed by advisor models. */
  advisorCostUSD: number;
  /** Transcript file no longer exists on disk (aggregates kept in memory). */
  missing: boolean;
}

/** What one dedupe key contributed last time, so a superseded line can be retracted. */
interface AppliedUsage {
  model: string;
  ts?: string;
  usage: UsageTotals;
  costUSD: number;
  kind: UsageKind;
}

/** Aggregates a usage contribution lands in: the session, and its sub-agent if any. */
interface UsageSite {
  sessionId: string;
  agentId?: string;
  projectSlug: string;
  agg: SessionAgg;
  sub?: SubAgentAgg;
}

const PROMPT_LOG_MAX = 200;

/** Append-only transcripts: a ts not after the last one is a re-read, skip it. */
function logPrompt(agg: SessionAgg, activity: ActivityEvent): void {
  const last = agg.promptLog.at(-1);
  if (!activity.detail || (last && activity.ts <= last.ts)) return;
  agg.promptLog.push({ ts: activity.ts, text: activity.detail });
  if (agg.promptLog.length > PROMPT_LOG_MAX) agg.promptLog.shift();
}

/** Sub-agent keys are namespaced so they cannot collide with a main-session message id. */
function seenKeyFor(
  site: UsageSite,
  dedupeKey: string | undefined,
): string | undefined {
  if (!dedupeKey || !site.sub) return dedupeKey;
  return `sub:${site.agentId}:${dedupeKey}`;
}

function sameUsage(a: UsageTotals, b: UsageTotals): boolean {
  return (
    a.inputTokens === b.inputTokens &&
    a.outputTokens === b.outputTokens &&
    a.cacheReadTokens === b.cacheReadTokens &&
    a.cacheWrite5mTokens === b.cacheWrite5mTokens &&
    a.cacheWrite1hTokens === b.cacheWrite1hTokens
  );
}

export interface HourStats {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUSD: number;
}

export interface ModelStats {
  inputTokens: number;
  outputTokens: number;
  costUSD: number;
}

interface FileState {
  offset: number;
  remainder: string;
  projectSlug: string;
  /** Parent session id when this file is a sub-agent transcript. */
  subAgentOf?: string;
  /** Sub-agent id (derived from the file name) for sub-agent transcripts. */
  agentId?: string;
}

const ACTIVITY_TAIL_BYTES = 256 * 1024;
const HOUR_PRUNE_THRESHOLD = 500;
const HOUR_RETENTION_MS = 8 * 24 * 60 * 60 * 1000;

/**
 * Watches ~/.claude/projects/(slug)/(session).jsonl transcripts, tails them
 * incrementally (per-file byte offset) and maintains per-session usage
 * aggregates plus global hourly/model buckets.
 */
export class TranscriptStore extends EventEmitter {
  private readonly files = new Map<string, FileState>();
  private readonly sessionAggs = new Map<string, SessionAgg>();
  private readonly seenUsageKeys = new Map<string, Map<string, AppliedUsage>>();
  private readonly hourBuckets = new Map<string, HourStats>();
  private readonly modelBuckets = new Map<string, ModelStats>();
  private readonly ingestChains = new Map<string, Promise<void>>();
  private readonly missingDedupeCounters = new Map<string, number>();
  private watcher?: FSWatcher;

  constructor(
    private readonly projectsDir: string,
    private readonly pricing: PricingTable,
    private readonly cutoffMs: number,
    private readonly onRequest?: (event: RequestEvent) => void,
  ) {
    super();
  }

  /** Falls back to a synthetic-but-unique key when the source line has none. */
  private resolveDedupeKey(
    sessionId: string,
    agentId: string | undefined,
    dedupeKey: string | undefined,
  ): string {
    if (dedupeKey) return dedupeKey;
    const counterKey = `${sessionId}:${agentId ?? ""}`;
    const next = (this.missingDedupeCounters.get(counterKey) ?? 0) + 1;
    this.missingDedupeCounters.set(counterKey, next);
    return `no-dedupe:${next}`;
  }

  private emitRequestEvent(
    sessionId: string,
    agentId: string | undefined,
    projectSlug: string,
    model: string,
    ts: string | undefined,
    usage: UsageTotals,
    costUSD: number,
    dedupeKey: string | undefined,
    kind: UsageKind,
  ): void {
    if (!this.onRequest) return;
    const rates = this.pricing.ratesFor(model, usage);
    this.onRequest({
      sessionId,
      agentId,
      projectSlug,
      model,
      ts: ts ?? new Date().toISOString(),
      usage,
      costUSD,
      rateInput: rates?.input,
      rateOutput: rates?.output,
      rateCacheRead: rates?.cacheRead,
      rateCacheWrite5m: rates?.cacheWrite5m,
      rateCacheWrite1h: rates?.cacheWrite1h,
      pricingSource: this.pricing.pricingSource(model),
      dedupeKey: this.resolveDedupeKey(sessionId, agentId, dedupeKey),
      kind,
    });
  }

  async init(): Promise<void> {
    let slugs: string[] = [];
    try {
      const dirents = await fsp.readdir(this.projectsDir, {
        withFileTypes: true,
      });
      slugs = dirents.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch (error) {
      console.warn(
        `[transcripts] cannot read ${this.projectsDir}:`,
        (error as Error).message,
      );
    }

    for (const slug of slugs) {
      const dir = path.join(this.projectsDir, slug);
      let names: string[] = [];
      try {
        names = await fsp.readdir(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue;
        const file = path.join(dir, name);
        try {
          const stat = await fsp.stat(file);
          if (stat.mtimeMs < this.cutoffMs) continue;
        } catch {
          continue;
        }
        await this.ingest(file);
      }
    }

    // Second pass (parents already ingested): sub-agent transcripts live at
    // {slug}/{sessionId}/subagents/agent-*.jsonl.
    for (const slug of slugs) {
      await this.scanSubAgentDir(path.join(this.projectsDir, slug));
    }

    // depth 3 reaches {slug}/{sessionId}/subagents/agent-*.jsonl.
    this.watcher = chokidar.watch(this.projectsDir, {
      ignoreInitial: true,
      depth: 3,
    });
    const onFile = (file: string): void => {
      if (file.endsWith(".jsonl")) void this.ingest(file);
    };
    this.watcher.on("add", onFile);
    this.watcher.on("change", onFile);
    this.watcher.on("unlink", (file: string) => {
      if (file.endsWith(".jsonl")) this.handleUnlink(file);
    });
    // A missing ~/.claude/projects must not crash the server: without this
    // listener the watch error would go unhandled.
    this.watcher.on("error", (error) => {
      console.warn(`[transcripts] watch unavailable: ${String(error)}`);
    });
  }

  /** Ingests every recent sub-agent transcript under a project slug directory. */
  private async scanSubAgentDir(slugDir: string): Promise<void> {
    let sessionDirs: string[] = [];
    try {
      const dirents = await fsp.readdir(slugDir, { withFileTypes: true });
      sessionDirs = dirents.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return;
    }
    for (const sessionId of sessionDirs) {
      const subDir = path.join(slugDir, sessionId, "subagents");
      let names: string[] = [];
      try {
        names = await fsp.readdir(subDir);
      } catch {
        continue; // no subagents/ for this session
      }
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue;
        const file = path.join(subDir, name);
        try {
          const stat = await fsp.stat(file);
          if (stat.mtimeMs < this.cutoffMs) continue;
        } catch {
          continue;
        }
        await this.ingest(file);
      }
    }
  }

  /** Transcript deleted on disk: flag its sessions as missing, keep the data. */
  handleUnlink(file: string): void {
    this.files.delete(file);
    let changed = false;
    for (const agg of this.sessionAggs.values()) {
      if (agg.transcriptPath === file && !agg.missing) {
        agg.missing = true;
        changed = true;
      }
    }
    if (changed) this.emit("update");
  }

  async stop(): Promise<void> {
    await this.watcher?.close();
  }

  /** Serialized per-file ingestion (watcher events can overlap). */
  ingest(file: string): Promise<void> {
    const previous = this.ingestChains.get(file) ?? Promise.resolve();
    const next = previous
      .then(() => this.readNewBytes(file))
      .catch((error) =>
        console.warn(`[transcripts] ingest ${file}:`, (error as Error).message),
      )
      .finally(() => {
        if (this.ingestChains.get(file) === next)
          this.ingestChains.delete(file);
      });
    this.ingestChains.set(file, next);
    return next;
  }

  sessions(): SessionAgg[] {
    return [...this.sessionAggs.values()];
  }

  session(sessionId: string): SessionAgg | undefined {
    return this.sessionAggs.get(sessionId);
  }

  hourly(): Map<string, HourStats> {
    return this.hourBuckets;
  }

  byModel(): Map<string, ModelStats> {
    return this.modelBuckets;
  }

  /**
   * Re-parses a session transcript to build its recent activity feed.
   * `full` reads the whole file, keeps untruncated details and ignores `limit`.
   */
  async recentActivity(
    sessionId: string,
    limit = 80,
    options: { full?: boolean } = {},
  ): Promise<ActivityEvent[]> {
    const full = options.full === true;
    const agg = this.sessionAggs.get(sessionId);
    if (!agg) return [];
    let handle: fsp.FileHandle;
    try {
      handle = await fsp.open(agg.transcriptPath, "r");
    } catch {
      return [];
    }
    try {
      const { size } = await handle.stat();
      // ponytail: full mode re-reads the whole transcript on each poll; cache by mtime if that gets slow.
      const start = full ? 0 : Math.max(0, size - ACTIVITY_TAIL_BYTES);
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      const lines = buffer.toString("utf8").split("\n");
      if (start > 0) lines.shift(); // first line is likely truncated

      const events: ActivityEvent[] = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        const entry = parseLine(line, { full });
        if (entry?.activity && !entry.isSidechain) events.push(entry.activity);
      }
      return full ? events : events.slice(-limit);
    } finally {
      await handle.close();
    }
  }

  /**
   * Full, untruncated first user prompt of a sub-agent, read on demand from its
   * transcript (the snapshot only carries a 140-char preview). Null when the
   * session, the file or the prompt is missing, or the id is not a plain identifier.
   */
  async subAgentPrompt(
    sessionId: string,
    agentId: string,
  ): Promise<string | null> {
    const agg = this.sessionAggs.get(sessionId);
    if (!agg || !AGENT_ID_RE.test(agentId)) return null;
    const file = path.join(
      this.projectsDir,
      agg.projectSlug,
      sessionId,
      "subagents",
      `agent-${agentId}.jsonl`,
    );
    const stream = createReadStream(file, { encoding: "utf8" });
    const lines = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });
    try {
      for await (const line of lines) {
        const entry = line.trim() ? parseLine(line, { full: true }) : null;
        const brief = leadBrief(entry?.teammateMessages);
        if (brief) return brief; // a teammate's task arrives as the lead's message
        if (
          entry?.activity?.kind === "user" &&
          entry.activity.label === "PROMPT"
        )
          return entry.activity.detail ?? null;
      }
      return null;
    } catch {
      return null; // missing or unreadable transcript
    } finally {
      lines.close();
      stream.destroy();
    }
  }

  private async readNewBytes(file: string): Promise<void> {
    let state = this.files.get(file);
    if (!state) {
      state = this.deriveFileState(file);
      this.files.set(file, state);
    }

    let size: number;
    try {
      ({ size } = await fsp.stat(file));
    } catch {
      return; // deleted between event and read
    }
    if (size < state.offset) {
      state.offset = 0;
      state.remainder = "";
    }
    if (size === state.offset) return;

    const handle = await fsp.open(file, "r");
    let changed = false;
    try {
      const buffer = Buffer.alloc(size - state.offset);
      const { bytesRead } = await handle.read(
        buffer,
        0,
        buffer.length,
        state.offset,
      );
      state.offset += bytesRead;
      const text = state.remainder + buffer.toString("utf8", 0, bytesRead);
      const lines = text.split("\n");
      state.remainder = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const applied = state.subAgentOf
          ? this.applySubAgentLine(line, state)
          : this.applyLine(line, file, state.projectSlug);
        if (applied) changed = true;
      }
    } finally {
      await handle.close();
    }
    if (changed) this.emit("update");
  }

  private applyLine(line: string, file: string, projectSlug: string): boolean {
    const entry = parseLine(line);
    if (!entry?.sessionId) return false;

    let agg = this.sessionAggs.get(entry.sessionId);
    if (!agg) {
      agg = this.newSessionAgg(entry.sessionId, projectSlug, file);
      this.sessionAggs.set(entry.sessionId, agg);
    }

    let changed = false;
    if (agg.missing) {
      agg.missing = false; // transcript reappeared on disk
      changed = true;
    }
    if (entry.cwd) agg.cwd = entry.cwd;
    if (entry.gitBranch && entry.gitBranch !== "HEAD")
      agg.gitBranch = entry.gitBranch;
    if (entry.entrypoint) agg.entrypoint = entry.entrypoint;
    if (entry.timestamp) {
      if (!agg.firstTs || entry.timestamp < agg.firstTs)
        agg.firstTs = entry.timestamp;
      if (!agg.lastTs || entry.timestamp > agg.lastTs) {
        agg.lastTs = entry.timestamp;
        changed = true;
      }
    }
    if (entry.activity && !entry.isSidechain) {
      agg.lastActivity = entry.activity;
      if (entry.activity.kind === "user" && entry.activity.label === "PROMPT") {
        agg.prompts += 1;
        logPrompt(agg, entry.activity);
        agg.recap = undefined; // new turn started: recap is stale
      }
      changed = true;
    }
    if (entry.recap && !entry.isSidechain) {
      agg.recap = { ts: entry.timestamp ?? "", text: entry.recap };
      changed = true;
    }
    const site: UsageSite = { sessionId: entry.sessionId, projectSlug, agg };
    if (this.applyLineUsage(site, entry)) changed = true;
    return changed;
  }

  /**
   * Usage of one transcript line: the executor usage, then each advisor call.
   * Advisor tool calls are counted per block, outside the usage dedupe.
   */
  private applyLineUsage(site: UsageSite, entry: ParsedEntry): boolean {
    const advisorCalls = entry.advisorCalls ?? 0;
    site.agg.advisorCalls += advisorCalls;
    let changed = advisorCalls > 0;
    // '<synthetic>' is Claude Code's placeholder model for internal error messages — no billable usage.
    if (!entry.usage || !entry.model || entry.model === "<synthetic>")
      return changed;
    if (
      this.applyUsage(
        site,
        entry.model,
        entry.timestamp,
        entry.usage,
        entry.dedupeKey,
        "message",
      )
    )
      changed = true;
    entry.advisor?.forEach((advisor, index) => {
      const key =
        entry.dedupeKey === undefined
          ? undefined
          : `${entry.dedupeKey}#advisor${index}`;
      if (
        this.applyUsage(
          site,
          advisor.model,
          entry.timestamp,
          advisor.usage,
          key,
          "advisor",
        )
      )
        changed = true;
    });
    return changed;
  }

  private newSessionAgg(
    sessionId: string,
    projectSlug: string,
    transcriptPath: string,
  ): SessionAgg {
    return {
      sessionId,
      projectSlug,
      transcriptPath,
      models: new Set(),
      prompts: 0,
      promptLog: [],
      usage: emptyUsage(),
      costUSD: 0,
      subAgents: new Map(),
      subAgentCostUSD: 0,
      advisorCalls: 0,
      advisorCostUSD: 0,
      missing: false,
    };
  }

  /** Builds per-file tail state, recognizing sub-agent transcripts by their path. */
  private deriveFileState(file: string): FileState {
    const parentDir = path.basename(path.dirname(file));
    if (parentDir === "subagents") {
      const sessionDir = path.dirname(path.dirname(file)); // {slug}/{sessionId}
      const sessionId = path.basename(sessionDir);
      const projectSlug = path.basename(path.dirname(sessionDir));
      const agentId = path
        .basename(file)
        .replace(/^agent-/, "")
        .replace(/\.jsonl$/, "");
      return {
        offset: 0,
        remainder: "",
        projectSlug,
        subAgentOf: sessionId,
        agentId,
      };
    }
    return { offset: 0, remainder: "", projectSlug: parentDir };
  }

  /** Aggregates one sub-agent transcript line into its parent session. */
  private applySubAgentLine(line: string, state: FileState): boolean {
    const entry = parseLine(line);
    if (!entry || !state.subAgentOf) return false;
    const sessionId = state.subAgentOf;
    const agentId = state.agentId ?? entry.agentId;
    if (!agentId) return false;

    let agg = this.sessionAggs.get(sessionId);
    if (!agg) {
      // Parent transcript not ingested yet — create a shell keyed to its main file.
      const transcriptPath = path.join(
        this.projectsDir,
        state.projectSlug,
        `${sessionId}.jsonl`,
      );
      agg = this.newSessionAgg(sessionId, state.projectSlug, transcriptPath);
      this.sessionAggs.set(sessionId, agg);
    }

    let sub = agg.subAgents.get(agentId);
    if (!sub) {
      sub = { agentId, models: new Set(), usage: emptyUsage(), costUSD: 0 };
      agg.subAgents.set(agentId, sub);
    }

    let changed = false;
    if (entry.attributionAgent && !sub.type) {
      sub.type = entry.attributionAgent;
      changed = true;
    }
    if (entry.timestamp) {
      if (!sub.firstTs || entry.timestamp < sub.firstTs)
        sub.firstTs = entry.timestamp;
      if (!sub.lastTs || entry.timestamp > sub.lastTs)
        sub.lastTs = entry.timestamp;
    }
    // The sub-agent's first user prompt (a teammate's: the lead's message) is the task it was handed.
    const brief = leadBrief(entry.teammateMessages);
    if (!sub.taskPrompt && brief) {
      sub.taskPrompt = snippet(brief);
      changed = true;
    } else if (
      !sub.taskPrompt &&
      entry.activity?.kind === "user" &&
      entry.activity.label === "PROMPT"
    ) {
      sub.taskPrompt = entry.activity.detail;
      changed = true;
    }
    const site: UsageSite = {
      sessionId,
      agentId,
      projectSlug: state.projectSlug,
      agg,
      sub,
    };
    if (this.applyLineUsage(site, entry)) changed = true;
    return changed;
  }

  /**
   * Streamed lines sharing a message.id repeat it, and the last line carries the
   * final usage: a known key with different usage retracts its previous
   * contribution before applying the new one. Returns false when nothing changed.
   */
  private applyUsage(
    site: UsageSite,
    model: string,
    ts: string | undefined,
    usage: UsageTotals,
    dedupeKey: string | undefined,
    kind: UsageKind,
  ): boolean {
    const seen = this.seenUsageFor(site.sessionId);
    const seenKey = seenKeyFor(site, dedupeKey);
    const prev = seenKey ? seen.get(seenKey) : undefined;
    if (prev && prev.model === model && sameUsage(prev.usage, usage))
      return false;
    if (prev) this.adjustSinks(site, prev, -1);

    const next: AppliedUsage = {
      model,
      ts,
      usage,
      costUSD: this.pricing.costUSD(model, usage),
      kind,
    };
    this.adjustSinks(site, next, 1);
    site.agg.models.add(model);
    site.sub?.models.add(model);
    if (seenKey) seen.set(seenKey, next);
    this.emitRequestEvent(
      site.sessionId,
      site.agentId,
      site.projectSlug,
      model,
      ts,
      usage,
      next.costUSD,
      dedupeKey,
      kind,
    );
    return true;
  }

  /** Adds (sign 1) or retracts (sign -1) one contribution from every sink. */
  private adjustSinks(
    site: UsageSite,
    applied: AppliedUsage,
    sign: 1 | -1,
  ): void {
    const usage = sign === 1 ? applied.usage : negateUsage(applied.usage);
    const cost = sign * applied.costUSD;
    const { agg, sub } = site;
    agg.usage = addUsage(agg.usage, usage);
    agg.costUSD += cost;
    if (sub) {
      sub.usage = addUsage(sub.usage, usage);
      sub.costUSD += cost;
      agg.subAgentCostUSD += cost;
    }
    if (applied.kind === "advisor") agg.advisorCostUSD += cost;
    this.bumpHour(applied.ts, usage, cost);
    this.bumpModel(applied.model, usage, cost);
  }

  private seenUsageFor(sessionId: string): Map<string, AppliedUsage> {
    let seen = this.seenUsageKeys.get(sessionId);
    if (!seen) {
      seen = new Map();
      this.seenUsageKeys.set(sessionId, seen);
    }
    return seen;
  }

  private bumpHour(
    timestamp: string | undefined,
    usage: UsageTotals,
    cost: number,
  ): void {
    if (!timestamp || timestamp.length < 13) return;
    const hour = timestamp.slice(0, 13); // "2026-07-13T09" (UTC)
    const bucket = this.hourBuckets.get(hour) ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUSD: 0,
    };
    bucket.inputTokens += usage.inputTokens;
    bucket.outputTokens += usage.outputTokens;
    bucket.cacheReadTokens += usage.cacheReadTokens;
    bucket.cacheWriteTokens +=
      usage.cacheWrite5mTokens + usage.cacheWrite1hTokens;
    bucket.costUSD += cost;
    this.hourBuckets.set(hour, bucket);

    if (this.hourBuckets.size > HOUR_PRUNE_THRESHOLD) {
      const oldest = new Date(Date.now() - HOUR_RETENTION_MS)
        .toISOString()
        .slice(0, 13);
      for (const key of this.hourBuckets.keys()) {
        if (key < oldest) this.hourBuckets.delete(key);
      }
    }
  }

  private bumpModel(model: string, usage: UsageTotals, cost: number): void {
    const bucket = this.modelBuckets.get(model) ?? {
      inputTokens: 0,
      outputTokens: 0,
      costUSD: 0,
    };
    bucket.inputTokens += usage.inputTokens;
    bucket.outputTokens += usage.outputTokens;
    bucket.costUSD += cost;
    this.modelBuckets.set(model, bucket);
  }
}
