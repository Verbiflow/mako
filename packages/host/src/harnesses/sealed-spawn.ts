import { basename } from "node:path"
import { HARNESS_MODEL_ENDPOINTS } from "./model-endpoints.js"
import { HARNESS_RUNS_AS } from "./runs-as.js"
import { assertSealedLaunch, sealedHost } from "./sealed-launch.js"

/** Arguments that only ask a harness what it is, which reach no model and no account. */
const ASKS_WHAT_IT_IS: ReadonlySet<string> = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help"])

/** The name a command goes by: `claude.exe` and `opencode.cmd` as `claude` and `opencode`. */
const nameOf = (command: string) => basename(command).replace(/\.(?:exe|cmd|bat|ps1|com)$/i, "").toLowerCase()

/** The harness a command is, by the names and scripts each declares (`runsAs`), or undefined. */
function harnessOf(command: string, args: readonly string[]): string | undefined {
  const name = nameOf(command)
  for (const [harness, runsAs] of HARNESS_RUNS_AS) {
    if (runsAs.executables.some((executable) => executable.toLowerCase() === name)) return harness
    if (runsAs.scripts && [command, ...args].some((arg) => runsAs.scripts?.test(arg))) return harness
  }
  return undefined
}

/**
 * The sealed host's check on every harness process it starts, wherever it starts one: a session's, a run's, a sign-in,
 * a model list, a usage reading, a prefetch. Each goes through `spawnProviderProcess`, so a launch that took its
 * environment from somewhere other than `HarnessAccounts.launch` (an account's environment read directly for a usage
 * reading) is held too. Throws when the harness's model isn't on this computer or it runs in the user's own home. The
 * person's host reads one variable.
 */
export function assertSealedSpawn(command: string, args: readonly string[], env: NodeJS.ProcessEnv | undefined, cwd: string | undefined): void {
  if (!sealedHost()) return
  if (args.length && args.every((arg) => ASKS_WHAT_IT_IS.has(arg))) return
  const harness = harnessOf(command, args)
  const endpoint = harness && HARNESS_MODEL_ENDPOINTS.get(harness)
  if (harness && endpoint) assertSealedLaunch(harness, endpoint, { env: env ?? process.env, ...(cwd !== undefined && { cwd }), args })
}
