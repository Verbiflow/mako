import { spawn, type ChildProcess } from "node:child_process"
import { connect } from "node:net"
import { createInterface } from "node:readline"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"

/**
 * The scorecard driver's side of a device (`scripts/scorecard-sync.ts`): the channel it reaches the device through, and
 * the asks it sends down it, one JSON line each, answered by id.
 */
const progress = (line: string) => process.stderr.write(`${line}\n`)
const JsonSchema = z.json()

/**
 * A device ends through its own stop once its driver has sent nothing for this long: a link that dropped without
 * closing (a computer asleep, a network gone) never says the driver is gone, and the device would hold its host forever.
 */
export const DRIVER_SILENCE_MS = 120_000
/** How often the driver says it's there, well inside the silence a device takes for a driver gone. */
const PING_MS = 30_000

export type Peer = {
  name: string
  ask: (op: string, args?: JsonObject) => Promise<JsonValue>
  /** This device's clock less the driver's, and the error bound of that. */
  offset: number
  bound: number
  /** When its desk first drew each marker, on the driver's clock. */
  seen: Map<string, number>
  platform: string
  /** Settles when its channel closes: the device has ended, or can no longer be reached. */
  gone: Promise<string>
  /** The folders a device on this computer said it keeps (`its folder is …`), to look for once it has ended. */
  folders: Set<string>
  /** The hosts a device on this computer started (`its host is …`), for a device killed outright. */
  hosts: Set<number>
}

/** A device whose channel is a process's stdio, or a loopback connection to it through a tunnel. */
export type Channel = { input: NodeJS.ReadableStream; output: NodeJS.WritableStream; log?: NodeJS.ReadableStream; exited: Promise<string>; process?: ChildProcess }

export function spawned(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Channel {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env })
  // A device gone takes its input with it (EPIPE); its exit says so, through `exited`.
  child.stdin?.on("error", (error) => progress(`a device's input: ${error.message}`))
  return { input: child.stdout!, output: child.stdin!, log: child.stderr!, exited: new Promise((resolve) => child.once("exit", (code) => resolve(`exited ${code}`))), process: child }
}

/**
 * A loopback connection to `port`, saying first that it is run `run`'s driver, so only that run's device takes it; one a
 * tunnel accepted for a device not listening yet closes at once.
 */
export function connected(port: number, run: string): Promise<Channel> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: "127.0.0.1", noDelay: true })
    socket.once("connect", () => {
      socket.write(`${JSON.stringify({ run })}\n`)
      resolve({ input: socket, output: socket, exited: new Promise((done) => socket.once("close", () => done("closed its connection"))) })
    })
    socket.once("error", reject)
  })
}

export function peer(name: string, channel: Channel): Promise<Peer> {
  const waiting = new Map<number, { resolve: (value: JsonValue) => void; reject: (error: Error) => void; op: string }>()
  let next = 1
  const seen = new Map<string, number>()
  /** Why the channel closed, once it has: nothing sent after that is ever answered. */
  let closed: string | undefined
  const it: Peer = { name, offset: 0, bound: 0, seen, platform: "", gone: channel.exited, folders: new Set(), hosts: new Set(),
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
    void channel.exited.then((why) => {
      closed = why
      reject(new Error(`${name} ${why}`))
      for (const held of waiting.values()) held.reject(new Error(`${name} ${why} before answering ${held.op}`))
      waiting.clear()
    })
    createInterface({ input: channel.input }).on("line", (line) => {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return progress(`[${name}] ${line}`)
      }
      if (message.ev === "ready") {
        it.platform = message.platform
        const ping = setInterval(() => void it.ask("clock").catch(() => undefined), PING_MS)
        ping.unref()
        void channel.exited.then(() => clearInterval(ping))
        return resolve(it)
      }
      if (message.ev === "seen") return void (seen.has(message.marker) || seen.set(message.marker, message.at - it.offset))
      if (message.ev) return progress(`[${name}] ${line}`)
      const held = waiting.get(message.id)
      if (!held) return
      waiting.delete(message.id)
      if (message.error) held.reject(new Error(`${name} ${held.op}: ${message.error}`))
      else held.resolve(JsonSchema.parse(message.value ?? null))
    })
  })
}

