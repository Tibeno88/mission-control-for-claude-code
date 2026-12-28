import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildHistory, clampDays } from "../src/history.js";
import { PricingTable } from "../src/pricing.js";
import { TranscriptStore } from "../src/transcripts.js";

const SLUG = "-home-user-projects-demo";
const A = "aaaaaaaa-2222-3333-4444-555555555555";
const B = "bbbbbbbb-2222-3333-4444-555555555555";
// Local noon: day boundaries are local, so build every date in local time.
const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();
const at = (dayOffset: number, hour: number): string =>
  new Date(2026, 5, 15 + dayOffset, hour, 0, 0).toISOString();

function userLine(
  sessionId: string,
  ts: string,
  content: unknown,
  extra: Record<string, unknown> = {},
): string {
  return `${JSON.stringify({
    type: "user",
    sessionId,
    timestamp: ts,
    cwd: "/home/user/projects/demo",
    message: { role: "user", content },
    ...extra,
  })}\n`;
}

describe("history", () => {
  let root: string;
  let store: TranscriptStore;

  const write = (id: string, body: string) =>
    fsp.writeFile(path.join(root, SLUG, `${id}.jsonl`), body);
  const load = async () => {
    store = new TranscriptStore(root, new PricingTable(), 0);
    await store.init();
    return store;
  };

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "cmc-history-"));
    await fsp.mkdir(path.join(root, SLUG), { recursive: true });
  });

  afterEach(async () => {
    await store?.stop();
    await fsp.rm(root, { recursive: true, force: true });
  });

  test("clampDays bounds the period to [1, min(7, scanDays)]", () => {
    expect(clampDays(0, 7)).toBe(1);
    expect(clampDays(-3, 7)).toBe(1);
    expect(clampDays(99, 7)).toBe(7);
    expect(clampDays(Number.NaN, 7)).toBe(1);
    expect(clampDays(5, 3)).toBe(3);
  });

  test("promptLog keeps real prompts only, without duplicates on re-read", async () => {
    await write(
      A,
      userLine(A, at(0, 9), "Corrige le bug de login sur la page d'accueil") +
        userLine(A, at(0, 10), "<system-reminder>x</system-reminder>") +
        userLine(A, at(0, 10), "meta", { isMeta: true }) +
        userLine(A, at(0, 11), "<command-name>/plan</command-name>") +
        userLine(A, at(0, 12), "side", { isSidechain: true }),
    );
    await load();
    expect(store.session(A)?.promptLog).toEqual([
      { ts: at(0, 9), text: "Corrige le bug de login sur la page d'accueil" },
    ]);

    // Truncate + rewrite: offset resets, the same line is parsed again.
    await write(
      A,
      userLine(A, at(0, 9), "Corrige le bug de login sur la page d'accueil"),
    );
    await store.ingest(path.join(root, SLUG, `${A}.jsonl`));
    expect(store.session(A)?.promptLog).toHaveLength(1);
  });

  test("promptLog is capped at 200 entries", async () => {
    let body = "";
    for (let i = 0; i < 205; i++)
      body += userLine(A, new Date(NOW + i * 1000).toISOString(), `prompt ${i}`);
    await write(A, body);
    await load();
    const log = store.session(A)!.promptLog;
    expect(log).toHaveLength(200);
    expect(log[0]?.text).toBe("prompt 5");
  });

  test("window, day split, project grouping and title", async () => {
    await write(
      A,
      userLine(A, at(-1, 22), "ok") +
        userLine(A, at(-1, 23), "Ajoute la vue historique des sessions") +
        userLine(A, at(0, 9), "oui") +
        userLine(A, at(0, 10), "Écris les tests de la vue historique") +
        userLine(A, at(-3, 9), "Trop ancien pour la fenêtre de 2 jours"),
    );
    await write(
      B,
      userLine(B, at(0, 8), "Autre projet, autre travail à faire", {
        cwd: "/home/user/projects/other",
      }),
    );
    await load();

    const h = buildHistory(store, [], 2, 7, NOW);
    expect(h.days).toBe(2);
    expect(h.daysList.map((d) => d.date)).toEqual([
      new Date(at(0, 12)).toLocaleDateString("sv"),
      new Date(at(-1, 12)).toLocaleDateString("sv"),
    ]);
    expect(h.totals).toEqual({ sessions: 2, prompts: 5, projects: 2 });

    const today = h.daysList[0]!;
    expect(today.projects.map((p) => p.project)).toEqual(["demo", "other"]);
    const demo = today.projects[0]!.sessions[0]!;
    expect(demo.promptCount).toBe(2);
    expect(demo.title).toBe("Écris les tests de la vue historique"); // "oui" skipped

    const yesterday = h.daysList[1]!.projects[0]!.sessions[0]!;
    expect(yesterday.title).toBe("Ajoute la vue historique des sessions");
    expect(yesterday.session.sessionId).toBe(A); // same session on both days
  });

  test("days=1 starts at local midnight; empty windows give no days", async () => {
    await write(A, userLine(A, at(-1, 23), "Prompt de la veille au soir ok"));
    await load();
    const h = buildHistory(store, [], 1, 7, NOW);
    expect(h.daysList).toEqual([]);
    expect(h.totals.sessions).toBe(0);
  });
});
