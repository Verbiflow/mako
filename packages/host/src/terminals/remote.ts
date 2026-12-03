import type { EncodedValue } from "../contracts/runtime-value.js"
import { decodeRuntimeValue, encodeRuntimeValue } from "../contracts/runtime-value.js"
import { TERMINAL_NOT_ON_MACHINE, TERMINAL_READ_HOLD_MS, type TerminalCreateOptions, type TerminalEvent, type TerminalRead, type TerminalSession, type TerminalSnapshot } from "../contracts/terminal.js"
import type { ElsewhereFolder } from "../workspaces/elsewhere.js"

/**
 * A cloud Thread's shells, as this Mac's windows use them: each runs on the Thread's machine, at its folder there, and
 * is known here by an ID that names its conversation (`cloud~<conversation>~<shell>`), so a window that switches
 * between a local Thread and a cloud one keeps each shell where it runs, whichever Thread is in front. Every call goes
 * through the conversation's own route (`ElsewhereFolder`); a window attached to a shell is sent its output as a local
 * shell's is (`TerminalEvent`), read from the machine one held read at a time (`mako:terminal-read`). Reads never wake
 * a sleeping machine; typing, a resize and a new shell do, and the reads go on once it's awake.
 */

const PREFIX = "cloud~"

/** A cloud shell's ID here, from its conversation and its ID on the machine. */
export function remoteTerminalId(conversation: string, id: string): string {
  return `${PREFIX}${conversation}~${id}`
}

/** A cloud shell's conversation and its ID on the machine, or undefined for this Mac's own. */
export function parseRemoteTerminalId(id: string): { conversation: string; id: string } | undefined {
  if (!id.startsWith(PREFIX)) return undefined
  const rest = id.slice(PREFIX.length)
  const split = rest.indexOf("~")
  return split > 0 ? { conversation: rest.slice(0, split), id: rest.slice(split + 1) } : undefined
}

const answer = (value: unknown): { value: EncodedValue } => ({ value: encodeRuntimeValue(value) })

/** Refusals a machine from before shells there answers: it has no such call, or it keeps shells to its own windows. */
const OLDER_MACHINE = /no such call|own windows make this call/i

export type RemoteTerminalsDeps = {
  /** The conversation's folder on its machine, or undefined once it isn't a cloud conversation of this Mac's. */
  folder(conversation: string): Promise<ElsewhereFolder | undefined>
  /** Sends a window (`owner`) a shell's event, as the terminal daemon's are sent. */
  emit(event: TerminalEvent, owner: string): void
}

type Follow = { owner: string; conversation: string; id: string; sequence: number; stopped: boolean; asleep: boolean }

export class RemoteTerminals {
  readonly #deps: RemoteTerminalsDeps
  /** Every cloud shell this host has heard of, by its ID here: what `mako:terminal-list` adds to this Mac's. */
  readonly #sessions = new Map<string, TerminalSession>()
  /** A window's attachment to a cloud shell, by owner and ID. */
  readonly #follows = new Map<string, Follow>()

  constructor(deps: RemoteTerminalsDeps) {
    this.#deps = deps
  }

  /** The cloud shells this host knows, as a window lists them beside this Mac's. */
  sessions(): TerminalSession[] {
    return [...this.#sessions.values()]
  }

  /**
   * The answer to a terminal call, when it's a cloud shell's: undefined for this Mac's own, which the daemon answers.
   * `owner`: the window that asked.
   */
  async call(channel: string, args: readonly unknown[], owner: string): Promise<{ value: EncodedValue } | undefined> {
    if (channel === "mako:terminal-create") {
      // SAFETY: the dispatcher parsed the arguments with `mako:terminal-create`'s schema before routing.
      const [options] = args as [TerminalCreateOptions]
      return options.conversation ? answer(await this.#create(options.conversation, options)) : undefined
    }
    const remote = typeof args[0] === "string" ? parseRemoteTerminalId(args[0]) : undefined
    if (!remote) return undefined
    const id = args[0] as string
    switch (channel) {
      case "mako:terminal-attach":
        return answer(await this.#attach(id, remote, owner))
      case "mako:terminal-detach":
        this.#stop(owner, id)
        return answer(undefined)
      case "mako:terminal-acknowledge":
        // The machine's reader acknowledges what each read passed; nothing of a window's is waited on.
        return answer(undefined)
      case "mako:terminal-write":
      case "mako:terminal-resize":
        await this.#ask(remote.conversation, channel, [remote.id, ...args.slice(1)])
        this.#awake(remote.conversation)
        return answer(undefined)
      case "mako:terminal-kill":
        await this.#ask(remote.conversation, channel, [remote.id])
        this.#forget(id)
        return answer(undefined)
      default:
        return undefined
    }
  }

  /** A window went away: its attachments stop reading. */
  released(owner: string): void {
    for (const follow of this.#follows.values()) if (follow.owner === owner) this.#stop(owner, remoteTerminalId(follow.conversation, follow.id))
  }

  async #create(conversation: string, options: TerminalCreateOptions): Promise<TerminalSession> {
    const { cwd, title, cols, rows } = options
    const made = await this.#ask(conversation, "mako:terminal-create", [{ cwd, ...title !== undefined && { title }, cols, rows }])
    return this.#known(conversation, made as TerminalSession)
  }

  async #attach(id: string, remote: { conversation: string; id: string }, owner: string): Promise<TerminalSnapshot> {
    const read = (await this.#ask(remote.conversation, "mako:terminal-read", [remote.id, -1, 0])) as TerminalRead
    if (read.kind !== "snapshot") {
      this.#forget(id)
      throw new Error("This shell has ended on its machine.")
    }
    const snapshot = this.#snapshot(remote.conversation, read.snapshot)
    const key = `${owner}\0${id}`
    const was = this.#follows.get(key)
    if (was) was.sequence = snapshot.sequence
    else {
      const follow: Follow = { owner, conversation: remote.conversation, id: remote.id, sequence: snapshot.sequence, stopped: false, asleep: false }
      this.#follows.set(key, follow)
      void this.#follow(follow)
    }
    return snapshot
  }

  /** Reads a window's shell from its machine while the window holds it, sending each read's output on as it comes. */
  async #follow(follow: Follow): Promise<void> {
    const id = remoteTerminalId(follow.conversation, follow.id)
    while (!follow.stopped && !follow.asleep) {
      let read: TerminalRead
      try {
        read = (await this.#ask(follow.conversation, "mako:terminal-read", [follow.id, follow.sequence, TERMINAL_READ_HOLD_MS], true)) as TerminalRead
      } catch {
        // A machine asleep answers a passive read at once, and one gone quiet fails it: reading goes on from the same
        // place when typing or a resize reaches the machine, which keeps the output no read has passed.
        follow.asleep = true
        return
      }
      if (follow.stopped) return
      if (read.kind === "removed") {
        this.#forget(id)
        this.#deps.emit({ type: "removed", sessionId: id }, follow.owner)
        return
      }
      if (read.kind === "snapshot") {
        const snapshot = this.#snapshot(follow.conversation, read.snapshot)
        follow.sequence = snapshot.sequence
        this.#deps.emit({ type: "snapshot", snapshot }, follow.owner)
        continue
      }
      const session = this.#known(follow.conversation, read.session)
      for (const chunk of read.output) {
        if (chunk.sequence <= follow.sequence) continue
        follow.sequence = chunk.sequence
        this.#deps.emit({ type: "output", sessionId: id, sequence: chunk.sequence, data: chunk.data }, follow.owner)
      }
      if (session.status !== "running") {
        this.#deps.emit({ type: "status", session }, follow.owner)
        return
      }
    }
  }

  /** A call to the conversation's machine answered: reads that stopped while it slept go on. */
  #awake(conversation: string): void {
    for (const follow of this.#follows.values()) {
      if (follow.conversation !== conversation || !follow.asleep || follow.stopped) continue
      follow.asleep = false
      void this.#follow(follow)
    }
  }

  async #ask(conversation: string, channel: string, args: readonly unknown[], passive = false): Promise<unknown> {
    const folder = await this.#deps.folder(conversation)
    if (!folder) throw new Error("This shell's Thread isn't in the cloud any more.")
    let answered: Awaited<ReturnType<ElsewhereFolder["call"]>>
    try {
      answered = await folder.call(channel, args, { passive })
    } catch (error) {
      if (error instanceof Error && OLDER_MACHINE.test(error.message)) throw new Error(TERMINAL_NOT_ON_MACHINE, { cause: error })
      throw error
    }
    if (answered === "here") {
      for (const session of this.#sessions.values()) if (session.conversation === conversation) this.#forget(session.id)
      throw new Error("This Thread is back on this Mac, and its cloud shells ended with its machine.")
    }
    return decodeRuntimeValue(answered.value)
  }

  #known(conversation: string, session: TerminalSession): TerminalSession {
    const known: TerminalSession = { ...session, id: remoteTerminalId(conversation, session.id), conversation }
    this.#sessions.set(known.id, known)
    return known
  }

  #snapshot(conversation: string, snapshot: TerminalSnapshot): TerminalSnapshot {
    return { ...snapshot, session: this.#known(conversation, snapshot.session) }
  }

  #stop(owner: string, id: string): void {
    const key = `${owner}\0${id}`
    const follow = this.#follows.get(key)
    if (!follow) return
    follow.stopped = true
    this.#follows.delete(key)
  }

  #forget(id: string): void {
    this.#sessions.delete(id)
    for (const [key, follow] of this.#follows) {
      if (remoteTerminalId(follow.conversation, follow.id) !== id) continue
      follow.stopped = true
      this.#follows.delete(key)
    }
  }
}
