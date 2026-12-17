import { grokHome } from "@mako/sessions"
import { parentOfAncestor } from "../../base/path-style.js"
import { hostCommand } from "../../base/host-command.js"
import { onWindows } from "../../base/platform.js"
import { windowsPowerShell } from "../../base/system-tools.js"
import { readFile, stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { z } from "zod"
import { processIdentityMatches, START_READING_TOLERANCE_MS } from "../../base/process-liveness.js"
import { probeOpenFiles } from "../open-files-probe.js"
import type {
  ProviderActivitySession,
  ProviderProbeTarget,
  ProviderProcessProbe,
} from "../../threads/index.js"

const MAX_REGISTRY_BYTES = 1024 * 1024
const GrokActiveSessionSchema = z.lazy(() => z.object({
  session_id: z.string().min(1).max(160).optional(),
  sessionId: z.string().min(1).max(160).optional(),
  id: z.string().min(1).max(160).optional(),
  opened_at: z.union([z.number(), z.string()]).optional(),
  openedAt: z.union([z.number(), z.string()]).optional(),
  pid: z.number().int().positive(),
}))
const GrokActiveSessionsSchema = z.lazy(() => z.array(GrokActiveSessionSchema).max(4_096))
const OwnerPidsSchema = z.lazy(() => z.array(z.number().int().positive()).max(4_096))

export function parseGrokActiveSessions<Value>(
  value: Value,
  isAlive: (pid: number) => boolean
): ProviderActivitySession[] {
  return GrokActiveSessionsSchema.parse(value).flatMap((session) => {
    const nativeId = session.session_id ?? session.sessionId ?? session.id
    return nativeId && isAlive(session.pid)
      ? [{ nativeId, status: "open" } satisfies ProviderActivitySession]
      : []
  })
}

async function validatedSessions<Value>(
  value: Value,
  signal: AbortSignal
): Promise<{ sessions: ProviderActivitySession[]; pids: Set<number> }> {
  const active: ProviderActivitySession[] = []
  const pids = new Set<number>()
  const registered = GrokActiveSessionsSchema.parse(value).map((session) => {
    const nativeId = session.session_id ?? session.sessionId ?? session.id
    if (!nativeId) throw new Error("Grok activity record has no session identity")
    return { nativeId, session }
  })
  // Every pid is asked about in one turn, so their start times are one process listing (`HostProbes.startedAt`).
  const live = await Promise.all(registered.map(({ session }) =>
    processIdentityMatches({ pid: session.pid, startedAt: session.opened_at ?? session.openedAt, signal })
  ))
  for (const [index, { nativeId, session }] of registered.entries()) {
    if (!live[index]) continue
    active.push({ nativeId, status: "open" })
    pids.add(session.pid)
  }
  return { sessions: active, pids }
}

/**
 * The sessions `pids` hold as Mako's hosts recorded them (`ProviderProbeTarget.mako`), the target's holders among
 * them; undefined when one isn't recorded, or its pid now runs something that started otherwise. A pid is placed by
 * its own record or its process group's leader's: Mako starts every agent leading a group of its own.
 */
async function placedByMako(
  pids: readonly number[],
  groups: ReadonlyMap<number, number>,
  target: ProviderProbeTarget,
  signal: AbortSignal
): Promise<ProviderActivitySession[] | undefined> {
  if (!target.mako) return undefined
  const mako = target.mako()
  const placed = pids.map((pid) => {
    const group = groups.get(pid)
    const leader = mako.has(pid) ? pid : group !== undefined && mako.has(group) ? group : undefined
    const recorded = leader === undefined ? undefined : mako.get(leader)
    return leader === undefined || !recorded ? undefined : { leader, recorded }
  })
  if (placed.includes(undefined)) return undefined
  // Asked together, so the leaders' start times are one process listing.
  const same = await Promise.all(placed.map((one) => one !== undefined && processIdentityMatches({
    pid: one.leader, startedAt: one.recorded.startedAt, signal,
    exact: one.recorded.observed, toleranceMs: one.recorded.observed ? undefined : START_READING_TOLERANCE_MS,
  }).catch(() => false)))
  if (same.includes(false)) return undefined
  const holders: ProviderActivitySession[] = []
  for (const one of placed)
    if (one?.recorded.session === target.nativeId)
      holders.push({ nativeId: target.nativeId, status: "open", detail: `Mako's host (pid ${one.recorded.host})` })
  return holders
}

// An ACP client can own the session without a registry row. On Windows we need
// the CLI process IDs, not open file names. Only a complete query can clear it.
async function windowsOwners(signal: AbortSignal) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$owners = @(Get-CimInstance Win32_Process -Filter "Name='grok.exe' OR Name='grok-native.exe'" -Property ProcessId | ForEach-Object { $_.ProcessId })`,
    "ConvertTo-Json -InputObject $owners -Compress",
  ].join("\n")
  const { stdout, stderr } = await hostCommand(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", script],
    { maxBuffer: 64 * 1024, signal, windowsHide: true })
  if (stderr.trim() || signal.aborted) throw new Error("Grok process inventory incomplete")
  const pids = OwnerPidsSchema.parse(JSON.parse(stdout))
  return { kind: "available" as const, pids, groups: new Map<number, number>() }
}

export const grokProcessProbe: ProviderProcessProbe = {
  provider: "grok",
  pollIntervalMs: 3_000,
  staleAfterMs: 10_000,
  async probe(signal, target) {
    const root = target ? parentOfAncestor(target.path, "sessions") : grokHome(process.env)
    if (!root || !isAbsolute(root)) return { kind: "unavailable", reason: "unsupported" }
    const path = join(root, "active_sessions.json")
    let info
    try {
      info = await stat(path)
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
        return { kind: "unavailable", reason: "failed" }
    }
    if (info && info.size > MAX_REGISTRY_BYTES)
      return { kind: "unavailable", reason: "failed" }
    try {
      const registered = info ? await validatedSessions(
          JSON.parse(await readFile(path, { encoding: "utf8", signal })),
          signal
        ) : { sessions: [], pids: new Set<number>() }
      if (!target || registered.sessions.some(session => session.nativeId === target.nativeId))
        return { kind: "available", sessions: registered.sessions }
      // Grok 1.0.44 ACP does not enter active_sessions.json. An absent or
      // empty registry cannot clear a live, unregistered native process.
      // lsof's plain -c is a prefix match: Grok also selects Grok Bot.app.
      // That unrelated desktop executable is not a CLI ownership record.
      // Grok 1.0.44 reports grok in ps but grok-native in lsof's command field.
      const running = onWindows() ? await windowsOwners(signal)
        : await probeOpenFiles({ processNames: ["/^grok$/", "/^grok-native$/", "/^Grok$/"], signal, accept: () => false })
      if (running.kind === "unavailable") return running
      const unplaced = running.pids.filter(pid => !registered.pids.has(pid))
      if (!unplaced.length) return { kind: "available", sessions: registered.sessions }
      // Mako's hosts record which session each agent they start holds (none for a discovery or a start ahead): a
      // process one recorded is placed by that, any other stays unknown.
      const placed = await placedByMako(unplaced, running.groups, target, signal)
      return placed ? { kind: "available", sessions: [...registered.sessions, ...placed] } : { kind: "unavailable", reason: "incomplete" }
    } catch {
      return { kind: "unavailable", reason: "failed" }
    }
  },
}
