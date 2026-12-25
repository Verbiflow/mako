/**
 * The Cursor SDK child: one process per live session, spoken to over stdio
 * with the contract in `wire.ts`.
 *
 * The SDK runs Cursor's agent loop in-process — the same loop `cursor-agent`
 * runs, with transport retries enabled — so this process is the provider's
 * process, spawned from the host's own executable under
 * `ELECTRON_RUN_AS_NODE`. It never imports Electron. Its stdout carries only
 * protocol lines; anything the SDK prints goes to stderr, which the host
 * drains without logging because it can carry provider input.
 */
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { preferPostQuantumTls } from "../../../base/tls-groups.js"
import { crashSummary, cursorBusyRefusal, cursorLocalSteerOutcome, cursorSdkWireError } from "./errors.js"
import { guardShellFolder } from "./shell-folder.js"
import { withoutAmbientKeys } from "./ambient-keys.js"
import { routeShellCall, type CallThread } from "../../../contracts/native-calls.js"
import { CURSOR_SDK_LOG_EVENT, CursorSdkLogEntry, cursorRunLogLine } from "./run-log.js"
import { createInterface } from "node:readline"
import { createRequire } from "node:module"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  Agent,
  AgentBusyError,
  ConfigurationError,
  Cursor,
  type AgentOptions,
  type McpServerConfig,
  type Run,
  type SDKAgent,
  type SDKMessage,
} from "@cursor/sdk"
import { SqliteLocalAgentStore } from "@cursor/sdk/sqlite"
import { unpackedPath } from "../../../base/asar-unpacked.js"
// Narrow entries: the package root loads every harness's reader into each Cursor child.
import { CURSOR_SDK_IMPORT_METADATA_KEY, CursorSdkRunCheckpoints, cursorCompactionReadings, newWindows, parseBlobDataRow, readCursorSdkAgent, parseRootContext, parseRootExtent, windowSummary, type CursorToolResult } from "@mako/sessions/cursor-sdk-index"
import { z } from "zod"
import { isJsonObject, isString } from "../../../base/json-values.js"
import {
  copyLegacyStore,
  CursorImportError,
  importedAgentDocument,
  relocateCursorAgent,
  verifyImportRevision,
  resolveImportAgentId,
  type KnownAgent,
} from "./import.js"
import { readLegacyStoreSnapshot } from "../legacy-store.js"
import { copySideStore, removeSideStore, SIDE_AGENT_TOOLS } from "./side-agents.js"
import { cloneCursorForkStore, cursorForkMetadata, cursorForkPoint, CursorForkError } from "./fork.js"
import { cursorSdkIndexPath, cursorSdkStorePath } from "@mako/sessions/cursor-sdk-paths"
import { SIDE_QUESTION_BOUNDARY, withEarlierExchanges } from "../../../contracts/live-side-questions.js"
import { lostCursorRun, recordCursorRun, settleCursorRun } from "./run-records.js"
import { cursorCallErrored, type CursorSdkModelSelection } from "@mako/sessions/cursor-sdk-content"
import {
  CURSOR_SDK_EXIT,
  CURSOR_SDK_HEADLESS,
  CURSOR_SDK_WIRE_VERSION,
  SdkHeadlessSpecSchema,
  type SdkHeadlessSpec,
  JsonValueSchema,
  SdkRequestSchema,
  turnEndedAfter,
  type JsonValue,
  type SdkChildLine,
  type SdkImportSource,
  type SdkMcpServer,
  type SdkRequest,
  type SdkEvent,
  type SdkResult,
  type SdkSettledCalls,
} from "./wire.js"
import { adoptedEnvironment } from "./adopt.js"
import { CURSOR_SDK_RESUME_HOOK, RunCallLog, resumedCalls, resumeWords, type LoggedCall, type ResumeAnswer, type ResumeQuestion } from "./resumed-calls.js"
import { cursorTranscriptFolder, repairCursorTranscripts, transcriptLock } from "./transcript-tails.js"
import { CURSOR_TRANSCRIPT_LOCK } from "./transcript-lock.js"
import { resumeAccountText } from "../../../contracts/resume-account.js"
import { checkoutSince } from "../../../base/checkout-since.js"

const PackageSchema = z.lazy(() => z.object({ name: z.string(), version: z.string() }))

interface OpenAgent {
  agentId: string
  cwd: string
  stateRoot: string
  store: SqliteLocalAgentStore
  handle: SDKAgent
  model: CursorSdkModelSelection | undefined
  mcpServers: Record<string, McpServerConfig> | undefined
  name: string | undefined
  /** `OpenParams.noTask`; the SDK keeps no tool exclusion on the agent, so every create and resume passes it. */
  noTask: boolean
  /** `OpenParams.calls`, as the latest open or send gave it. */
  calls?: CallThread
  /** Exact origin revision admitted by this child, checked again before send. */
  sourceImport?: { path: string; nativeId: string; revision: string }
  /** How this agent's host opens Cursor's stores (`OpenParams.strictStores`). */
  stores: NativeStores
  /**
   * The root and reading last written as `context`, so a checkpoint that
   * moved nothing writes nothing, and the windows the conversation had
   * archived by then, so a new one is written as a `compaction`.
   */
  reported: { root?: string; used?: number; size?: number; windows?: string[] }
  /**
   * A shell may still be running in the background: a shell or a subagent ran on this handle, and SDK 1.7.0 keeps a
   * shell it moved there past its run, until the agent closes (`agentClosed`), whichever session of the run started
   * it. A subagent's calls reach the child only as deltas, so its `task` call counts. Stop closes and reopens the
   * agent then (`stopShells`).
   */
  shells?: boolean
}

interface ActiveTurn {
  turn: string
  run: Run
  /** Native stream and terminal result must drain before cancel acknowledges. */
  finished: Promise<void>
  /** What the host was sent of this turn, so a host that lost track of it can be shown it again (`active`). */
  replay: string[]
  replayCharacters: number
  replayTruncated: boolean
  /** The next message's `seq`. */
  messages: number
  /** The calls its stream showed, for the words a retry sends instead of resuming blind (`resumeHook`). */
  calls: RunCallLog
  /** Which of those calls the run's latest checkpoint holds: its own reader, apart from `pump`'s settling. */
  checkpoints: CursorSdkRunCheckpoints
  plan: boolean
  startedAt: number
}

/** A turn's replay keeps its latest lines within this budget; text streamed as deltas is also in its messages. */
const MAX_REPLAY_CHARACTERS = 16 * 1024 * 1024

let agent: OpenAgent | undefined
let active: ActiveTurn | undefined
/** Each running run's latest checkpoint root and when it was saved, as the store moved it. */
const runRoots = new Map<string, { root: string; at: number }>()
/**
 * The calls a run that ended in error ran after its last checkpoint, which
 * the next turn goes on without: told of in that turn's message (`send`).
 */
let missed: { calls: LoggedCall[]; since: number } | undefined
/** The turn whose `send` has not returned yet: the SDK may still start its run. */
let sending: string | undefined
/** Stop arrived while `sending`: the run is cancelled the moment it exists. */
let cancelWhileSending = false
/** Stop's reopening of the agent (`stopShells`), which a run waits for before it starts. */
let reopening: Promise<void> | undefined
let closing = false
/** One-shot mode: stdout carries the reply's text, so protocol lines have no reader. */
let headless = false

/**
 * The account's key arrives in `CURSOR_API_KEY` and leaves the environment
 * here, before any agent opens: the agent's shell, MCP servers and other
 * tools are this process's children and would inherit it. Every SDK call
 * names the key instead.
 */
const apiKey = process.env.CURSOR_API_KEY || undefined
delete process.env.CURSOR_API_KEY
// With no key named, the SDK runs on the signed-in one, never on a key some other variable left in the environment.
withoutAmbientKeys(process.env)

function write(line: SdkChildLine): void {
  writeText(JSON.stringify(line))
}

function writeText(text: string): void {
  if (headless) return
  process.stdout.write(`${text}\n`)
}

function log(level: "info" | "warn", message: string): void {
  write({ event: "log", level, message })
}


/**
 * The SDK looks for its `rg` by walking up from this entry. In a package that
 * walk stays inside `app.asar`, where the binary reads as non-executable, so
 * Grep and Glob fail with "Ripgrep path not configured" unless the unpacked
 * copy is named here before any agent opens.
 */
function configureRipgrep(): void {
  if (process.env.CURSOR_RIPGREP_PATH) return
  try {
    const require = createRequire(import.meta.url)
    const name = `@cursor/sdk-${process.platform}-${process.arch}`
    // With the host's install, or beside the SDK Settings installed (`installed.ts`).
    const installed = process.env.MAKO_CURSOR_SDK_ROOT && join(process.env.MAKO_CURSOR_SDK_ROOT, "node_modules", name)
    const platform = installed && existsSync(join(installed, "package.json")) ? installed : dirname(require.resolve(`${name}/package.json`))
    const binary = unpackedPath(join(platform, "bin", process.platform === "win32" ? "rg.exe" : "rg"))
    if (existsSync(binary)) process.env.CURSOR_RIPGREP_PATH = binary
    else log("warn", "the platform package has no ripgrep binary")
  } catch {
    log("warn", "the platform package is not installed; the SDK looks for ripgrep on PATH")
  }
}

let exiting = false

const SpawnFailureSchema = z.lazy(() => z.object({ syscall: z.string().startsWith("spawn") }))

/**
 * Rejections the SDK leaves unobserved that say nothing about this process's
 * state. SDK 1.0.31 aborts an internal controller when a run is cancelled
 * (`AbortError code 20` right after Stop) and its shell tool rejects a
 * second promise when a command cannot start (`ENOENT` from a deleted
 * folder); in both the owning run or tool call settles on its own. Ending
 * the process for either ended the turn with it. In 1.0.35 and 1.0.40, a local
 * exec that fails writes its failure to the exec's stream from a promise
 * nothing awaits; when that stream has already closed, the write rejects
 * with `WriteIterableClosedError` (a name, since the class is minified),
 * after the exec's own cleanup has run. A streaming tool's failure
 * reaches its readers inside the SDK (since 1.0.40; Mako patched it into
 * 1.0.31), held so by `scripts/test-cursor-tool-stream.mjs`, rather than
 * exempted here by an RPC name or error code.
 */
function containedRejection(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false
  return cause.name === "AbortError" || cause.name === "WriteIterableClosedError" || SpawnFailureSchema.safeParse(cause).success
}

function fatal(kind: string, cause: unknown): void {
  if (kind === "rejection" && containedRejection(cause)) {
    log("warn", `ignored an unobserved SDK rejection: ${crashSummary(cause)}`)
    return
  }
  if (exiting) return
  exiting = true
  const deadline = setTimeout(() => process.exit(CURSOR_SDK_EXIT.fatal), 1_000)
  deadline.unref()
  try {
    if (headless) process.stderr.write(`Cursor's SDK stopped on an uncaught error: ${crashSummary(cause)}\n`, () => process.exit(CURSOR_SDK_EXIT.fatal))
    else process.stdout.write(`${JSON.stringify({ event: "log", level: "warn", message: `fatal ${kind}: ${crashSummary(cause)}` } satisfies SdkChildLine)}\n`, () => process.exit(CURSOR_SDK_EXIT.fatal))
  } catch {
    process.exit(CURSOR_SDK_EXIT.fatal)
  }
}

function sdkVersion(): string {
  const require = createRequire(import.meta.url)
  try {
    // The export map hides package.json from `resolve`; walk up from the
    // entry it does expose until the package's own manifest appears.
    let directory = dirname(require.resolve("@cursor/sdk"))
    for (let depth = 0; depth < 5; depth += 1) {
      const candidate = join(directory, "package.json")
      if (existsSync(candidate)) {
        const manifest = PackageSchema.safeParse(JSON.parse(readFileSync(candidate, "utf8")))
        if (manifest.success && manifest.data.name === "@cursor/sdk") return manifest.data.version
      }
      directory = dirname(directory)
    }
  } catch {
    // Fall through: the version is diagnostic, never load-bearing.
  }
  return "unknown"
}

function mcpConfig(servers: Record<string, SdkMcpServer> | undefined): Record<string, McpServerConfig> | undefined {
  if (!servers) return undefined
  const config: Record<string, McpServerConfig> = {}
  for (const [name, server] of Object.entries(servers)) {
    config[name] =
      server.type === "stdio"
        ? { type: "stdio", command: server.command, args: server.args, env: server.env, cwd: server.cwd }
        : { type: server.type, url: server.url, headers: server.headers }
  }
  return config
}

function handleOptions(open: Omit<OpenAgent, "handle">): Partial<AgentOptions> {
  return {
    apiKey,
    model: open.model,
    // Agent with the full toolset: no `tools` allowlist, and never
    // `autoReview`, whose classifier refuses calls nobody at the desk can
    // approve (`modes.ts`). A planning turn asks for `plan` on its send.
    mode: "agent",
    mcpServers: open.mcpServers,
    ...open.noTask && { disallowedTools: ["task"] },
    local: {
      cwd: open.cwd,
      store: open.store,
      // Without `settingSources` the SDK loads no on-disk config: the
      // workspace's `.cursor/hooks.json` (the one way to deny a call by
      // policy), Cursor's own `.cursor/mcp.json` and
      // `~/.cursor/mcp.json` (which Mako never projects, because the reach
      // predicate treats a provider's own servers as reached natively) and
      // the project's rules. Verified with SDK 1.0.31: a `beforeShellExecution`
      // hook ran only once `"project"` was listed.
      settingSources: ["project", "user"],
      enableAgentRetries: true,
    },
  }
}

type OpenParams = Extract<SdkRequest, { method: "open" }>["params"]
type SendParams = Extract<SdkRequest, { method: "send" }>["params"]

const ImportRecordSchema = z.lazy(() => z.object({
  [CURSOR_SDK_IMPORT_METADATA_KEY]: z.object({ path: z.string(), revision: z.string().min(1).optional() }).optional(),
}))

/** Every agent the index knows, with the legacy store each was imported from. */
async function knownAgents(store: SqliteLocalAgentStore): Promise<KnownAgent[]> {
  const known: KnownAgent[] = []
  let cursor: string | undefined
  do {
    const page = await store.agents.list({ filter: { cursor, limit: 200 } })
    for (const document of page.items) {
      const entry: KnownAgent = { agentId: document.agentId }
      const metadata = ImportRecordSchema.safeParse(document.sdkMetadata ?? {})
      const record = metadata.success ? metadata.data[CURSOR_SDK_IMPORT_METADATA_KEY] : undefined
      if (record) {
        entry.importedFrom = record.path
        entry.importRevision = record.revision
      }
      known.push(entry)
    }
    cursor = page.nextCursor
  } while (cursor)
  return known
}

/**
 * Make a `cursor-agent` store an SDK agent, once. Returns the id to resume
 * and whether this call made the copy. The copy lands before the index row,
 * so a crash between the two leaves an unindexed store, never a row pointing
 * at missing bytes. Existing destinations are preserved, not overwritten.
 */
async function importLegacyStore(
  stores: NativeStores,
  store: SqliteLocalAgentStore,
  params: OpenParams,
  source: SdkImportSource
): Promise<{ agentId: string; imported: boolean; revision: string }> {
  const resolved = resolveImportAgentId(params.agentId, source.path, await knownAgents(store))
  if (resolved.existing) {
    const current = readLegacyStoreSnapshot(stores, source.path, params.agentId)
    const revision = verifyImportRevision(resolved.revision, current.revision)
    return { agentId: resolved.agentId, imported: false, revision }
  }
  const copied = copyLegacyStore(stores, source.path, params.stateRoot, resolved.agentId)
  // Read the copied snapshot, never an earlier/later head from the live source.
  const snapshot = readLegacyStoreSnapshot(stores, copied, params.agentId)
  verifyImportRevision(snapshot.revision, readLegacyStoreSnapshot(stores, source.path, params.agentId).revision)
  const document = importedAgentDocument({ agentId: resolved.agentId, source, snapshot, now: Date.now() })
  await store.agents.create({
    agent: {
      agentId: document.agentId,
      cwd: document.cwd || params.cwd,
      status: "idle",
      name: document.name,
      createdAt: document.createdAt,
      updatedAt: Date.now(),
      latestCheckpoint: { schemaVersion: 1, rootBlobId: document.latestRootBlobId },
      sdkMetadata: document.sdkMetadata,
    },
  })
  log("info", `imported a cursor-agent store as agent ${document.agentId}`)
  return { agentId: document.agentId, imported: true, revision: snapshot.revision }
}

/**
 * Make `params.agentId` a fork of `from` at the run: a new agent whose store
 * clones the source's and whose index row starts at the root the run
 * checkpointed last, read through the SDK's own store (`fork.ts`). The clone
 * lands before the index row, so a crash between them leaves an unindexed
 * store naming the fork, never a row pointing at missing bytes.
 */
async function forkAgent(stores: NativeStores, store: SqliteLocalAgentStore, params: OpenParams, from: { agentId: string; runId: string }): Promise<void> {
  const run = await store.runs.get({ agentId: from.agentId, runId: from.runId })
  const point = cursorForkPoint(run ? {
    status: run.status,
    ...run.startCheckpointRef && { start: run.startCheckpointRef.rootBlobId },
    ...run.latestCheckpointRef && { latest: run.latestCheckpointRef.rootBlobId },
  } : undefined)
  if (point.kind === "declined") throw new CursorForkError(point.reason)
  const source = await store.agents.get({ agentId: from.agentId })
  if (!source) throw new CursorForkError("Cursor's index has no agent the fork's source names.")
  if (await store.agents.get({ agentId: params.agentId })) throw new CursorForkError("The fork's Cursor agent already exists; nothing was overwritten.")
  cloneCursorForkStore(stores, {
    source: cursorSdkStorePath(params.stateRoot, from.agentId),
    target: cursorSdkStorePath(params.stateRoot, params.agentId),
    agentId: params.agentId,
    rootBlobId: point.rootBlobId,
  })
  const now = Date.now()
  try {
    await store.agents.create({
      agent: {
        agentId: params.agentId,
        cwd: params.cwd,
        status: "idle",
        name: params.name ?? source.name ?? null,
        createdAt: now,
        updatedAt: now,
        latestCheckpoint: { schemaVersion: 1, rootBlobId: point.rootBlobId },
        sdkMetadata: cursorForkMetadata(source.sdkMetadata),
      },
    })
  } catch (cause) {
    removeSideStore(params.stateRoot, params.agentId)
    throw cause
  }
  log("info", `forked agent ${from.agentId} at ${from.runId} as ${params.agentId}`)
}

/** A fork that couldn't be resumed leaves neither its index row nor its store. */
async function discardFork(store: SqliteLocalAgentStore, params: OpenParams): Promise<void> {
  await Agent.delete(params.agentId, { cwd: params.cwd, store }).catch(() => undefined)
  removeSideStore(params.stateRoot, params.agentId)
}

async function openAgent(params: OpenParams): Promise<SdkResult<"open">> {
  if (agent) throw new ConfigurationError("This child already has an agent open")
  const stores = new NativeStores(params.strictStores)
  // Each phase writes a line, so the host's silence watch measures a phase that
  // stopped, not an open that is still moving. One open held the store, the
  // resume and the checkpoint read in a single 20 s.
  log("info", "opening the store")
  const store = await SqliteLocalAgentStore.open({ workspaceRef: params.cwd, stateRoot: params.stateRoot })
  log("info", "store opened")
  // `send` persists the active run before loading its checkpoint, and can
  // die during that load before returning a Run. Record its owner before
  // the SDK writes the run, so a crash there is recoverable too.
  const createRun = store.runs.create.bind(store.runs)
  store.runs.create = async (input) => {
    const failure = recordCursorRun(params.stateRoot, input.run.agentId, {
      runId: input.run.runId, pid: process.pid, startedAt: performance.timeOrigin,
    })
    if (failure) throw new ConfigurationError(`The Cursor run's owner could not be recorded: ${failure}`)
    return createRun(input)
  }
  // The SDK saves each checkpoint's root and then moves its run's
  // `latestCheckpointRef` here (`patchCheckpoint`), before the run can end,
  // so the open agent's reading reaches the host after each model call and
  // ahead of the turn's result. A side question's agent is another id.
  const updateRun = store.runs.update.bind(store.runs)
  store.runs.update = async (input) => {
    const updated = await updateRun(input)
    const open = agent
    const root = input.run.latestCheckpointRef?.rootBlobId
    if (root && runRoots.get(input.run.runId)?.root !== root) runRoots.set(input.run.runId, { root, at: Date.now() })
    if (open && root && input.run.agentId === open.agentId) await reportContext(open, root, turnOfRun(input.run.runId))
    return updated
  }
  // HTTP/1.1 unless asked otherwise. Over HTTP/2 (SDK 1.0.31), a large
  // conversation's stream closes ("Premature close") right after the turn
  // ends and before its checkpoint arrives, so the SDK re-runs the whole
  // message until it gives up; over HTTP/1.1 the same turn finishes once.
  Cursor.configure({ local: { store, useHttp1ForAgent: params.http1 ?? true } })
  let agentId = params.agentId
  let imported = false
  let importRevision: string | undefined
  try {
    if (!params.create && params.importFrom) {
      log("info", "importing")
      const result = await importLegacyStore(stores, store, params, params.importFrom)
      agentId = result.agentId
      imported = result.imported
      importRevision = result.revision
      log("info", "imported")
    }
    if (!params.create && params.forkFrom) {
      log("info", "forking")
      await forkAgent(stores, store, params, params.forkFrom)
      log("info", "forked")
    }
    if (!params.create) await relocateCursorAgent(store.agents, agentId, params.cwd)
  } catch (cause) {
    await store.dispose().catch(() => undefined)
    if (cause instanceof CursorImportError || cause instanceof CursorForkError) throw new ConfigurationError(cause.message)
    throw cause
  }
  // Before the SDK reads or writes this agent's transcripts, and only this agent's: each file under the lock its
  // writers take, so a child still writing it is waited for. A file that stays locked is left as it is.
  if (!params.create) {
    log("info", "checking the transcripts")
    try {
      for (const path of await repairCursorTranscripts(cursorTranscriptFolder(params.cwd, agentId)))
        log("warn", `cut a torn last line from ${path}`)
    } catch (cause) {
      log("warn", `the transcripts were not repaired: ${cursorSdkWireError(cause).message}`)
    }
  }
  const base: Omit<OpenAgent, "handle"> = {
    agentId,
    cwd: params.cwd,
    stateRoot: params.stateRoot,
    store,
    model: params.model,
    mcpServers: mcpConfig(params.mcpServers),
    name: params.name,
    noTask: params.noTask === true,
    ...params.calls && { calls: params.calls },
    stores,
    reported: {},
  }
  if (params.importFrom && importRevision)
    base.sourceImport = { path: params.importFrom.path, nativeId: params.agentId, revision: importRevision }
  const options = handleOptions(base)
  let handle: SDKAgent
  log("info", params.create ? "creating" : "resuming")
  try {
    handle = params.create
      ? await Agent.create({ ...options, agentId, name: params.name })
      : await Agent.resume(agentId, options)
    log("info", params.create ? "created" : "resumed")
  } catch (cause) {
    if (params.forkFrom) await discardFork(store, params)
    await store.dispose().catch(() => undefined)
    throw cause
  }
  agent = { ...base, handle }
  // What the context held when the agent last stopped: a resumed, imported
  // or forked agent's meter starts from its own latest checkpoint.
  const latest = await store.agents.get({ agentId: handle.agentId }).catch(() => null)
  if (latest?.latestCheckpoint) {
    log("info", "reading the last checkpoint")
    reportPendingCompaction(agent)
    await reportContext(agent, latest.latestCheckpoint.rootBlobId, undefined, true)
    log("info", "checkpoint read")
  }
  return { agentId: handle.agentId, model: handle.model, importRevision, imported: imported || undefined, importSource: !params.create ? params.importFrom?.path : undefined }
}

/** The turn a run belongs to: the active one, or the one whose `send` is still starting it. */
function turnOfRun(runId: string): string | undefined {
  return active ? (active.run.id === runId ? active.turn : undefined) : sending
}

/**
 * Writes the reading checkpoint `root` records (`parseRootContext`), once
 * per new reading: the SDK saves several checkpoints per model call, each
 * repeating the call's reading, and one before the first call with none.
 * A window the root archived that the last one hadn't is a summary Cursor
 * made, written first as a `compaction` (`opening`: the root the agent
 * opens at, whose windows are its past).
 */
async function reportContext(open: OpenAgent, root: string, turn: string | undefined, opening = false): Promise<void> {
  if (open.reported.root === root) return
  open.reported.root = root
  let data: Uint8Array | null
  try {
    data = await open.store.checkpoints.get({ agentId: open.agentId, blobId: root })
  } catch (cause) {
    log("warn", `the checkpoint's context reading could not be read: ${cursorSdkWireError(cause).message}`)
    return
  }
  if (!data) return
  const windows = parseRootExtent(data).windows
  if (!opening) for (const window of newWindows(open.reported.windows ?? [], windows)) await reportCompaction(open, window, turn)
  open.reported.windows = windows
  const context = parseRootContext(data)
  if (!context || (context.used === open.reported.used && context.size === open.reported.size)) return
  open.reported.used = context.used
  open.reported.size = context.size
  const text = JSON.stringify({
    event: "context",
    ...turn && { turn },
    used: context.used,
    size: context.size,
    ...context.categories.length > 0 && { categories: context.categories },
  } satisfies SdkChildLine)
  writeText(text)
  if (turn) remember(turn, text)
}

/**
 * The agent's newest summary as it opens, whose marker an earlier child
 * drew: measured by a root since (`tokensAfter`), or still waiting for the
 * next reading, read from the runs as the saved history reads it
 * (`cursorCompactionReadings`). A window no run archived (an imported
 * store's) was never drawn live.
 */
function reportPendingCompaction(open: OpenAgent): void {
  try {
    const record = readCursorSdkAgent(open.stores, cursorSdkIndexPath(open.stateRoot), open.agentId)
    const store = record && open.stores.open(cursorSdkStorePath(open.stateRoot, open.agentId))
    if (!record || !store) return
    try {
      const latest = record.rootId ? parseBlobDataRow(store.prepare("SELECT data FROM blobs WHERE id = ?").get(record.rootId))?.data : undefined
      const window = latest ? parseRootExtent(latest).windows.at(-1) : undefined
      if (!window) return
      const place = cursorCompactionReadings(store, record.runs, new Set([window])).get(window)
      if (!place) return
      const archived = parseBlobDataRow(store.prepare("SELECT data FROM blobs WHERE id = ?").get(window))?.data
      const summary = archived ? windowSummary(archived) : undefined
      write({
        event: "compaction",
        window,
        drawn: true,
        ...summary !== undefined && { summary },
        ...place.tokensBefore !== undefined && { tokensBefore: place.tokensBefore },
        ...place.tokensAfter !== undefined && { tokensAfter: place.tokensAfter },
      })
    } finally {
      store.close()
    }
  } catch (cause) {
    log("warn", `the agent's newest summary could not be read: ${cursorSdkWireError(cause).message}`)
  }
}

/** A window the conversation just archived, with its summary and the reading from before it. */
async function reportCompaction(open: OpenAgent, window: string, turn: string | undefined): Promise<void> {
  let summary: string | undefined
  try {
    const data = await open.store.checkpoints.get({ agentId: open.agentId, blobId: window })
    summary = data ? windowSummary(data) : undefined
  } catch (cause) {
    log("warn", `the archived window's summary could not be read: ${cursorSdkWireError(cause).message}`)
  }
  const text = JSON.stringify({
    event: "compaction",
    ...turn && { turn },
    window,
    ...summary !== undefined && { summary },
    ...open.reported.used !== undefined && { tokensBefore: open.reported.used },
  } satisfies SdkChildLine)
  writeText(text)
  if (turn) remember(turn, text)
}

/** Keeps a written line of `turn` for `activeTurn`, as the text that was written. */
function remember(turn: string, text: string): void {
  const current = active
  if (current?.turn !== turn) return
  current.replay.push(text)
  current.replayCharacters += text.length
  while (current.replayCharacters > MAX_REPLAY_CHARACTERS && current.replay.length > 1) {
    current.replayCharacters -= current.replay.shift()!.length
    current.replayTruncated = true
  }
}

/**
 * Serialized once, as the SDK made it. The host checks the line against
 * `SdkMessageSchema` after it is JSON, which drops the `undefined` fields
 * the SDK's objects hold, and drops a message the wire does not describe.
 */
function forwardMessage(turn: string, message: SDKMessage): void {
  const seq = active?.turn === turn ? active.messages++ : undefined
  const text = JSON.stringify(seq === undefined ? { event: "message", turn, message } : { event: "message", turn, seq, message })
  writeText(text)
  remember(turn, text)
}

/** A tool result's `status` alone; the rest of a result can be large and isn't read here. */
const ResultStatusSchema = z.lazy(() => z.object({ status: z.string().optional().catch(undefined) }).catch({}))

/** How often a run looks for the result of a call it moved past, until the call settles or the stream ends. */
const SETTLE_POLL_MS = 250

async function pump(open: OpenAgent, turn: string, run: Run, calls: RunCallLog, startedAt: number, turnEnded: () => boolean): Promise<void> {
  const unended = new Set<string>()
  // Calls whose result only the checkpoint keeps: open calls the model went
  // on past, which the stream may never end, and calls it ended as an error
  // that can say only "error" (a read of a missing file, with SDK 1.0.31).
  const passed = new Set<string>()
  const checkpoints = new CursorSdkRunCheckpoints(open.stores, open.stateRoot, open.agentId, run.id)
  let poll: NodeJS.Timeout | undefined
  const settle = () => {
    poll = undefined
    const results = checkpoints.results(passed)
    if (results.size) {
      for (const callId of results.keys()) {
        unended.delete(callId)
        passed.delete(callId)
      }
      const calls = [...results].map(([callId, result]) => ({ callId, ...result }))
      const text = JSON.stringify({ event: "settled", turn, calls } satisfies SdkEvent)
      writeText(text)
      remember(turn, text)
    }
    if (passed.size) poll = setTimeout(settle, SETTLE_POLL_MS)
  }
  try {
    for await (const message of run.stream()) {
      if (message.type === "tool_call") {
        calls.record(message)
        if (message.name === "shell" || message.name === "task") open.shells = true
        if (message.status !== "running") {
          unended.delete(message.call_id)
          if (cursorCallErrored(message.status, ResultStatusSchema.parse(message.result).status)) passed.add(message.call_id)
          else passed.delete(message.call_id)
        } else if (!unended.has(message.call_id)) {
          for (const callId of unended) passed.add(callId)
          unended.add(message.call_id)
        }
      } else if (message.type === "assistant" || message.type === "thinking") {
        for (const callId of unended) passed.add(callId)
      }
      forwardMessage(turn, message)
      if (passed.size && !poll) settle()
    }
  } catch (cause) {
    if (!closing) log("warn", `run stream ended early: ${cursorSdkWireError(cause).message}`)
  }
  clearTimeout(poll)
  if (shellOutput?.turn === turn) {
    clearTimeout(shellOutput.timer)
    shellOutput = undefined
  }
  let result
  try {
    result = await run.wait()
    const saved = runRoots.get(run.id)
    const unseen = result.status === "error" && calls.size ? calls.unseen(saved?.root, new Set(checkpoints.results(calls.ids()).keys())) : []
    if (unseen.length) missed = { calls: unseen, since: saved?.at ?? startedAt }
  } catch (cause) {
    const error = cursorSdkWireError(cause)
    write({ event: "result", turn, result: { runId: run.id, status: "error", error: { message: error.message, code: error.code } } })
    return
  } finally {
    runRoots.delete(run.id)
    if (active?.turn === turn) active = undefined
  }
  settleRun(open, run.id)
  write({
    event: "result",
    turn,
    result: {
      runId: result.id,
      status: result.status,
      error: result.error ? { message: result.error.message, code: result.error.code } : undefined,
      model: result.model,
      durationMs: result.durationMs,
      usage: result.usage,
      settled: settledCalls(checkpoints.results(new Set([...unended, ...passed]))),
      turnEnded: turnEnded() || undefined,
    },
  })
}

function settledCalls(results: ReadonlyMap<string, CursorToolResult>): SdkSettledCalls | undefined {
  return results.size ? [...results].map(([callId, result]) => ({ callId, ...result })) : undefined
}

const unknownDeltas = new Set<string>()

/**
 * A running command's output reaches the host at most this often, as the
 * tail of what it printed since. Its completed call carries the whole.
 */
const SHELL_OUTPUT_INTERVAL_MS = 100
const SHELL_OUTPUT_TAIL = 16 * 1024

const ShellChunkSchema = z.lazy(() => z.object({
  case: z.enum(["stdout", "stderr"]),
  value: z.object({ data: z.string() }),
}))

/**
 * SDK 1.0.31's `tool-call-delta`: one update from the subagent a `task` call
 * (`callId`) runs. Its calls' starts and ends are forwarded; its text,
 * thinking, steps and token counts are not.
 */
const SubagentDeltaSchema = z.lazy(() => z.object({
  callId: z.string(),
  taskUpdate: z.object({
    type: z.enum(["tool-call-started", "tool-call-completed"]),
    callId: z.string(),
    toolCall: z.looseObject({
      name: z.string().optional(),
      type: z.string().optional(),
      args: JsonValueSchema.optional(),
      result: z.looseObject({ status: z.string().optional() }).optional(),
    }),
  }),
}))

/** Enough of a call's arguments to title it (a command, a path, a pattern), not a file's contents. */
function clippedArgs(value: JsonValue): JsonValue {
  if (isString(value)) return value.length > 512 ? `${value.slice(0, 512)}…` : value
  if (Array.isArray(value)) return value.slice(0, 16).map(clippedArgs)
  if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clippedArgs(item)]))
  return value
}

function subagentCall(parsed: z.infer<typeof SubagentDeltaSchema>): Extract<SdkChildLine, { event: "delta" }>["delta"] {
  const { type, callId, toolCall } = parsed.taskUpdate
  // The SDK's own rule for a call's name (its `tool_call` message's `name`).
  const name = toolCall.name ?? toolCall.type ?? "unknown"
  const status = type === "tool-call-started" ? "running" : cursorCallErrored("completed", toolCall.result?.status) ? "error" : "completed"
  return { type: "subagent-call", task: parsed.callId, callId, name, status, ...toolCall.args !== undefined && { args: clippedArgs(toolCall.args) } }
}

let shellOutput: { turn: string; text: string; timer: NodeJS.Timeout } | undefined

function bufferShellOutput(turn: string, printed: string): void {
  if (!printed) return
  if (shellOutput && shellOutput.turn !== turn) flushShellOutput()
  if (!shellOutput) shellOutput = { turn, text: "", timer: setTimeout(flushShellOutput, SHELL_OUTPUT_INTERVAL_MS) }
  const text = shellOutput.text + printed
  shellOutput.text = text.length > SHELL_OUTPUT_TAIL ? text.slice(-SHELL_OUTPUT_TAIL) : text
}

function flushShellOutput(): void {
  const pending = shellOutput
  if (!pending) return
  shellOutput = undefined
  clearTimeout(pending.timer)
  write({ event: "delta", turn: pending.turn, delta: { type: "shell-output", text: pending.text } })
}

type SendOptions = NonNullable<Parameters<SDKAgent["send"]>[1]>

/** A native busy refusal is final for this attempt. A Mako reservation cannot
 * authorize force-taking a run an independent executor may have just started.
 * The one exception is proof the run is dead: the agent's active run is the
 * exact run a Mako child recorded and that child is gone (`run-records.ts`).
 */
async function startRun(open: OpenAgent, message: Parameters<SDKAgent["send"]>[0], options: SendOptions): Promise<Run> {
  // A message sent while Stop reopens the agent goes to the reopened one.
  await reopening
  const receipt = open.sourceImport
  if (receipt)
    verifyImportRevision(receipt.revision, readLegacyStoreSnapshot(open.stores, receipt.path, receipt.nativeId).revision)
  const lost = await lostCursorRun(open.stateRoot, open.agentId)
  const stuck = lost !== undefined && (await open.store.agents.get({ agentId: open.agentId }))?.activeRunId === lost
  if (stuck) log("info", "expiring the run a child that is gone left active")
  const run = await open.handle.send(message, stuck ? { ...options, local: { force: true } } : options)
    .catch((cause: unknown) => { throw cursorBusyRefusal(cause, open.agentId) ?? cause })
  const unrecorded = recordCursorRun(open.stateRoot, open.agentId, { runId: run.id, pid: process.pid, startedAt: performance.timeOrigin })
  if (unrecorded) log("warn", `the run is not recorded, so a later child cannot expire it if this one dies: ${unrecorded}`)
  return run
}

/** A run that ended in this child; one whose end is unknown stays recorded. */
function settleRun(open: OpenAgent, runId: string): void {
  try {
    settleCursorRun(open.stateRoot, open.agentId, runId)
  } catch (cause) {
    log("warn", `the ended run's record was kept: ${cursorSdkWireError(cause).message}`)
  }
}

async function send(params: SendParams): Promise<SdkResult<"send">> {
  const open = agent
  if (!open) throw new ConfigurationError("No agent is open in this child")
  if (active || sending) throw new AgentBusyError("A turn is already running in this session")
  if (closing) throw new ConfigurationError("This session is closing")
  if (params.model) open.model = params.model
  if (params.calls) open.calls = params.calls
  const message = { text: params.text, images: params.images }
  let turnEnded = false
  const onDelta = ({ update }: { update: { type: string; text?: string; event?: unknown } }) => {
    turnEnded = turnEndedAfter(turnEnded, update.type)
    switch (update.type) {
      case "text-delta":
      case "thinking-delta":
        write({ event: "delta", turn: params.turn, delta: { type: update.type, text: update.text ?? "" } })
        return
      case "thinking-completed":
      case "turn-ended": {
        const text = JSON.stringify({ event: "delta", turn: params.turn, delta: { type: update.type } } satisfies SdkChildLine)
        writeText(text)
        remember(params.turn, text)
        return
      }
      case "summary-started":
      case "summary-completed":
        write({ event: "delta", turn: params.turn, delta: { type: update.type } })
        return
      case "shell-output-delta": {
        const chunk = ShellChunkSchema.safeParse(update.event)
        if (chunk.success) bufferShellOutput(params.turn, chunk.data.value.data)
        return
      }
      case "tool-call-delta": {
        const parsed = SubagentDeltaSchema.safeParse(update).data
        if (parsed) write({ event: "delta", turn: params.turn, delta: subagentCall(parsed) })
        return
      }
      // Tool calls, steps, usage and the compaction summary (a `task`
      // message) arrive whole on the run's message stream.
      case "summary":
      case "tool-call-started":
      case "tool-call-completed":
      case "partial-tool-call":
      case "token-delta":
      case "step-started":
      case "step-completed":
      case "user-message-appended":
        return
      default:
        if (unknownDeltas.has(update.type)) return
        unknownDeltas.add(update.type)
        write({ event: "delta", turn: params.turn, delta: { type: "unhandled", kind: update.type } })
    }
  }
  const options = { model: params.model, mode: params.plan ? ("plan" as const) : ("agent" as const), onDelta }
  sending = params.turn
  cancelWhileSending = false
  const startedAt = Date.now()
  try {
    const account = await missedAccount(open)
    if (account) message.text = withControlAccount(message.text, account)
    const run = await startRun(open, message, options)
    let finish = () => {}
    const finished = new Promise<void>(resolve => { finish = resolve })
    const calls = new RunCallLog()
    active = {
      turn: params.turn, run, finished, replay: [], replayCharacters: 0, replayTruncated: false, messages: 0,
      calls, checkpoints: new CursorSdkRunCheckpoints(open.stores, open.stateRoot, open.agentId, run.id), plan: params.plan === true, startedAt,
    }
    void pump(open, params.turn, run, calls, startedAt, () => turnEnded).then(finish, cause => {
      log("warn", `run projection ended early: ${cursorSdkWireError(cause).message}`)
      finish()
    })
    if (cancelWhileSending) {
      await run.cancel().catch((cause) => log("warn", `could not stop a run Stop asked for while it started: ${cursorSdkWireError(cause).message}`))
      stopShellsLate(open, finished)
    }
    return { runId: run.id }
  } catch (cause) {
    // A Stop that came while this run failed to start still ends what earlier runs left in the background.
    if (cancelWhileSending) stopShellsLate(open)
    throw cause
  } finally {
    sending = undefined
    cancelWhileSending = false
  }
}

/**
 * What this child is running, for a host that may have lost track of it.
 * The turn's remembered lines are written again first, so the host sees the
 * turn from its start before anything new arrives.
 */
function activeTurn(): SdkResult<"active"> {
  if (active) {
    for (const text of active.replay) writeText(text)
    return { turn: active.turn, runId: active.run.id, truncated: active.replayTruncated || undefined }
  }
  if (sending) return { turn: sending, starting: true }
  return {}
}

/**
 * What the previous turn's run, which ended in error, ran after its last
 * checkpoint: the calls this turn's history lacks, and what moved in the
 * checkout since. Told once.
 */
async function missedAccount(open: OpenAgent): Promise<string | undefined> {
  const previous = missed
  missed = undefined
  if (!previous) return undefined
  try {
    const checkout = await checkoutSince(open.cwd, previous.since).catch(() => [])
    return resumeAccountText({ calls: resumedCalls(previous.calls), checkout, cause: "continued" })
  } catch (cause) {
    log("warn", `the calls the last run ran after its checkpoint could not be told: ${cursorSdkWireError(cause).message}`)
    return undefined
  }
}

/** Mako's words go inside the message's control envelope, which saved conversations leave out of the person's words. */
function withControlAccount(text: string, account: string): string {
  const open = "<mako-local-control>\n"
  const close = "\n</mako-local-control>"
  const end = text.startsWith(open) ? text.indexOf(close) : -1
  return end > 0 ? `${text.slice(0, end)}\n${account}${text.slice(end)}` : `${open}${account}${close}\n\n${text}`
}

/**
 * Asked by the SDK's retry loop before each retry (`scripts/patch-cursor-sdk.mjs`):
 * the words it sends instead of resuming the turn's run from its last
 * checkpoint blind, naming each call that ran after that checkpoint and what
 * moved in the checkout since. The host is shown them as the turn's own line.
 * A side question's run, or a retry before any call ran, resumes as the SDK would.
 */
async function resumeHook(question: ResumeQuestion): Promise<ResumeAnswer | undefined> {
  const open = agent
  const current = active
  if (!open || !current) return undefined
  // Another request than the run's own is a message the SDK queued into the run, unless a side question's run is the one asking.
  const ours = question.requestId !== undefined && question.requestId === current.run.requestId
  if (!ours && [...sides.values()].some((side) => side.answering && (side.run?.requestId === undefined || side.run.requestId === question.requestId)))
    return undefined
  try {
    const saved = runRoots.get(current.run.id)
    const words = await resumeWords({
      calls: current.calls,
      root: saved?.root,
      since: saved?.at ?? current.startedAt,
      known: (ids) => new Set(current.checkpoints.results(ids).keys()),
      checkout: (since) => checkoutSince(open.cwd, since),
    })
    if (!words) return undefined
    log("info", `the SDK resumes the run from its last checkpoint; told of ${words.calls} calls that ran after it (attempt ${question.attempt})`)
    const text = JSON.stringify({ event: "resumed", turn: current.turn, text: words.text, calls: words.calls } satisfies SdkChildLine)
    writeText(text)
    remember(current.turn, text)
    return { text: words.text, plan: current.plan }
  } catch (cause) {
    log("warn", `the calls the resumed run missed could not be told: ${cursorSdkWireError(cause).message}`)
    return undefined
  }
}

async function steer(text: string): Promise<SdkResult<"steer">> {
  if (!active) throw new ConfigurationError("No turn is running to steer")
  if (!active.run.steer) throw new ConfigurationError("This run cannot be steered")
  return { outcome: cursorLocalSteerOutcome(await active.run.steer(text)) }
}

/**
 * Stop ends what the agent left running, with or without a running turn. SDK 1.7.0 keeps each shell it moved to the
 * background in the agent's own list past its run, and ends them only as the agent closes (a local run's
 * `agentClosed`), so once a shell has run, the handle closes, which ends them, and the same agent is resumed from
 * its store in this process, as a new child would resume it, once the run Stop ended has settled (`settled`).
 */
function stopShells(open: OpenAgent, settled?: Promise<void>): Promise<void> {
  if (!open.shells || agent !== open || closing) return reopening ?? Promise.resolve()
  open.shells = false
  const reopened = Promise.all([reopening, settled]).then(async () => {
    // A close that came while this waited ends the shells itself, and disposes the store a resume would read.
    if (closing || agent !== open) return
    log("info", "closing the agent to end its background shells")
    open.handle.close()
    const handle = await Agent.resume(open.agentId, handleOptions(open))
    open.handle = handle
    // A close that came meanwhile closed the handle this one replaces.
    if (closing) handle.close()
    log("info", "resumed")
  })
  // A failed reopen ends this process (`cancel` and `send` see to it), so what waits on it goes on regardless.
  reopening = reopened.catch(() => undefined)
  return reopened
}

/**
 * `stopShells` for a Stop that has already answered (one that came while a send started): taken at once, so a message
 * sent after the Stop waits for it, and a reopen that fails ends this process, which ends the shells with it.
 */
function stopShellsLate(open: OpenAgent, settled?: Promise<void>): void {
  void stopShells(open, settled).catch((cause: unknown) => fatal("reopen", cause))
}

async function cancel(): Promise<SdkResult<"cancel">> {
  const current = active
  if (current) {
    await current.run.cancel()
    await current.finished
  }
  else if (sending) {
    cancelWhileSending = true
    return {}
  }
  if (agent) await stopShells(agent)
  return {}
}

interface SideCopy {
  agentId: string
  handle: SDKAgent
}

/** A side conversation, registered before its copy exists so Stop and close can reach it while the copy is made. */
interface SideAgent {
  copy: Promise<SideCopy>
  run?: Run
  /** The question being answered, until its run has ended. */
  answering?: Promise<void>
  /** Set by Stop and close, which the question checks once the copy and the run exist. */
  stopped?: boolean
}

const SIDE_DELETE_ATTEMPTS = 20
const SIDE_DELETE_RETRY_MS = 250

/** Side conversations' copies of the agent, by Mako's side id. */
const sides = new Map<string, SideAgent>()

/**
 * A copy of the open agent for a side conversation: its store copied under a
 * new id, indexed with the same checkpoint, and resumed with read-only tools.
 * The record is read before the copy, so the checkpoint is one the copy holds.
 */
async function forkSide(open: OpenAgent): Promise<SideCopy> {
  const record = await open.store.agents.get({ agentId: open.agentId })
  if (!record?.latestCheckpoint) throw new ConfigurationError("Send a message first, then ask a side question.")
  const agentId = copySideStore(open.stores, open.stateRoot, open.agentId, record.latestCheckpoint.rootBlobId)
  try {
    const now = Date.now()
    await open.store.agents.create({
      agent: { agentId, cwd: open.cwd, status: "idle", name: "Side question", createdAt: now, updatedAt: now, latestCheckpoint: record.latestCheckpoint, sdkMetadata: cursorForkMetadata(record.sdkMetadata) },
    })
    const handle = await Agent.resume(agentId, { ...handleOptions({ ...open, agentId }), tools: SIDE_AGENT_TOOLS })
    return { agentId, handle }
  } catch (cause) {
    await Agent.delete(agentId, { cwd: open.cwd, store: open.store }).catch(() => undefined)
    removeSideStore(open.stateRoot, agentId)
    throw cause
  }
}

async function sideQuestion(params: Extract<SdkRequest, { method: "side" }>["params"]): Promise<SdkResult<"side">> {
  const open = agent
  if (!open || closing) throw new ConfigurationError("No agent is open in this child")
  let side = sides.get(params.side)
  let text = params.question
  if (!side) {
    side = { copy: forkSide(open) }
    sides.set(params.side, side)
    text = `${SIDE_QUESTION_BOUNDARY}\n\n${withEarlierExchanges(params.question, params.earlier)}`
  }
  if (side.answering) throw new AgentBusyError("Wait for the answer, or stop it, before asking another.")
  side.stopped = false
  const asking = askSide(open, side, params.side, text)
  side.answering = asking.then(() => undefined, () => undefined)
  try {
    return { text: await asking }
  } finally {
    side.answering = undefined
  }
}

async function askSide(open: OpenAgent, side: SideAgent, key: string, text: string): Promise<string> {
  const copy = await side.copy.catch((cause: Error) => {
    if (sides.get(key) === side) sides.delete(key)
    throw cause
  })
  if (side.stopped) throw new ConfigurationError("Stopped")
  let answer = ""
  const run = await copy.handle.send({ text }, {
    model: open.model,
    mode: "agent",
    onDelta: ({ update }) => {
      if (update.type !== "text-delta" || !update.text) return
      answer += update.text
      write({ event: "side-delta", side: key, text: update.text })
    },
  })
  side.run = run
  try {
    if (side.stopped) await run.cancel().catch(() => undefined)
    const result = await run.wait()
    if (result.status === "finished") return answer
    throw new ConfigurationError(result.error?.message ?? `Cursor's side answer ended ${result.status}`)
  } finally {
    side.run = undefined
  }
}

async function stopSide(key: string): Promise<SdkResult<"sideStop">> {
  const side = sides.get(key)
  if (!side) return {}
  side.stopped = true
  await side.run?.cancel().catch(() => undefined)
  return {}
}

/** Ends a side conversation: its copy's run stops, and the copy leaves the index and the disk. */
async function closeSide(key: string): Promise<SdkResult<"sideClose">> {
  const side = sides.get(key)
  const open = agent
  if (!side || !open) return {}
  sides.delete(key)
  side.stopped = true
  await side.run?.cancel().catch(() => undefined)
  await side.answering
  const copy = await side.copy.catch(() => undefined)
  if (!copy) return {}
  copy.handle.close()
  await deleteSideAgent(open, copy.agentId)
  removeSideStore(open.stateRoot, copy.agentId)
  return {}
}

/** The SDK refuses to delete an agent until its index row shows the last run ended, which lags the run's own end. */
async function deleteSideAgent(open: OpenAgent, agentId: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await Agent.delete(agentId, { cwd: open.cwd, store: open.store })
      return
    } catch (cause) {
      const { message } = cursorSdkWireError(cause)
      if (attempt >= SIDE_DELETE_ATTEMPTS || !message.includes("is not terminal")) {
        log("warn", `a side question's agent stayed in the index: ${message}`)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, SIDE_DELETE_RETRY_MS))
    }
  }
}

async function close(): Promise<SdkResult<"close">> {
  closing = true
  for (const key of sides.keys()) await closeSide(key)
  const open = agent
  agent = undefined
  if (open) {
    if (active) await active.run.cancel().catch(() => undefined)
    open.handle.close()
    await open.store.dispose().catch(() => undefined)
  }
  return {}
}

async function login(): Promise<SdkResult<"login">> {
  const result = await Cursor.auth.login({
    openBrowser: false,
    onLoginUrl: (url) => write({ event: "login-url", url }),
    apiKeyName: "Mako",
    // Mako keeps the key, encrypted with the OS keychain, and hands it to
    // each child through its environment; the SDK's plain-text
    // `~/.cursor/sdk/auth.json` is never written by Mako.
    store: null,
  })
  return { apiKey: result.apiKey, email: result.email, apiKeyExpiresAtMs: result.apiKeyExpiresAtMs }
}

async function authStatus(): Promise<SdkResult<"authStatus">> {
  const status = await Cursor.auth.status()
  if (status.status === "logged-in")
    return { status: "logged-in", email: status.email, apiKeyExpiresAtMs: status.apiKeyExpiresAtMs }
  // `auth.status()` reads only the SDK's own key store. The key Mako hands
  // in signs every request just the same, so it is checked against the
  // account it names before the host is told "signed out".
  if (apiKey) {
    try {
      const user = await Cursor.me({ apiKey })
      return { status: "logged-in", email: user.userEmail }
    } catch (error) {
      log("warn", `CURSOR_API_KEY was rejected: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { status: "logged-out" }
}

/**
 * A child spawned ahead becomes a session's: its environment and folder are replaced with the ones the session would
 * have spawned it with, before any agent opens, so its shell, MCP servers and tools see only the session's. It keeps
 * its loaded SDK, its connection and the key it read at its start, which the host checked is the session's.
 */
function adopt(params: { cwd: string; env: Record<string, string> }): SdkResult<"adopt"> {
  if (agent) throw new Error("This Cursor child already has an agent open")
  const env = adoptedEnvironment(process.env, params.env)
  process.chdir(params.cwd)
  for (const name of Object.keys(process.env)) delete process.env[name]
  Object.assign(process.env, env)
  return {}
}

async function me(): Promise<SdkResult<"me">> {
  const user = await Cursor.me({ apiKey })
  const name = [user.userFirstName, user.userLastName].filter(Boolean).join(" ")
  return {
    email: user.userEmail,
    name: name || undefined,
    apiKeyName: user.apiKeyName,
    createdAt: user.createdAt,
  }
}

async function dispatch(request: SdkRequest): Promise<SdkResult<SdkRequest["method"]>> {
  switch (request.method) {
    case "hello":
      return { wire: CURSOR_SDK_WIRE_VERSION, sdkVersion: sdkVersion(), node: process.versions.node, ripgrep: Boolean(process.env.CURSOR_RIPGREP_PATH) }
    case "open":
      return openAgent(request.params)
    case "send":
      return send(request.params)
    case "steer":
      return steer(request.params.text)
    case "cancel":
      return cancel()
    case "active":
      return activeTurn()
    case "close":
      return close()
    case "adopt":
      return adopt(request.params)
    case "models":
      return { models: await Cursor.models.list({ apiKey }) }
    case "authStatus":
      return authStatus()
    case "login":
      return login()
    case "logout":
      await Cursor.auth.logout()
      return {}
    case "me":
      return me()
    case "side":
      return sideQuestion(request.params)
    case "sideStop":
      return stopSide(request.params.side)
    case "sideClose":
      return closeSide(request.params.side)
  }
}

const IdSchema = z.lazy(() => z.object({ id: z.number() }))

function parseLine(line: string): JsonValue | undefined {
  try {
    const parsed = JsonValueSchema.safeParse(JSON.parse(line))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

async function handle(line: string): Promise<void> {
  const raw = parseLine(line)
  if (raw === undefined) {
    log("warn", "dropped a request line that was not JSON")
    return
  }
  const request = SdkRequestSchema.safeParse(raw)
  if (!request.success) {
    const id = IdSchema.safeParse(raw)
    if (id.success)
      write({ id: id.data.id, ok: false, error: { message: "The request does not match the wire contract", kind: "configuration" } })
    else log("warn", "dropped a request without an id")
    return
  }
  try {
    const result = await dispatch(request.data)
    write({ id: request.data.id, ok: true, result })
  } catch (cause) {
    write({ id: request.data.id, ok: false, error: cursorSdkWireError(cause) })
  }
  if (request.data.method === "close") process.exit(CURSOR_SDK_EXIT.closed)
}

/** `--headless`: one prompt, its reply's text on stdout, and an exit code that says how the run ended. */
async function runHeadless(spec: SdkHeadlessSpec, prompt: string): Promise<number | "stopped"> {
  let stopped = false
  let run: Run | undefined
  let cancellation: Promise<void> | undefined
  const stop = () => {
    if (!stopped) process.stderr.write("Cursor headless Stop requested; awaiting owned native cleanup.\n")
    stopped = true
    if (run && !cancellation) {
      cancellation = run.cancel()
      // Keep the rejection for the awaited verdict without an unhandled
      // rejection while the native terminal result is still pending.
      void cancellation.catch(() => undefined)
    }
  }
  // Install before open/send: either await can still create native work.
  process.on("SIGTERM", stop)
  try {
    await openAgent({ ...spec, cwd: process.cwd() })
    const open = agent!
    if (stopped) return "stopped"
    run = await startRun(open, { text: prompt }, {
      model: spec.model,
      mode: "agent",
      onDelta: ({ update }) => {
        if (update.type === "text-delta" && update.text) process.stdout.write(update.text)
      },
    })
    if (stopped) stop()
    const result = await run.wait()
    settleRun(open, run.id)
    await cancellation
    if (stopped) return "stopped"
    if (result.status === "finished") return 0
    process.stderr.write(`\n${result.error?.message ?? `Cursor's run ended ${result.status}`}\n`)
    return 1
  } finally {
    await close()
    process.off("SIGTERM", stop)
  }
}

/** The prompt, all of standard input: the host writes it and closes the pipe. */
async function headlessPrompt(): Promise<string> {
  process.stdin.setEncoding("utf8")
  let prompt = ""
  for await (const chunk of process.stdin) prompt += String(chunk)
  return prompt
}

function headlessMain(raw: string | undefined): void {
  headless = true
  const spec = SdkHeadlessSpecSchema.safeParse(parseLine(raw ?? ""))
  if (!spec.success) {
    process.stderr.write("Cursor's headless run was started without a readable spec\n")
    process.exit(CURSOR_SDK_EXIT.fatal)
  }
  process.on("uncaughtException", (cause) => fatal("exception", cause))
  process.on("unhandledRejection", (cause) => fatal("rejection", cause))
  configureRipgrep()
  guardShellFolder(() => agent?.cwd, () => undefined)
  void headlessPrompt().then((prompt) => runHeadless(spec.data, prompt)).then((code) => {
    // Signal after cleanup, without racing a synchronous process.exit(0).
    // Failed cancellation remains failed rather than claiming a clean Stop.
    if (code === "stopped") process.kill(process.pid, "SIGTERM")
    else process.exit(code)
  }, (cause) => {
    process.stderr.write(`\n${cursorSdkWireError(cause).message}\n`)
    process.exit(1)
  })
}

function main(): void {
  process.title = "mako-cursor-sdk"
  // The SDK's own requests to Cursor carry the session's content: the same groups as the host's.
  preferPostQuantumTls()
  // Anything the SDK prints belongs on stderr; stdout is the protocol.
  console.log = (...args) => console.error(...args)
  console.info = (...args) => console.error(...args)
  console.debug = (...args) => console.error(...args)
  Object.assign(globalThis, { [CURSOR_TRANSCRIPT_LOCK]: transcriptLock })
  if (process.argv[2] === CURSOR_SDK_HEADLESS) return headlessMain(process.argv[3])
  Object.assign(globalThis, { [CURSOR_SDK_RESUME_HOOK]: resumeHook })
  process.on(CURSOR_SDK_LOG_EVENT, (...args: unknown[]) => {
    const entry = CursorSdkLogEntry.safeParse(args[0])
    const line = entry.success ? cursorRunLogLine(entry.data) : undefined
    if (line) log(line.level, `sdk ${line.message}`)
  })
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  lines.on("line", (line) => {
    if (!line.trim()) return
    void handle(line)
  })
  lines.on("close", () => {
    // The host is gone; SDK cancellation or store disposal must not retain us.
    const deadline = setTimeout(() => process.exit(CURSOR_SDK_EXIT.closeTimedOut), 5_000)
    deadline.unref()
    void close().finally(() => process.exit(CURSOR_SDK_EXIT.closed))
  })
  // Never report a broken protocol pipe through that same pipe: doing so from
  // uncaughtException produces an endless EPIPE/error/log loop after host exit.
  // Request-level errors are handled above; an uncaught failure is fatal and
  // reported at most once, so a broken stdout cannot feed its own report.
  process.stdin.on("error", () => process.exit(CURSOR_SDK_EXIT.stdinError))
  process.stdout.on("error", () => process.exit(CURSOR_SDK_EXIT.stdoutError))
  process.stderr.on("error", () => process.exit(CURSOR_SDK_EXIT.stderrError))
  process.on("uncaughtException", (cause) => fatal("exception", cause))
  process.on("unhandledRejection", (cause) => fatal("rejection", cause))
  configureRipgrep()
  guardShellFolder(() => agent?.cwd, (message) => log("warn", message), (command, cwd) => {
    const calls = agent?.calls
    if (!calls) return undefined
    const route = routeShellCall(calls, { command, cwd })
    if (route.kind !== "allow") log("info", `native call ${route.kind === "deny" ? "denied" : "warned"}: ${route.family} ${route.rule}`)
    return route
  })
}

main()
