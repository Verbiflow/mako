import { hostFetch } from "../../base/host-stopping.js"
import { probeOpenFiles, type OpenFilesResult } from "../open-files-probe.js"
import { processIdentityMatches } from "../../base/process-liveness.js"
import { open, readdir, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type {
  ProviderActivitySession,
  ProviderProcessProbe,
} from "../../threads/index.js"
import { openCodeRecordLocator } from "./resume-store.js"
import type { OpenCodeServers } from "./servers.js"

const registration = z.lazy(() => z.object({
  url: z.string().url(),
  pid: z.number().int().positive(),
  version: z.string().optional(),
  password: z.string().max(4096).optional(),
}))
const serverInfo = z.lazy(() => z.object({
  pid: z.number().int().positive(),
  version: z.string(),
}))
const running = z.lazy(() => z.object({
  data: z.record(
    z.string().regex(/^ses/).max(160),
    z.object({ type: z.literal("running") })
  ),
}))

/** Registration credentials stay in this provider-owned reader. Never launch a service to observe it. */
async function readRegistration(path: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const file = await open(path, "r")
  try {
    const buffer = Buffer.alloc(64 * 1024 + 1)
    const { bytesRead } = await file.read(buffer)
    if (bytesRead > 64 * 1024)
      throw new Error("OpenCode service registration exceeds the read limit")
    return registration.parse(
      JSON.parse(buffer.subarray(0, bytesRead).toString("utf8"))
    )
  } finally {
    await file.close()
  }
}

async function responseText(
  url: URL,
  headers: Headers,
  signal: AbortSignal
): Promise<string> {
  const text = await routeText(url, headers, signal)
  if (text === undefined) throw new Error("OpenCode activity is unavailable")
  return text
}

/** The route's body, or nothing when the server answers it has no such route. */
async function routeText(
  url: URL,
  headers: Headers,
  signal: AbortSignal
): Promise<string | undefined> {
  const response = await hostFetch(url, { headers, signal, redirect: "error" })
  if (response.status === 404) {
    await response.body?.cancel()
    return undefined
  }
  if (!response.ok || !response.body)
    throw new Error("OpenCode activity is unavailable")
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 512 * 1024)
      throw new Error("OpenCode activity exceeds the read limit")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

async function serviceActivity(
  path: string,
  signal: AbortSignal
): Promise<{ sessions: ProviderActivitySession[]; pid?: number }> {
  const info = await readRegistration(path, signal)
  // Native service registrations can outlive their process. A dead PID is
  // stale evidence; permission failures and live identity mismatches remain unknown.
  if (!(await processIdentityMatches({ pid: info.pid, signal }))) return { sessions: [] }
  const endpoint = new URL(info.url)
  if (
    endpoint.protocol !== "http:" ||
    !["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname) ||
    endpoint.username ||
    endpoint.password
  )
    throw new Error("OpenCode activity requires a local service")
  const headers = new Headers()
  if (info.password !== undefined)
    headers.set(
      "Authorization",
      `Basic ${Buffer.from(`opencode:${info.password}`).toString("base64")}`
    )
  // A server before 2.0.6 has no `/api/info`; the registration's process identity, checked above, stands alone.
  const reported = await routeText(new URL("/api/info", endpoint), headers, signal)
  const live = reported === undefined ? undefined : serverInfo.parse(JSON.parse(reported))
  if (
    live &&
    (live.pid !== info.pid ||
      (info.version !== undefined && live.version !== info.version))
  )
    throw new Error("OpenCode service registration is stale")
  const active = running.parse(
    JSON.parse(
      await responseText(
        new URL("/api/session/active", endpoint),
        headers,
        signal
      )
    )
  )
  return { pid: info.pid, sessions: Object.keys(active.data).map((nativeId) => ({
    nativeId,
    status: "active",
  })) }
}

/**
 * What OpenCode is running on this Mac: each registered service's active
 * sessions, and those of the servers this host runs (`servers`), which
 * register nowhere. Any other `opencode` process can't be asked, so one that
 * holds the session's database open leaves the inventory incomplete for a
 * session found running nowhere else. OpenCode holds its database open while it
 * runs, so one that doesn't (another home's) isn't running it.
 */
export function openCodeProcessProbeFor(servers: OpenCodeServers, {
  stateRoot = join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "opencode"),
  processes = (signal) => probeOpenFiles({ processNames: ["/^opencode$/", "/^opencode2$/"], signal, accept: () => false, processesOnly: true }),
  holding = (database, signal) => probeOpenFiles({ processNames: [], sourcePath: database, signal, accept: (path) => path === database }),
}: {
  /** Where OpenCode's services register. */
  stateRoot?: string
  /** The `opencode` processes running on this Mac. */
  processes?: (signal: AbortSignal) => Promise<OpenFilesResult>
  /** The processes holding `database` open. */
  holding?: (database: string, signal: AbortSignal) => Promise<OpenFilesResult>
} = {}): ProviderProcessProbe {
  return {
    provider: "opencode",
    pollIntervalMs: 3_000,
    timeoutMs: 4_000,
    staleAfterMs: 10_000,
    async probe(signal, target) {
      try {
        let files: string[]
        try {
          files = (await readdir(stateRoot)).filter((name) =>
            /^service(?:-[a-zA-Z0-9._-]+)?\.json$/.test(name)
          )
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
            files = []
          else throw error
        }
        if (files.length > 16)
          throw new Error("Too many OpenCode services to poll")
        const sessions: ProviderActivitySession[] = []
        const registered = new Set<number>()
        for (const server of await servers.activity(signal)) {
          registered.add(server.pid)
          sessions.push(...server.sessions.map((nativeId) => ({ nativeId, status: "active" as const })))
        }
        for (let offset = 0; offset < files.length; offset += 4) {
          const batch = await Promise.all(
            files
              .slice(offset, offset + 4)
              .map((file) => serviceActivity(join(stateRoot, file), signal))
          )
          for (const service of batch) {
            sessions.push(...service.sessions)
            if (service.pid) registered.add(service.pid)
          }
        }
        if (target && !sessions.some(session => session.nativeId === target.nativeId)) {
          // Native 2.0.1 `serve --stdio` does not publish service.json.
          // An empty registered API snapshot cannot clear that executor
          // unless it is one of this host's own servers, which said above.
          const running = await processes(signal)
          if (running.kind === "unavailable") return running
          const unknown = running.pids.filter(pid => !registered.has(pid))
          if (unknown.length) {
            const database = openCodeRecordLocator(target.path)?.database
            if (!database) return { kind: "unavailable", reason: "incomplete" }
            const held = await holding(await realpath(database).catch(() => database), signal)
            if (held.kind === "unavailable") return held
            if (held.pids.some(pid => unknown.includes(pid)))
              return { kind: "unavailable", reason: "incomplete" }
          }
        }
        return { kind: "available", sessions }
      } catch {
        return {
          kind: "unavailable",
          reason: signal.aborted ? "timeout" : "failed",
        }
      }
    },
  }
}
