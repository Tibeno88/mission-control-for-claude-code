/** Name of the team lead as it appears in `teammate_id` attributes. */
export const LEAD = "team-lead";

/** Sent by Claude Code ahead of a teammate envelope in the lead's own transcript. */
const LEAD_PREFIX = "Another Claude session sent a message:";

/** Named teammates have `agent-a<name>-<16 hex>.jsonl`; classic sub-agents are `a<16 hex>`. */
const MEMBER_ID_RE = /^a(.+)-[0-9a-f]{16}$/;

const ENVELOPE_RE =
  /<teammate-message\s+([^>]*)>\n?([\s\S]*?)\n?<\/teammate-message>/g;
const ATTR_RE = /(\w+)="([^"]*)"/g;

/** One `<teammate-message teammate_id="…">body</teammate-message>` received by an agent. */
export interface TeammateEnvelope {
  from: string;
  color?: string;
  summary?: string;
  body: string;
}

/** One `SendMessage` tool call made by an agent. */
export interface SentMessage {
  toolId: string;
  to: string;
  message: string;
  summary?: string;
}

/** Teammate name from a sub-agent id; undefined for a classic (unnamed) sub-agent. */
export function memberName(agentId: string): string | undefined {
  return MEMBER_ID_RE.exec(agentId)?.[1];
}

/**
 * Envelopes of a user message. Only text that *starts* as an envelope counts, so
 * a prompt that merely quotes the tag is not mistaken for a teammate message.
 * shortcut: HTML entities in attributes are not decoded, upgrade if summaries show `&quot;`.
 */
export function parseTeammateMessages(text: string): TeammateEnvelope[] {
  const head = text.trimStart();
  if (!head.startsWith("<teammate-message") && !head.startsWith(LEAD_PREFIX))
    return [];
  const envelopes: TeammateEnvelope[] = [];
  for (const match of text.matchAll(ENVELOPE_RE)) {
    const attrs = new Map<string, string>();
    for (const attr of (match[1] ?? "").matchAll(ATTR_RE))
      if (attr[1] && attr[2] !== undefined) attrs.set(attr[1], attr[2]);
    const from = attrs.get("teammate_id");
    if (!from) continue;
    const color = attrs.get("color");
    const summary = attrs.get("summary");
    envelopes.push({
      from,
      ...(color ? { color } : {}),
      ...(summary ? { summary } : {}),
      body: (match[2] ?? "").trim(),
    });
  }
  return envelopes;
}

/** Body of the first message the lead sent: the task a teammate was handed. */
export function leadBrief(envelopes?: TeammateEnvelope[]): string | undefined {
  return envelopes?.find((envelope) => envelope.from === LEAD)?.body;
}
