import { spawn, type ChildProcess } from "node:child_process"
import { connect, createServer, type Socket } from "node:net"
import { createInterface } from "node:readline"
import { z } from "zod"
import { HostCallTimeoutError } from "@mako/host/contracts/host-connection"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"

/**
 * The scorecard driver's side of a device (`scripts/scorecard-sync.ts`): the channel it reaches the device through, and
 * the asks it sends down it, one JSON line each, answered by id.
 */
const progress = (line: string) => process.stderr.write(`${line}\n`)
const JsonSchema = z.json()
const AddressSchema = z.object({ port: z.number() })
/**
 * A device's stop, as it answers `stop` or says as it ends (`ev: "stopped"`): what it couldn't remove or end, and whether
 * it was done, rather than failed partway with its host perhaps still there.
 */
export const StoppedSchema = z.object({ left: z.array(z.string()), done: z.boolean() })
/** A device's desk holding a newer revision of a conversation, or one of another epoch, at `at` on its clock. */
const RevisionSchema = z.object({ conversation: z.string(), revision: z.number(), epoch: z.string().optional(), at: z.number() })
export type Stopped = z.infer<typeof StoppedSchema>

/**
 * A device ends through its own stop once its driver has sent nothing for this long: a link that dropped without
 * closing (a computer asleep, a network gone) never says the driver is gone, and the device would hold its host forever.
 */
export const DRIVER_SILENCE_MS = 120_000
/** How long a device's host has to stop: 30 s from when it's asked, then a SIGTERM (not on Windows), then a kill, 10 s each. */
export const HOST_STOP_MS = { asked: 30_000, signalled: 10_000, killed: 10_000 }
/**
 * A call to a device's host, bounded by `ms` as a whole: a call's own timeout starts only once it has connected, and a
 * Windows pipe's handshake can take seconds before then. Past its bound it's a call not answered in time; the race still
 * takes how it ends later, so that rejects nothing unheard.
 */
export function boundedCall<T>(calling: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => void (timer = setTimeout(() => reject(new HostCallTimeoutError(true)), ms)))
  return Promise.race([calling, late]).finally(() => clearTimeout(timer))
}
/**
 * What a connection to `socket` meets now, within `ms`, what's left of a host's stop (at most a second): the code a
 * refused one fails with (ENOENT, ECONNREFUSED), or that something takes it. With nothing left it has one short look,
 * as a refused connection answers at once. A test opens a connection of its own that never answers (`open`).
 */
export function connectFailure(socket: string, ms: number, open: (socket: string) => Socket = connect): Promise<string> {
  return new Promise((resolve) => {
    const probe = open(socket)
    const met = (what: string) => {
      clearTimeout(timer)
      probe.destroy()
      resolve(what)
    }
    const waited = Math.min(1_000, Math.max(100, ms))
    const timer = setTimeout(() => met(waited < 1_000 ? "no answer to a connection before the stop's time ran out" : "no answer to a connection in 1 s"), waited)
    probe.once("connect", () => met("something takes connections there now, but didn't take the call's")).once("error", (error: NodeJS.ErrnoException) => met(error.code ?? error.message))
  })
}
/** How long a device's stop gives its folders once its host has stopped: for what that started to end, and each look. */
export const FOLDERS_MS = 20_000
/**
 * What a device's stop keeps for a second look at its folders, after its first removal: a second's pause, then a look
 * of its own, as long as one listing of its computer's processes is given (`Get-CimInstance` on a loaded PC is slow).
 */
const SECOND_LOOK_MS = { pause: 1_000, look: 10_000 }
/**
 * The longest a device's stop takes before it answers: its host's stop, its folders, a second look for one that came
 * back, and 2 s to spare. It keeps to this however its parts go, and its driver waits for this, so what it says stayed
 * is heard.
 */
export const DEVICE_STOP_MS = HOST_STOP_MS.asked + HOST_STOP_MS.signalled + HOST_STOP_MS.killed + FOLDERS_MS + SECOND_LOOK_MS.pause + SECOND_LOOK_MS.look + 2_000

/**
 * A device's stop, within `DEVICE_STOP_MS`: its host's (`quit`), then its folders, read once its host has stopped (a
 * host's runtime folder is known only once it has started, which a stop may have cut short), each removed once nothing
 * names it (`removeFolders`), given the time left but the second look's. After a pause, a folder that came back (a
 * process the host's stop didn't end, or a call under way as it started, that wrote into it) is said, and removed again
 * by the bound.
 */
export async function stopDevice<F extends { path: string }>({ quit, keep, folders: ownFolders, removeFolders, exists, contents, stays, sleep, now }: {
  quit: () => Promise<void>; keep: boolean; folders: () => { folders: F[]; refused: string[] }
  /** Removes what it can of `folders` by `deadline`, and returns what it removed. */
  removeFolders: (deadline: number, folders: F[]) => Promise<F[]>
  exists: (path: string) => boolean; contents: (path: string) => string[]
  stays: (what: string) => void; sleep: (ms: number) => Promise<void>; now: () => number
}): Promise<void> {
  const stopBy = now() + DEVICE_STOP_MS
  await quit()
  if (keep) return
  const { folders, refused } = ownFolders()
  for (const why of refused) stays(why)
  const removed = await removeFolders(stopBy - SECOND_LOOK_MS.pause - SECOND_LOOK_MS.look, folders)
  await sleep(SECOND_LOOK_MS.pause)
  // Only one it removed came back: one that stayed has been said already.
  const back = removed.filter((folder) => exists(folder.path))
  for (const { path } of back) stays(`its folder ${path} came back after its removal: ${contents(path).slice(0, 20).join(", ")}`)
  if (back.length) await removeFolders(stopBy, back)
}

/**
 * A device's stop, asked by its driver: its answer, or null once it's had `DEVICE_STOP_MS` and 10 s more, for its
 * folders' removal itself, which no deadline bounds, and the answer's way back.
 */
export const askStop = <T>(ask: () => Promise<T>, sleep: (ms: number) => Promise<void>): Promise<T | null> =>
  Promise.race([ask().catch(() => null), sleep(DEVICE_STOP_MS + 10_000).then(() => null)])
/**
 * How a device ends once its driver went without stopping it (its channel closed or fell silent, or no driver came):
 * its runner on a remote computer then removes its log too, which nobody is left to read.
 */
export const DRIVER_GONE = 3
/**
 * Calls `silent` once nothing has been `heard` for `ms` of this process's own running time. Time it spent stopped
 * (Ctrl-Z stops a driver and the devices it started together, and a debugger) isn't the driver's silence: a tick that
 * comes far late counts as two, so a device resumed with its driver hears the driver's next ping before it gives up.
 */
export function watchSilence(ms: number, silent: () => void, { tickMs = 1_000 } = {}) {
  let quiet = 0
  let last = Date.now()
  const tick = setInterval(() => {
    const now = Date.now()
    quiet += Math.min(now - last, 2 * tickMs)
    last = now
    if (quiet < ms) return
    clearInterval(tick)
    silent()
  }, tickMs)
  return { heard: () => void (quiet = 0), stop: () => clearInterval(tick) }
}
/** How often the driver says it's there, well inside the silence a device takes for a driver gone. */
const PING_MS = 30_000
/** How long either end of a device's port waits for the other to say its run, once connected: it's said at once. */
const HANDSHAKE_MS = 10_000

export type Peer = {
  name: string
  ask: (op: string, args?: JsonObject) => Promise<JsonValue>
  /** This device's clock less the driver's, and the error bound of that. */
  offset: number
  bound: number
  /** When its desk first drew each marker, on the driver's clock. */
  seen: Map<string, number>
  /**
   * Each revision its desk held of each conversation, oldest first, with the epoch that numbered it and when it first
   * held it on the driver's clock: a revision says when, never that two desks draw the same.
   */
  revisions: Map<string, Array<{ revision: number; epoch?: string; at: number }>>
  platform: string
  /** Settles when its channel closes: the device has ended, or can no longer be reached. */
  gone: Promise<string>
  /** The folders a device on this computer said it keeps (`its folder is …`), to look for once it has ended. */
  folders: Set<string>
  /** The hosts a device on this computer started (`its host is …`), for a device killed outright. */
  hosts: Set<number>
  /**
   * The device's own stop, as it said once it had stopped without its driver's `stop` answered (a signal reached it
   * too); none once its channel has closed without its saying.
   */
  ownStop: Promise<Stopped | undefined>
}

/**
 * A device whose channel is a process's stdio, or a loopback connection to it through a tunnel; `close` lets go of it
 * (a device's input ending is its cue to stop).
 */
export type Channel = { input: NodeJS.ReadableStream; output: NodeJS.WritableStream; log?: NodeJS.ReadableStream; exited: Promise<string>; close: () => void; process?: ChildProcess }

export function spawned(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Channel {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env })
  // A device gone takes its input with it (EPIPE); its exit says so, through `exited`.
  child.stdin?.on("error", (error) => progress(`a device's input: ${error.message}`))
  return { input: child.stdout!, output: child.stdin!, log: child.stderr!, exited: new Promise((resolve) => child.once("exit", (code) => resolve(`exited ${code}`))), close: () => child.stdin?.end(), process: child }
}

/** The first line `socket` says within `ms` (at most 1 KiB), leaving whatever follows it to be read. */
function firstLine(socket: Socket, ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let head = Buffer.alloc(0)
    const done = (outcome: { line: string } | { error: string }) => {
      clearTimeout(timer)
      socket.off("data", take)
      socket.off("close", closed)
      if ("line" in outcome) resolve(outcome.line)
      else reject(new Error(outcome.error))
    }
    const take = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf(10)
      if (end < 0) return void (head.length > 1024 && done({ error: "said more than a line" }))
      // Paused before its listener goes, so nothing after the line is lost: it's put back for the next reader.
      socket.pause()
      socket.unshift(head.subarray(end + 1))
      done({ line: head.subarray(0, end).toString() })
    }
    const closed = () => done({ error: "closed its connection" })
    const timer = setTimeout(() => done({ error: `said nothing in ${ms / 1000} s` }), ms)
    socket.on("data", take)
    socket.once("close", closed)
  })
}

/**
 * A loopback connection to run `run`'s device on `port`. The device says its run first: until it has, this says
 * nothing, so whatever else holds the port (a tunnel's end with no device behind it yet, another run's device,
 * something else listening there) never hears from this driver, and one that says nothing is given up on within
 * `withinMs`. Then it says the same run back, which is what the device waits for before it takes this driver.
 */
export function connected(port: number, run: string, { withinMs = HANDSHAKE_MS } = {}): Promise<Channel> {
  const hello = JSON.stringify({ run })
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: "127.0.0.1", noDelay: true })
    socket.on("error", (error) => reject(error))
    const exited = new Promise<string>((done) => socket.once("close", () => done("closed its connection")))
    socket.once("connect", () => {
      firstLine(socket, withinMs).then((said) => {
        if (said !== hello) throw new Error(`it isn't run ${run}'s device`)
        socket.write(`${hello}\n`)
        resolve({ input: socket, output: socket, exited, close: () => socket.destroy() })
      }).catch((error: Error) => {
        socket.destroy()
        reject(new Error(`port ${port}: ${error.message}`))
      })
    })
  })
}

/**
 * The device's side of its port: the first connection on loopback that, told this run first, says it is this run's
 * driver. Another run's driver (the two drew the same port) turns away by itself, and a connection that doesn't say
 * its run within `confirmWithinMs` is closed, so neither can ever stop this device. A driver that hasn't come in
 * `noDriverWithinMs` (five minutes) is gone (killed between starting this device and connecting): none, so this device
 * ends rather than wait. `listening` is told the port once it listens (port 0 draws one).
 */
export function accepted(port: number, run: string, { confirmWithinMs = HANDSHAKE_MS, noDriverWithinMs = 5 * 60_000, listening = (_port: number) => undefined } = {}): Promise<{ input: Socket; output: Socket } | undefined> {
  const hello = JSON.stringify({ run })
  return new Promise((resolve, reject) => {
    let taken = false
    let bound = port
    const timer = setTimeout(() => {
      server.close()
      resolve(undefined)
    }, noDriverWithinMs)
    const server = createServer((connection) => {
      if (taken) return void connection.destroy()
      connection.setNoDelay(true)
      connection.on("error", () => connection.destroy())
      connection.write(`${hello}\n`)
      firstLine(connection, confirmWithinMs).then((said) => {
        if (said !== hello) throw new Error("it isn't this run's driver")
        if (taken) return void connection.destroy()
        taken = true
        clearTimeout(timer)
        server.close()
        resolve({ input: connection, output: connection })
      }).catch((error: Error) => {
        progress(`turned away a connection to port ${bound}: ${error.message}`)
        connection.destroy()
      })
    })
    // A port something else holds: said in this device's log, which the driver names when the device never answers.
    server.once("error", (error) => {
      clearTimeout(timer)
      reject(new Error(`couldn't listen on port ${port}: ${error.message}`))
    })
    server.listen(port, "127.0.0.1", () => listening((bound = AddressSchema.parse(server.address()).port)))
  })
}

/**
 * The device on `channel`, once it says it's ready: within `readyWithinMs`, or it's given up on and let go of. It's
 * pinged every `pingMs` from then on, so it never takes a driver that's only busy elsewhere for one that's gone.
 */
export function peer(name: string, channel: Channel, { readyWithinMs = 120_000, pingMs = PING_MS } = {}): Promise<Peer> {
  const waiting = new Map<number, { resolve: (value: JsonValue) => void; reject: (error: Error) => void; op: string }>()
  let next = 1
  const seen = new Map<string, number>()
  const revisions: Peer["revisions"] = new Map()
  /** Why the channel closed, once it has: nothing sent after that is ever answered. */
  let closed: string | undefined
  let stoppedItself: (stopped: Stopped | undefined) => void = () => undefined
  const ownStop = new Promise<Stopped | undefined>((resolve) => void (stoppedItself = resolve))
  const it: Peer = { name, offset: 0, bound: 0, seen, revisions, platform: "", gone: channel.exited, folders: new Set(), hosts: new Set(), ownStop,
    ask: (op, askArgs = {}) => new Promise((resolve, reject) => {
      if (closed) return reject(new Error(`${name} ${closed} before ${op} was asked`))
      const id = next++
      waiting.set(id, { resolve, reject, op })
      channel.output.write(`${JSON.stringify({ id, op, args: askArgs })}\n`)
    }),
  }
  if (channel.log)
    createInterface({ input: channel.log }).on("line", (line) => {
      const folder = /^its folder is (.+)$/.exec(line)?.[1]
      if (folder) it.folders.add(folder)
      const host = /^its host is (\d+)$/.exec(line)?.[1]
      if (host) it.hosts.add(Number(host))
      progress(`[${name}] ${line}`)
    })
  return new Promise((resolve, reject) => {
    const unready = setTimeout(() => {
      reject(new Error(`${name} wasn't ready in ${readyWithinMs / 1000} s`))
      channel.close()
    }, readyWithinMs)
    void channel.exited.then((why) => {
      clearTimeout(unready)
      closed = why
      reject(new Error(`${name} ${why}`))
      for (const held of waiting.values()) held.reject(new Error(`${name} ${why} before answering ${held.op}`))
      waiting.clear()
    })
    createInterface({ input: channel.input }).on("close", () => stoppedItself(undefined)).on("line", (line) => {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return progress(`[${name}] ${line}`)
      }
      if (message.ev === "ready") {
        clearTimeout(unready)
        it.platform = message.platform
        const ping = setInterval(() => void it.ask("clock").catch(() => undefined), pingMs)
        ping.unref()
        void channel.exited.then(() => clearInterval(ping))
        return resolve(it)
      }
      if (message.ev === "stopped") return stoppedItself(StoppedSchema.safeParse(message).data)
      if (message.ev === "seen") return void (seen.has(message.marker) || seen.set(message.marker, message.at - it.offset))
      const revised = message.ev === "revision" ? RevisionSchema.safeParse(message).data : undefined
      if (revised) {
        const { conversation, at, ...revision } = revised
        const held = revisions.get(conversation) ?? []
        held.push({ ...revision, at: at - it.offset })
        revisions.set(conversation, held)
        return
      }
      if (message.ev) return progress(`[${name}] ${line}`)
      const held = waiting.get(message.id)
      if (!held) return
      waiting.delete(message.id)
      if (message.error) held.reject(new Error(`${name} ${held.op}: ${message.error}`))
      else held.resolve(JsonSchema.parse(message.value ?? null))
    })
  })
}

