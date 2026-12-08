import { PROTOCOL_VERSION, type DaemonClient, type DaemonStats } from "@mako/sessions"

/**
 * Whether the daemon answering the socket is one this build should keep using.
 *
 * Prefer the reader-code/root/archive identity over installation paths. Equal
 * copies can share one catalog; changed code or roots must remain isolated.
 * Callers without a scope retain the legacy script check. Scoped callers
 * require an exact identity; missing evidence does not establish compatibility.
 */
export function daemonIsForeign(
  stats: Pick<DaemonStats, "version" | "script" | "catalogIdentity">,
  script: string,
  catalogIdentity?: string
): boolean {
  if (stats.version !== PROTOCOL_VERSION) return true
  if (catalogIdentity)
    return stats.catalogIdentity !== catalogIdentity
  return stats.script !== undefined && stats.script !== script
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Ends a daemon of another build so this one's can take its socket: asked to leave (a daemon of any protocol knows
 * `retire`), then sent SIGTERM if it's still there, then waited for, up to 5 s. Whether it's gone.
 *
 * Only the installed app's host calls this (`connectViaDaemon`); a checkout's leaves the daemon the person relies on.
 */
export async function retireForeignDaemon(client: Pick<DaemonClient, "stats" | "retire" | "close">, signal?: AbortSignal): Promise<boolean> {
  const pid = client.stats.pid
  await Promise.race([client.retire().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 150))])
  client.close()
  await new Promise((resolve) => setTimeout(resolve, 50))
  signal?.throwIfAborted()
  if (pid === process.pid) return false
  if (processIsAlive(pid)) {
    try {
      process.kill(pid, "SIGTERM")
    } catch {
      // It exited between the liveness check and the signal.
    }
  }
  for (let attempt = 0; attempt < 100 && processIsAlive(pid); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 50))
  return !processIsAlive(pid)
}
