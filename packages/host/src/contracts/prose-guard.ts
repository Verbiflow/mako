/**
 * Whether a change to what an agent can run (an MCP server, a skill, a hook, an automation) is the person's or comes
 * from words stored for agents to read. A lesson, a skill or an automation's prompt is prose anyone who could write
 * it can make an agent follow; installing what it names on its say-so turns a saved sentence into running code. So a
 * change whose names appear in stored prose, but not in the person's own words this turn nor in a standing rule they
 * set, waits for the person: their message in a later turn answers it. An automation's own turn has nobody's words.
 * Only these types load with the host: what decides (`prose-check.ts`) loads at the first change a tool asks about.
 */

/** Where the prose an agent read came from. */
export type ProseSource = "memory" | "skill" | "automation"

export interface Prose {
  source: ProseSource
  text: string
}

/** What a Thread reads as standing that the guard weighs: the person's own rules, and the lessons kept for it. */
export interface ProseReads {
  rules: readonly string[]
  memories: readonly string[]
}

/**
 * A change a tool is about to make at once, by what identifies it in prose: its own names, said whole (a server's or a
 * skill's name, an automation's id and name); what it runs, by its words (a command and its arguments, an address);
 * and the addresses its text sends to (a skill's body).
 */
export interface GuardedChange {
  kind: "mcp" | "skill" | "hook" | "automation"
  /** The same change asked again matches it: the tool's own key for what it would write. */
  key: string
  names: string[]
  runs?: readonly string[]
  text?: string
}

export type GuardVerdict =
  | { ok: true }
  | { ok: false; source: ProseSource | "automation-turn"; name?: string; why: string }

