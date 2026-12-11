/**
 * Words written for an agent, never for the person: the tags Mako, a harness or a model wraps around what it tells
 * the agent (`<system-reminder>`, OpenCode's `<fork-notice>`, Mako's own `<mako-…>`), and the bracketed lines Mako
 * heads its messages to agents with (`[mako · …]`). One rule for every transcript, so desktop, web, phone and a shared
 * page read the same: what a turn's history carries for its model doesn't reach the person as raw markup.
 */

/** Tags harnesses and Mako put around what they tell the agent, by name; any `mako-…` or `mako_…` tag is one too. */
const INTERNAL_TAGS = new Set([
  "skill", "rules", "available_skills", "recommended_plugins", "environment_context", "user_instructions", "system_info",
  "system_instruction", "app-context", "multi_agent_mode", "additional_metadata", "task-notification", "command-name",
  "command-message", "local-command", "system-reminder", "turn_aborted", "codex_internal_context", "fork-notice",
])

/** Whether a tag of this name wraps words for the agent: a known one, or any of Mako's own. */
export function isInternalTag(name: string): boolean {
  const lower = name.toLowerCase()
  return INTERNAL_TAGS.has(lower) || /^mako[-_]/.test(lower)
}

/** A tag block at the text's start: its name, and the text after it. Attributes may quote a `>`. */
const LEADING_BLOCK = /^\s*<([A-Za-z][\w-]*)(?:\s(?:[^>"]|"[^"]*")*)?>[\s\S]*?<\/\1>/

/** A `[mako · …]` line, Mako's heading on what it tells an agent. */
const MAKO_LINE = /^\s*\[mako · [^\]\n]*\]/

/** The text without the blocks of words for the agent it starts with, and without the space after them. */
export function withoutInternalEnvelopes(text: string): string {
  let body = text
  for (let block = LEADING_BLOCK.exec(body); block && isInternalTag(block[1]!); block = LEADING_BLOCK.exec(body)) body = body.slice(block[0].length)
  return body === text ? text : body.trimStart()
}

/**
 * Whether the text opens with a harness's tag of words for the agent, closed or not: a message that does was never the
 * person's. Mako writes its own tags whole, so an unclosed `<mako-…>` is something the person typed.
 */
export function startsInternal(text: string): boolean {
  const name = /^\s*<([A-Za-z][\w-]*)[\s>]/.exec(text)?.[1]
  return name !== undefined && INTERNAL_TAGS.has(name.toLowerCase())
}

/**
 * Whether a message a harness wrote itself (never the person) is only words for its model: nothing but tag blocks,
 * or Mako's bracketed lines. A harness's own tag is told apart from prose by its shape, a compound name
 * (`<fork-notice>`, `<plan_mode>`), so one it adds later is covered before anyone lists it.
 */
export function onlyForTheAgent(text: string | undefined): boolean {
  let body = (text ?? "").trim()
  if (!body) return false
  for (;;) {
    const line = MAKO_LINE.exec(body)
    if (line) {
      body = body.slice(line[0].length).trim()
    } else {
      const block = LEADING_BLOCK.exec(body)
      if (!block || !(isInternalTag(block[1]!) || /[-_]/.test(block[1]!))) return false
      body = body.slice(block[0].length).trim()
    }
    if (!body) return true
  }
}
