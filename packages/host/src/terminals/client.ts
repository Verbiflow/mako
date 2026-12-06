import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { chmod, mkdir } from "node:fs/promises"
import { createConnection, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { headlessNodeExecutable } from "../base/headless-node.js"
import { ensurePrivateDirectory } from "../base/private-directory.js"
import { drawKeptPipe, publishKeptPipe, readKeptPipe } from "../base/kept-pipe.js"
import { connectProven } from "../base/pipe-handshake.js"
import type { TerminalCreateOptions, TerminalEvent, TerminalSession, TerminalSnapshot } from "../contracts/terminal.js"
import {
  JsonLineDecoder,
  TERMINAL_DAEMON_VERSION,
  TERMINAL_PROTOCOL_VERSION,
  encodeTerminalFrame,
  parseTerminalDaemonEvent,
  parseTerminalResponse,
  splitTerminalInput,
  type TerminalRequest,
  type TerminalResult,
  type TerminalWireValue,
} from "./protocol.js"
import { onWindows } from "../base/platform.js"
import { preferKilledForMemory } from "../base/memory-kills.js"

interface PendingRequest {
  resolve: (result: TerminalResult) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/** macOS rejects Unix socket paths longer than 104 bytes with EINVAL. */
const SOCKET_PATH_BYTES = 104

/**
 * The socket sits in the profile when its path fits; a longer profile path
 * uses a private per-profile folder in the temp directory instead.
 */
export function terminalEndpoint(stateDir: string) {
  const owner = createHash("sha256").update(stateDir).digest("hex")
  // On Windows the pipe each daemon start drew, published in the profile, which only its user can read: a name derived
  // from the folder's path is one another account could take first (`base/kept-pipe.ts`). Nothing, before any.
  if (onWindows()) return readKeptPipe(terminalPipeFile(stateDir), TERMINAL_PIPE)?.pipe ?? `\\\\.\\pipe\\${TERMINAL_PIPE}-${owner.slice(0, 20)}-${"0".repeat(32)}`
  const local = join(stateDir, "daemon.sock")
  if (Buffer.byteLength(local) <= SOCKET_PATH_BYTES) return local
  return join(tmpdir(), `mako-terminal-${owner.slice(0, 16)}`, "daemon.sock")
}

/** Where a Windows terminal daemon's pipe and secret are published, in its state folder. */
export const terminalPipeFile = (stateDir: string): string => join(stateDir, "pipe.json")
export const TERMINAL_PIPE = "mako-terminal"

export class TerminalDaemonClient {
  #endpoint: string
  readonly #pending = new Map<number, PendingRequest>()
  #socket: Socket | null = null
  #decoder = new JsonLineDecoder()
  #connectPromise: Promise<void> | null = null
  #reconnectTimer: NodeJS.Timeout | null = null
  #reconnectDelay = 500
  #nextId = 1
  #disposed = false
  #daemonPid: number | null = null
  readonly #daemonEntry: string
  readonly #stateDir: string
  readonly #emit: (event: TerminalEvent) => void
  readonly #build: string | undefined

  /**
   * `build` names the host's own build. A daemon answering with another build
   * (or none) is retired and respawned from this host's executable, so an
   * update never keeps serving terminals from the bundle it replaced. A
   * client without a build accepts any daemon of the same protocol.
   */
  constructor(
    daemonEntry: string,
    stateDir: string,
    emit: (event: TerminalEvent) => void,
    build?: string
  ) {
    this.#daemonEntry = daemonEntry
    this.#stateDir = stateDir
    this.#emit = emit
    this.#build = build
    this.#endpoint = terminalEndpoint(stateDir)
  }

  /** The pid the connected daemon reported, for tests and diagnostics. */
  daemonPid(): number | null {
    return this.#daemonPid
  }

  async list(): Promise<TerminalSession[]> {
    const result = await this.#request({ id: this.#id(), type: "list" })
    if (result.kind !== "sessions") throw new Error("Terminal daemon returned an invalid session list")
    return result.sessions
  }

  async create({ cwd, title, cols, rows }: TerminalCreateOptions): Promise<TerminalSession> {
    const result = await this.#request({ id: this.#id(), type: "create", cwd, ...title !== undefined && { title }, cols, rows })
    if (result.kind !== "session") throw new Error("Terminal daemon returned an invalid session")
    return result.session
  }

  async attach(sessionId: string): Promise<TerminalSnapshot> {
    const result = await this.#request({ id: this.#id(), type: "attach", sessionId })
    if (result.kind !== "snapshot") throw new Error("Terminal daemon returned an invalid snapshot")
    return result.snapshot
  }

  async detach(sessionId: string) {
    await this.#expectOk({ id: this.#id(), type: "detach", sessionId })
  }

  async acknowledge(sessionId: string, sequence: number) {
    await this.#expectOk({
      id: this.#id(),
      type: "ack",
      sessionId,
      sequence,
    })
  }

  async write(sessionId: string, data: string) {
    for (const chunk of splitTerminalInput(data)) {
      await this.#expectOk({
        id: this.#id(),
        type: "write",
        sessionId,
        data: chunk,
      })
    }
  }

  async resize(sessionId: string, cols: number, rows: number) {
    await this.#expectOk({ id: this.#id(), type: "resize", sessionId, cols, rows })
  }

  async kill(sessionId: string) {
    await this.#expectOk({ id: this.#id(), type: "kill", sessionId })
  }

  dispose() {
    this.#disposed = true
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer)
    this.#reconnectTimer = null
    this.#socket?.destroy()
    this.#socket = null
    this.#rejectPending(new Error("Terminal client stopped"))
  }

  #id() {
    return this.#nextId++
  }

  async #expectOk(request: TerminalRequest) {
    const result = await this.#request(request)
    if (result.kind !== "ok") throw new Error("Terminal daemon rejected the operation")
  }

  async #request(request: TerminalRequest) {
    await this.#ensureConnected()
    return this.#requestConnected(request)
  }

  #requestConnected(request: TerminalRequest) {
    const socket = this.#socket
    if (!socket || socket.destroyed) return Promise.reject(new Error("Terminal daemon is disconnected"))
    return new Promise<TerminalResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(request.id)
        reject(new Error("Terminal daemon did not answer within 10 seconds"))
      }, 10_000)
      this.#pending.set(request.id, { resolve, reject, timer })
      socket.write(encodeTerminalFrame(request))
    })
  }

  #ensureConnected() {
    if (this.#disposed) return Promise.reject(new Error("Terminal client stopped"))
    if (this.#connectPromise) return this.#connectPromise
    if (this.#socket && !this.#socket.destroyed) return Promise.resolve()
    this.#connectPromise ??= this.#connect().finally(() => {
      this.#connectPromise = null
    })
    return this.#connectPromise
  }

  async #connect() {
    this.#emit({ type: "connection", state: "connecting" })
    await mkdir(this.#stateDir, { recursive: true, mode: 0o700 })
    if (!onWindows()) await chmod(this.#stateDir, 0o700)
    if (!onWindows() && dirname(this.#endpoint) !== this.#stateDir)
      await ensurePrivateDirectory(dirname(this.#endpoint), "terminal socket")
    // One replacement per connection attempt: an outdated daemon is asked to
    // persist and leave, a fresh one is spawned from this executable, and the
    // same call then completes against it instead of failing the caller.
    let socket = await this.#open()
    this.#adopt(socket)
    try {
      let hello = await this.#hello()
      if (this.#outdated(hello)) {
        await this.#requestConnected({
          protocol: TERMINAL_PROTOCOL_VERSION,
          id: this.#id(),
          type: "replace",
        })
        // Detach before destroying so the close handler does not treat the
        // planned handover as an outage and schedule a competing reconnect.
        this.#socket = null
        socket.destroy()
        await this.#waitForExit(hello.pid)
        socket = await this.#open()
        this.#adopt(socket)
        hello = await this.#hello()
        if (this.#outdated(hello)) throw new Error("The terminal daemon could not be replaced")
      }
      this.#daemonPid = hello.pid
      this.#reconnectDelay = 500
      this.#emit({ type: "connection", state: "ready" })

    } catch (error) {
      socket.destroy()
      this.#scheduleReconnect()
      throw error
    }
  }

  async #open(): Promise<Socket> {
    let socket = await this.#tryOpen()
    if (!socket) {
      this.#spawnDaemon()
      for (let attempt = 0; attempt < 30 && !socket; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        socket = await this.#tryOpen()
      }
    }
    if (!socket) {
      const error = new Error("The local terminal daemon could not be started")
      this.#emit({ type: "connection", state: "disconnected", error: error.message })
      this.#scheduleReconnect()
      throw error
    }
    return socket
  }

  async #hello() {
    const hello = await this.#requestConnected({
      protocol: TERMINAL_PROTOCOL_VERSION,
      id: this.#id(),
      type: "hello",
      clientVersion: TERMINAL_DAEMON_VERSION,
    })
    if (hello.kind !== "hello") throw new Error("Terminal daemon handshake failed")
    return hello
  }

  #outdated(hello: { daemonVersion: string; daemonBuild?: string }): boolean {
    if (hello.daemonVersion !== TERMINAL_DAEMON_VERSION) return true
    return this.#build !== undefined && hello.daemonBuild !== this.#build
  }

  /** The retiring daemon unlinks its socket on exit; wait for that before reopening. */
  async #waitForExit(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        process.kill(pid, 0)
      } catch {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  #tryOpen() {
    // Windows: only the daemon this profile published, once it has proved it knows the secret drawn with its pipe;
    // a program holding a name it saw listed is never sent a request, let alone a keystroke (`base/pipe-handshake.ts`).
    if (onWindows()) {
      const kept = readKeptPipe(terminalPipeFile(this.#stateDir), TERMINAL_PIPE)
      if (!kept) return Promise.resolve(null)
      this.#endpoint = kept.pipe
      return connectProven(kept.pipe, kept.proof).then((socket) => socket, () => null)
    }
    return new Promise<Socket | null>((resolve) => {
      const socket = createConnection(this.#endpoint)
      socket.once("connect", () => resolve(socket))
      socket.once("error", () => {
        socket.destroy()
        resolve(null)
      })
    })
  }

  #spawnDaemon() {
    // Windows: every daemon start listens on a name and secret of its own, published before it starts.
    if (onWindows()) {
      const drawn = drawKeptPipe(`${TERMINAL_PIPE}-${createHash("sha256").update(this.#stateDir).digest("hex").slice(0, 20)}`)
      publishKeptPipe(terminalPipeFile(this.#stateDir), drawn)
      this.#endpoint = drawn.pipe
    }
    const arguments_ = [this.#daemonEntry, "--endpoint", this.#endpoint, "--state-dir", this.#stateDir]
    if (this.#build !== undefined) arguments_.push("--build", this.#build)
    const child = spawn(
      headlessNodeExecutable(),
      arguments_,
      {
        detached: true,
        stdio: "ignore",
        // Windows gives a detached child a console window of its own; the daemon shows none.
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      }
    )
    // Its shells inherit the score, so what runs in a terminal is ended before the host (`CHILD_OOM_SCORE`).
    preferKilledForMemory(child.pid)
    child.unref()
  }

  #adopt(socket: Socket) {
    if (this.#disposed) {
      socket.destroy()
      throw new Error("Terminal client stopped")
    }
    this.#socket = socket
    this.#decoder = new JsonLineDecoder()
    socket.setNoDelay(true)
    socket.on("data", (chunk) => {
      if (this.#socket !== socket) return
      try {
        for (const value of this.#decoder.push(chunk)) this.#receive(value)
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error(String(error)))
      }
    })
    socket.on("close", () => this.#disconnected(socket))
    socket.on("error", () => this.#disconnected(socket))
  }

  #receive(value: TerminalWireValue) {
    const response = parseTerminalResponse(value)
    if (response) {
      const pending = this.#pending.get(response.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.#pending.delete(response.id)
      if (response.ok && response.result) pending.resolve(response.result)
      else pending.reject(new Error(response.error ?? "Terminal daemon request failed"))
      return
    }
    const event = parseTerminalDaemonEvent(value)
    if (!event) return
    if (event.type === "output") {
      this.#emit({
        type: "output",
        sessionId: event.sessionId,
        sequence: event.sequence,
        data: event.data,
      })
    } else if (event.type === "status") {
      this.#emit({ type: "status", session: event.session })
    } else {
      this.#emit({ type: "removed", sessionId: event.sessionId })
    }
  }

  #disconnected(socket: Socket) {
    if (this.#socket !== socket) return
    this.#socket = null
    this.#rejectPending(new Error("Terminal daemon disconnected"))
    if (this.#disposed) return
    this.#emit({ type: "connection", state: "disconnected" })
    this.#scheduleReconnect()
  }

  #rejectPending(error: Error) {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.#pending.clear()
  }

  #scheduleReconnect() {
    if (this.#disposed || this.#reconnectTimer) return
    const delay = this.#reconnectDelay
    this.#reconnectDelay = Math.min(10_000, delay * 2)
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null
      void this.#ensureConnected().catch(() => undefined)
    }, delay)
  }
}
