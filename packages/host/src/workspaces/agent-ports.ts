import type { StartedFor } from "../base/command-groups.js"
import { scrubRun } from "../base/diagnostic-output.js"
import type { Row } from "../base/process-table.js"

/*
 * The ports what an agent started listens on: a dev server it ran in its shell (`npm run dev`), still under the
 * harness that started it. A Thread's app (its recipe) and the servers its agent let go of (`KeptServers`) are known by
 * their own records; this finds the rest, by the process table, so a Thread's every server can be opened from the
 * person's other devices, and is listed as shared there.
 *
 * A listener is an agent's when one of its ancestors is a harness process Mako started for a Thread (`ProviderGroups`,
 * `startedFor`), and it isn't that harness itself: a harness's own server (an app server, a pool) is Mako's way to the
 * agent, never an app. A debugger's or a browser's remote-control port is left out too: it drives the program, and
 * isn't something to look at.
 */

/** A port an agent's process listens on, and whose Thread that agent is. */
export interface AgentPort {
  port: number
  pid: number
  /** The process's command, as the person reads it: secrets masked, cut short. */
  command: string
  /** The Thread its harness was started for (`StartedFor.thread`). */
  thread: string
}

/** A process's ancestors are followed this far at most: a table that loops is never followed forever. */
const ANCESTORS_MOST = 64
/** A listener whose command says it's a debugger's or a browser's control port. */
const CONTROL_PORT = /--remote-debugging-port|--inspect(?:-brk)?(?:=|\s|$)|--debug-port/
const COMMAND_MOST = 200

/**
 * Which of `listening` are agents' ports, from one reading of the table. `providers`: the harness processes running
 * now, by pid, with the Thread each was started for. Each port is listed once, by its first listener.
 */
export function agentPorts(rows: readonly Row[], listening: readonly { port: number; pid: number }[], providers: ReadonlyMap<number, StartedFor>): AgentPort[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const found = new Map<number, AgentPort>()
  for (const { port, pid } of listening) {
    if (found.has(port) || providers.has(pid)) continue
    const row = byPid.get(pid)
    if (!row || CONTROL_PORT.test(row.command)) continue
    let parent = row.ppid
    for (let step = 0; step < ANCESTORS_MOST && parent > 1; step += 1) {
      const owner = providers.get(parent)
      if (owner) {
        found.set(port, { port, pid, command: scrubRun(row.command).slice(0, COMMAND_MOST), thread: owner.thread })
        break
      }
      const up = byPid.get(parent)
      if (!up || up.ppid === parent) break
      parent = up.ppid
    }
  }
  return [...found.values()].sort((left, right) => left.port - right.port)
}

/** A look answers for whoever asks this soon after: an app strip, a phone and a tunnel's check ask together. */
const FRESH_MS = 3_000

type AgentPortsDeps = {
  /** The harness processes running now, by pid, with the Thread each was started for. */
  providers(): ReadonlyMap<number, StartedFor>
  /** The process table and every listening TCP port, read together. */
  read(): Promise<{ rows: Row[]; listening: { port: number; pid: number }[] }>
  now?(): number
}

/** The ports agents' processes listen on now, read when asked and shared for a moment between askers. */
export class AgentPorts {
  readonly #deps: AgentPortsDeps
  #look: { at: number; ports: Promise<AgentPort[]> } | undefined

  constructor(deps: AgentPortsDeps) {
    this.#deps = deps
  }

  current(): Promise<AgentPort[]> {
    const now = this.#deps.now?.() ?? performance.now()
    if (this.#look && now - this.#look.at < FRESH_MS) return this.#look.ports
    const providers = this.#deps.providers()
    // With no harness running, nothing is an agent's, and nothing is read.
    const ports = providers.size ? this.#deps.read().then(({ rows, listening }) => agentPorts(rows, listening, providers)) : Promise.resolve([])
    const look = { at: now, ports }
    this.#look = look
    ports.catch(() => { if (this.#look === look) this.#look = undefined })
    return ports
  }
}
