import { createHash, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { z } from "zod"
import { AccountMemorySchema, ProjectKeySchema, repositoryOf, trustKey, type AccountMemory, type AccountRules, type AccountRulesAnswer, type ProjectKey } from "@mako/protocol/account-rules"
import { PreferenceEntrySchema, type PreferenceEntry } from "@mako/protocol/preferences"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { sameFolder } from "../base/real-folders.js"
import { MemorySchema, memoryProvenance, type Memory } from "../contracts/memory.js"

/**
 * The person's rules and the lessons agents saved follow their account (`@mako/protocol/account-rules`), as their
 * skills and MCP servers do: on the same ten-minute look, never on a turn's path, which reads `rule-layers.json` as
 * before. A project is named by its repository (`projectKey`), so the same rules reach its folder on every Mac and its
 * cloud Threads; a folder with no GitHub remote, and its lessons, stay on this device.
 *
 * Each look sends what changed here since this device and the account last agreed (an edit, or a removal, as `null`),
 * stamped no earlier than just after what they agreed on, so the account keeps it over the edit it saw; then it takes
 * every entry the account holds for what this device has a home for: the person's own layer and lessons, and each
 * project one of its folders is a clone of. An entry for a project with no folder here waits in the account until a
 * folder of it is opened. What the person edits while a look is out is left for the next one.
 */

/** The account's half, through this device's sign-in. */
export interface RulesAccountStore {
  /** Undefined from a cloud without it, or with no account to follow. */
  read(): Promise<AccountRulesAnswer | undefined>
  /** Sends the entries changed here; answers all the account holds after. */
  write(rules: AccountRules): Promise<AccountRulesAnswer>
}

/** `rule-layers.json`'s person parts, as `Apexes` keeps them (`PersonRulesFile`). */
export interface PersonRules {
  you?: string
  youAt?: number
  folders: Record<string, { you?: string; shared?: string; youAt?: number; sharedAt?: number }>
  memories: unknown[]
  /** A path was reused. Keep its former contents locally without assigning them to the replacement. */
  detached?: { folder: string; project: string | null; layers?: unknown; memories: unknown[] }[]
  /** Only approvals given under this owner may follow it to a new machine. */
  trusted?: string[]
}

export interface RulesScope {
  cloud: string
  account: string
  device: string
  createdAt: string
}

/** A new enrollment of the same account keeps its pending edits. Unowned older files stay local. */
export function accountRulesRoot(root: string, scope: RulesScope | undefined): string {
  if (!scope) return root
  const key = createHash("sha256").update(JSON.stringify([scope.cloud, scope.account])).digest("hex")
  return join(root, "rules", key)
}

export interface RulesAccountDeps {
  /** A live host supplies the current enrollment. A standalone fixture has one fixed owner. */
  scope?(): RulesScope | undefined
  store: RulesAccountStore
  rules: {
    /** The file as it stands; undefined while it can't be read. */
    read(): PersonRules | undefined
    /** `change` applied to the file as it stands then, saved only when it says it changed something. */
    change(change: (file: PersonRules) => boolean): void
    /** The project folders rules can be for here. */
    folders(): readonly string[]
  }
  /** A folder's project from its GitHub remote, or undefined for one without. */
  projectOf(folder: string): Promise<ProjectKey | undefined>
  /**
   * The harnesses the person trusted a folder's project in, for those that read a project's own files only once trusted
   * (`ProviderLiveDriver.projectTrusted`): kept for its repository, so a cloud machine there reads them too. Only ever
   * added from a device: trust the account holds is never written into a harness here.
   */
  trusted?(folder: string): readonly string[]
  /** Where what this device and the account last agreed on is kept, with each folder's project. */
  file: string
  now?(): number
}

const StateSchema = z.lazy(() => z.object({
  version: z.literal(1),
  /** Each entry this device has a home for, as it and the account last agreed on it. */
  agreed: z.record(z.string(), PreferenceEntrySchema),
  /** Reconcile an interrupted send against a fresh read before offering another edit. */
  pending: z.boolean().optional(),
  /** Each folder's project; null for a folder with no GitHub remote. */
  projects: z.record(z.string(), ProjectKeySchema.nullable()),
}))
type State = z.infer<typeof StateSchema>

/** An entry as this device reads it: a layer's words, a lesson, or a harness's trust in a repository. */
type Value = { text: string } | { memory: AccountMemory } | { trusted: true }
type Local = Map<string, { value: Value; at: number }>

const TextSchema = z.string().min(1)

/** An account entry's value, read by what its name says it holds; undefined for one removed. */
function valueOf(key: string, raw: PreferenceEntry["value"] | undefined): Value | undefined {
  if (key.startsWith("trust:")) return raw === true ? { trusted: true } : undefined
  if (key.startsWith("memory:")) {
    const memory = AccountMemorySchema.safeParse(raw).data
    return memory && { memory }
  }
  const text = TextSchema.safeParse(raw).data
  return text === undefined ? undefined : { text }
}

/** A value as one text, so a lesson compares by what it says whatever order its fields came in. */
function said(value: Value | undefined): string {
  if (!value) return "null"
  if ("trusted" in value) return "true"
  if ("text" in value) return JSON.stringify(value.text)
  const { scope, project, topic, lesson, savedAt, confirmedAt, by } = value.memory
  return JSON.stringify([scope, project ?? null, topic, lesson, savedAt, confirmedAt, by ?? null])
}

/** The account's entries a file holds: the person's layers, each project's two, and each lesson whose project is known. */
function entriesOf(file: PersonRules, projectOf: (folder: string) => ProjectKey | undefined): Local {
  const local: Local = new Map()
  const put = (key: string, value: Value, at: number) => {
    const held = local.get(key)
    // Two clones of one project: the layer edited last speaks for it.
    if (!held || at > held.at) local.set(key, { value, at })
  }
  if (file.you) put("you", { text: file.you }, file.youAt ?? 0)
  for (const [folder, layers] of Object.entries(file.folders)) {
    const project = projectOf(folder)
    if (!project) continue
    if (layers.you) put(`you:${project}`, { text: layers.you }, layers.youAt ?? 0)
    if (layers.shared) put(`shared:${project}`, { text: layers.shared }, layers.sharedAt ?? 0)
  }
  for (const raw of file.memories) {
    const memory = MemorySchema.safeParse(raw).data
    // One replaced by another is no lesson any more: the account hears it removed, and this device keeps its history.
    if (!memory || memory.supersededBy) continue
    const project = memory.scope === "you" ? undefined : memory.folder ? projectOf(memory.folder) : undefined
    if (memory.scope !== "you" && !project) continue
    const lesson: AccountMemory = { scope: memory.scope, ...(project && { project }), topic: memory.topic, lesson: memory.lesson, savedAt: memory.savedAt, confirmedAt: memory.confirmedAt, ...(memory.by && { by: memory.by }) }
    put(`memory:${memory.id}`, { memory: lesson }, Math.max(memory.savedAt, memory.confirmedAt))
  }
  return local
}

export class RulesAccount {
  readonly #deps: RulesAccountDeps
  #tail: Promise<number> = Promise.resolve(0)

  constructor(deps: RulesAccountDeps) {
    this.#deps = deps
  }

  /** A harness also remembers trust by path, which alone identifies neither the account nor the repository. */
  async keepTrust(folder: string, harness: string): Promise<void> {
    const scope = this.#deps.scope?.()
    if (!scope) return
    const project = ProjectKeySchema.safeParse(await this.#deps.projectOf(folder)).data
    if (!project || !this.#current(scope)) return
    const key = trustKey(harness, project)
    this.#deps.rules.change((file) => {
      if (file.trusted?.includes(key)) return false
      file.trusted = [...(file.trusted ?? []), key]
      return true
    })
    if (!this.#current(scope)) return
    await this.#deps.store.write({ [key]: { value: true, at: Date.now(), op: randomUUID() } })
  }

  #current(scope: RulesScope | undefined): boolean {
    const now = this.#deps.scope?.()
    return now?.cloud === scope?.cloud && now?.account === scope?.account && now?.device === scope?.device && now?.createdAt === scope?.createdAt
  }

  /** Serialize overlapping looks so an older answer can never replace a newer agreement. */
  follow(): Promise<number> {
    const scope = this.#deps.scope?.()
    if (this.#deps.scope && !scope) return Promise.resolve(0)
    const current = () => this.#current(scope)
    const path = join(accountRulesRoot(dirname(this.#deps.file), scope), basename(this.#deps.file))
    const run = () => current() ? this.#follow(path, current) : 0
    this.#tail = this.#tail.then(run, run)
    return this.#tail
  }

  async #follow(path: string, current: () => boolean): Promise<number> {
    const state = await this.#state(path)
    if (!state || !current()) return 0
    const projects = await this.#projects()
    if (!current()) return 0
    const homes = new Map<ProjectKey, string[]>()
    const replaced = new Set<string>()
    const known = { ...state.projects }
    let changedBinding = false
    for (const [folder, project] of Object.entries(projects)) {
      if (project) homes.set(project, [...(homes.get(project) ?? []), folder])
      if (project === known[folder] || (!project && folder in known)) continue
      if (folder in known) replaced.add(folder)
      known[folder] = project
      changedBinding = true
    }
    // Bind even before an offline PATCH. A missing checkout never means its rules were deleted.
    if (replaced.size) this.#deps.rules.change((file) => detach(file, replaced, state.projects))
    const file = this.#deps.rules.read()
    if (!file) return 0
    const projectOf = (folder: string) => projects[folder] ?? undefined
    const trust = this.#trust(homes, file)
    const before = withTrust(entriesOf(file, projectOf), trust)
    // A different checkout, even another clone, cannot prove that the old folder's missing entries were removed.
    const previous = new Set(Object.entries(state.projects).flatMap(([folder, project]) =>
      project && project !== projects[folder] && (replaced.has(folder) || homes.has(project)) ? [project] : []))
    for (const [key, entry] of Object.entries(state.agreed)) {
      const project = projectFor(key, entry)
      if (project && previous.has(project) && !before.has(key)) delete state.agreed[key]
    }
    const writes = this.#changes(before, state.agreed, homes)
    const stillHere = async () => current() && this.#unchanged(projects)
    const sending = !state.pending && Object.keys(writes).length > 0
    if (sending || changedBinding) {
      await this.#keep(path, { ...state, projects: known, pending: sending || state.pending })
      if (!(await stillHere()) || !current()) return 0
    }
    let answer: AccountRulesAnswer | undefined
    try {
      answer = sending ? await this.#deps.store.write(writes) : await this.#deps.store.read()
    } catch (error) {
      hostWarn("apexes", "the account's rules weren't read", { problem: errorMessage({ error }).slice(0, 200) })
      return 0
    }
    if (!answer || !(await stillHere()) || !current()) return 0
    const homed = (key: string, value: Value | undefined): boolean => {
      if (key === "you") return true
      if (key.startsWith("trust:")) return [...homes.keys()].some((project) => key.endsWith(`:${repositoryOf(project)}`))
      if (!key.startsWith("memory:")) return homes.has(key.slice(key.indexOf(":") + 1))
      if (!value) {
        const project = projectFor(key, state.agreed[key])
        return before.has(key) || (key in state.agreed && (!project || homes.has(project)))
      }
      return "memory" in value && (value.memory.project === undefined || homes.has(value.memory.project))
    }
    const agreed = { ...state.agreed }
    let changed = 0
    let read = false
    this.#deps.rules.change((now) => {
      read = true
      const fresh = withTrust(entriesOf(now, projectOf), trust)
      for (const [key, entry] of Object.entries(answer.rules)) {
        const value = valueOf(key, entry.value)
        if (!homed(key, value)) continue
        // Trust the account holds is agreed on, never put into a harness here: the person trusts on each device.
        if (key.startsWith("trust:")) {
          agreed[key] = entry
          continue
        }
        // Edited while this look was out: the next one sends it.
        if (said(fresh.get(key)?.value) !== said(before.get(key)?.value)) continue
        // A lost response or a sign-out interrupted the previous send. Keep an edit the account hasn't received.
        if (state.pending && writes[key] && said(before.get(key)?.value) !== said(value)) continue
        agreed[key] = entry
        if (said(fresh.get(key)?.value) === said(value)) continue
        apply(now, key, value, entry.at, homes)
        changed++
      }
      if (changed) settleClashes(now)
      return changed > 0
    })
    // A file that couldn't be read just now keeps what was agreed, so nothing reads as removed here.
    if (read) await this.#keep(path, { version: 1, projects: known, agreed })
    if (changed || sending) hostLog("apexes", "rules follow the account", { sent: sending ? Object.keys(writes).length : 0, taken: changed })
    return changed
  }

  /** Every entry that differs here from what this device and the account last agreed on, stamped to follow it. */
  #changes(local: Local, agreed: Record<string, PreferenceEntry>, homes: ReadonlyMap<ProjectKey, readonly string[]>): AccountRules {
    const now = this.#deps.now?.() ?? Date.now()
    const writes: AccountRules = {}
    for (const key of new Set([...local.keys(), ...Object.keys(agreed)])) {
      const here = local.get(key)
      const held = agreed[key]
      const project = projectFor(key, held)
      if (project && !homes.has(project)) continue
      if (said(here?.value) === said(valueOf(key, held?.value))) continue
      // Trust another device gave, or this one's harness no longer holds, isn't taken back from here.
      if (!here && key.startsWith("trust:")) continue
      const value = here ? ("trusted" in here.value ? true : "text" in here.value ? here.value.text : here.value.memory) : null
      writes[key] = { value, at: Math.max(here?.at ?? now, (held?.at ?? 0) + 1), op: randomUUID() }
    }
    return writes
  }

  /** Each repository's trust entries this device's harnesses hold, read from one folder of each project. */
  #trust(homes: ReadonlyMap<ProjectKey, readonly string[]>, file: PersonRules): Map<string, true> {
    const trusted = new Map<string, true>()
    const read = this.#deps.trusted
    if (!read) return trusted
    for (const [project, folders] of homes) {
      for (const harness of folders.flatMap((folder) => read(folder))) {
        const key = trustKey(harness, project)
        if (!this.#deps.scope || file.trusted?.includes(key)) trusted.set(key, true)
      }
    }
    return trusted
  }

  /** Re-read both positive and missing remotes. A directory can change hands between looks. */
  async #projects(): Promise<State["projects"]> {
    const projects: State["projects"] = {}
    for (const folder of this.#deps.rules.folders()) {
      const project = await this.#deps.projectOf(folder).catch(() => undefined)
      projects[folder] = ProjectKeySchema.safeParse(project).data ?? null
    }
    return projects
  }

  async #unchanged(projects: State["projects"]): Promise<boolean> {
    const checked = await this.#projects()
    return Object.entries(projects).every(([folder, project]) => project === checked[folder])
  }

  async #state(path: string): Promise<State | undefined> {
    try {
      return StateSchema.parse(JSON.parse(await readFile(path, "utf8")))
    } catch (error) {
      // An unreadable journal could hold an earlier binding. Never infer a new owner from it.
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return { version: 1, agreed: {}, projects: {} }
      return undefined
    }
  }

  async #keep(path: string, state: State): Promise<void> {
    await publishFile(path, JSON.stringify(state), { mode: 0o600, dirMode: 0o700 })
  }
}

function projectFor(key: string, entry: PreferenceEntry | undefined): ProjectKey | undefined {
  if (key.startsWith("you:") || key.startsWith("shared:")) return key.slice(key.indexOf(":") + 1)
  if (key.startsWith("memory:")) return AccountMemorySchema.safeParse(entry?.value).data?.project
  return undefined
}

/** The old and new repository could both have been edited since the last look. Keep uncertain edits off the wire. */
function detach(file: PersonRules, replaced: Set<string>, projects: State["projects"]): boolean {
  let changed = false
  for (const folder of replaced) {
    const layers = file.folders[folder]
    const memories = file.memories.filter((raw) => MemorySchema.safeParse(raw).data?.folder === folder)
    if (!layers && !memories.length) continue
    file.detached ??= []
    file.detached.push({ folder, project: projects[folder] ?? null, layers, memories })
    delete file.folders[folder]
    file.memories = file.memories.filter((raw) => !memories.includes(raw))
    changed = true
  }
  return changed
}

/** `local` with each repository's trust this device's harnesses hold, stamped as old as can be so an edit never loses to it. */
function withTrust(local: Local, trust: ReadonlyMap<string, true>): Local {
  for (const key of trust.keys()) local.set(key, { value: { trusted: true }, at: 0 })
  return local
}

/** One of the account's entries (undefined: removed) written into the file, at every folder of its project. */
function apply(file: PersonRules, key: string, value: Value | undefined, at: number, homes: ReadonlyMap<ProjectKey, readonly string[]>): void {
  const text = value && "text" in value ? value.text : undefined
  if (key === "you") {
    file.you = text
    file.youAt = text === undefined ? undefined : at
    return
  }
  if (key.startsWith("memory:")) {
    const id = key.slice("memory:".length)
    const held = file.memories.map((raw) => MemorySchema.safeParse(raw).data).find((memory) => memory?.id === id)
    const memories = file.memories.filter((raw) => MemorySchema.safeParse(raw).data?.id !== id)
    const lesson = value && "memory" in value ? value.memory : undefined
    const folder = lesson?.project ? homes.get(lesson.project)?.[0] : undefined
    if (lesson && (lesson.scope === "you" || folder)) {
      // The account keeps no provenance: this device's stays while the lesson's words are the same.
      const kept = held && held.lesson === lesson.lesson ? memoryProvenance(held) : {}
      const memory: Memory = { id, scope: lesson.scope, ...(folder && { folder }), topic: lesson.topic, lesson: lesson.lesson, savedAt: lesson.savedAt, confirmedAt: lesson.confirmedAt, ...(lesson.by && { by: lesson.by }), ...kept }
      memories.push(memory)
    }
    file.memories = memories
    return
  }
  const layer = key.startsWith("you:") ? "you" : "shared"
  for (const folder of homes.get(key.slice(key.indexOf(":") + 1)) ?? []) {
    const kept = Object.keys(file.folders).find((each) => sameFolder(each, folder)) ?? folder
    const layers = { ...file.folders[kept] }
    if (layer === "you") Object.assign(layers, { you: text, youAt: text === undefined ? undefined : at })
    else Object.assign(layers, { shared: text, sharedAt: text === undefined ? undefined : at })
    file.folders[kept] = layers
  }
}

/**
 * Two lessons of one scope and folder on one topic, as two devices that saved it apart each name it by their own id:
 * the one confirmed last stays, as a save here would have replaced the other. The next look sends the other's removal.
 */
function settleClashes(file: PersonRules): void {
  const kept = new Map<string, Memory>()
  const others: unknown[] = []
  for (const raw of file.memories) {
    const memory = MemorySchema.safeParse(raw).data
    // A replaced one shares no topic with what reads: it stays as it is.
    if (!memory || memory.supersededBy) {
      others.push(raw)
      continue
    }
    const topic = `${memory.scope}\0${memory.folder ?? ""}\0${memory.topic.toLowerCase()}`
    const held = kept.get(topic)
    if (!held || memory.confirmedAt > held.confirmedAt || (memory.confirmedAt === held.confirmedAt && memory.id > held.id)) kept.set(topic, memory)
  }
  file.memories = [...others, ...kept.values()]
}
