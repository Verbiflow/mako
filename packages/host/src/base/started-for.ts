import { SESSION_VARIABLE } from "../contracts/thread-identity.js"
import type { StartedFor } from "./command-groups.js"

/** Who a launch with `env` is for: nobody's when it isn't a Thread's. */
export function startedFor(env: NodeJS.ProcessEnv | undefined): StartedFor | undefined {
  const thread = env?.MAKO_THREAD_ID
  const session = env?.[SESSION_VARIABLE]
  return thread && session ? { thread, session, since: Date.now() } : undefined
}
