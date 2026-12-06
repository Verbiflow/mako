import { z } from "zod"
import type { Json } from "@mako/protocol"
import { localWords } from "@mako/protocol/computer-words"
import type { EncodedValue } from "../contracts/runtime-value.js"
import { decodeRuntimeValue, encodeRuntimeValue } from "../contracts/runtime-value.js"
import { TERMINAL_NOT_ON_MACHINE, TERMINAL_READ_HOLD_MS, type TerminalEvent, type TerminalRead, type TerminalSession, type TerminalSnapshot } from "../contracts/terminal.js"
import type { ElsewhereFolder } from "./elsewhere.js"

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

/** A terminal call's answer for a cloud shell, encoded as the host's own are. */
export type RemoteAnswer = { value: EncodedValue }

function answer<Value>(value: Value): RemoteAnswer {
  return { value: encodeRuntimeValue(value) }
}

/** A shell as the machine's daemon describes it; this host adds its conversation and ID here. */
const SessionSchema = z.lazy(() => z.object({
  id: z.string(),
  title: z.string(),
  cwd: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  status: z.enum(["running", "exited", "interrupted"]),
  cols: z.number(),
  rows: z.number(),
  sequence: z.number(),
  exitCode: z.number().optional(),
  foreground: z.string().optional(),
}))
const SessionsSchema = z.lazy(() => z.array(SessionSchema))
const SnapshotSchema = z.lazy(() => z.object({ session: SessionSchema, data: z.string(), sequence: z.number() }))
/** What a machine's `mako:terminal-read` answers (`TerminalRead`). */
const ReadSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("snapshot"), snapshot: SnapshotSchema }),
  z.object({ kind: z.literal("output"), session: SessionSchema, output: z.array(z.object({ sequence: z.number(), data: z.string() })) }),
  z.object({ kind: z.literal("removed") }),
]))
/** A new shell's arguments, as `mako:terminal-create`'s schema took them. */
const CreateArgsSchema = z.lazy(() => z.tuple([z.object({ cwd: z.string(), title: z.string().optional(), cols: z.number(), rows: z.number(), conversation: z.string().optional() })]))
/** Any other terminal call's: a shell's ID first, then its own arguments, which its schema took. */
const ShellArgsSchema = z.lazy(() => z.tuple([z.string()]).rest(z.unknown()))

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
  /** The conversations whose machine's shells this host has listed since it started: their shells are known here. */
  readonly #listed = new Set<string>()

  constructor(deps: RemoteTerminalsDeps) {
    this.#deps = deps
  }

  /**
   * The cloud shells this host knows, as a window lists them beside this Mac's; with `conversation` (the cloud Thread in
   * front), its machine's running shells too, read once since this host started and without waking it, so a shell
   * that ran on while this Mac's host restarted is found again rather than left running unseen.
   */
  async list(conversation?: string): Promise<TerminalSession[]> {
    if (conversation && !this.#listed.has(conversation)) await this.#learn(conversation, true).catch(() => [])
    return [...this.#sessions.values()]
  }

  /**
   * The answer to a terminal call, when it's a cloud shell's: undefined for this Mac's own, which the daemon answers.
   * `owner`: the window that asked.
   */
  async call(channel: string, args: readonly unknown[], owner: string): Promise<RemoteAnswer | undefined> {
    if (channel === "mako:terminal-create") {
      const [{ conversation, cwd, title, cols, rows }] = CreateArgsSchema.parse(args)
      return conversation ? answer(await this.#create(conversation, { cwd, ...(title !== undefined && { title }), cols, rows }, owner)) : undefined
    }
    const shell = ShellArgsSchema.safeParse(args)
    const remote = shell.success ? parseRemoteTerminalId(shell.data[0]) : undefined
    if (!shell.success || !remote) return undefined
    const [id] = shell.data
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

  /**
   * A new shell for `owner`'s window, unless its machine already runs one at that folder this host hadn't heard of (it
   * restarted while it ran): that one is handed back, and any other such shell is said to the window, never left running
   * unseen beside a new one.
   */
  async #create(conversation: string, options: { cwd: string; title?: string; cols: number; rows: number }, owner: string): Promise<TerminalSession> {
    if (!this.#listed.has(conversation)) {
      const found = await this.#learn(conversation, false)
      const adopted = found.find((session) => session.cwd === options.cwd)
      for (const session of found) if (session !== adopted) this.#deps.emit({ type: "status", session }, owner)
      if (adopted) return adopted
    }
    return this.#known(conversation, SessionSchema.parse(await this.#ask(conversation, "mako:terminal-create", [options])))
  }

  /** The machine's running shells this host hadn't heard of, now known; `passive`: without waking a sleeping machine. */
  async #learn(conversation: string, passive: boolean): Promise<TerminalSession[]> {
    const listed = SessionsSchema.parse(await this.#ask(conversation, "mako:terminal-list", [], passive))
    this.#listed.add(conversation)
    return listed
      .filter((session) => session.status === "running" && !this.#sessions.has(remoteTerminalId(conversation, session.id)))
      .map((session) => this.#known(conversation, session))
  }

  async #attach(id: string, remote: { conversation: string; id: string }, owner: string): Promise<TerminalSnapshot> {
    const read = ReadSchema.parse(await this.#ask(remote.conversation, "mako:terminal-read", [remote.id, -1, 0]))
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
        read = ReadSchema.parse(await this.#ask(follow.conversation, "mako:terminal-read", [follow.id, follow.sequence, TERMINAL_READ_HOLD_MS], true))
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
      const was = this.#sessions.get(id)?.foreground
      const session = this.#known(follow.conversation, read.session)
      // A command started or ended in it: its tab says what keeps the machine awake.
      if (session.foreground !== was) this.#deps.emit({ type: "status", session }, follow.owner)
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

  async #ask(conversation: string, channel: string, args: readonly unknown[], passive = false): Promise<Json | undefined> {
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
      throw new Error(localWords("This Thread is back on this Mac, and its cloud shells ended with its machine."))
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
