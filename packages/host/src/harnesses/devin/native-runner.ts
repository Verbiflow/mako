import { resolveExecutable } from "../../base/executable.js"
import { devinExecutable } from "./executable.js"
import {
  CLI_OWNED_CREDENTIALS,
  argumentAfter,
  commandTuning,
  dropUncarried,
  type NativeRunner,
} from "../native-runner.js"

/** Devin's command line names a variant id; the variant already carries effort and speed. */
const CARRIES: readonly string[] = []

export const devinNativeRunner: NativeRunner = {
  provider: "devin",
  transport: "devin-cli-headless",
  launchCredentials: CLI_OWNED_CREDENTIALS,
  available() {
    // The resolver already searched PATH when allowed. A missing or removed pinned copy stays unavailable.
    const executable = devinExecutable()
    return executable !== null && resolveExecutable(executable) !== null
  },
  fastMode: "supported",
  carries: CARRIES,
  prepare: async (options) => dropUncarried(options, CARRIES),
  resume(id, prompt, options) {
    const tuning = commandTuning(options)
    return {
      command: devinExecutable() ?? "devin",
      args: [
        "-p",
        "--resume",
        id,
        "--permission-mode",
        "smart",
        "--respect-workspace-trust",
        "false",
        ...(tuning.model ? ["--model", tuning.model] : []),
      ],
      prompt: { text: prompt, fileFlag: "--prompt-file" },
    }
  },
  fresh(prompt, options) {
    const tuning = commandTuning(options)
    return {
      command: devinExecutable() ?? "devin",
      args: [
        "-p",
        "--permission-mode",
        "smart",
        "--respect-workspace-trust",
        "false",
        ...(tuning.model ? ["--model", tuning.model] : []),
      ],
      prompt: { text: prompt, fileFlag: "--prompt-file" },
    }
  },
  describe({ args }) {
    return { model: argumentAfter(args, "--model"), options: {} }
  },
}
