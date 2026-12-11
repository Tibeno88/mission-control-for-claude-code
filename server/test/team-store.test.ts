import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildFleet } from "../src/metrics.js";
import { PricingTable } from "../src/pricing.js";
import { readTeam } from "../src/team.js";
import { TranscriptStore } from "../src/transcripts.js";

const SESSION_ID = "11111111-2222-3333-4444-555555555555";
const SLUG = "-home-user-projects-demo";
const MEMBER_ID = "aqa-5bfb4dde9a0cd7e4";
const CLASSIC_ID = "a1db10a957ad250b3";
const BRIEF = `Tu es QA.\n\n- vérifie le build\n${"x".repeat(300)}\nFIN`;

function row(extra: Record<string, unknown>): string {
  return `${JSON.stringify({
    sessionId: SESSION_ID,
    timestamp: new Date().toISOString(),
    ...extra,
  })}\n`;
}

const envelope = (from: string, body: string, attrs = ""): string =>
  `<teammate-message teammate_id="${from}"${attrs}>\n${body}\n</teammate-message>`;

const leadPrompt = row({
  type: "user",
  uuid: "p1",
  message: { role: "user", content: "lance l'équipe" },
});

const leadHearsQa = row({
  type: "user",
  uuid: "m1",
  message: {
    role: "user",
    content: `Another Claude session sent a message:\n${envelope(
      "qa",
      JSON.stringify({
        type: "idle_notification",
        from: "qa",
        timestamp: "2026-12-10T10:21:48.885Z",
        result: "Passage 1 terminé.",
      }),
      ' color="red"',
    )}`,
  },
});

const memberBrief = row({
  type: "user",
  uuid: "b1",
  isSidechain: true,
  agentId: MEMBER_ID,
  message: {
    role: "user",
    content: envelope("team-lead", BRIEF, ' summary="Brief QA"'),
  },
});

describe("équipe : lecture des transcripts", () => {
  let root: string;
  let transcript: string;
  let subDir: string;
  let store: TranscriptStore;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), "cmc-team-"));
    const dir = path.join(root, SLUG);
    subDir = path.join(dir, SESSION_ID, "subagents");
    await fsp.mkdir(subDir, { recursive: true });
    transcript = path.join(dir, `${SESSION_ID}.jsonl`);
    store = new TranscriptStore(
      root,
      new PricingTable(),
      Date.now() - 86_400_000,
    );
  });

  afterEach(async () => {
    await store.stop();
    await fsp.rm(root, { recursive: true, force: true });
  });

  test("un message de membre ne compte pas comme un prompt", async () => {
    await fsp.writeFile(transcript, leadPrompt + leadHearsQa);
    await store.init();
    expect(store.sessions()[0]?.prompts).toBe(1);
  });

  test("la consigne du lead devient le taskPrompt du membre", async () => {
    await fsp.writeFile(transcript, leadPrompt);
    await fsp.writeFile(
      path.join(subDir, `agent-${MEMBER_ID}.jsonl`),
      memberBrief,
    );
    await store.init();
    const sub = store.sessions()[0]?.subAgents.get(MEMBER_ID);
    expect(sub?.taskPrompt?.startsWith("Tu es QA.")).toBe(true);
    expect(sub!.taskPrompt!.length).toBeLessThan(BRIEF.length);
  });

  test("subAgentPrompt renvoie la consigne complète d'un membre", async () => {
    await fsp.writeFile(transcript, leadPrompt);
    await fsp.writeFile(
      path.join(subDir, `agent-${MEMBER_ID}.jsonl`),
      memberBrief,
    );
    await store.init();
    await expect(store.subAgentPrompt(SESSION_ID, MEMBER_ID)).resolves.toBe(
      BRIEF,
    );
  });

  test("le snapshot nomme les membres, pas les sous-agents classiques", async () => {
    await fsp.writeFile(transcript, leadPrompt);
    await fsp.writeFile(
      path.join(subDir, `agent-${MEMBER_ID}.jsonl`),
      memberBrief,
    );
    await fsp.writeFile(
      path.join(subDir, `agent-${CLASSIC_ID}.jsonl`),
      row({
        type: "user",
        isSidechain: true,
        agentId: CLASSIC_ID,
        message: { role: "user", content: "explore" },
      }),
    );
    await store.init();
    expect(buildFleet([], store)[0]?.teamMembers).toEqual(["qa"]);
  });

  test("un membre relancé sous le même nom n'apparaît qu'une fois", async () => {
    await fsp.writeFile(transcript, leadPrompt);
    await fsp.writeFile(path.join(subDir, `agent-${MEMBER_ID}.jsonl`), memberBrief);
    await fsp.writeFile(
      path.join(subDir, "agent-aqa-0123456789abcdef.jsonl"),
      memberBrief.replace(MEMBER_ID, "aqa-0123456789abcdef"),
    );
    await store.init();
    expect(buildFleet([], store)[0]?.teamMembers).toEqual(["qa"]);
  });

  test("le snapshot n'a pas de teamMembers sans équipe", async () => {
    await fsp.writeFile(transcript, leadPrompt);
    await store.init();
    expect(buildFleet([], store)[0]?.teamMembers).toBeUndefined();
  });

  test("readTeam fusionne le lead et les fichiers des membres", async () => {
    await fsp.writeFile(transcript, leadPrompt + leadHearsQa);
    await fsp.writeFile(
      path.join(subDir, `agent-${MEMBER_ID}.jsonl`),
      memberBrief,
    );
    const team = await readTeam(transcript, SESSION_ID);
    expect(team.members.map((m) => m.name)).toEqual(["team-lead", "qa"]);
    expect(
      team.messages.map((m) => `${m.from}>${m.to}:${m.kind}`).sort(),
    ).toEqual(["qa>team-lead:idle", "team-lead>qa:received"]);
  });

  test("readTeam ignore les sous-agents classiques", async () => {
    await fsp.writeFile(transcript, leadPrompt);
    await fsp.writeFile(
      path.join(subDir, `agent-${CLASSIC_ID}.jsonl`),
      row({
        type: "user",
        isSidechain: true,
        agentId: CLASSIC_ID,
        message: { role: "user", content: envelope("team-lead", "x") },
      }),
    );
    const team = await readTeam(transcript, SESSION_ID);
    expect(team).toEqual({ members: [], messages: [] });
  });

  test("readTeam fonctionne sans dossier subagents et sans transcript", async () => {
    await fsp.rm(path.join(root, SLUG, SESSION_ID), { recursive: true });
    await expect(readTeam(transcript, SESSION_ID)).resolves.toEqual({
      members: [],
      messages: [],
    });
  });
});
