import { z } from "zod"
import { exclusiveTokens } from "@mako/sessions/harnesses"
import { OneShotError, type OneShotCapability } from "../one-shot.js"
import { claudeRuntime } from "./runtime.js"

/** Claude Code's alias for its smallest model, which it resolves for the account itself. */
const SMALL_MODEL = "haiku"

const ResultSchema = z.lazy(() => z.object({
  type: z.literal("result"),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  usage: z.object({
    input_tokens: z.number().optional(),
    cache_read_input_tokens: z.number().optional(),
    cache_creation_input_tokens: z.number().optional(),
    output_tokens: z.number().optional(),
  }).optional(),
  /** By the model's full id: the one that answered. */
  modelUsage: z.record(z.string(), z.unknown()).optional(),
}))

/**
 * `claude -p` with no tools, no session kept, no setting, MCP server or slash command of the person's, and Mako's
 * instructions as the whole system prompt, on the account's sign-in. Its JSON result carries the reply and its tokens.
 */
export const claudeOneShot: OneShotCapability = {
  provider: "claude",
  via: "`claude -p` on Haiku with `--tools \"\"`, `--no-session-persistence`, `--setting-sources \"\"` and `--strict-mcp-config`, its JSON result read for the reply and its tokens.",
  model: () => SMALL_MODEL,
  command: (request, model) => ({
    command: claudeRuntime()?.executable ?? "claude",
    args: [
      "-p",
      "--model", model,
      "--tools", "",
      "--no-session-persistence",
      "--setting-sources", "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--output-format", "json",
      "--system-prompt", request.instructions,
    ],
    stdin: request.prompt,
  }),
  read(stdout, model) {
    let parsed: z.infer<typeof ResultSchema>
    try {
      parsed = ResultSchema.parse(JSON.parse(stdout.trim()))
    } catch {
      throw new OneShotError("unreadable")
    }
    if (parsed.is_error || parsed.result === undefined) throw new OneShotError("refused")
    const usage = parsed.usage
    return {
      text: parsed.result,
      model: Object.keys(parsed.modelUsage ?? {})[0] ?? model,
      ...(usage && { tokens: exclusiveTokens({ input: usage.input_tokens, cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens, output: usage.output_tokens }) }),
    }
  },
}
