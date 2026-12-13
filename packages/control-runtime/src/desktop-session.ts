import { refuseControlConnection } from "./control-refusal.js"
import {
  CONTROL_SESSION_PROTOCOL,
  type SessionDescriptor,
  type SessionOperation,
} from "./control-session-protocol.js"
import type { Socket } from "node:net"
import { randomUUID } from "node:crypto"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { ControlFault } from "@mako/control/control/fault"
import type { ControlSteps } from "@mako/control/program"
import { listenPrivateControlSocket, type ControlCleanupPolicy } from "./private-socket.js"
import { createLaunchFolder } from "./launch-folders.js"
import { onWindows } from "./platform.js"
import { ControlWorkers, type ControlWorker, type ControlWorkerOptions } from "./control-workers.js"
import type { DesktopSessionConfig, NativeAnswer } from "./desktop-session-config.js"

export interface ControlLaunch {
  bin: string
  command: string
  sessionFile: string
}
type NativeDriver = NonNullable<DesktopSessionConfig["native"]>
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`

/**
 * A task's Local Control session, ready at once and started on first use.
 * The launch files and the listening socket exist from the start, so the
 * agent's environment is the same as ever; the first connection, from the CLI
 * or from this process's own `request`, takes a worker and hands it the
 * socket with every connection waiting on it. A task that never uses the
 * computer never starts one.
 */
export async function startDesktopControlSession(
  input: DesktopSessionConfig,
  options: ControlWorkerOptions & {
    /** The task's grant on the host's driver broker, resolved when the session first starts, in place of `input.native`. */
    native?: () => Promise<NativeDriver | undefined>
    /** The task's browser access, resolved when the session first starts, in place of `input.browser`. */
    browser?: () => Promise<DesktopSessionConfig["browser"]>
    /**
     * Without a grant at its start: what the host answers at the task's first computer use, starting a desktop for
     * it where it can (a cloud machine's, `ControlSessions`'s `wantNative`).
     */
    wantNative?: () => Promise<NativeAnswer>
  } & (
    | { workers: ControlWorkers; cleanup?: never }
    | { workers?: undefined; cleanup?: ControlCleanupPolicy }
  ) = {}
) {
  const workers = options.workers ?? new ControlWorkers({ ...options, spare: false })
  workers.sweepAbandonedLaunches()
  const directory = await createLaunchFolder(workers.cleanup)
  const files = join(directory, "session")
  // Windows runs no `#!/bin/sh`: the command is a batch file, found as `mako-control` by PATHEXT.
  const command = join(directory, onWindows() ? "mako-control.cmd" : "mako-control")
  const sessionFile = join(files, "session.json")
  let state: "waiting" | "starting" | "running" | "ended" = "waiting"
  let worker: ControlWorker | undefined
  const waiting: Socket[] = []
  let ended!: (reason: "stopped" | "failed") => void
  const exited = new Promise<"stopped" | "failed">((resolve) => { ended = resolve })
  let closing: Promise<void> | undefined
  let listener: Awaited<ReturnType<typeof listenPrivateControlSocket>> | undefined
  let descriptor: SessionDescriptor | undefined

  /** `close` can end the session while a start awaits. */
  const over = () => state === "ended"
  const closed = (connection: Socket) =>
    refuseControlConnection(connection, { code: "session-closed", message: "This task's Local Control session has ended; no action was dispatched." })
  const finish = (reason: "stopped" | "failed", fault?: { code: string; message: string }) =>
    (closing ??= (async () => {
      state = "ended"
      if (descriptor) workers.ended(descriptor.session)
      for (const connection of waiting.splice(0)) {
        if (fault) refuseControlConnection(connection, fault)
        else closed(connection)
      }
      // Stop the worker even when it hasn't acknowledged the handoff. A failed
      // stop must still close the listener and remove the launch files.
      const results = await Promise.allSettled([
        Promise.resolve().then(() => worker?.stop()),
        Promise.resolve().then(() => listener?.close()),
      ])
      try {
        await rm(directory, { recursive: true, force: true })
        if (results.some((result) => result.status === "rejected"))
          throw new Error("Local Control cleanup failed")
      } catch (error) {
        ended("failed")
        throw error
      }
      ended(reason)
    })())
  const close = () => finish("stopped")
  const failed = (error?: ControlFault) => finish("failed", error ? { code: error.code, message: error.message } : {
    code: "session-start-failed",
    message: "Local Control couldn't start for this task; no action was dispatched. Start a new task to try again.",
  })
  const start = async (session: SessionDescriptor) => {
    state = "starting"
    try {
      const taken = workers.take(session.session)
      worker = taken
      // Exit can precede either grant. The launch still owns every parked connection.
      void taken.exited.then((reason) => state === "starting" ? failed() : finish(reason)).catch(() => {})
      const native = options.native ? await options.native() : input.native
      if (over()) return
      const browser = options.browser ? await options.browser() : input.browser
      if (over()) return
      const onDemand = native ? undefined : options.wantNative
      await taken.bind({ ...input, native, browser, ...(onDemand && { nativeOnDemand: true as const }) }, session, files, listener!.server, onDemand)
      if (over()) return
      state = "running"
      workers.bound(session.session)
      for (const connection of waiting.splice(0)) taken.hand(connection, closed)
      // Windows: this process goes on accepting, and relays each connection to the worker.
      if (!onWindows()) await listener!.release()
    } catch (error) {
      await failed(error instanceof ControlFault ? error : undefined).catch(() => {})
    }
  }

  try {
    await mkdir(files, { mode: 0o700 })
    listener = await listenPrivateControlSocket(files, "session.sock", workers.cleanup)
    descriptor = {
      protocol: CONTROL_SESSION_PROTOCOL,
      build: await workers.build,
      session: randomUUID(),
      socket: listener.path,
      pid: process.pid,
      ...(listener.proof && { proof: listener.proof }),
    }
    const session = descriptor
    workers.listening(session.session)
    listener.server.on("connection", (connection: Socket) => {
      if (state === "running" && worker) return worker.hand(connection, closed)
      if (state === "ended") return closed(connection)
      // Parked until a worker serves it: one that drops meanwhile is forgotten, its error heard.
      const dropped = () => {
        const at = waiting.indexOf(connection)
        if (at >= 0) waiting.splice(at, 1)
      }
      connection.on("error", dropped)
      connection.once("close", dropped)
      waiting.push(connection)
      if (state === "waiting") void start(session)
    })
    await writeFile(sessionFile, JSON.stringify(descriptor) + "\n", { mode: 0o600, flag: "wx" })
    const executable = options.executable ?? process.execPath
    const cli = fileURLToPath(new URL("./control-cli.js", import.meta.url))
    if (onWindows()) {
      // `%` doubled, as a batch file reads it; nothing else in a path is special inside the quotes.
      const batch = (text: string) => text.replaceAll("%", "%%")
      await writeFile(
        command,
        `@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "ELECTRON_RUN_AS_NODE=1"\r\nset "MAKO_CONTROL_SESSION_FILE=${batch(sessionFile)}"\r\n"${batch(executable)}" "${batch(cli)}" %*\r\n`,
        { flag: "wx" }
      )
    } else await writeFile(
      command,
      `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexport MAKO_CONTROL_SESSION_FILE=${quote(sessionFile)}\nexec ${quote(executable)} ${quote(cli)} "$@"\n`,
      { mode: 0o700, flag: "wx" }
    )
  } catch (error) {
    await close()
    throw error
  }
  if (!options.workers) void exited.then(() => workers.close())
  return {
    // The client loads with the first request: a launch that asks for nothing holds none of it.
    request: (operation: SessionOperation, signal: AbortSignal, steps?: (steps: ControlSteps) => void) => {
      if (state === "ended")
        throw new ControlFault("session-closed", "This task's Local Control session is no longer active.", "not-dispatched")
      const descriptor = session()
      return import("./control-session-client.js").then(({ invokeControlSession }) => invokeControlSession(descriptor, operation, signal, steps))
    },
    launch: { bin: directory, command, sessionFile } satisfies ControlLaunch,
    /** The worker serving this session, once it started and while it runs. */
    get pid() {
      return state === "running" ? worker?.pid : undefined
    },
    exited,
    close,
  }

  function session(): SessionDescriptor {
    if (!descriptor) throw new Error("Local Control session isn't listening")
    return descriptor
  }
}
