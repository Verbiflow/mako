import { createServer, createConnection, type Server, type Socket } from "node:net"
import { mkdir, chmod, lstat, readFile, rmdir, unlink } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { randomUUID } from "node:crypto"
import { spawn as spawnPty, type IDisposable, type IPty } from "@lydell/node-pty"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import {
  prepareMacosTerminalLogin,
  wrapMacosTerminalLogin,
} from "./macos-login.js"
import { childProcessEnv } from "../base/child-environment.js"
import { TerminalHistoryFilter } from "./history-filter.js"
import { killTerminalProcessGroups } from "./process-groups.js"
import { loginShell, terminalShell } from "./shell.js"
import { readKeptPipe } from "../base/kept-pipe.js"
import { requireProof } from "../base/pipe-handshake.js"
import { restrictPipe } from "../base/pipe-restriction.js"
import { TerminalSaves } from "./saves.js"
import type { TerminalSession } from "../contracts/terminal.js"
import {
  BoundedTerminalHistory,
  JsonLineDecoder,
  TERMINAL_DAEMON_VERSION,
  TERMINAL_FLOW_HIGH_BYTES,
  TERMINAL_FLOW_LOW_BYTES,
  TERMINAL_MAX_SESSIONS,
  TERMINAL_OUTPUT_CHUNK_BYTES,
  TERMINAL_OUTPUT_WINDOW_MS,
  TERMINAL_PROTOCOL_VERSION,
  encodeTerminalFrame,
  parseTerminalRequest,
  parseTerminalResponse,
  splitTerminalOutput,
  type TerminalDaemonEvent,
  type TerminalRequest,
  type TerminalResponse,
  type TerminalResult,
} from "./protocol.js"

interface LiveSession {
  summary: TerminalSession
  history: BoundedTerminalHistory
  historyFilter: TerminalHistoryFilter
  pty: IPty | null
  /** The shell's own names (`zsh`, `login`): a foreground process named otherwise is a program it runs. */
  shells?: ReadonlySet<string>
  flowPaused: boolean
  pendingOutput: Array<{ sequence: number; data: string }>
  /** What the PTY said since the last frame, not yet in history or numbered (`frameOutput`). */
  unframed: string
  frameTimer?: NodeJS.Timeout
  lastFrameAt: number
  dataListener?: IDisposable
  exitListener?: IDisposable
}

interface SessionConsumer {
  pendingBytes: number
  pendingOutput: Map<number, number>
  snapshotSequence: number
}

interface ClientConnection {
  socket: Socket
  decoder: JsonLineDecoder
  blocked: boolean
  sessions: Map<string, SessionConsumer>
}

interface PersistedSession {
  summary: TerminalSession
  history: string
}

interface PersistedState {
  version: number
  savedAt: number
  sessions: PersistedSession[]
}

const persistedSessionSchema = z.lazy(() => z.object({
  history: z.string(),
  summary: z.object({
    id: z.string(),
    title: z.string(),
    cwd: z.string(),
    createdAt: z.number().finite(),
    updatedAt: z.number().finite(),
    status: z.enum(["running", "exited", "interrupted"]),
    cols: z.number().int(),
    rows: z.number().int(),
    sequence: z.number().int(),
    exitCode: z.number().int().optional(),
  }),
}))
const persistedStateSchema = z.lazy(() => z.object({
  version: z.literal(TERMINAL_PROTOCOL_VERSION),
  savedAt: z.number().finite(),
  sessions: z.array(persistedSessionSchema).max(TERMINAL_MAX_SESSIONS),
}))
const errnoSchema = z.lazy(() => z.object({ code: z.string() }))

const endpoint = argument("--endpoint")
const stateDir = argument("--state-dir")
const build = optionalArgument("--build")
const historyFile = join(stateDir, "sessions.json")
const sessions = new Map<string, LiveSession>()
const clients = new Set<ClientConnection>()
const ENDPOINT_CHECK_MS = 5_000
/** How soon after a change its save goes. */
const PERSIST_MS = 2_000
let server: Server | null = null
let stopping = false

function optionalArgument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function argument(name: string) {
  const value = optionalArgument(name)
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

function sessionCopy(session: TerminalSession): TerminalSession {
  return { ...session }
}

function response(
  id: number,
  result: TerminalResult,
  protocol = TERMINAL_PROTOCOL_VERSION
): TerminalResponse {
  return {
    protocol,
    type: "response",
    id,
    ok: true,
    result,
  }
}

function failure(
  id: number,
  error: string,
  code: TerminalResponse["code"] = "invalid-request"
): TerminalResponse {
  return {
    protocol: TERMINAL_PROTOCOL_VERSION,
    type: "response",
    id,
    ok: false,
    error,
    code,
  }
}

function send(connection: ClientConnection, frame: TerminalResponse | TerminalDaemonEvent) {
  if (!connection.socket.write(encodeTerminalFrame(frame))) connection.blocked = true
}

function broadcast(event: TerminalDaemonEvent, sessionId?: string) {
  const frame = encodeTerminalFrame(event)
  for (const client of clients) {
    const consumer = sessionId ? client.sessions.get(sessionId) : undefined
    if (sessionId && !consumer) continue
    if (event.type === "output" && consumer && event.sequence <= consumer.snapshotSequence) continue
    // Status/removal must survive socket backpressure too. Output is gated by drainSessionOutput.
    const writable = client.socket.write(frame)
    if (event.type === "output" && consumer) {
      const bytes = Buffer.byteLength(event.data)
      consumer.pendingOutput.set(event.sequence, bytes)
      consumer.pendingBytes += bytes
      reconcileProducerFlow(event.sessionId)
    }
    if (!writable) client.blocked = true
  }
}

function reconcileProducerFlow(sessionId: string) {
  const session = sessions.get(sessionId)
  if (!session?.pty) return
  const consumers = [...clients].flatMap((client) => {
    const consumer = client.sessions.get(sessionId)
    return consumer ? [consumer] : []
  })
  const shouldPause = consumers.some(
    (client) => client.pendingBytes >= TERMINAL_FLOW_HIGH_BYTES
  )
  const shouldResume = consumers.every(
    (client) => client.pendingBytes <= TERMINAL_FLOW_LOW_BYTES
  )
  if (!session.flowPaused && shouldPause) {
    try {
      session.pty.pause()
      session.flowPaused = true
    } catch {
      return
    }
  } else if (session.flowPaused && shouldResume) {
    try {
      session.pty.resume()
      session.flowPaused = false
      drainSessionOutput(session)
    } catch {
      return
    }
  }
}

function attachConsumer(connection: ClientConnection, sessionId: string, snapshotSequence: number) {
  connection.sessions.set(sessionId, { pendingOutput: new Map(), pendingBytes: 0, snapshotSequence })
  reconcileProducerFlow(sessionId)
}

function detachConsumer(connection: ClientConnection, sessionId: string) {
  connection.sessions.delete(sessionId)
  reconcileProducerFlow(sessionId)
}

function acknowledgeOutput(connection: ClientConnection, sessionId: string, sequence: number) {
  const consumer = connection.sessions.get(sessionId)
  if (!consumer) return
  for (const [sentSequence, bytes] of consumer.pendingOutput) {
    if (sentSequence > sequence) continue
    consumer.pendingOutput.delete(sentSequence)
    consumer.pendingBytes -= bytes
  }
  reconcileProducerFlow(sessionId)
}

function publishStatus(session: LiveSession) {
  broadcast({
    protocol: TERMINAL_PROTOCOL_VERSION,
    type: "status",
    session: sessionCopy(session.summary),
  })
}

/** Something to save: it goes within `PERSIST_MS` (`TerminalSaves`). */
function markDirty() {
  saves.changed()
}

/** A process name as the shell's is compared with it: a login shell's leading `-` and any folder dropped. */
function programName(name: string): string {
  return basename(name).replace(/^-/, "")
}

/**
 * Every session, a running one with the program in its foreground when that isn't the shell itself (`npm`, `cargo`),
 * read from the PTY as it's listed: what keeps a cloud machine awake under a silent build.
 */
function listSessions() {
  return [...sessions.values()]
    .map((session) => {
      const copy = sessionCopy(session.summary)
      const foreground = session.summary.status === "running" ? foregroundOf(session) : undefined
      return foreground ? { ...copy, foreground } : copy
    })
    .sort((left, right) => right.createdAt - left.createdAt)
}

function foregroundOf(session: LiveSession): string | undefined {
  try {
    const name = session.pty?.process
    return name && !session.shells?.has(programName(name)) ? programName(name) : undefined
  } catch {
    return undefined
  }
}


async function createSession(
  request: Extract<TerminalRequest, { type: "create" }>
) {
  if (sessions.size >= TERMINAL_MAX_SESSIONS) {
    throw new Error(`Terminal session limit reached (${TERMINAL_MAX_SESSIONS})`)
  }
  const now = Date.now()
  const id = randomUUID()
  // A shell in Mako's terminal is the user's, not the host's: it must not
  // inherit the data root and socket the host was launched with.
  const env: NodeJS.ProcessEnv = {
    ...childProcessEnv(process.env),
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
  }
  // A host started without `$SHELL` (a cloud machine's) still tells its shells, and what they run, whose shell it is.
  if (!env.SHELL && process.platform !== "win32") env.SHELL = loginShell()
  delete env.ELECTRON_RUN_AS_NODE
  await prepareMacosTerminalLogin()
  const shell = wrapMacosTerminalLogin(terminalShell(), env)
  const pty = spawnPty(shell.file, shell.args, {
    name: "xterm-256color",
    cwd: request.cwd,
    cols: request.cols,
    rows: request.rows,
    env,
  })
  const session: LiveSession = {
    summary: {
      id,
      title: request.title?.trim() || basename(request.cwd) || "Terminal",
      cwd: request.cwd,
      createdAt: now,
      updatedAt: now,
      status: "running",
      cols: request.cols,
      rows: request.rows,
      sequence: 0,
    },
    history: new BoundedTerminalHistory(),
    historyFilter: new TerminalHistoryFilter((title) => {
      if (session.summary.title === title) return
      session.summary.title = title
      publishStatus(session)
    }),
    pty,
    shells: new Set([programName(shell.file), programName(terminalShell().file), "login"]),
    flowPaused: false,
    pendingOutput: [],
    unframed: "",
    lastFrameAt: 0,
  }
  session.dataListener = pty.onData((data) => receiveOutput(session, data))
  session.exitListener = pty.onExit(({ exitCode }) => finishSession(session, exitCode))
  sessions.set(id, session)
  markDirty()
  publishStatus(session)
  return session
}

function drainSessionOutput(session: LiveSession) {
  const hasConsumer = [...clients].some(
    (client) => client.sessions.has(session.summary.id)
  )
  if (!hasConsumer) {
    session.pendingOutput = []
    return
  }
  while (!session.flowPaused) {
    const transportBlocked = [...clients].some(
      (client) =>
        client.sessions.has(session.summary.id) && client.blocked
    )
    if (transportBlocked) return
    const output = session.pendingOutput.shift()
    if (!output) return
    broadcast(
      {
        protocol: TERMINAL_PROTOCOL_VERSION,
        type: "output",
        sessionId: session.summary.id,
        sequence: output.sequence,
        data: output.data,
      },
      session.summary.id
    )
  }
}

/**
 * The PTY's output, framed: after a quiet spell it goes at once, and what follows within `TERMINAL_OUTPUT_WINDOW_MS`
 * waits for that deadline (a later read never pushes it back) or for a full chunk.
 */
function receiveOutput(session: LiveSession, data: string) {
  session.unframed += data
  if (session.unframed.length >= TERMINAL_OUTPUT_CHUNK_BYTES) {
    frameOutput(session)
    return
  }
  if (session.frameTimer) return
  const wait = session.lastFrameAt + TERMINAL_OUTPUT_WINDOW_MS - performance.now()
  if (wait <= 0) frameOutput(session)
  else session.frameTimer = setTimeout(() => frameOutput(session), wait)
}

/**
 * Numbers what the PTY said since the last frame and sends it. A snapshot never holds unframed output, so a client
 * that attaches meanwhile gets it as the next frame; a save, the shell's exit and its removal frame it first.
 */
function frameOutput(session: LiveSession) {
  if (session.frameTimer) clearTimeout(session.frameTimer)
  session.frameTimer = undefined
  const data = session.unframed
  if (!data) return
  session.unframed = ""
  session.lastFrameAt = performance.now()
  for (const chunk of splitTerminalOutput(data)) {
    session.history.append(session.historyFilter.push(chunk))
    session.summary.sequence += 1
    session.summary.updatedAt = Date.now()
    session.pendingOutput.push({
      sequence: session.summary.sequence,
      data: chunk,
    })
  }
  drainSessionOutput(session)
  markDirty()
}

function terminateSession(session: LiveSession) {
  if (session.frameTimer) clearTimeout(session.frameTimer)
  session.frameTimer = undefined
  session.unframed = ""
  session.dataListener?.dispose()
  session.exitListener?.dispose()
  const pty = session.pty
  session.dataListener = undefined
  session.exitListener = undefined
  session.pty = null
  session.flowPaused = false
  if (!pty) return
  try {
    killTerminalProcessGroups(pty.pid, () => pty.kill())
  } catch {
    try {
      pty.kill()
    } catch {
      return
    }
  }
}

function finishSession(session: LiveSession, exitCode: number) {
  if (sessions.get(session.summary.id) !== session) return
  // The shell's last words go before the status that says it exited.
  frameOutput(session)
  session.pty = null
  session.flowPaused = false
  session.dataListener?.dispose()
  session.exitListener?.dispose()
  session.dataListener = undefined
  session.exitListener = undefined
  session.summary.status = "exited"
  session.summary.exitCode = exitCode
  session.summary.updatedAt = Date.now()
  markDirty()
  publishStatus(session)
  void persist()
}

function getSession(id: string) {
  const session = sessions.get(id)
  if (!session) throw new Error("Terminal session was not found")
  return session
}

async function handleRequest(connection: ClientConnection, request: TerminalRequest) {
  try {
    if (request.type === "hello") {
      const hello: Extract<TerminalResult, { kind: "hello" }> = {
        kind: "hello",
        daemonVersion: TERMINAL_DAEMON_VERSION,
        pid: process.pid,
      }
      if (build !== undefined) hello.daemonBuild = build
      send(connection, response(request.id, hello, request.protocol))
      return
    }
    if (request.type === "list") {
      send(connection, response(request.id, { kind: "sessions", sessions: listSessions() }))
      return
    }
    if (request.type === "create") {
      const session = await createSession(request)
      send(connection, response(request.id, { kind: "session", session: sessionCopy(session.summary) }))
      return
    }
    if (request.type === "attach") {
      const session = getSession(request.sessionId)
      // This client's snapshot already contains queued output. Other clients
      // still need those frames; attaching must not clear their shared queue.
      attachConsumer(connection, request.sessionId, session.summary.sequence)
      send(
        connection,
        response(request.id, {
          kind: "snapshot",
          snapshot: {
            session: sessionCopy(session.summary),
            data: session.history.text(),
            sequence: session.summary.sequence,
          },
        })
      )
      return
    }
    if (request.type === "detach") {
      detachConsumer(connection, request.sessionId)
      send(connection, response(request.id, { kind: "ok" }))
      return
    }
    if (request.type === "ack") {
      acknowledgeOutput(
        connection,
        request.sessionId,
        request.sequence
      )
      send(connection, response(request.id, { kind: "ok" }))
      return
    }
    if (request.type === "write") {
      const session = getSession(request.sessionId)
      if (!session.pty || session.summary.status !== "running") {
        throw new Error("This terminal is not running. Start a new terminal to continue.")
      }
      session.pty.write(request.data)
      send(connection, response(request.id, { kind: "ok" }))
      return
    }
    if (request.type === "resize") {
      const session = getSession(request.sessionId)
      session.summary.cols = request.cols
      session.summary.rows = request.rows
      session.summary.updatedAt = Date.now()
      session.pty?.resize(request.cols, request.rows)
      markDirty()
      publishStatus(session)
      send(connection, response(request.id, { kind: "ok" }))
      return
    }
    if (request.type === "kill") {
      const session = sessions.get(request.sessionId)
      if (!session) { send(connection, response(request.id, { kind: "ok" })); return }
      terminateSession(session)
      sessions.delete(request.sessionId)
      for (const client of clients) client.sessions.delete(request.sessionId)
      markDirty()
      broadcast({
        protocol: TERMINAL_PROTOCOL_VERSION,
        type: "removed",
        sessionId: request.sessionId,
      })
      send(connection, response(request.id, { kind: "ok" }))
      void persist()
      return
    }
    if (request.type === "replace") {
      await persist(true)
      send(
        connection,
        response(request.id, { kind: "ok" }, request.protocol)
      )
      setTimeout(() => void shutdown(0), 25)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const code = message.includes("limit") ? "limit" : message.includes("not found") ? "not-found" : "invalid-request"
    send(connection, failure(request.id, message, code))
  }
}

function accept(socket: Socket) {
  socket.setNoDelay(true)
  const connection: ClientConnection = {
    socket,
    decoder: new JsonLineDecoder(),
    blocked: false,
    sessions: new Map(),
  }
  clients.add(connection)
  socket.on("drain", () => {
    connection.blocked = false
    for (const sessionId of connection.sessions.keys()) {
      const session = sessions.get(sessionId)
      if (session) drainSessionOutput(session)
    }
  })
  socket.on("data", (chunk) => {
    try {
      for (const value of connection.decoder.push(chunk)) {
        const request = parseTerminalRequest(value)
        if (request) void handleRequest(connection, request)
        else send(connection, failure(0, "Invalid terminal protocol request"))
      }
    } catch (error) {
      send(connection, failure(0, error instanceof Error ? error.message : String(error)))
      socket.destroy()
    }
  })
  const drop = () => {
    clients.delete(connection)
    for (const sessionId of connection.sessions.keys()) reconcileProducerFlow(sessionId)
  }
  socket.on("close", drop)
  socket.on("error", drop)
}

/** Writes every session as it stands now, through a temporary file. */
async function writeState(): Promise<void> {
  for (const session of sessions.values()) frameOutput(session)
  const state: PersistedState = {
    version: TERMINAL_PROTOCOL_VERSION,
    savedAt: Date.now(),
    sessions: [...sessions.values()].map((session) => ({
      summary: sessionCopy(session.summary),
      history: session.history.base64(),
    })),
  }
  await writeFileAtomically(historyFile, JSON.stringify(state))
}

/** A terminal change's saves, a beat behind it; a stop or a request forces one (`persist(true)`). */
const saves = new TerminalSaves(writeState, PERSIST_MS)

function persist(force = false): Promise<void> {
  return saves.save(force)
}

async function restore() {
  try {
    const parsed = persistedStateSchema.safeParse(
      JSON.parse(await readFile(historyFile, "utf8"))
    )
    if (!parsed.success) return
    for (const saved of parsed.data.sessions) {
      const history = new BoundedTerminalHistory()
      const legacy = new BoundedTerminalHistory()
      legacy.restore(saved.history)
      const historyFilter = new TerminalHistoryFilter()
      history.append(historyFilter.push(legacy.text()))
      sessions.set(saved.summary.id, {
        summary: {
          ...saved.summary,
          status:
            saved.summary.status === "running"
              ? "interrupted"
              : saved.summary.status,
        },
        history,
        historyFilter,
        pty: null,
        flowPaused: false,
        pendingOutput: [],
        unframed: "",
        lastFrameAt: 0,
      })
    }
  } catch {
    return
  }
}

function probe(path: string) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(path)
    const done = (active: boolean) => {
      socket.destroy()
      resolve(active)
    }
    socket.once("connect", () => done(true))
    socket.once("error", () => done(false))
  })
}

function listen(instance: Server) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error)
    instance.once("error", onError)
    instance.listen(endpoint, () => {
      instance.off("error", onError)
      resolve()
    })
  })
}

async function startServer() {
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  await chmod(stateDir, 0o700)
  await restore()
  const instance = createServer(accept)
  if (process.platform === "win32") {
    // The pipe and secret its client drew for this start and published beside the sessions: every connection proves
    // it knows the secret before a request is read (`base/pipe-handshake.ts`). One started on any other name refuses.
    const kept = readKeptPipe(join(stateDir, "pipe.json"), "mako-terminal")
    if (kept?.pipe !== endpoint) throw new Error("The terminal daemon's pipe isn't the one its profile published")
    requireProof(instance, () => kept.proof)
  }
  try {
    await listen(instance)
  } catch (error) {
    const parsed = errnoSchema.safeParse(error)
    const code = parsed.success ? parsed.data.code : ""
    if (process.platform === "win32" || code !== "EADDRINUSE") throw error
    if (await probe(endpoint)) return
    await unlink(endpoint).catch(() => undefined)
    await listen(instance)
  }
  server = instance
  if (process.platform === "win32") void restrictPipe([endpoint], "the terminal daemon's pipe")
  if (process.platform !== "win32") {
    // The path is ours only while it reaches this process. A successor can rebind it between `listen` and any look at
    // it, and an inode read after that is the successor's, which the watch would then never see change. So the inode
    // counts once the path, read after it, still answers with this daemon's pid; otherwise it was taken while starting.
    // A path gone before it could be read was taken too, and is no longer this daemon's to remove.
    const ino = await chmod(endpoint, 0o600)
      .then(() => lstat(endpoint))
      .then((info) => info.ino, () => null)
    if (ino === null || !(await reachesThisDaemon(endpoint))) {
      await shutdown(0, "orphaned")
      return
    }
    watchEndpoint(ino)
  }
}

/** Whether `path` answers a hello with this process's pid: a probe that ends at once, whatever it meets. */
function reachesThisDaemon(path: string) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(path)
    const decoder = new JsonLineDecoder()
    const done = (ours: boolean) => {
      socket.destroy()
      resolve(ours)
    }
    socket.once("connect", () =>
      socket.write(encodeTerminalFrame({ protocol: TERMINAL_PROTOCOL_VERSION, id: 0, type: "hello", clientVersion: TERMINAL_DAEMON_VERSION }))
    )
    socket.on("data", (chunk) => {
      for (const value of decoder.push(chunk)) {
        const answer = parseTerminalResponse(value)
        if (answer) return done(answer.ok && answer.result?.kind === "hello" && answer.result.pid === process.pid)
      }
    })
    socket.once("error", () => done(false))
    socket.once("close", () => done(false))
  })
}

/**
 * A daemon whose socket path was unlinked or rebound by a successor can
 * never be reached again, yet it kept its shells, its CPU and a timer that
 * rewrote the successor's history file every two seconds. It leaves instead,
 * without touching the files that now belong to the new owner.
 *
 * A daemon whose state directory was deleted belongs to a profile that no
 * longer exists. A long profile path puts the socket in the temp directory,
 * outside the profile, so deleting a throwaway profile never unlinks it and
 * the daemon would otherwise run until logout.
 */
function watchEndpoint(inode: number) {
  const timer = setInterval(() => {
    void Promise.all([
      lstat(endpoint)
        .then((info) => info.ino !== inode)
        .catch((error) => errnoSchema.safeParse(error).data?.code === "ENOENT"),
      lstat(stateDir)
        .then(() => false)
        .catch((error) => errnoSchema.safeParse(error).data?.code === "ENOENT"),
    ]).then(([orphaned, removed]) => {
      if (removed) void shutdown(0, "removed")
      else if (orphaned) void shutdown(0, "orphaned")
    })
  }, ENDPOINT_CHECK_MS)
  timer.unref()
}

async function shutdown(code: number, reason: "stop" | "orphaned" | "removed" = "stop") {
  if (stopping) return
  stopping = true
  if (reason === "stop") await persist(true).catch(() => undefined)
  for (const session of sessions.values()) terminateSession(session)
  for (const client of clients) client.socket.destroy()
  // Closing a Unix socket server unlinks its path, which a successor may own.
  if (reason !== "orphaned") server?.close()
  if (reason !== "orphaned" && process.platform !== "win32") {
    await unlink(endpoint).catch(() => undefined)
    if (dirname(endpoint) !== stateDir) await rmdir(dirname(endpoint)).catch(() => undefined)
  }
  process.exit(code)
}

process.title = "mako-terminal-daemon"
process.on("SIGTERM", () => void shutdown(0))
process.on("SIGINT", () => void shutdown(0))
process.on("uncaughtException", () => void shutdown(1))
process.on("unhandledRejection", () => void shutdown(1))

void startServer().catch(() => void shutdown(1))
