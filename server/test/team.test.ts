import { describe, expect, test } from "vitest";
import { parseLine } from "../src/jsonl.js";
import {
  buildTimeline,
  collectTeam,
  memberName,
  type TeamSource,
} from "../src/team.js";
import type { AgentMessage } from "../src/types.js";

const SID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const LEAD = "team-lead";

/** Forme réelle : <teammate-message teammate_id="…" [color] [summary]>corps</teammate-message>. */
function envelope(from: string, body: string, attrs = ""): string {
  return `<teammate-message teammate_id="${from}"${attrs}>\n${body}\n</teammate-message>`;
}

/** Ligne du transcript du lead : le message d'un membre arrive préfixé. */
function leadReceives(
  uuid: string,
  ts: string,
  ...envelopes: string[]
): string {
  return JSON.stringify({
    type: "user",
    uuid,
    timestamp: ts,
    sessionId: SID,
    isSidechain: false,
    message: {
      role: "user",
      content: `Another Claude session sent a message:\n${envelopes.join("\n")}`,
    },
  });
}

/** Ligne du transcript d'un membre : l'enveloppe seule, sans préfixe. */
function memberReceives(
  agentId: string,
  uuid: string,
  ts: string,
  from: string,
  body: string,
  summary?: string,
): string {
  return JSON.stringify({
    type: "user",
    uuid,
    timestamp: ts,
    sessionId: SID,
    isSidechain: true,
    agentId,
    message: {
      role: "user",
      content: envelope(from, body, summary ? ` summary="${summary}"` : ""),
    },
  });
}

function sendMessage(
  toolId: string,
  ts: string,
  input: { to: string; message: string; summary?: string },
  agentId?: string,
): string {
  return JSON.stringify({
    type: "assistant",
    uuid: `u-${toolId}`,
    timestamp: ts,
    sessionId: SID,
    isSidechain: agentId !== undefined,
    agentId,
    message: {
      id: `msg_${toolId}`,
      model: "claude-sonnet-5-5",
      content: [{ type: "tool_use", id: toolId, name: "SendMessage", input }],
    },
  });
}

function idleEnvelope(
  from: string,
  ts: string,
  result: string,
  color: string,
): string {
  const body = JSON.stringify({
    type: "idle_notification",
    from,
    timestamp: ts,
    idleReason: "available",
    result,
  });
  return envelope(from, body, ` color="${color}"`);
}

describe("memberName", () => {
  test("extrait le nom d'un membre nommé depuis son agentId", () => {
    expect(memberName("afrontend-dev-67804e56b9cde4ed")).toBe("frontend-dev");
    expect(memberName("acode-review-3814545effeb81d4")).toBe("code-review");
  });

  test("renvoie undefined pour un sous-agent classique (hex seul)", () => {
    expect(memberName("ae92a0cccac4cbf52")).toBeUndefined();
  });
});

describe("parseLine : messages d'équipe", () => {
  test("classe un message de membre comme TEAMMATE et non comme PROMPT", () => {
    const entry = parseLine(
      leadReceives(
        "u1",
        "2026-12-10T09:40:00.000Z",
        envelope("qa", "rapport", ' color="red" summary="Passage 1"'),
      ),
    );
    expect(entry?.activity).toMatchObject({ kind: "user", label: "TEAMMATE" });
    expect(entry?.activity?.detail).toContain("qa");
  });

  test("expose les enveloppes (from, color, summary, body)", () => {
    const entry = parseLine(
      leadReceives(
        "u1",
        "2026-12-10T09:40:00.000Z",
        envelope("qa", "rapport", ' color="red" summary="Passage 1"'),
      ),
    );
    expect(entry?.teammateMessages).toEqual([
      { from: "qa", color: "red", summary: "Passage 1", body: "rapport" },
    ]);
  });

  test("lit la consigne d'un membre (balise seule) au lieu de l'ignorer", () => {
    const entry = parseLine(
      memberReceives(
        "aqa-5bfb4dde9a0cd7e4",
        "u2",
        "2026-12-10T09:38:21.250Z",
        LEAD,
        "Tu es QA.",
        "Brief QA",
      ),
    );
    expect(entry?.teammateMessages).toEqual([
      { from: LEAD, summary: "Brief QA", body: "Tu es QA." },
    ]);
    expect(entry?.activity?.label).toBe("TEAMMATE");
  });

  test("expose les SendMessage et met le destinataire dans le détail", () => {
    const entry = parseLine(
      sendMessage("toolu_1", "2026-12-10T10:00:00.000Z", {
        to: "backlog-i18n",
        message: "Traduis aussi le modal.",
        summary: "Traduire le modal",
      }),
    );
    expect(entry?.sentMessages).toEqual([
      {
        toolId: "toolu_1",
        to: "backlog-i18n",
        message: "Traduis aussi le modal.",
        summary: "Traduire le modal",
      },
    ]);
    expect(entry?.activity?.detail).toContain("backlog-i18n");
  });

  test("ignore un SendMessage sans destinataire ou sans texte", () => {
    const entry = parseLine(
      sendMessage("toolu_2", "2026-12-10T10:00:00.000Z", {
        to: "",
        message: "x",
      }),
    );
    expect(entry?.sentMessages).toBeUndefined();
  });
});

describe("collectTeam", () => {
  const lead = (...lines: string[]): TeamSource => ({ owner: LEAD, lines });
  const member = (owner: string, ...lines: string[]): TeamSource => ({
    owner,
    lines,
  });

  test("restitue une consigne du lead vers un membre", () => {
    const { messages } = collectTeam([
      member(
        "qa",
        memberReceives(
          "aqa-5bfb4dde9a0cd7e4",
          "u1",
          "2026-12-10T09:38:21.250Z",
          LEAD,
          "Tu es QA.",
          "Brief QA",
        ),
      ),
    ]);
    expect(messages).toEqual([
      {
        id: "qa|u1#0#team-lead",
        ts: "2026-12-10T09:38:21.250Z",
        from: LEAD,
        to: "qa",
        kind: "received",
        summary: "Brief QA",
        text: "Tu es QA.",
      },
    ]);
  });

  test("place une fin de tâche à son horodatage interne, pas à celui de la ligne", () => {
    const { messages } = collectTeam([
      lead(
        leadReceives(
          "u1",
          "2026-12-10T09:43:06.352Z",
          idleEnvelope(
            "security-audit",
            "2026-12-10T09:41:11.588Z",
            "Audit terminé.",
            "purple",
          ),
        ),
      ),
    ]);
    expect(messages).toEqual([
      {
        id: "team-lead|u1#0#security-audit",
        ts: "2026-12-10T09:41:11.588Z",
        from: "security-audit",
        to: LEAD,
        kind: "idle",
        text: "Audit terminé.",
      },
    ]);
  });

  test("relève les membres avec leur couleur, lead en tête", () => {
    const { members } = collectTeam([
      lead(
        leadReceives(
          "u1",
          "2026-12-10T09:40:00.000Z",
          idleEnvelope("backend-dev", "2026-12-10T09:39:49.000Z", "ok", "blue"),
        ),
      ),
    ]);
    expect(members).toEqual([
      { name: LEAD },
      { name: "backend-dev", color: "blue" },
    ]);
  });

  test("fusionne un SendMessage et sa réception, quel que soit l'ordre des sources", () => {
    const send = sendMessage("toolu_1", "2026-12-10T10:00:00.000Z", {
      to: "backlog-i18n",
      message: "Traduis aussi le modal.",
      summary: "Traduire le modal",
    });
    const receive = memberReceives(
      "abacklog-i18n-0a9e6a1936889785",
      "u9",
      "2026-12-10T10:00:02.000Z",
      LEAD,
      "Traduis aussi le modal.",
      "Traduire le modal",
    );
    const a = collectTeam([lead(send), member("backlog-i18n", receive)]);
    const b = collectTeam([member("backlog-i18n", receive), lead(send)]);
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0]).toMatchObject({
      ts: "2026-12-10T10:00:00.000Z",
      from: LEAD,
      to: "backlog-i18n",
      kind: "send",
      text: "Traduis aussi le modal.",
    });
    expect(b.messages).toEqual(a.messages);
  });

  test("dédoublonne les lignes répétées (tool_use et uuid identiques)", () => {
    const send = sendMessage("toolu_1", "2026-12-10T10:00:00.000Z", {
      to: "qa",
      message: "Vas-y.",
    });
    const idle = leadReceives(
      "u1",
      "2026-12-10T10:05:00.000Z",
      idleEnvelope("qa", "2026-12-10T10:04:59.000Z", "fini", "red"),
    );
    const { messages } = collectTeam([lead(send, send, idle, idle)]);
    expect(messages.map((m) => m.kind)).toEqual(["send", "idle"]);
  });

  test("ne fusionne pas deux textes identiques éloignés dans le temps", () => {
    const { messages } = collectTeam([
      lead(
        sendMessage("toolu_1", "2026-12-10T10:00:00.000Z", {
          to: "qa",
          message: "OK",
        }),
        sendMessage("toolu_2", "2026-12-10T11:00:00.000Z", {
          to: "qa",
          message: "OK",
        }),
      ),
      member(
        "qa",
        memberReceives(
          "aqa-5bfb4dde9a0cd7e4",
          "u1",
          "2026-12-10T10:00:01.000Z",
          LEAD,
          "OK",
        ),
        memberReceives(
          "aqa-5bfb4dde9a0cd7e4",
          "u2",
          "2026-12-10T11:00:01.000Z",
          LEAD,
          "OK",
        ),
      ),
    ]);
    expect(messages).toHaveLength(2);
  });

  test("restitue un échange direct entre deux membres (forme supposée)", () => {
    const { messages } = collectTeam([
      member(
        "code-review",
        sendMessage(
          "toolu_7",
          "2026-12-10T09:44:00.000Z",
          { to: "frontend-dev", message: "Renomme ce prop." },
          "acode-review-3814545effeb81d4",
        ),
      ),
      member(
        "frontend-dev",
        memberReceives(
          "afrontend-dev-67804e56b9cde4ed",
          "u3",
          "2026-12-10T09:44:01.000Z",
          "code-review",
          "Renomme ce prop.",
        ),
      ),
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      from: "code-review",
      to: "frontend-dev",
      kind: "send",
    });
  });

  test("traite « main » comme le lead pour apparier l'envoi et la réception", () => {
    const { messages } = collectTeam([
      member(
        "code-review",
        sendMessage(
          "toolu_8",
          "2026-12-10T09:43:00.000Z",
          { to: "main", message: "Revue terminée." },
          "acode-review-3814545effeb81d4",
        ),
      ),
      lead(
        leadReceives(
          "u4",
          "2026-12-10T09:43:06.000Z",
          envelope("code-review", "Revue terminée.", ' color="yellow"'),
        ),
      ),
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      from: "code-review",
      to: LEAD,
      kind: "send",
    });
  });

  test("ignore le suffixe [ref] du destinataire pour apparier l'envoi", () => {
    const { messages } = collectTeam([
      lead(
        sendMessage("toolu_r", "2026-12-10T10:00:00.000Z", {
          to: "qa [3fa9c1]",
          message: "Vas-y.",
        }),
      ),
      member(
        "qa",
        memberReceives("aqa-5bfb4dde9a0cd7e4", "u1", "2026-12-10T10:00:01.000Z", LEAD, "Vas-y."),
      ),
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ to: "qa", kind: "send" });
  });

  test("marque un message de protocole au lieu de l'afficher comme une consigne", () => {
    const { messages } = collectTeam([
      member(
        "qa",
        memberReceives(
          "aqa-5bfb4dde9a0cd7e4",
          "u1",
          "2026-12-10T10:30:00.000Z",
          LEAD,
          JSON.stringify({ type: "shutdown_request", reason: "terminé" }),
        ),
      ),
    ]);
    expect(messages[0]).toMatchObject({ kind: "received", protocol: "shutdown_request" });
  });

  test("apparie une consigne lue tardivement, après une longue tâche", () => {
    const { messages } = collectTeam([
      lead(
        sendMessage("toolu_l", "2026-12-10T10:00:00.000Z", { to: "qa", message: "Passage 2." }),
      ),
      member(
        "qa",
        memberReceives("aqa-5bfb4dde9a0cd7e4", "u1", "2026-12-10T10:20:00.000Z", LEAD, "Passage 2."),
      ),
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.kind).toBe("send");
  });

  test("donne un id unique à deux envois d'une même ligne, stable d'un appel à l'autre", () => {
    const twoCalls = JSON.stringify({
      type: "assistant",
      uuid: "ua",
      timestamp: "2026-12-10T10:00:00.000Z",
      sessionId: SID,
      message: {
        id: "msg_two",
        content: [
          { type: "tool_use", id: "toolu_a", name: "SendMessage", input: { to: "qa", message: "Un." } },
          { type: "tool_use", id: "toolu_b", name: "SendMessage", input: { to: "qa", message: "Deux." } },
        ],
      },
    });
    const first = collectTeam([lead(twoCalls)]).messages;
    const second = collectTeam([lead(twoCalls)]).messages;
    expect(new Set(first.map((m) => m.id)).size).toBe(2);
    expect(second.map((m) => m.id)).toEqual(first.map((m) => m.id));
  });

  test("ignore une ligne sans horodatage : elle ne peut pas être placée sur la frise", () => {
    const { messages } = collectTeam([
      lead(sendMessage("toolu_n", "", { to: "qa", message: "Sans date." })),
    ]);
    expect(messages).toEqual([]);
  });

  test("un SendMessage vers un sous-agent classique ne prouve pas une équipe", () => {
    const { members, messages } = collectTeam([
      lead(
        sendMessage("toolu_9", "2026-12-10T09:00:00.000Z", {
          to: "ae92a0cccac4cbf52",
          message: "Continue.",
        }),
      ),
    ]);
    expect(members).toEqual([]);
    expect(messages).toHaveLength(1);
  });

  test("trie les messages par horodatage croissant", () => {
    const { messages } = collectTeam([
      lead(
        sendMessage("toolu_b", "2026-12-10T10:30:00.000Z", {
          to: "qa",
          message: "B",
        }),
        sendMessage("toolu_a", "2026-12-10T10:00:00.000Z", {
          to: "qa",
          message: "A",
        }),
      ),
    ]);
    expect(messages.map((m) => m.text)).toEqual(["A", "B"]);
  });
});

describe("buildTimeline", () => {
  const msg = (
    ts: string,
    from: string,
    to: string,
    kind: AgentMessage["kind"],
  ): AgentMessage => ({ id: `${ts}|${from}|${to}`, ts, from, to, kind, text: "x" });
  const members = [{ name: LEAD }, { name: "qa", color: "red" }];

  test("le lead occupe tout l'intervalle, du premier au dernier message", () => {
    const timeline = buildTimeline({
      members,
      messages: [
        msg("2026-12-10T09:00:00.000Z", LEAD, "qa", "received"),
        msg("2026-12-10T09:10:00.000Z", "qa", LEAD, "idle"),
      ],
    });
    expect(timeline.start).toBe("2026-12-10T09:00:00.000Z");
    expect(timeline.end).toBe("2026-12-10T09:10:00.000Z");
    expect(timeline.lanes[0]).toEqual({
      name: LEAD,
      segments: [{ from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:10:00.000Z" }],
    });
  });

  test("un membre est actif de la consigne à sa fin de tâche, puis de nouveau après une relance", () => {
    const timeline = buildTimeline({
      members,
      messages: [
        msg("2026-12-10T09:00:00.000Z", LEAD, "qa", "received"),
        msg("2026-12-10T09:02:00.000Z", "qa", LEAD, "idle"),
        msg("2026-12-10T09:05:00.000Z", LEAD, "qa", "send"),
        msg("2026-12-10T09:08:00.000Z", "qa", LEAD, "idle"),
      ],
    });
    expect(timeline.lanes[1]).toEqual({
      name: "qa",
      color: "red",
      segments: [
        { from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:02:00.000Z" },
        { from: "2026-12-10T09:05:00.000Z", to: "2026-12-10T09:08:00.000Z" },
      ],
    });
  });

  test("sans fin de tâche, le segment reste ouvert jusqu'à la fin de l'intervalle", () => {
    const timeline = buildTimeline({
      members,
      messages: [
        msg("2026-12-10T09:00:00.000Z", LEAD, "qa", "received"),
        msg("2026-12-10T09:07:00.000Z", LEAD, "qa", "send"),
      ],
    });
    expect(timeline.lanes[1]?.segments).toEqual([
      { from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:07:00.000Z", open: true },
    ]);
  });

  test("un message à un membre déjà actif ne crée pas de segment qui se chevauche", () => {
    const timeline = buildTimeline({
      members,
      messages: [
        msg("2026-12-10T09:00:00.000Z", LEAD, "qa", "received"),
        msg("2026-12-10T09:01:00.000Z", LEAD, "qa", "send"),
        msg("2026-12-10T09:02:00.000Z", "qa", LEAD, "idle"),
      ],
    });
    expect(timeline.lanes[1]?.segments).toHaveLength(1);
  });

  test("un message reçu pendant une tâche donne un second segment après la fin de tâche", () => {
    const timeline = buildTimeline({
      members,
      messages: [
        msg("2026-12-10T09:00:00.000Z", LEAD, "qa", "received"),
        msg("2026-12-10T09:02:00.000Z", LEAD, "qa", "send"),
        msg("2026-12-10T09:05:00.000Z", "qa", LEAD, "idle"),
        msg("2026-12-10T09:09:00.000Z", "qa", LEAD, "idle"),
      ],
    });
    expect(timeline.lanes[1]?.segments).toEqual([
      { from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:05:00.000Z" },
      { from: "2026-12-10T09:05:00.000Z", to: "2026-12-10T09:09:00.000Z" },
    ]);
  });

  test("la suite d'un message en file n'est jamais affichée comme ouverte", () => {
    const timeline = buildTimeline({
      members,
      messages: [
        msg("2026-12-10T09:00:00.000Z", LEAD, "qa", "received"),
        msg("2026-12-10T09:02:00.000Z", LEAD, "qa", "send"),
        msg("2026-12-10T09:05:00.000Z", "qa", LEAD, "idle"),
      ],
    });
    expect(timeline.lanes[1]?.segments).toEqual([
      { from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:05:00.000Z" },
    ]);
  });

  test("un message de protocole n'ouvre pas de segment actif", () => {
    const shutdown: AgentMessage = {
      id: "p1",
      ts: "2026-12-10T09:10:00.000Z",
      from: LEAD,
      to: "qa",
      kind: "received",
      protocol: "shutdown_request",
      text: "{}",
    };
    const timeline = buildTimeline({
      members,
      messages: [
        msg("2026-12-10T09:00:00.000Z", LEAD, "qa", "received"),
        msg("2026-12-10T09:05:00.000Z", "qa", LEAD, "idle"),
        shutdown,
      ],
    });
    expect(timeline.lanes[1]?.segments).toEqual([
      { from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:05:00.000Z" },
    ]);
  });

  test("sans équipe, aucun couloir", () => {
    expect(buildTimeline({ members: [], messages: [] }).lanes).toEqual([]);
  });
});

describe("agent en cours", () => {
  test("sa bande va jusqu'à sa dernière activité, même sans rapport", () => {
    const agentId = "aqa-0123456789abcdef";
    const working = JSON.stringify({
      type: "assistant",
      uuid: "u2",
      timestamp: "2026-12-10T09:03:00.000Z",
      sessionId: SID,
      isSidechain: true,
      agentId,
      message: { role: "assistant", content: [{ type: "text", text: "..." }] },
    });
    const brief = memberReceives(agentId, "u1", "2026-12-10T09:00:00.000Z", LEAD, "teste");

    const timeline = buildTimeline(
      collectTeam([{ owner: "qa", lines: [brief, working] }]),
    );

    const span = { from: "2026-12-10T09:00:00.000Z", to: "2026-12-10T09:03:00.000Z" };
    expect(timeline.lanes[1]?.segments).toEqual([{ ...span, open: true }]);
    expect(timeline.lanes[0]?.segments).toEqual([span]);
    expect(timeline.end).toBe(span.to);
  });
});

describe("message absorbé en cours de tour", () => {
  test("la consigne suivante n'étire pas une bande sur le temps mort", () => {
    const at = (time: string) => `2026-12-10T${time}:00.000Z`;
    const to = (time: string): AgentMessage => ({
      id: time, ts: at(time), from: LEAD, to: "qa", kind: "received", text: "t",
    });
    const report = (time: string): AgentMessage => ({
      id: time, ts: at(time), from: "qa", to: LEAD, kind: "idle", text: "r",
    });

    const timeline = buildTimeline({
      members: [{ name: LEAD }, { name: "qa" }],
      messages: [to("00:00"), to("00:05"), report("00:10"), to("10:00"), report("10:10")],
    });

    expect(timeline.lanes[1]?.segments).toEqual([
      { from: at("00:00"), to: at("00:10") },
      { from: at("10:00"), to: at("10:10") },
    ]);
  });
});
