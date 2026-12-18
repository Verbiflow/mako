import { z } from "zod"
import { CodexRolloutUsage, codexTokens } from "@mako/sessions/harnesses"
import { OneShotError, type OneShotCapability } from "../one-shot.js"

/** Codex's own words for its small models, the cheapest first; a catalog without one gets its first model. */
const SMALL = /-(?:luna|nano|mini)$/
/** What's asked when nothing of the account's catalog is held yet. */
const FALLBACK_MODEL = "gpt-6-luna"

/** The events of `codex exec --json` this reads: a finished item, and the turn's end with its tokens or its failure. */
const ExecEvent = z.lazy(() => z.object({
  type: z.string(),
  item: z.object({ type: z.string(), text: z.string() }).partial().optional(),
  usage: CodexRolloutUsage.optional(),
}))

/**
 * `codex exec` without the person's config or rules (so none of their MCP servers start), ephemeral, read-only, at
 * low effort on the account's smallest model, Mako's instructions as developer instructions and the material on its
 * standard input. Its JSON events carry the reply (`item.completed`, an `agent_message`) and the turn's tokens
 * (`turn.completed`).
 */
export const codexOneShot: OneShotCapability = {
  provider: "codex",
  via: "`codex exec --ephemeral --ignore-user-config --ignore-rules --sandbox read-only --json` at low effort on the account's smallest model, its `turn.completed` read for the tokens.",
  model: (catalog) => catalog.find((model) => SMALL.test(model.id))?.id ?? catalog[0]?.id ?? FALLBACK_MODEL,
  command: (request, model) => ({
    command: "codex",
    args: [
      "exec",
      "--ephemeral",
      "--ignore-user-config",
      "--ignore-rules",
      "--skip-git-repo-check",
      "--sandbox", "read-only",
      "--json",
      "--model", model,
      "-c", "model_reasoning_effort=\"low\"",
      // A TOML basic string: JSON's escapes are TOML's.
      "-c", `developer_instructions=${JSON.stringify(request.instructions)}`,
      "-",
    ],
    stdin: request.prompt,
  }),
  read(stdout, model) {
    let text: string | undefined
    let tokens: ReturnType<typeof codexTokens> | undefined
    let failed = false
    for (const line of stdout.split("\n")) {
      if (!line.trim()) continue
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        continue
      }
      const event = ExecEvent.safeParse(raw).data
      if (event?.type === "item.completed" && event.item?.type === "agent_message" && event.item.text !== undefined) text = event.item.text
      else if (event?.type === "turn.completed" && event.usage) tokens = codexTokens(event.usage)
      else if (event?.type === "turn.failed" || event?.type === "error") failed = true
    }
    if (text === undefined) throw new OneShotError(failed ? "refused" : "unreadable")
    return { text, model, ...(tokens && { tokens }) }
  },
}
