/**
 * Whether coming back to the window reads Git's status of the open checkout again: a terminal may have switched its
 * branch meanwhile, so each focus asks once, rather than a poll. The Thread catalog is never read on focus: it arrives
 * by push and reloads on reconnect. Nothing is asked while there's no host to ask (not ready, or reconnecting), or none
 * worth asking (it's stopping agents to restart, install or quit).
 */
export function gitOnFocus(phase: string, connection: string, operation: string | undefined): boolean {
  if (phase !== "ready" || connection !== "connected") return false
  return operation !== "stopping" && operation !== "waiting" && operation !== "applying"
}
