import { sealedHost } from "../base/sealed-host.js"
import { harnessOfLaunch } from "./harness-list.js"
import { modelEndpointOf } from "./model-endpoints.js"
import { assertSealedLaunch } from "./sealed-launch.js"

/** Arguments that only ask a harness what it is, which reach no model and no account. */
const ASKS_WHAT_IT_IS: ReadonlySet<string> = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help"])

/**
 * The sealed host's check on every harness process it starts, wherever it starts one: a session's, a run's, a sign-in,
 * a model list, a usage reading, a prefetch. Each goes through `spawnProviderProcess`, so a launch that took its
 * environment from somewhere other than `HarnessAccounts.launch` (an account's environment read directly for a usage
 * reading) is held too. A harness is known by its name, the file a path to it names (`harnessOfLaunch`), or the script
 * Node is given. Throws when the harness's model isn't on this computer or it runs on the user's own folders. The
 * person's host reads one variable.
 */
export function assertSealedSpawn(command: string, args: readonly string[], env: NodeJS.ProcessEnv | undefined, cwd: string | undefined): void {
  if (!sealedHost()) return
  if (args.length && args.every((arg) => ASKS_WHAT_IT_IS.has(arg))) return
  const harness = harnessOfLaunch(command, args, cwd)
  const endpoint = harness && modelEndpointOf(harness)
  if (harness && endpoint) assertSealedLaunch(harness, endpoint, { env: env ?? process.env, ...(cwd !== undefined && { cwd }), args })
}
