import { AutomationNotebooks } from "./automation-notebooks.js"
import { createHash, randomUUID } from "node:crypto"
import { copyFile, readdir, readFile, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import type { AutomationRunInput } from "../contracts/thread-tools.js"
import { archiveMemory, automationMemory } from "./automation-memory.js"
import { publishFile } from "../base/published-files.js"
import type { JsonValue } from "../contracts/json.js"
import { hostWarn } from "../base/host-log.js"
import {
  AUTOMATION_RUNS_KEPT,
  AutomationLocalSchema,
  AutomationProposalSchema,
  AutomationRunSchema,
  beforeFingerprint,
  type AutomationLocal,
  type AutomationProposal,
  type AutomationRun,
} from "../contracts/automations.js"

/**
 * What this Mac keeps of every project's automations, in the host's data root: on or off, when each runs next, its run
 * records and the agents' proposals. Never in the project's file, which is shared: enabling is a local decision.
 *
 * `state.json` holds what's kept of each automation but its runs; each automation's runs are a file of their own,
 * `runs/<key>.json` (`runsFileName`), so a run rewrites its automation's hundred records, not every automation's. Each
 * write is whole and atomic (`publishFile`), after each change, in order: the run files that changed first, then
 * `state.json`. A change that must be kept before what follows it (a run recorded before its Thread starts) awaits its
 * write. Every record is held to its schema as it's written (its words clamped to their room first), and read back one by
 * one: a record that can't be read is passed over and the rest kept, its file copied aside before anything is written
 * over it, so one bad record never costs the rest. A `state.json` from before the run files keeps its runs inline: they
 * are read from there until the first write moves them out, and a run file, written first, wins over them.
 *
 * `state.json` still keeps inline, slimmed, what a build before the run files decides a run from (`inlineRuns`), so one
 * started on this data root after a downgrade never runs a slot again, goes past a daily limit or re-runs a gate key.
 * It marks the file as this layout's (`runsFiles`); an older build writes it back without the mark, and its inline runs,
 * newer than the run files then, are read over them record by record (`mergeRuns`).
 */

// A plan's old deterministic UUID indexes a private allocation. Only a witnessed local run can
// carry that old UUID forward as the conversation itself. Keep this beyond the rolling run history.
const StandingSchema = z.lazy(() => z.record(z.uuid(), z.object({
  conversation: z.uuid(),
  prepared: z.string().optional(),
  witness: z.object({ request: z.string(), occurrence: z.string(), thread: z.string().optional(), session: z.string().optional() }).optional(),
})))
export type StandingBinding = z.infer<typeof StandingSchema>[string]

/** One automation: what this Mac keeps of it, and its run records, newest first. */
interface Entry {
  local: AutomationLocal
  standing?: Record<string, StandingBinding>
  retired?: string[]
  runs: AutomationRun[]
}
/** One project: its automations by id, and when a window last had it open (one with nothing on is let go after a while). */
interface ProjectEntry {
  automations: Record<string, Entry>
  seenAt?: number
}
/** One automation this Mac registered with the cloud account, under the project's stable key and its fingerprint then. */
const CloudRegistrationSchema = z.lazy(() => z.object({ project: z.string(), id: z.string(), key: z.string(), fingerprint: z.string() }))
type CloudRegistration = z.infer<typeof CloudRegistrationSchema>
/** What `readState` kept of a file, and what it passed over. */
interface StateReading {
  state: State
  dropped: string[]
  /** Automations whose runs the file held inline: `runsKey`s. */
  inline: string[]
  /** This layout wrote the file (`runsFiles`): its inline runs are a subset of the run files. Absent, an older build did. */
  own: boolean
}

/** An automation's runs file: its project and id, said again so a file can't be read as another's. */
const RunsFileSchema = z.lazy(() => z.object({ project: z.string(), id: z.string(), runs: z.array(z.unknown()) }))

/** One automation's key among the run files. */
function runsKey(project: string, id: string): string {
  return `${project}\0${id}`
}

/** An automation's runs file's name: a hash of its project and id, which can be any length and hold any character. */
export function runsFileName(project: string, id: string): string {
  return `${createHash("sha256").update(runsKey(project, id)).digest("hex").slice(0, 32)}.json`
}

/** The file: read record by record (`readState`), each held to its schema as it's written. */
interface State {
  version: 1
  projects: Record<string, ProjectEntry>
  proposals: AutomationProposal[]
  /** What this Mac told the cloud account (`AutomationCloud`): its registrations, and how far it read the runs. */
  cloud: { cursor: number; registrations: CloudRegistration[] }
}

const OFF: AutomationLocal = { enabled: false, failures: 0 }

const RecordSchema = z.lazy(() => z.record(z.string(), z.unknown()))
const JsonSchema = z.json()
const RetiredRunsSchema = z.lazy(() => z.array(z.string()).optional())
const UnknownListSchema = z.lazy(() => z.array(z.unknown()))
const CursorSchema = z.number().int().nonnegative()
const NumberSchema = z.number()

/** A run's words clamped to the room its schema gives them: a gate's stderr or a Thread's reply can be any length. */
function clampRun(run: AutomationRun): AutomationRun {
  return {
    ...run,
    ...(run.why !== undefined && { why: run.why.slice(0, 2000) }),
    ...(run.mergedInto !== undefined && { mergedInto: run.mergedInto.slice(0, 200) }),
    ...(run.runWhen && { runWhen: { ...run.runWhen, reason: run.runWhen.reason.slice(0, 400), ...(run.runWhen.model !== undefined && { model: run.runWhen.model.slice(0, 80) }) } }),
    ...(run.gate && { gate: { ...run.gate, ...(run.gate.key !== undefined && { key: run.gate.key.slice(0, 400) }) } }),
    ...(run.result && { result: { ...run.result, summary: run.result.summary.slice(0, 4000), ...(run.result.pullRequest !== undefined && { pullRequest: run.result.pullRequest.slice(0, 400) }) } }),
  }
}

/**
 * What's kept, read record by record: every project, automation, run, proposal and registration that reads is kept;
 * `dropped` names the rest. An automation whose own state can't be read is dropped whole, so it reads as off.
 */
export function readState(raw: JsonValue): StateReading {
  const dropped: string[] = []
  const inline: string[] = []
  const state: State = { version: 1, projects: {}, proposals: [], cloud: { cursor: 0, registrations: [] } }
  const top = RecordSchema.safeParse(raw).data
  if (!top) return { state, dropped: ["the whole file: it isn't an object"], inline, own: false }
  for (const [project, value] of Object.entries(RecordSchema.safeParse(top.projects).data ?? {})) {
    const entry = RecordSchema.safeParse(value).data
    if (!entry) {
      dropped.push(`project ${project}`)
      continue
    }
    const seenAt = NumberSchema.safeParse(entry.seenAt).data
    const automations: Record<string, Entry> = {}
    for (const [id, held] of Object.entries(RecordSchema.safeParse(entry.automations).data ?? {})) {
      const record = RecordSchema.safeParse(held).data
      const local = AutomationLocalSchema.safeParse(record?.local)
      if (!local.success) {
        dropped.push(`automation ${id} in ${project}`)
        continue
      }
      const kept = UnknownListSchema.safeParse(record?.runs).data ?? []
      const runs = readRuns(kept, `${id} in ${project}`, dropped)
      if (kept.length) inline.push(runsKey(project, id))
      const standing = StandingSchema.optional().safeParse(record?.standing)
      if (!standing.success) {
        dropped.push(`standing targets of ${id} in ${project}`)
        automations[id] = { local: OFF, runs }
        continue
      }
      const retired = RetiredRunsSchema.safeParse(record?.retired)
      if (!retired.success) {
        dropped.push(`retired runs of ${id} in ${project}`)
        automations[id] = { local: OFF, retired: runs.map(run => run.occurrence), runs }
        continue
      }
      automations[id] = { local: local.data, runs, ...(retired.data && { retired: retired.data }), ...(standing.data && { standing: standing.data }) }
    }
    state.projects[project] = { automations, ...(seenAt !== undefined && { seenAt }) }
  }
  for (const proposal of UnknownListSchema.safeParse(top.proposals).data ?? []) {
    const parsed = AutomationProposalSchema.safeParse(proposal)
    // One kept before proposals named their `base` is held to the definition its card showed.
    const base = parsed.data && parsed.data.base === undefined && parsed.data.change !== "create" ? beforeFingerprint(parsed.data.before) : undefined
    if (parsed.success) state.proposals.push(base ? { ...parsed.data, base } : parsed.data)
    else dropped.push("a proposal")
  }
  const cloud = RecordSchema.safeParse(top.cloud).data
  state.cloud.cursor = CursorSchema.safeParse(cloud?.cursor).data ?? 0
  for (const registration of UnknownListSchema.safeParse(cloud?.registrations).data ?? []) {
    const parsed = CloudRegistrationSchema.safeParse(registration)
    if (parsed.success) state.cloud.registrations.push(parsed.data)
    else dropped.push("a cloud registration")
  }
  return { state, dropped, inline, own: top[RUNS_FILES_MARK] === 1 }
}

/** Runs read one by one: each that doesn't read is named in `dropped`, the rest kept. */
function readRuns(raw: readonly unknown[], of: string, dropped: string[]): AutomationRun[] {
  const runs: AutomationRun[] = []
  for (const run of raw) {
    const parsed = AutomationRunSchema.safeParse(run)
    if (parsed.success) runs.push(parsed.data)
    else dropped.push(`a run of ${of}`)
  }
  return runs
}

/** The top-level mark of a `state.json` this layout wrote. A build before the run files doesn't keep it. */
const RUNS_FILES_MARK = "runsFiles"
const DAY_MS = 24 * 60 * 60_000
/**
 * How many gate keys, newest first, `state.json` keeps a covered run of for an older build. Each costs about 300 bytes
 * on every save (1.5 MB inline when 54 automations had 86 each); after a downgrade, a key older than these runs once more.
 */
export const GATE_KEYS_INLINE = 10

/** An automation as `state.json` keeps it: its runs only as far as `inlineRuns`. */
interface WrittenEntry extends Omit<Entry, "runs"> {
  runs?: AutomationRun[]
}

/** `state.json` as it's written: everything but the runs, which are in their own files, past what `inlineRuns` keeps. */
function written(state: State, needs: ReadonlyMap<string, OlderNeeds>): Omit<State, "projects"> & { runsFiles: 1; projects: Record<string, { automations: Record<string, WrittenEntry>; seenAt?: number }> } {
  const projects: Record<string, { automations: Record<string, WrittenEntry>; seenAt?: number }> = {}
  for (const [project, entry] of Object.entries(state.projects)) {
    const automations: Record<string, WrittenEntry> = {}
    for (const [id, held] of Object.entries(entry.automations)) {
      const runs = inlineRuns(held.runs, needs.get(runsKey(project, id)))
      automations[id] = { local: held.local, ...(held.retired && { retired: held.retired }), ...(held.standing && { standing: held.standing }), ...(runs.length > 0 && { runs }) }
    }
    projects[project] = { automations, ...(entry.seenAt !== undefined && { seenAt: entry.seenAt }) }
  }
  return { ...state, [RUNS_FILES_MARK]: 1, projects }
}

/**
 * What a build before the run files decides a run from, kept inline in `state.json` for it, newest first: every run
 * still going (fired or queued) or whose receipt the account hasn't confirmed, whole; and slimmed (`slimRun`), the
 * newest run (the row it shows), the day's runs up to it that count toward a daily limit or that a repeat finds again
 * (a Run now's, an event's: a schedule's slot is never fired twice, `scheduledThrough` says so), the newest covered run
 * of each of the newest `GATE_KEYS_INLINE` gate keys, and the newest that started (its Thread's "last run").
 */
export function inlineRuns(runs: readonly AutomationRun[], needs?: OlderNeeds): AutomationRun[] {
  const since = (runs[0]?.at ?? 0) - DAY_MS
  const keys = new Set<string>()
  let started = false
  let counted = 0
  const kept: AutomationRun[] = []
  for (const [index, run] of runs.entries()) {
    if (run.status === "fired" || run.status === "queued" || (run.external && run.external.request.reply.state !== "confirmed")) {
      kept.push(run)
      if (run.startedAt !== undefined) started = true
      continue
    }
    const key = run.gate?.key
    const covers = key !== undefined && COVERED_STATUSES.has(run.status) && needs?.gate !== false
    // Only the newest keys: an older build reruns a key older than those once, a cost taken for a smaller file.
    const newKey = covers && !keys.has(key) && keys.size < GATE_KEYS_INLINE
    const firstStarted = !started && run.startedAt !== undefined
    if (newKey) keys.add(key)
    if (run.startedAt !== undefined) started = true
    // Its limit's worth of the day's counted runs is all its check needs; one with no limit needs none.
    const counts = run.at > since && COUNTED_STATUSES.has(run.status) && (needs === undefined || counted < (needs.maxRunsPerDay ?? 0))
    if (counts) counted += 1
    const ofTheDay = index === 0 || counts || (run.at > since && run.cause.kind !== "schedule")
    if (ofTheDay || newKey || firstStarted) kept.push(slimRun(run, ofTheDay))
  }
  return kept
}

/**
 * What an automation's definitions (the file's and the approved one) say an older build decides its runs by: its daily
 * limit, and whether it has a gate. Unknown (not read since the host started), `inlineRuns` keeps them all.
 */
export interface OlderNeeds {
  maxRunsPerDay?: number
  gate: boolean
}

/** Runs an older build counts toward a daily limit, and those that cover a gate key (`Automations`' `COUNTED`, `COVERED`). */
const COUNTED_STATUSES = new Set<AutomationRun["status"]>(["queued", "fired", "completed", "failed"])
const COVERED_STATUSES = new Set<AutomationRun["status"]>(["queued", "fired", "completed"])

/**
 * A settled run as far as an older build decides from it: its words, result, report, usage and the definition it ran
 * stay in its run file. One of the day keeps its Thread too, so the older build knows it for an automation's; one kept
 * for its gate key or its start alone, older, doesn't. Every field it drops is optional, so it reads with the same schema.
 */
function slimRun(run: AutomationRun, ofTheDay: boolean): AutomationRun {
  const { occurrence, automation, project, clientKey, cause, status, at, startedAt, endedAt, approved, gate, thread, cloud, to, external } = run
  return {
    occurrence, automation, project, clientKey, cause, status, at,
    ...(startedAt !== undefined && { startedAt }), ...(ofTheDay && endedAt !== undefined && { endedAt }),
    ...(gate?.key !== undefined && { gate: { key: gate.key } }), ...(ofTheDay && thread && { thread }), ...(cloud && { cloud }), ...(to && { to }),
    // An account's later row for it is matched to the definition it ran.
    ...(external && { external, ...(approved !== undefined && { approved }) }),
  }
}

/** Skips must never evict work still in progress or reopen a daily budget. */
function retainedRuns(runs: AutomationRun[]): AutomationRun[] {
  if (runs.length <= AUTOMATION_RUNS_KEPT) return runs
  const since = runs[0]!.at - DAY_MS
  let counted = 0
  return runs.filter((run, index) => {
    const recent = run.at > since && COUNTED_STATUSES.has(run.status) && counted < AUTOMATION_RUNS_KEPT
    if (recent) counted++
    return index < AUTOMATION_RUNS_KEPT || recent || run.status === "fired" || run.status === "queued" ||
      run.outputs?.some(output => output.state === "pending") || (run.external && run.external.request.reply.state !== "confirmed")
  })
}

/**
 * An automation's run file read with the runs an older build wrote inline over it: each of those is newer, field by
 * field, so one it changed (a run it settled) or added is kept, and the rest of the file's history with them. Newest
 * first, as many as are kept, and every run still going or whose receipt isn't confirmed.
 */
export function mergeRuns(file: readonly AutomationRun[], inline: readonly AutomationRun[]): AutomationRun[] {
  const inFile = new Map(file.map((run) => [run.occurrence, run]))
  const read = new Set(inline.map((run) => run.occurrence))
  // The older build's order first, so runs of the same moment keep it; the sort is stable.
  const runs = [...inline.map((run) => ({ ...inFile.get(run.occurrence), ...run })), ...file.filter((run) => !read.has(run.occurrence))].sort((a, b) => b.at - a.at)
  return retainedRuns(runs)
}

/**
 * The conversations every kept run worked in, read from `folder` without loading the store: what a gate reading this
 * device's Threads leaves out as automations' own. Both layouts: runs inline in `state.json`, and their own files.
 */
export async function automationRunConversations(folder: string): Promise<Set<string>> {
  const conversations = new Set<string>()
  const add = (runs: ReadonlyArray<z.infer<typeof RunThreadSchema>>) => {
    for (const run of runs) if (run.thread) conversations.add(run.thread.conversation)
  }
  const text = await readFile(join(folder, "state.json"), "utf8").catch(() => undefined)
  const inline = text === undefined ? undefined : InlineRunsSchema.safeParse(parseJson(text)).data
  for (const entry of Object.values(inline?.projects ?? {})) for (const held of Object.values(entry.automations)) add(held.runs)
  const names = await readdir(join(folder, RUNS_FOLDER)).catch((): string[] => [])
  for (const name of names.filter((each) => each.endsWith(".json"))) {
    const runsText = await readFile(join(folder, RUNS_FOLDER, name), "utf8").catch(() => undefined)
    add((runsText === undefined ? undefined : RunThreadsSchema.safeParse(parseJson(runsText)).data?.runs) ?? [])
  }
  return conversations
}

/** A run as far as its Thread: what `automationRunConversations` reads of each. One that doesn't read names none. */
const RunThreadSchema = z.lazy(() => z.looseObject({ thread: z.looseObject({ conversation: z.string() }).optional().catch(undefined) }))
const RunThreadsSchema = z.lazy(() => z.looseObject({ runs: z.array(RunThreadSchema).catch([]) }))
/** `state.json` as far as the runs an older build kept inline in it. */
const InlineRunsSchema = z.lazy(() => z.looseObject({
  projects: z.record(z.string(), z.looseObject({ automations: z.record(z.string(), z.looseObject({ runs: z.array(RunThreadSchema).catch([]) }).catch({ runs: [] })).catch({}) }).catch({ automations: {} })).catch({}),
}))
/** The folder beside `state.json` that holds each automation's runs. */
const RUNS_FOLDER = "runs"

function parseJson(text: string): JsonValue | undefined {
  try {
    return JsonSchema.parse(JSON.parse(text))
  } catch {
    return undefined
  }
}
/** Decided proposals kept for their rows. */
const PROPOSALS_KEPT = 200

export class AutomationStore {
  readonly #path: string
  /** A revision from another device or host lifetime can never authorize an edit here. */
  readonly notebooks: AutomationNotebooks
  readonly #memoryScope = randomUUID()
  readonly #runsFolder: string
  #state: State = { version: 1, projects: {}, proposals: [], cloud: { cursor: 0, registrations: [] } }
  /** Automations whose runs changed since they were last written (`runsKey`): only their files are written. */
  readonly #runsChanged = new Set<string>()
  /** What each automation's definitions say an older build needs of its runs (`olderNeeds`), by `runsKey`. */
  readonly #olderNeeds = new Map<string, OlderNeeds>()
  /** Each run with a Thread, by that Thread's conversation: what `mako:automations-run-of` reads, however old. */
  #byConversation: Map<string, AutomationRun> | undefined
  #writing: Promise<void> = Promise.resolve()
  #loaded: Promise<void> | undefined
  /** The file exists but couldn't be read at all (not a missing one): nothing is written over it. */
  #unreadable = false

  constructor(folder: string) {
    this.notebooks = new AutomationNotebooks(folder)
    this.#path = join(folder, "state.json")
    this.#runsFolder = join(folder, RUNS_FOLDER)
  }

  get path(): string {
    return this.#path
  }

  /**
   * Reads the file once, record by record (`readState`). One with records that don't read, or that isn't JSON, is copied
   * aside first (`state.json.unread-<time>`), so what's written after never loses it; one that can't be read at all is
   * never written over. It always settles: a host that read nothing starts as one with nothing kept.
   */
  load(): Promise<void> {
    this.#loaded ??= (async () => {
      let text: string
      try {
        text = await readFile(this.#path, "utf8")
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return
        this.#unreadable = true
        hostWarn("automations", "the automations state couldn't be read; nothing is written over it", { error: error instanceof Error ? error.message : String(error) })
        return
      }
      let raw: JsonValue
      try {
        raw = JsonSchema.parse(JSON.parse(text))
      } catch (error) {
        await this.#quarantine(`it isn't JSON: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      const { state, dropped, inline, own } = readState(raw)
      this.#state = state
      this.#byConversation = undefined
      // Runs an older build kept inline move to their own files with the next write; this layout's are a subset of them.
      if (!own) for (const key of inline) this.#runsChanged.add(key)
      if (dropped.length) await this.#quarantine(`${dropped.length} record${dropped.length === 1 ? "" : "s"} didn't read: ${dropped.slice(0, 5).join(", ")}`)
      await this.#loadRuns(own)
    })()
    return this.#loaded
  }

  /**
   * Each automation's runs file, over what `state.json` held inline. This layout's `state.json` (`own`) is written after
   * its run files, so a run file is never older and wins. An older build's is newer: its inline runs are read over the
   * file (`mergeRuns`), and a file of an automation it forgot is removed with the next write. One that doesn't read,
   * whole or in part, is copied aside before anything is written over it; one that can't be read at all leaves the
   * store unwritten, as `state.json` does.
   */
  async #loadRuns(own: boolean): Promise<void> {
    let names: string[]
    try {
      names = await readdir(this.#runsFolder)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return
      this.#unreadable = true
      hostWarn("automations", "the automations' runs couldn't be listed; nothing is written over them", { error: error instanceof Error ? error.message : String(error) })
      return
    }
    for (const name of names.filter((each) => each.endsWith(".json"))) {
      const path = join(this.#runsFolder, name)
      let text: string
      try {
        text = await readFile(path, "utf8")
      } catch (error) {
        this.#unreadable = true
        hostWarn("automations", "an automation's runs couldn't be read; nothing is written over them", { error: error instanceof Error ? error.message : String(error) })
        continue
      }
      const file = RunsFileSchema.safeParse(parseJson(text)).data
      if (!file || runsFileName(file.project, file.id) !== name) {
        await this.#quarantine("an automation's runs file didn't read", path)
        continue
      }
      const dropped: string[] = []
      const runs = readRuns(file.runs, `${file.id} in ${file.project}`, dropped)
      if (dropped.length) await this.#quarantine(`${dropped.length} run${dropped.length === 1 ? "" : "s"} didn't read: ${dropped.slice(0, 5).join(", ")}`, path)
      const key = runsKey(file.project, file.id)
      if (own) {
        this.#entry(file.project, file.id).runs = runs
        this.#runsChanged.delete(key)
        continue
      }
      const entry = this.#state.projects[file.project]?.automations[file.id]
      if (entry) entry.runs = mergeRuns(runs, entry.runs)
      this.#runsChanged.add(key)
    }
  }

  /** The file copied aside before anything is written over it; one that can't be copied is never written over. */
  async #quarantine(why: string, path = this.#path): Promise<void> {
    const aside = `${path}.unread-${Date.now()}`
    try {
      await copyFile(path, aside)
      hostWarn("automations", "the automations state had records that couldn't be read; the file was copied aside, the rest kept", { why: why.slice(0, 400), aside })
    } catch (error) {
      this.#unreadable = true
      hostWarn("automations", "the automations state couldn't be copied aside; nothing is written over it", { why: why.slice(0, 400), error: error instanceof Error ? error.message : String(error) })
    }
  }

  projects(): string[] {
    return Object.keys(this.#state.projects)
  }

  /** Remembers a project a window opened. */
  seen(project: string, at: number): void {
    const entry = this.#project(project)
    entry.seenAt = at
  }

  local(project: string, id: string): AutomationLocal {
    return this.#state.projects[project]?.automations[id]?.local ?? OFF
  }

  ownsMemory(run: AutomationRun): boolean {
    const entry = this.#state.projects[run.project]?.automations[run.automation]
    return !!entry && !entry.retired?.includes(run.occurrence)
  }

  async retireMemory(project: string, id: string) {
    const entry = this.#state.projects[project]?.automations[id]
    if (entry) {
      // A removed automation may still have an executing turn or a standing Thread with private history.
      const retired = entry.runs.map(run => run.occurrence)
      if (retired.length) entry.retired = retired
      delete entry.standing
      if (entry.local.memory) await this.memory(project, id, "retire", { action: "memory" })
      await this.save(true)
    }
    await this.notebooks.retire(project, id)
    await archiveMemory(dirname(this.#path), project, id)
  }

  memory(project: string, id: string, request: string, input: AutomationRunInput, check?: () => void) {
    return automationMemory({
      folder: dirname(this.#path), project, id, request: this.#memoryScope + request,
      check,
      legacy: () => this.local(project, id).memory,
      retireLegacy: async () => {
        const local = this.local(project, id)
        const next = { ...local }
        delete next.memory
        this.setLocal(project, id, next)
        try {
          await this.save(true)
        } catch (error) {
          this.setLocal(project, id, { ...this.local(project, id), memory: local.memory })
          throw error
        }
      },
    }, input)
  }

  setLocal(project: string, id: string, local: AutomationLocal): void {
    this.#entry(project, id).local = AutomationLocalSchema.parse({ ...local, ...(local.paused && { paused: { ...local.paused, reason: local.paused.reason.slice(0, 1000) } }), ...(local.cloudIssue !== undefined && { cloudIssue: local.cloudIssue.slice(0, 1000) }) })
  }

  /**
   * How far its schedule was read and when it runs next, each tick: two numbers set on what's held, so the rest of it
   * (its approved definition above all) stays the object it was and isn't held to its schema again.
   */
  setSchedule(project: string, id: string, scheduledThrough: number, nextRunAt: number | undefined): void {
    const entry = this.#entry(project, id)
    const next: AutomationLocal = { ...entry.local, scheduledThrough, nextRunAt }
    if (nextRunAt === undefined) delete next.nextRunAt
    entry.local = next
  }

  /** Forgets an automation that left the file, its runs included. */
  async forget(project: string, id: string): Promise<void> {
    await this.retireMemory(project, id)
    const entry = this.#state.projects[project]
    if (entry) delete entry.automations[id]
    this.#runsChanged.add(runsKey(project, id))
    this.#byConversation = undefined
  }

  /** Says what an automation's definitions make an older build decide its runs by: `state.json` keeps that inline. */
  olderNeeds(project: string, id: string, needs: OlderNeeds): void {
    this.#olderNeeds.set(runsKey(project, id), needs)
  }

  ids(project: string): string[] {
    return Object.keys(this.#state.projects[project]?.automations ?? {})
  }

  /** Newest first. */
  runs(project: string, id: string): readonly AutomationRun[] {
    return this.#state.projects[project]?.automations[id]?.runs ?? []
  }

  run(project: string, id: string, occurrence: string): AutomationRun | undefined {
    return this.runs(project, id).find((run) => run.occurrence === occurrence)
  }

  /** Legacy records are candidates only. The journal must still prove receipt before a submission. */
  knownStanding(project: string, id: string, key: string): StandingBinding | undefined {
    const entry = this.#entry(project, id)
    const kept = entry.standing?.[key]
    if (kept) return kept
    const previous = entry.runs.find(run => this.ownsMemory(run) && run.thread?.conversation === key && !run.cloud && !run.external && !run.to?.apex &&
      (!run.thread.place || run.thread.place === "here") && run.status !== "failed-to-start")
    if (!previous?.thread) return
    const witness = { request: previous.thread.request, occurrence: previous.occurrence, thread: previous.thread.thread }
    const binding = { conversation: key, witness }
    entry.standing ??= {}
    entry.standing[key] = binding
    return binding
  }

  /** The local lineage outlives approval changes, account registrations and the runs that established it. */
  standing(project: string, id: string, key: string): StandingBinding {
    const kept = this.knownStanding(project, id, key)
    if (kept) return kept
    const entry = this.#entry(project, id)
    const binding = { conversation: randomUUID() }
    entry.standing ??= {}
    entry.standing[key] = binding
    return binding
  }

  /** Records a run, or its newer state: one record per occurrence, newest first. */
  putRun(given: AutomationRun): void {
    // Held to its schema as it's written: a record the next start couldn't read is never kept.
    const run = AutomationRunSchema.parse(clampRun(given))
    const entry = this.#entry(run.project, run.automation)
    const before = entry.runs
    const was = before.find(each => each.occurrence === run.occurrence)
    const updated = was ? before.map(each => each === was ? run : each) : [run, ...before]
    entry.runs = retainedRuns(updated)
    this.#runsChanged.add(runsKey(run.project, run.automation))
    if (!this.#byConversation) return
    if (was?.thread && this.#byConversation.get(was.thread.conversation) === was && was.thread.conversation !== run.thread?.conversation) {
      this.#byConversation = undefined
      return
    }
    if (entry.runs.length !== updated.length) {
      const retained = new Set(entry.runs)
      for (const old of before) {
        if (old.thread && !retained.has(old) && this.#byConversation.get(old.thread.conversation) === old) this.#byConversation.delete(old.thread.conversation)
      }
      if (!retained.has(run)) return
    }
    if (run.thread && !carried(run)) this.#byConversation.set(run.thread.conversation, run)
  }

  /**
   * The newest run whose Thread is `conversation`, kept or settled, from an index built once and kept with each record. A
   * standing Thread is every run's: its newest is the one named.
   */
  runByConversation(conversation: string): AutomationRun | undefined {
    if (!this.#byConversation) {
      const index = new Map<string, AutomationRun>()
      const runs = Object.values(this.#state.projects).flatMap((project) => Object.values(project.automations).flatMap((entry) => entry.runs))
      for (const run of runs.sort((a, b) => a.at - b.at)) if (run.thread && !carried(run)) index.set(run.thread.conversation, run)
      this.#byConversation = index
    }
    return this.#byConversation.get(conversation)
  }

  /** A prior turn in the same journal cannot settle a standing request that never arrived. */
  standingRun(conversation: string, request: string) {
    const run = this.runByConversation(conversation)
    if (!run || run.status !== "fired" || run.thread?.request !== request || run.thread.place === "cloud" || run.cloud || run.to?.apex) return
    const targets = this.#state.projects[run.project]?.automations[run.automation]?.standing
    const binding = targets && Object.values(targets).find(each => each.conversation === conversation)
    if (binding) return { run, witness: binding.witness }
  }

  /** How far this Mac read the cloud account's runs. */
  cloudCursor(): number {
    return this.#state.cloud.cursor
  }

  setCloudCursor(cursor: number): void {
    this.#state.cloud.cursor = Math.max(this.#state.cloud.cursor, cursor)
  }

  /** What this Mac registered with the cloud account. */
  cloudRegistrations(): readonly CloudRegistration[] {
    return this.#state.cloud.registrations
  }

  /** Records a registration (`fingerprint`), or with `undefined` that it was taken back. */
  setCloudRegistration(project: string, id: string, registered: { key: string; fingerprint: string } | undefined): void {
    const others = this.#state.cloud.registrations.filter((each) => !(each.project === project && each.id === id))
    this.#state.cloud.registrations = registered ? [...others, { project, id, ...registered }] : others
  }

  /** Every run still under way, across every project. */
  active(): AutomationRun[] {
    return Object.values(this.#state.projects).flatMap((project) => Object.values(project.automations).flatMap((entry) => entry.runs.filter((run) => run.status === "fired" || run.status === "queued")))
  }

  /** Runs the cloud holds whose Thread works, or ended since `since`: the cloud Threads whose agents may have proposed something. */
  cloudThreads(since: number): AutomationRun[] {
    return Object.values(this.#state.projects).flatMap((project) => Object.values(project.automations).flatMap((entry) => entry.runs.filter((run) => run.cloud?.thread !== undefined && (run.status === "fired" || (run.endedAt ?? run.at) >= since))))
  }

  /** The run whose Thread is `conversation`. */
  runOf(conversation: string): AutomationRun | undefined {
    return this.runsOf(conversation)[0]
  }

  /** Every run at work in `conversation`: an Apex's own Thread can carry runs of several automations. */
  runsOf(conversation: string): AutomationRun[] {
    return this.active().filter((run) => run.status === "fired" && run.thread?.conversation === conversation)
  }

  proposals(project?: string): readonly AutomationProposal[] {
    return project === undefined ? this.#state.proposals : this.#state.proposals.filter((proposal) => proposal.project === project)
  }

  proposal(id: string): AutomationProposal | undefined {
    return this.#state.proposals.find((proposal) => proposal.id === id)
  }

  putProposal(given: AutomationProposal): void {
    const proposal = AutomationProposalSchema.parse({ ...given, ...(given.why !== undefined && { why: given.why.slice(0, 2000) }), ...(given.note !== undefined && { note: given.note.slice(0, 1000) }) })
    const others = this.#state.proposals.filter((each) => each.id !== proposal.id)
    const pending = others.filter((each) => each.status === "pending")
    const decided = others.filter((each) => each.status !== "pending").slice(0, PROPOSALS_KEPT)
    this.#state.proposals = [proposal, ...pending, ...decided]
  }

  /** Writes what's held; resolves once this and every earlier change is on disk. */
  save(required = false): Promise<void> {
    if (this.#unreadable) return required ? Promise.reject(new Error("The local automation state cannot be written.")) : this.#writing
    const text = `${JSON.stringify(written(this.#state, this.#olderNeeds))}\n`
    // The run files that changed, as they are now; an automation that's gone has its file removed.
    const runs = [...this.#runsChanged].map((key) => {
      const [project = "", id = ""] = key.split("\0")
      const entry = this.#state.projects[project]?.automations[id]
      return { key, path: join(this.#runsFolder, runsFileName(project, id)), text: entry ? `${JSON.stringify({ project, id, runs: entry.runs })}\n` : undefined }
    })
    this.#runsChanged.clear()
    const write = this.#writing.then(async () => {
      try {
        for (const each of runs) {
          if (each.text === undefined) await rm(each.path, { force: true })
          else await publishFile(each.path, each.text, { mode: 0o600, dirMode: 0o700 })
        }
      } catch (error) {
        // Not written: the next save writes them again.
        for (const each of runs) this.#runsChanged.add(each.key)
        throw error
      }
      await publishFile(this.#path, text, { mode: 0o600, dirMode: 0o700 })
    })
    this.#writing = write.catch((error: Error) => {
      hostWarn("automations", "the automations state couldn't be written", { error: error.message })
    })
    return required ? write : this.#writing
  }

  #project(project: string) {
    const kept = this.#state.projects[project]
    if (kept) return kept
    const made: ProjectEntry = { automations: {} }
    this.#state.projects[project] = made
    return made
  }

  #entry(project: string, id: string): Entry {
    const automations = this.#project(project).automations
    const kept = automations[id]
    if (kept) return kept
    const made: Entry = { local: { ...OFF }, runs: [] }
    automations[id] = made
    return made
  }
}

/** A run carried as a task in an Apex's own Thread: that Thread is the Apex's, never the run's. */
function carried(run: AutomationRun): boolean {
  return run.to?.apex !== undefined && run.to.fin !== true
}
