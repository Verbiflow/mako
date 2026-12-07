import { AsyncLocalStorage } from "node:async_hooks"
import type { HostStopping } from "./host-stopping.js"

/**
 * Which host owns the work running now (`HostStopping.run`), apart from `host-stopping.ts` and what it loads (the
 * process runners of every package): the host's log masks what it writes by its owner (`maskWritten`), and a worker
 * that logs, as the journal's do, then loads only this.
 */
export const hostScope = new AsyncLocalStorage<HostStopping>()

/** The host that owns this work, including work a call started and later joined. */
export function hostStopping(): HostStopping | undefined { return hostScope.getStore() }
