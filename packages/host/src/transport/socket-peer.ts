import type { Socket } from "node:net"
import { z } from "zod"
import { hostCommand } from "../base/host-command.js"
import { lineageOf, processTable, type ProcessRow as Row } from "../base/process-lineage.js"
import { hostWarn } from "../base/host-log.js"
import { onMac } from "../base/platform.js"
import type { AccessTier } from "../contracts/access.js"
import { AGENT_TOOLS } from "../contracts/agent-tools.js"
import { SESSION_VARIABLE } from "../contracts/thread-identity.js"
import { hostCallReplay } from "../contracts/host-call-policy.js"
import { THREAD_TOOLS } from "../contracts/thread-tools.js"

/**
 * Who is on the other end of a connection to the host's socket, as far as the person's own processes can be told
 * apart: the socket is the person's (mode 0600), so every caller runs as them, and only where a process came from
 * says whether it is a Thread's agent. Every harness process the host starts is recorded with the conversation it
 * runs (`ProviderChildren`), and everything an agent runs (its shell, a script, a backgrounded child) descends from it
 * or stays in its process group. A caller under any of those runs as that conversation's agent, at its access, and
 * every one on the way counts, so the least access among them decides.
 *
 * What this can't see: a process an agent detached from both (a new session, its parent gone), or one it had another
 * app start for it. Below full access an agent's commands wait for the person (ask, edits) or don't run at all (plan,
 * chat, deny), so that takes the harness's own reviewer letting it through (auto). `docs/oir.md` says where this sits.
 */

export { lineageOf }

/** The calls an agent below full access makes over the socket: its own tools' doors, which act for its Session and ask the person where they must. */
export const AGENT_DOORS: ReadonlySet<string> = new Set([...AGENT_TOOLS.map((tool) => tool.channel), ...THREAD_TOOLS.map((tool) => tool.channel), "mako:tool-told"])

/** Reads that are the person's alone: their accounts, sign-ins, tokens and the clouds their projects reach. */
const PERSON_READS = /account|sign-in|token|login|secret|credential|telemetry|cloud-access/

/**
 * Calls that act only under a key another call handed out, which itself said who asked: a window's reads of another
 * device's screen and its pointer and keys there (`mako:screen-view-open`'s key). They go many times a second, and
 * reading who calls takes `lsof` on every new connection, which would add its time to every frame and click. A caller
 * that couldn't open has no key.
 */
const KEYED: ReadonlySet<string> = new Set(["mako:screen-view-read", "mako:screen-view-input"])

/** Whether a call needs to know who makes it: anything but a read that says nothing of the person's accounts, or a keyed call. */
export function peerMatters(channel: string): boolean {
  if (KEYED.has(channel)) return false
  return AGENT_DOORS.has(channel) || hostCallReplay(channel) !== "read" || PERSON_READS.test(channel)
}

/** The calling process, and every process it descends from or shares a group with, nearest first. */
export interface SocketPeer {
  pid: number
  lineage: readonly number[]
}

const TABLE_FRESH_MS = 2_000
/** A connection on a Unix socket: its libuv handle's `fd` is the accepted descriptor. */
const HandleSchema = z.lazy(() => z.object({ _handle: z.object({ fd: z.number().int().nonnegative() }).loose() }).loose())
/** A door's caller naming a Session. */
const AgentCallerSchema = z.lazy(() => z.object({ kind: z.literal("agent"), session: z.string() }).loose())

/** A Unix socket some process of the person's holds, as `lsof` names it. */
export interface SocketRow {
  pid: number
  fd?: number
  device?: string
  peer?: string
}

/** Every Unix socket the person's processes hold, from one `lsof` read: about 100 ms however few are wanted. */
export async function unixSockets(): Promise<SocketRow[]> {
  const uid = process.getuid?.()
  const { stdout } = await hostCommand("/usr/sbin/lsof", ["-nP", "-U", "-a", ...(uid === undefined ? [] : ["-u", String(uid)]), "-F", "pfdn"], { maxBuffer: 64 * 1024 * 1024, timeout: 5_000 })
    .catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }))
  const rows: SocketRow[] = []
  let pid = 0
  let row: SocketRow | undefined
  for (const line of stdout.split("\n")) {
    const value = line.slice(1)
    if (line.startsWith("p")) pid = Number(value)
    else if (line.startsWith("f")) rows.push(row = { pid, fd: Number(value) })
    else if (line.startsWith("d") && row) row.device = value
    else if (line.startsWith("n") && row && value.startsWith("->")) row.peer = value.slice(2)
  }
  return rows
}

/** The pids that hold the other end of the host's accepted socket `fd`, by its socket addresses in `rows`. */
function peerPids(rows: readonly SocketRow[], fd: number): number[] {
  // An accepted socket names the path it was accepted on, and its client's socket names it as its peer.
  const own = rows.find((each) => each.pid === process.pid && each.fd === fd)
  if (!own?.device) return []
  return [...new Set(rows.filter((each) => each.pid !== process.pid && (each.peer === own.device || (own.peer !== undefined && each.device === own.peer))).map((each) => each.pid))]
}

/**
 * Tells who each connection's caller is, once per connection; undefined where it can't be read (not macOS, `lsof`
 * refused). Connections that arrive together share one `lsof` read: each waits for the next read to begin, which sees
 * it, so ten Fins sending at once cost one read, not ten (each ~100 ms of a busy Mac's `lsof`, its output parsed on
 * the host's loop).
 */
export class SocketPeers {
  readonly #connections = new WeakMap<Socket, Promise<SocketPeer | undefined>>()
  readonly #scanSockets: () => Promise<SocketRow[]>
  #table?: { at: number; read: Promise<Map<number, Row>> }
  #running?: Promise<SocketRow[]>
  #next?: Promise<SocketRow[]>
  #warned = false

  constructor(scanSockets: () => Promise<SocketRow[]> = unixSockets) {
    this.#scanSockets = scanSockets
  }

  of(socket: Socket): Promise<SocketPeer | undefined> {
    let known = this.#connections.get(socket)
    if (!known) {
      known = this.#read(socket)
      this.#connections.set(socket, known)
    }
    return known
  }

  async #read(socket: Socket): Promise<SocketPeer | undefined> {
    const fd = HandleSchema.safeParse(socket).data?._handle.fd
    if (!onMac() || fd === undefined) return undefined
    try {
      const [rows, cached] = await Promise.all([this.#sockets(), this.#processes()])
      const pids = peerPids(rows, fd)
      if (!pids.length) throw new Error("lsof named no process at the other end")
      // A caller newer than the table read a moment ago reads it again.
      const table = pids.every((pid) => cached.has(pid)) ? cached : await this.#processes(true)
      return { pid: pids[0] ?? 0, lineage: [...new Set(pids.flatMap((pid) => lineageOf(pid, table)))] }
    } catch (error) {
      if (!this.#warned) hostWarn("socket", "couldn't tell who called over the socket", { error: error instanceof Error ? error.message : String(error) })
      this.#warned = true
      return undefined
    }
  }

  /**
   * A read of the sockets that begins after this call: one already running may have begun before its caller
   * connected. Every caller until it begins shares it: those of this turn, and all who come while one runs.
   */
  #sockets(): Promise<SocketRow[]> {
    this.#next ??= (this.#running ?? Promise.resolve([])).catch(() => []).then(() => new Promise<void>((resolve) => setImmediate(resolve))).then(() => {
      this.#next = undefined
      const running = this.#scanSockets()
      this.#running = running
      void running.finally(() => { if (this.#running === running) this.#running = undefined }).catch(() => undefined)
      return running
    })
    return this.#next
  }

  #processes(fresh = false) {
    if (fresh || !this.#table || Date.now() - this.#table.at > TABLE_FRESH_MS) this.#table = { at: Date.now(), read: processTable() }
    return this.#table.read
  }
}

/** A conversation of this host's whose harness process the caller descends from, and the access it runs on. */
export interface PeerAgent {
  conversation: string
  access: AccessTier
  /** The key's name, when the conversation's Thread is in a public API run's tree: it acts as its Session, never as the person. */
  apiRun?: string
}

/**
 * Why a call from a caller under `agents` is refused, or undefined to let it run. A caller under none is the person.
 * Under any below full access, or any in a public API run's tree whatever its access (a key's run never acts as the
 * person: its tools hold it to the key's places), it may call its tools' doors as one of those conversations' Sessions
 * (`sessionOf` names a Session's conversation), and reads that say nothing of the person's accounts; at full access
 * everything else, as the person can.
 */
export function peerRefusal(channel: string, args: readonly unknown[], agents: readonly PeerAgent[], conversationOf: (session: string) => string | undefined): string | undefined {
  const bound = agents.find((each) => each.apiRun !== undefined)
  const limited = agents.find((each) => each.access !== "full")
  const who = bound ? `an API run's agent (key "${bound.apiRun}")` : limited && `a Thread's agent on ${limited.access} access`
  if (!who) return undefined
  if (AGENT_DOORS.has(channel)) {
    const session = AgentCallerSchema.safeParse(args[0]).data?.session
    const own = session !== undefined && agents.some((each) => each.conversation === conversationOf(session))
    return own ? undefined : `This shell is ${who}, so it calls ${channel.slice("mako:".length)} as its own Session (${SESSION_VARIABLE}), never as the person or another Thread.`
  }
  if (hostCallReplay(channel) === "read" && !PERSON_READS.test(channel)) return undefined
  const tools = "only through its tools (the mako server, or mako agents, mako thread, mako settings and mako automation in its shell)"
  if (bound) return `${channel} is the person's to call. This shell is ${who}: an API run changes Mako ${tools}, which hold it to the places its key names.`
  return `${channel} is the person's to call. This shell is ${who}: below full access an agent changes Mako ${tools}, which ask the person where they must. Full access lets it call this.`
}
