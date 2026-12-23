import { fork } from "./processes.js"
import type { ChildProcess, Serializable } from "node:child_process"
import type { Server, Socket } from "node:net"
import { fileURLToPath } from "node:url"
import { ControlFault } from "@mako/control/control/fault"
import { controlSessionBuild, type SessionDescriptor } from "./control-session-protocol.js"
import { DesktopWorkerReplySchema, type DesktopSessionConfig, type DesktopWorkerReply, type NativeAnswer } from "./desktop-session-config.js"
import { sweepAbandonedLaunches } from "./launch-folders.js"
import { connectProven, drawKeptPipe, type KeptPipe } from "@mako/lazy/private-pipe"
import { onWindows } from "./platform.js"
import { GLOBAL_CONTROL_CLEANUP, type ControlCleanupPolicy } from "./private-socket.js"

/** What a worker inherits: no credentials, which reach it in its `bind`. */
const INHERITED = [
  "HOME", "USER", "LOGNAME", "PATH", "SHELL", "TERM", "LANG", "LC_ALL", "LC_CTYPE",
  "TMPDIR", "TEMP", "TMP", "TZ",
  "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE",
  "WAYLAND_DISPLAY", "GDK_BACKEND", "QT_QPA_PLATFORM",
  // Which Linux desktop it is (`linuxDesktop`), and where the portal's restore token is kept.
  "XDG_CURRENT_DESKTOP", "XDG_SESSION_DESKTOP", "DESKTOP_SESSION", "SWAYSOCK", "HYPRLAND_INSTANCE_SIGNATURE",
  "XDG_STATE_HOME", "MAKO_SCREENLESS",
  "MAKO_VIDEO_HELPER", "MAKO_CONTROL_ASYNC_GUARD",
  // Windows: where the helper that narrows the worker's pipe is, and what Node and Windows' own programs need.
  "MAKO_WINDOWS_HELPER", "MAKO_HOST_EXECUTABLE", "SystemRoot", "LOCALAPPDATA", "APPDATA", "USERPROFILE",
]

/**
 * The worker's main isolate lives as long as its task, and V8 never gives back the young generation it grows: after
 * 1,500 cells its new space had reached 50 MB in Electron while its live objects stayed near 35 MB. 4 MB semi-spaces
 * hold it at 8 MB, about 34 MB less per worker, for more frequent scavenges at the same CPU per cell
 * (`npm run bench:control-worker-memory`). The program thread sets its own (`PROGRAM_THREAD_LIMITS`).
 */
const WORKER_V8_FLAGS = ["--max-semi-space-size=4"]

export interface ControlWorkerOptions {
  executable?: string
  /** Node flags added to the worker's own, for a bench that inspects it; none in Mako. */
  execArgv?: string[]
  env?: NodeJS.ProcessEnv
  startupMs?: number
  onSpawn?: (child: ChildProcess) => void
}

/** One worker process: loaded and waiting, then serving one task's session. */
export class ControlWorker {
  readonly exited: Promise<"stopped" | "failed">
  /** Resolves with the build of the code it loaded. */
  readonly loaded: Promise<string>
  private readonly child: ChildProcess
  private readonly startupMs: number
  private stopping: Promise<void> | undefined
  private gone = false

  constructor(options: ControlWorkerOptions = {}) {
    const supplied = options.env ?? process.env
    const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1" }
    for (const key of INHERITED) if (supplied[key] !== undefined) env[key] = supplied[key]
    this.startupMs = options.startupMs ?? 20_000
    this.child = fork(fileURLToPath(new URL("./desktop-session-worker.js", import.meta.url)), [], {
      execPath: options.executable ?? process.execPath,
      execArgv: [...WORKER_V8_FLAGS, ...options.execArgv ?? []],
      env,
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    })
    // Never echo driver/page contents or launch credentials into provider logs.
    this.child.stderr?.resume()
    this.exited = new Promise((resolve) => {
      const done = (code: number | null) => {
        this.gone = true
        resolve(code === 0 ? "stopped" : "failed")
      }
      this.child.once("exit", done)
      this.child.once("error", () => done(null))
    })
    this.loaded = this.until("loaded", (reply) => reply.kind === "loaded" ? reply.build : undefined)
    void this.loaded.catch(() => this.stop())
    options.onSpawn?.(this.child)
  }

  /** On Windows, the worker's own pipe and its secret, once bound. */
  private relay: KeptPipe | undefined

  get pid(): number | undefined {
    return this.gone ? undefined : this.child.pid
  }

  /**
   * Serve one task's session on a listener this process made, which the
   * worker accepts on from now on. Refused before anything is sent when the
   * worker loaded other code than the session's clients speak.
   */
  async bind(
    config: DesktopSessionConfig,
    descriptor: SessionDescriptor,
    directory: string,
    listener: Server,
    /** With `config.nativeOnDemand`: what the host answers when the worker first needs the driver. */
    wantNative?: () => Promise<NativeAnswer>
  ): Promise<void> {
    if ((await this.loaded) !== descriptor.build)
      throw new ControlFault(
        "incompatible-session",
        "Local Control is off for this task: this Mako host is older than the Local Control code on disk. Restart Mako to load it; no action was dispatched.",
        "not-dispatched"
      )
    if (this.stopping || this.gone || !this.child.connected)
      throw new ControlFault("session-closed", "Local Control ended during startup.", "not-dispatched")
    const ready = this.until("ready", (reply) => reply.kind === "ready" || undefined)
    if (wantNative) this.child.on("message", (raw: Serializable) => {
      const asked = DesktopWorkerReplySchema.safeParse(raw)
      if (this.stopping || !asked.success || asked.data.kind !== "native-wanted") return
      const { id } = asked.data
      void wantNative()
        .catch((error: Error): NativeAnswer => ({ refused: `The desktop for computer use couldn't be started: ${error.message.slice(0, 400)}` }))
        .then((answer) => {
          if (!this.stopping && !this.gone && this.child.connected) this.child.send({ kind: "native-answer", id, answer }, () => {})
        })
    })
    if (onWindows()) {
      // Node hands no pipe to another process on Windows: the worker listens on a pipe drawn for it here, and each
      // connection this process accepted is relayed there (`hand`).
      this.relay = drawKeptPipe("mako-control-worker")
      this.child.send({ kind: "bind", config, descriptor, directory, relay: this.relay }, (error) => {
        if (error) void this.stop()
      })
    } else
      this.child.send({ kind: "bind", config, descriptor, directory }, listener, (error) => {
        if (error) void this.stop()
      })
    await ready
  }

  /** A connection that reached this process first; the worker answers it, or `orElse` when it can't. */
  hand(connection: Socket, orElse: (connection: Socket) => void): void {
    if (this.gone || !this.child.connected) return orElse(connection)
    if (this.relay) {
      const relay = this.relay
      relayConnection(connection, () => connectProven(relay.pipe, relay.proof), orElse)
      return
    }
    this.child.send({ kind: "connection" }, connection, (error) => {
      if (error) orElse(connection)
    })
  }

  stop(): Promise<void> {
    return (this.stopping ??= (async () => {
      if (!this.gone && this.child.connected) this.child.send({ kind: "stop" }, () => {})
      const deadline = setTimeout(() => this.child.kill("SIGKILL"), 17_000)
      try {
        await this.exited
      } finally {
        clearTimeout(deadline)
      }
    })())
  }

  /** The first reply `pick` accepts; a failure, an exit or the deadline rejects. */
  private until<T>(what: string, pick: (reply: DesktopWorkerReply) => T | undefined): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error(`Local Control worker didn't report ${what} in time`)), this.startupMs)
      const received = (raw: Serializable) => {
        const reply = DesktopWorkerReplySchema.safeParse(raw)
        if (!reply.success) return
        if (reply.data.kind === "failed") return fail(new Error("Local Control session startup failed"))
        const value = pick(reply.data)
        if (value === undefined) return
        settle()
        resolve(value)
      }
      const settle = () => {
        clearTimeout(timer)
        this.child.off("message", received)
      }
      const fail = (error: Error) => {
        settle()
        reject(error)
      }
      this.child.on("message", received)
      void this.exited.then(() => fail(new Error("Local Control worker exited before becoming ready")))
    })
  }
}

/**
 * Only a session still waiting for its first call can take a spare. Warm one
 * while another session is serving calls. A worker belongs to its session
 * from the moment it is taken, even while it loads.
 */
export class ControlWorkers {
  /** The pool owns cleanup policy, including sessions that borrow its workers. */
  readonly cleanup: ControlCleanupPolicy
  /** The engine this process loaded, hashed as the pool is made; a worker that loaded other code is newer. */
  readonly build: Promise<string>
  private readonly waiting = new Set<string>()
  private readonly serving = new Set<string>()
  private readonly retiring = new Set<Promise<void>>()
  private spare: ControlWorker | undefined
  private launchesSwept: Promise<void> | undefined
  private quiet: NodeJS.Timeout | undefined
  private closed = false
  private outdated = false
  private readonly options: ControlWorkerOptions & { spare: boolean; quietMs: number }

  constructor(options: ControlWorkerOptions & { spare?: boolean; quietMs?: number; cleanup?: ControlCleanupPolicy } = {}) {
    this.options = { ...options, spare: options.spare ?? true, quietMs: options.quietMs ?? 10 * 60_000 }
    this.cleanup = Object.freeze({ ...(options.cleanup ?? GLOBAL_CONTROL_CLEANUP) })
    this.build = controlSessionBuild()
    void this.build.catch(() => {})
  }

  /** Global, same-user abandoned cleanup once per pool; never started for an explicitly owned root. */
  sweepAbandonedLaunches(): void {
    if (this.cleanup.scope === "owned") return
    this.launchesSwept ??= sweepAbandonedLaunches().catch(() => {})
  }

  /**
   * The code on disk is newer than this process's: a worker loaded it. New
   * tasks go without Local Control until a restart.
   */
  get stale(): boolean {
    return this.outdated
  }

  /** The spare's process, while one is loaded or loading. */
  get sparePid(): number | undefined {
    return this.spare?.pid
  }

  /** Settles once the spare in place now has loaded or failed to; at once when there is none. */
  spareLoaded(): Promise<void> {
    return this.spare ? this.spare.loaded.then(() => {}, () => {}) : Promise.resolve()
  }

  /** The launch can now receive its first connection. */
  listening(session: string): void {
    if (!this.options.spare || this.closed) return
    this.waiting.add(session)
    this.refill()
  }

  take(session: string): ControlWorker {
    if (this.closed) throw new Error("Local Control supervisor is closing")
    this.waiting.delete(session)
    return this.detachSpare() ?? this.spawn()
  }

  /** A successful bind is evidence of use. Loading or failing to bind isn't. */
  bound(session: string): void {
    if (!this.options.spare || this.closed) return
    this.serving.add(session)
    this.refill()
  }

  ended(session: string): void {
    this.waiting.delete(session)
    this.serving.delete(session)
    if (!this.waiting.size || !this.serving.size) this.retireSpare()
  }

  async close(): Promise<void> {
    this.closed = true
    this.retireSpare()
    await Promise.all(this.retiring)
  }

  private detachSpare(): ControlWorker | undefined {
    clearTimeout(this.quiet)
    this.quiet = undefined
    const spare = this.spare
    this.spare = undefined
    return spare
  }

  private retireSpare(): void {
    const spare = this.detachSpare()
    if (!spare) return
    // A new session can arrive before this child exits. Never lend it a stopping worker.
    const stopped = spare.stop()
    this.retiring.add(stopped)
    void stopped.then(() => this.retiring.delete(stopped))
  }

  private refill(): void {
    if (this.closed || this.outdated || this.spare || !this.waiting.size || !this.serving.size) return
    const spare = this.spawn()
    this.spare = spare
    this.quiet = setTimeout(() => this.retireSpare(), this.options.quietMs)
    this.quiet.unref()
    void spare.exited.then(() => {
      if (this.spare === spare) this.detachSpare()
    })
  }

  private spawn(): ControlWorker {
    const worker = new ControlWorker(this.options)
    void Promise.all([worker.loaded, this.build]).then(([loaded, own]) => {
      if (loaded === own) return
      this.outdated = true
      this.retireSpare()
    }, () => {})
    return worker
  }
}

/**
 * Joins a connection this process accepted to one it makes to where the connection is served (Windows, where no
 * connection can be handed to another process). The client is listened to from the start, so one that drops while the
 * other side is being reached is an ended relay, never an unheard error; whichever side ends or fails takes the other
 * with it, and a side reached after the client has gone is closed at once. `orElse` answers a client that is still
 * there when the other side can't be reached.
 */
export function relayConnection(connection: Socket, connect: () => Promise<Socket>, orElse: (connection: Socket) => void): void {
  let gone = false
  let upstream: Socket | undefined
  const end = () => {
    gone = true
    connection.destroy()
    upstream?.destroy()
  }
  connection.on("error", end)
  connection.on("close", end)
  void connect().then((reached) => {
    if (gone || connection.destroyed) {
      reached.destroy()
      return
    }
    upstream = reached
    reached.on("error", end)
    reached.on("close", end)
    connection.pipe(reached)
    reached.pipe(connection)
  }, () => {
    if (gone || connection.destroyed) return
    connection.off("error", end)
    connection.off("close", end)
    orElse(connection)
  })
}
