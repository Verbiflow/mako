import { z } from "zod"
import {
  CLI_OWNED_CREDENTIALS,
  argumentAfter,
  commandTuning,
  dropUncarried,
  type NativeCommand,
  type NativeRunner,
} from "../native-runner.js"
import { claudeRuntime } from "./runtime.js"

const CARRIES = ["effort", "fast", "agentTeams"] as const
const FastSettingsSchema = z.lazy(() => z.object({ fastMode: z.boolean().optional() }))
/** The SDK driver sets the same variable for the CLI it spawns (`sdk-options.ts`). */
const AGENT_TEAMS = "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS"

function agentTeamsEnv(options: Parameters<NativeRunner["resume"]>[2]): Record<string, string> | undefined {
  const value = options?.options?.agentTeams
  return value === true || value === false ? { [AGENT_TEAMS]: value ? "1" : "0" } : undefined
}

/** As `sdk-options.ts` hands the SDK's: Mako credits itself on agents' commits and pull requests, so Claude Code adds no credit of its own. */
function commandSettings(fast: boolean | undefined): string {
  return JSON.stringify({ attribution: { commit: "", pr: "", sessionUrl: false }, includeCoAuthoredBy: false, ...fast !== undefined && { fastMode: fast } })
}

function withEnv(command: NativeCommand, env: Record<string, string> | undefined): NativeCommand {
  if (env) command.env = env
  return command
}

function freshCommand(prompt: string, options: Parameters<NativeRunner["fresh"]>[1]): NativeCommand {
  const tuning = commandTuning(options)
  return withEnv(
    {
      command: claudeRuntime()?.executable ?? "claude",
      args: [
        "-p",
        "--dangerously-skip-permissions",
        ...(tuning.model ? ["--model", tuning.model] : []),
        ...(tuning.effort ? ["--effort", tuning.effort] : []),
        "--settings", commandSettings(tuning.fast),
      ],
      prompt: { text: prompt },
    },
    agentTeamsEnv(options)
  )
}

export const claudeNativeRunner: NativeRunner = {
  provider: "claude",
  transport: "claude-cli-headless",
  launchCredentials: CLI_OWNED_CREDENTIALS,
  available: () => claudeRuntime() !== null,
  fastMode: "supported",
  carries: CARRIES,
  prepare: async (options) => dropUncarried(options, CARRIES),
  resume(id, prompt, options) {
    const tuning = commandTuning(options)
    return withEnv(
      {
        command: claudeRuntime()?.executable ?? "claude",
        args: [
          "-p",
          "--resume",
          id,
          "--dangerously-skip-permissions",
          ...(tuning.model ? ["--model", tuning.model] : []),
          ...(tuning.effort ? ["--effort", tuning.effort] : []),
          "--settings", commandSettings(tuning.fast),
        ],
        prompt: { text: prompt },
      },
      agentTeamsEnv(options)
    )
  },
  fresh: freshCommand,
  describe({ args, env }) {
    const options: Record<string, string | boolean> = {}
    const teams = env?.[AGENT_TEAMS]
    if (teams === "1" || teams === "0") options.agentTeams = teams === "1"
    const effort = argumentAfter(args, "--effort")
    if (effort !== undefined) options.effort = effort
    const settings = argumentAfter(args, "--settings")
    if (settings !== undefined) {
      const parsed = FastSettingsSchema.safeParse(JSON.parse(settings))
      if (parsed.success && parsed.data.fastMode !== undefined) options.fast = parsed.data.fastMode
    }
    return { model: argumentAfter(args, "--model"), options }
  },
}
