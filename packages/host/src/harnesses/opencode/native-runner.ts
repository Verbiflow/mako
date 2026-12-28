import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import { requireZenModel } from "./catalog.js"
import { openCodeExecutable, verifyOpenCodeSession, resolveOpenCodeInstallation, OpenCodeVersions } from "./installation.js"
import {
  CLI_OWNED_CREDENTIALS,
  argumentAfter,
  commandTuning,
  dropUncarried,
  type CommandTuning,
  type NativeRunner,
} from "../native-runner.js"

const CARRIES = ["effort"] as const

function tuningArgs(tuning: CommandTuning, env: NodeJS.ProcessEnv) {
  if (env.MAKO_OPENCODE_ZEN === "1") requireZenModel(tuning.model)
  if (!tuning.model) return []
  return ["--model", tuning.cliEffort ? `${tuning.model}#${tuning.cliEffort}` : tuning.model]
}

/** OpenCode's headless runs, finding their sessions in its stores as `stores` opens them. */
export function openCodeNativeRunner(stores: NativeStores, versions = new OpenCodeVersions()): NativeRunner {
  return {
    provider: "opencode",
    transport: "opencode-cli-headless",
    launchCredentials: CLI_OWNED_CREDENTIALS,
    available: () => openCodeExecutable() !== null,
    fastMode: "supported",
    carries: CARRIES,
    prepare: async (options) => dropUncarried(options, CARRIES),
    async resume(id, prompt, options, env = process.env) {
      await verifyOpenCodeSession(stores, id, options?.nativePath, env)
      const installation = await resolveOpenCodeInstallation(env, versions)
      return {
        command: installation.command,
        args: [
          "run",
          "--auto",
          "--session",
          id,
          ...tuningArgs(commandTuning(options), env),
        ],
        prompt: { text: prompt },
      }
    },
    async fresh(prompt, options, env = process.env) {
      const installation = await resolveOpenCodeInstallation(env, versions)
      return {
        command: installation.command,
        args: [
          "run",
          "--auto",
          ...tuningArgs(commandTuning(options), env),
        ],
        prompt: { text: prompt },
      }
    },
    describe({ args }) {
      const options: Record<string, string> = {}
      const model = argumentAfter(args, "--model")
      // OpenCode v2 carries the variant in `model#variant`.
      const hash = model?.indexOf("#") ?? -1
      const variant = hash >= 0 ? model?.slice(hash + 1) : undefined
      if (variant) options.effort = variant
      return { model: hash >= 0 ? model?.slice(0, hash) : model, options }
    },
  }
}
