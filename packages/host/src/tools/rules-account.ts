import { writerKey, type Writers } from "../base/memory-writers.js"
import { MemoryFiles, readMemoryIndex, memoryFields } from "../base/memory-files.js"
import { createHash, randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { z } from "zod"
import { memoryOperation, AccountMemorySchema, ProjectKeySchema, repositoryOf, trustKey, type AccountMemory, type AccountRules, type AccountRulesAnswer, type ProjectKey } from "@mako/protocol/account-rules"
import { PreferenceEntrySchema, type PreferenceEntry } from "@mako/protocol/preferences"
import type { FailureBoundary } from "../base/error-message.js"
import { logOutcome } from "../base/host-log.js"
import { syncArea } from "../base/sync-areas.js"
import { withFileLock } from "../base/file-lock.js"
import { publishFile } from "../base/published-files.js"
import { sameFolder } from "../base/real-folders.js"
import { MemorySchema, memoryProvenance, type Memory } from "../contracts/memory.js"
import { isProjectFolderIdentity } from "../contracts/project-identity.js"
import { projectPathKey } from "../contracts/worktree-paths.js"

/**
 * The person's rules and the lessons agents saved follow their account (`@mako/protocol/account-rules`), as their
 * skills and MCP servers do: a look runs when the account says its rules changed (`rules-changed`), a few seconds
 * after an edit here, and every ten minutes in case an event was missed; never on a turn's path, which reads
 * `rule-layers.json` as before. A project is named by its portable identity (`projectKeyOf`), so the same rules reach its
 * folder on every device and its cloud Threads; a project folder of several repositories is named by one of them; a
 * folder that is neither, and its lessons, stay on this device, which Settings says.
 *
 * Each look sends what changed here since this device and the account last agreed (an edit, or a removal, as `null`),
 * stamped no earlier than just after what they agreed on, so the account keeps it over the edit it saw; then it takes
 * every entry the account holds for what this device has a home for: the person's own layer and lessons, and each
 * project one of its folders is a clone of. An entry for a project with no folder here waits in the account until a
 * folder of it is opened. What the person edits while a look is out is left for the next one.
 */

/** The account's half, through this device's sign-in. */
interface RulesAccountStore {
  /** Undefined from a cloud without it, or with no account to follow. */
  read(): Promise<AccountRulesAnswer | undefined>
  /** Sends the entries changed here; answers all the account holds after. */
  write(rules: AccountRules): Promise<AccountRulesAnswer>
}

/** `rule-layers.json`'s person parts, as `Apexes` keeps them (`PersonRulesFile`). */
export interface PersonRules {
  writers?: Writers
  you?: string
  youAt?: number
  folders: Record<string, { you?: string; shared?: string; youAt?: number; sharedAt?: number }>
  memories: unknown[]
  /** Local removals awaiting agreement. Absence alone can be an older build’s eviction. */
  removedMemories?: string[]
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

interface RulesAccountDeps {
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
  /**
   * A folder's project, the account's key for its portable identity (`projectKeyOf`, `contracts/project-identity.ts`):
   * a repository on GitHub, or a project folder of several named by one of them; undefined for one with neither.
   */
  projectOf(folder: string): Promise<ProjectKey | undefined>
  /**
   * The keys a folder's project was known by before its key (`ProjectIdentities.keys`): a repository's own, before it
   * filed under a project folder of several. A folder whose key was one of them is the same folder renamed.
   */
  earlierOf?(folder: string): Promise<readonly ProjectKey[]>
  /**
   * The harnesses the person trusted a folder's project in, for those that read a project's own files only once trusted
   * (`ProviderLiveDriver.projectTrusted`): kept for its repository, so a cloud machine there reads them too. Only ever
   * added from a device: trust the account holds is never written into a harness here.
   */
  trusted?(folder: string): readonly string[]
  /** Where what this device and the account last agreed on is kept, with each folder's project. */
  file: string
  /**
   * The person's rules file from before they followed an account (`<userRoot>/rule-layers.json`): what it holds that the
   * account's copy doesn't is taken into it once (`adoptLegacy`).
   */
  legacy?: string
  now?(): number
}

const StateSchema = z.lazy(() => z.object({
  version: z.literal([1, 2]),
  /** Each entry this device has a home for, as it and the account last agreed on it. */
  agreed: z.record(z.string(), PreferenceEntrySchema),
  /** Reconcile an interrupted send against a fresh read before offering another edit. */
  pending: z.boolean().optional(),
  /** Match a first save even when its reply was lost and Forget has since removed the local copy. */
  memorySaves: z.record(z.string(), z.string()).optional(),
  /** Unconfirmed removals keep their original ordering against the baseline in agreed. */
  memoryRemovals: z.record(z.string(), z.object({ at: z.number(), op: z.string(), value: z.null() })).optional(),
  /** Each folder's project; null for a folder with no GitHub remote. */
  projects: z.record(z.string(), ProjectKeySchema.nullable()),
  /** The person's rules from before the account was followed were taken in (`adoptLegacy`). */
  adopted: z.literal(true).optional(),
}))
type State = z.infer<typeof StateSchema>

/** An entry as this device reads it: a layer's words, a lesson, or a harness's trust in a repository. */
type Value = { text: string } | { memory: AccountMemory } | { trusted: true }
type Local = Map<string, { value: Value; at: number; memory?: Memory }>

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

// Sync needs to distinguish a confirmation from an edit, and to remember the binding
// after a checkout moves. Neither comparison needs a second copy of the lesson.
const FingerprintSchema = z.lazy(() => z.object({
  project: ProjectKeySchema.optional(), revision: z.hash("sha256"), words: z.hash("sha256"),
}))
function fingerprint(memory: AccountMemory) {
  const { scope, project, savedAt, topic, lesson } = memory
  return {
    ...(project && { project }),
    revision: createHash("sha256").update(said({ memory })).digest("hex"),
    words: createHash("sha256").update(JSON.stringify([scope, project, savedAt, topic, lesson])).digest("hex"),
  }
}

function agreement(key: string, entry: PreferenceEntry): PreferenceEntry {
  if (!key.startsWith("memory:") || entry.value === null) return entry
  return { ...entry, value: fingerprint(AccountMemorySchema.parse(entry.value)) }
}

/** The account's entries a file holds: the person's layers, each project's two, and each lesson whose project is known. */
function entriesOf(file: PersonRules, projectOf: (folder: string) => ProjectKey | undefined, removed?: Set<string>): Local {
  const local: Local = new Map()
  const put = (key: string, value: Value, at: number, memory?: Memory) => {
    const held = local.get(key)
    // Two clones of one project: the layer edited last speaks for it.
    if (!held || at > held.at) local.set(key, { value, at, memory })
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
    if (!memory) continue
    if (memory.supersededBy) {
      removed?.add(memory.id)
      continue
    }
    const project = memory.scope === "you" ? undefined : memory.folder ? projectOf(memory.folder) : undefined
    if (memory.scope !== "you" && !project) continue
    const lesson: AccountMemory = { scope: memory.scope, ...(project && { project }), topic: memory.topic, lesson: memory.lesson, savedAt: memory.savedAt, confirmedAt: memory.confirmedAt, ...(memory.by && { by: memory.by }) }
    put(`memory:${memory.id}`, { memory: lesson }, Math.max(memory.savedAt, memory.confirmedAt), memory)
  }
  return local
}

/** The person's rules file from before the account was followed, as far as taking it in needs. */
const LegacyRulesSchema = z.lazy(() => z.object({
  ...memoryFields,
  you: z.string().optional(),
  youAt: z.number().optional(),
  folders: z.record(z.string(), z.object({ you: z.string().optional(), shared: z.string().optional(), youAt: z.number().optional(), sharedAt: z.number().optional() })).default({}),
}).transform(readMemoryIndex))
const LegacyAgreedSchema = z.lazy(() => z.object({ agreed: z.record(z.string(), PreferenceEntrySchema) }))

/** Where following the account's rules stands, in Settings › Diagnostics and as one `rules-sync look` line a look. */
const rulesSync = syncArea("rules-sync", "Your rules and lessons")

/** Why a look stopped short: a slug that's the same every time (`docs/tracing.md`), and what broke for a failure. */
interface Stop {
  outcome: "skipped" | "held" | "failed"
  reason: string
  failure?: FailureBoundary
}

const skip = (reason: string): Stop => ({ outcome: "skipped", reason })
const fail = (reason: string, failure?: FailureBoundary): Stop => ({ outcome: "failed", reason, ...(failure && { failure }) })

/** What one look did: the counts on its line. */
interface Outcome {
  /** What started it: `event`, `edit`, `linked`, `poll`. */
  why: string
  sent: number
  taken: number
  /** Edited here while the look was out: the next look sends them. */
  deferred: number
  /** Taken in from the rules file kept before the account was followed. */
  adopted: number
  folders: number
  /** Folders whose rules stay on this device: neither a repository nor a project folder of them. */
  local: number
}

export class RulesAccount {
  readonly #deps: RulesAccountDeps
  #tail: Promise<number> = Promise.resolve(0)
  /** The account's revision this device last read or wrote; an event at or before it is already here. */
  #revision = -1
  /** The folders whose rules stay on this device, as the last look found them. */
  #staying: readonly string[] = []
  /** Each folder's earlier keys, as the last look read them (`earlierOf`). */
  readonly #earlier = new Map<string, readonly ProjectKey[]>()

  constructor(deps: RulesAccountDeps) {
    this.#deps = deps
  }

  /** Retire old local and signed-in copies independently, even before an offline device can sync. */
  async upgradeJournals(): Promise<void> {
    const file = this.#deps.file
    const root = accountRulesRoot(dirname(file), this.#deps.scope?.())
    for (const path of new Set([file, join(root, basename(file))])) {
      if (!await new RulesJournal(path).read()) {
        logOutcome({ area: "rules-sync", op: "upgrade agreement", outcome: "failed", reason: "agreement-unreadable" })
      }
    }
  }

  /** Whether the account's `rules-changed` at `revision` (none: unknown) says something this device hasn't read. */
  stale(revision?: number): boolean {
    return revision === undefined || revision > this.#revision
  }

  /** The folders whose rules and lessons can't follow the account, for Settings to say so. */
  staying(): readonly string[] {
    return this.#staying
  }

  /** A harness also remembers trust by path, which alone identifies neither the account nor the repository. */
  async keepTrust(folder: string, harness: string): Promise<void> {
    const scope = this.#deps.scope?.()
    if (!scope) return
    const project = ProjectKeySchema.safeParse(await this.#deps.projectOf(folder)).data
    if (!project || isProjectFolderIdentity(project) || !this.#current(scope)) return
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
  follow(why = "poll"): Promise<number> {
    const scope = this.#deps.scope?.()
    if (this.#deps.scope && !scope) {
      rulesSync.stands({ op: "look", outcome: "held", reason: "signed-out" })
      return Promise.resolve(0)
    }
    const current = () => this.#current(scope)
    const root = accountRulesRoot(dirname(this.#deps.file), scope)
    const path = join(root, basename(this.#deps.file))
    const legacy = scope && this.#deps.legacy && root !== dirname(this.#deps.file) ? this.#deps.legacy : undefined
    const run = async () => {
      if (!current()) return 0
      const pass = rulesSync.op("look")
      const outcome: Outcome = { why, sent: 0, taken: 0, deferred: 0, adopted: 0, folders: 0, local: 0 }
      let stop: Stop | undefined
      try {
        stop = await this.#follow(path, legacy, current, outcome)
      } catch (error) {
        stop = fail("look-failed", { error })
      }
      const { deferred, ...fields } = outcome
      pass.end({ ...(stop ?? { outcome: "ok" }), pending: deferred, fields })
      return outcome.taken
    }
    this.#tail = this.#tail.then(run, run)
    return this.#tail
  }

  /** One look, its counts kept in `outcome`; answers why it stopped short, or undefined when it ran through. */
  async #follow(path: string, legacy: string | undefined, current: () => boolean, outcome: Outcome): Promise<Stop | undefined> {
    const journal = new RulesJournal(path)
    const state = await journal.read()
    if (!state) return fail("agreement-unreadable")
    if (!current()) return skip("account-changed")
    if (legacy && !state.adopted) {
      // Read first: what another device removed from the account since must not come back from this device's old file.
      const account = await this.#deps.store.read().catch(() => undefined)
      const adopted = account && current() ? await this.#adopt(legacy, state, dirname(path), new Set(Object.keys(account.rules)), current) : undefined
      if (adopted !== undefined) {
        outcome.adopted = adopted
        state.adopted = true
        await journal.keep(state)
      }
    }
    // One folder however it was spelled: Windows names a folder in any case, and with or without `\\?\`.
    const held = new Map<string, { folder: string; project: ProjectKey | null }>()
    for (const [folder, project] of Object.entries(state.projects)) if (!held.has(projectPathKey(folder))) held.set(projectPathKey(folder), { folder, project })
    const projects = await this.#projects()
    if (!current()) return skip("account-changed")
    const byKey = new Map(Object.entries(projects).map(([folder, project]) => [projectPathKey(folder), project]))
    const homes = new Map<ProjectKey, string[]>()
    const replaced = new Map<string, ProjectKey | null>()
    const known: State["projects"] = {}
    for (const [key, { folder, project }] of held) if (!byKey.has(key)) known[folder] = project
    let changedBinding = held.size !== Object.keys(state.projects).length
    for (const [folder, project] of Object.entries(projects)) {
      if (project) homes.set(project, [...(homes.get(project) ?? []), folder])
      const was = held.get(projectPathKey(folder))
      // A missing checkout never means its rules were deleted: the folder keeps the project it had.
      if (was && (project === was.project || !project)) {
        known[folder] = was.project
        if (was.folder !== folder) changedBinding = true
        continue
      }
      // A folder that had no project and now has one (a remote added, or a project folder named by its repositories)
      // is the same folder: its rules were never another project's, so they stay. So is a project folder whose key
      // became another project folder's: one named before the account recorded its identity (`settleProjectFolder`)
      // takes the recorded name once, the same folder under it. So is a repository's folder that now files under a
      // project folder of several, its key one it was known by before (`earlierOf`): its rules go up under the project's
      // key, and what the account kept under the repository's stays for a clone of it on its own. One that named
      // another project changed hands.
      const renamed = was?.project && project && ((isProjectFolderIdentity(was.project) && isProjectFolderIdentity(project)) || this.#earlier.get(folder)?.includes(was.project))
      if (was?.project && !renamed) replaced.set(folder, was.project)
      known[folder] = project
      changedBinding = true
    }
    const staying = Object.entries(known).flatMap(([folder, project]) => (project || !byKey.has(projectPathKey(folder)) ? [] : [folder]))
    this.#staying = staying
    outcome.folders = Object.keys(projects).length
    outcome.local = staying.length
    // Bind even before an offline PATCH.
    if (replaced.size) this.#deps.rules.change((file) => detach(file, replaced))
    const file = this.#deps.rules.read()
    if (!file) return fail("rules-unreadable")
    const projectOf = (folder: string) => byKey.get(projectPathKey(folder)) ?? undefined
    const trust = this.#trust(homes, file)
    const removed = new Set(file.removedMemories)
    const before = withTrust(entriesOf(file, projectOf, removed), trust)
    // A different checkout, even another clone, cannot prove that the old folder's missing entries were removed.
    const previous = new Set(Object.entries(state.projects).flatMap(([folder, project]) => {
      const now = byKey.get(projectPathKey(folder))
      return project && project !== now && (replaced.has(folder) || homes.has(project)) ? [project] : []
    }))
    for (const [key, entry] of Object.entries(state.agreed)) {
      const project = agreedProject(key, entry)
      if (project && previous.has(project) && !before.has(key)) delete state.agreed[key]
    }
    const writes = this.#changes(before, state.agreed, homes, removed, file.writers)
    const removals = { ...state.memoryRemovals }
    for (const [key, entry] of Object.entries(removals)) {
      if (writes[key]?.value === null) writes[key] = entry
      else if (before.has(key) || !state.agreed[key]) delete removals[key]
    }
    const sending = !state.pending && Object.keys(writes).length > 0
    if (sending) {
      state.memorySaves = {}
      for (const [key, entry] of Object.entries(writes)) {
        if (!key.startsWith("memory:")) continue
        if (entry.value === null) removals[key] = { ...entry, value: null }
        else state.memorySaves[key] = entry.op
      }
      state.memoryRemovals = removals
    }
    if (sending || changedBinding) {
      await journal.keep({ ...state, projects: known, pending: sending || state.pending })
      if (!current()) return skip("account-changed")
      if (!(await this.#unchanged(projects, projectsIn(writes, homes)))) return skip("folder-changed")
    }
    if (!current()) return skip("account-changed")
    let answer: AccountRulesAnswer | undefined
    try {
      answer = sending ? await this.#deps.store.write(writes) : await this.#deps.store.read()
    } catch (error) {
      return fail("account-unreachable", { error })
    }
    if (!answer) return { outcome: "held", reason: "not-kept" }
    if (!current()) return skip("account-changed")
    const used = projectsIn(writes, homes)
    for (const [key, entry] of Object.entries(answer.rules)) {
      if (said(valueOf(key, entry.value)) === said(before.get(key)?.value)) continue
      for (const project of projectsIn({ [key]: entry }, homes)) used.add(project)
    }
    if (!(await this.#unchanged(projects, used))) return skip("folder-changed")
    if (!current()) return skip("account-changed")
    if (sending) outcome.sent = Object.keys(writes).length
    const homed = (key: string, value: Value | undefined): boolean => {
      if (key === "you") return true
      if (key.startsWith("trust:")) return [...homes.keys()].some((project) => key.endsWith(`:${repositoryOf(project)}`))
      if (!key.startsWith("memory:")) return homes.has(key.slice(key.indexOf(":") + 1))
      if (!value) {
        const project = agreedProject(key, state.agreed[key])
        return before.has(key) || (key in state.agreed && (!project || homes.has(project)))
      }
      return "memory" in value && (value.memory.project === undefined || homes.has(value.memory.project))
    }
    const agreed = { ...state.agreed }
    let read = false
    const rules = answer.rules
    this.#deps.rules.change((now) => {
      read = true
      let attributed = false
      const fresh = withTrust(entriesOf(now, projectOf), trust)
      for (const [key, entry] of Object.entries(rules)) {
        const value = valueOf(key, entry.value)
        if (!homed(key, value)) continue
        // Trust the account holds is agreed on, never put into a harness here: the person trusts on each device.
        if (key.startsWith("trust:")) {
          agreed[key] = entry
          continue
        }
        // The account accepted this exact save. Record it even if Forget happened before the
        // reply, so the next pass can remove it. A different device's edit cannot prove acceptance.
        if (state.memorySaves?.[key] === entry.op) {
          agreed[key] = agreement(key, entry)
          if (removed.has(key.slice("memory:".length)) && !before.has(key)) continue
        }
        // Edited while this look was out: the next one sends it.
        if (said(fresh.get(key)?.value) !== said(before.get(key)?.value)) {
          outcome.deferred++
          continue
        }
        // A lost response or a sign-out interrupted the previous send. Keep an edit the account hasn't received.
        if (state.pending && writes[key] && said(before.get(key)?.value) !== said(value)) {
          // Only retry Forget against the exact entry we saw. The account may have accepted
          // the removal and received a new save before we could read back its answer.
          const baseline = state.agreed[key]
          if (writes[key].value !== null || !key.startsWith("memory:") || (baseline?.op === entry.op && baseline.at === entry.at)) continue
        }
        delete removals[key]
        agreed[key] = agreement(key, entry)
        let memory = fresh.get(key)?.memory
        if (said(fresh.get(key)?.value) !== said(value)) {
          memory = apply(now, key, value, entry.at, homes)
          outcome.taken++
        }
        // The winning operation can change the writer even when both devices saved identical words.
        if (memory && answer.writers && this.#deps.scope && takeWriters(now, memory, answer.writers[key])) attributed = true
      }
      const pending = now.removedMemories?.filter((id) => !removed.has(id) || agreed[`memory:${id}`]?.value != null)
      const cleared = pending?.length !== now.removedMemories?.length
      if (cleared) now.removedMemories = pending
      if (outcome.taken) settleClashes(now)
      return attributed || cleared || outcome.taken > 0
    })
    // A file that couldn't be read just now keeps what was agreed, so nothing reads as removed here.
    if (!read) return fail("rules-unreadable")
    await journal.keep({ version: 2, projects: known, agreed, ...(Object.keys(removals).length > 0 && { memoryRemovals: removals }), ...(state.adopted && { adopted: true }) })
    this.#revision = Math.max(this.#revision, answer.revision)
    return undefined
  }

  /**
   * What the person's rules file from before the account was followed holds that the account's copy doesn't, taken in
   * once: lessons and folder rules saved there were left behind when rules became the account's, and the folders
   * without a GitHub remote among them never reached the account, so nothing else carries them. Anything the account
   * holds or removed (`account`, read just before), or this device agreed on with it, stays as the account says, and on
   * a device that followed more than one account nothing is taken, since the file names no owner. Answers how many it
   * took, or undefined to try again.
   *
   * A lesson the person forgot on this device since needs no mark of its own: the file rules moved to started empty
   * and was filled from the account, so a lesson only the old file holds was never shown here to forget, and one that
   * reached the account and was forgotten anywhere is a removal the account keeps.
   */
  async #adopt(legacy: string, state: State, root: string, account: ReadonlySet<string>, current: () => boolean): Promise<number | undefined> {
    // Unowned edits could be another person's on a shared device: taken in only where one account was ever followed.
    const others = (await readdir(dirname(root)).catch(() => [])).filter((owner) => owner !== basename(root))
    if (others.length) {
      logOutcome({ area: "rules-sync", op: "adopt older rules", outcome: "skipped", reason: "several-accounts" })
      return 0
    }
    let text: string
    try {
      text = await readFile(legacy, "utf8")
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "ENOENT" ? 0 : undefined
    }
    let old: z.infer<typeof LegacyRulesSchema> | undefined
    try {
      old = LegacyRulesSchema.safeParse(JSON.parse(text)).data
      if (old) old.memories = new MemoryFiles(dirname(legacy), text).read(old)
    } catch {
      old = undefined
    }
    if (!old) {
      logOutcome({ area: "rules-sync", op: "adopt older rules", outcome: "failed", reason: "unreadable" })
      return undefined
    }
    const settled = new Set([...account, ...Object.keys(state.agreed), ...(await this.#legacyAgreed())])
    // A folder's own rules are the account's by its project: kept or removed there, they stay as the account says.
    const folderKeys = new Map<string, { you?: string; shared?: string }>()
    for (const folder of Object.keys(old.folders)) {
      const project = ProjectKeySchema.safeParse(await this.#deps.projectOf(folder).catch(() => undefined)).data
      if (project) folderKeys.set(folder, { you: `you:${project}`, shared: `shared:${project}` })
    }
    let taken = 0
    let read = false
    if (!current()) return undefined
    const kept = old
    this.#deps.rules.change((file) => {
      read = true
      const ids = new Set(file.memories.flatMap((raw) => MemorySchema.safeParse(raw).data?.id ?? []))
      for (const raw of kept.memories) {
        const memory = MemorySchema.safeParse(raw).data
        if (!memory || ids.has(memory.id) || settled.has(`memory:${memory.id}`)) continue
        file.memories.push(raw)
        ids.add(memory.id)
        taken++
      }
      for (const [folder, layers] of Object.entries(kept.folders)) {
        if (Object.keys(file.folders).some((each) => sameFolder(each, folder))) continue
        const keys = folderKeys.get(folder)
        const open = (side: "you" | "shared") => layers[side] !== undefined && !(keys && settled.has(keys[side]!))
        const own = open("you") ? { you: layers.you, ...(layers.youAt !== undefined && { youAt: layers.youAt }) } : {}
        const shared = open("shared") ? { shared: layers.shared, ...(layers.sharedAt !== undefined && { sharedAt: layers.sharedAt }) } : {}
        if (!Object.keys(own).length && !Object.keys(shared).length) continue
        file.folders[folder] = { ...own, ...shared }
        taken++
      }
      if (file.you === undefined && kept.you && !settled.has("you")) {
        file.you = kept.you
        file.youAt = kept.youAt
        taken++
      }
      return taken > 0
    })
    return read ? taken : undefined
  }

  /** What the device agreed on with the account before agreements were kept per account (`<userRoot>/rules-account.json`). */
  async #legacyAgreed(): Promise<string[]> {
    try {
      return Object.keys(LegacyAgreedSchema.safeParse(JSON.parse(await readFile(this.#deps.file, "utf8"))).data?.agreed ?? {})
    } catch {
      return []
    }
  }

  /** Every entry that differs here from what this device and the account last agreed on, stamped to follow it. */
  #changes(local: Local, agreed: Record<string, PreferenceEntry>, homes: ReadonlyMap<ProjectKey, readonly string[]>, removed: ReadonlySet<string>, writers?: Writers): AccountRules {
    const device = this.#deps.scope?.()?.device
    const now = this.#deps.now?.() ?? Date.now()
    const writes: AccountRules = {}
    for (const key of new Set([...local.keys(), ...Object.keys(agreed)])) {
      const here = local.get(key)
      const held = agreed[key]
      const project = agreedProject(key, held)
      if (project && !homes.has(project)) continue
      const prior = key.startsWith("memory:") && held?.value != null ? FingerprintSchema.parse(held.value) : undefined
      const next = here && "memory" in here.value ? fingerprint(here.value.memory) : undefined
      if (key.startsWith("memory:") ? prior?.revision === next?.revision : said(here?.value) === said(valueOf(key, held?.value))) continue
      // Trust another device gave, or this one's harness no longer holds, isn't taken back from here.
      if (!here && key.startsWith("trust:")) continue
      const forgetting = !here && key.startsWith("memory:")
      if (forgetting && !removed.has(key.slice("memory:".length))) continue
      const value = here ? ("trusted" in here.value ? true : "text" in here.value ? here.value.text : here.value.memory) : null
      const memory = here?.memory
      const marks = memory && writers?.[writerKey(memory)]
      const id = randomUUID()
      let op: string = forgetting ? id + ":forget" : id
      if (memory && device && marks?.editor === writerKey(memory, device, true)) {
        op = memoryOperation(id, marks.original === writerKey(memory, device) ? "created" : "edited")
      } else if (next && prior?.words === next.words) {
        op = memoryOperation(id, "confirm")
      }
      writes[key] = { value, at: Math.max(here?.at ?? now, (held?.at ?? 0) + 1), op }
    }
    return writes
  }

  /** Each repository's trust entries this device's harnesses hold, read from one folder of each project. */
  #trust(homes: ReadonlyMap<ProjectKey, readonly string[]>, file: PersonRules): Map<string, true> {
    const trusted = new Map<string, true>()
    const read = this.#deps.trusted
    if (!read) return trusted
    for (const [project, folders] of homes) {
      // Trusting a project folder isn't trusting any one repository in it.
      if (isProjectFolderIdentity(project)) continue
      for (const harness of folders.flatMap((folder) => read(folder))) {
        const key = trustKey(harness, project)
        if (!this.#deps.scope || file.trusted?.includes(key)) trusted.set(key, true)
      }
    }
    return trusted
  }

  /**
   * Each folder's project, asked every look: a directory can change hands between looks. The host's project
   * identities answer from files they keep (`ProjectIdentities`), never a Git process.
   */
  async #projects(): Promise<State["projects"]> {
    const projects: State["projects"] = {}
    const seen = new Set<string>()
    for (const folder of this.#deps.rules.folders()) {
      const key = projectPathKey(folder)
      if (seen.has(key)) continue
      seen.add(key)
      const project = await this.#deps.projectOf(folder).catch(() => undefined)
      projects[folder] = ProjectKeySchema.safeParse(project).data ?? null
      this.#earlier.set(folder, (await this.#deps.earlierOf?.(folder).catch(() => undefined)) ?? [])
    }
    return projects
  }

  /** The folders of the projects this look sent or took still belong to them: only those are read again. */
  async #unchanged(projects: State["projects"], used: ReadonlySet<ProjectKey>): Promise<boolean> {
    for (const [folder, project] of Object.entries(projects)) {
      if (!project || !used.has(project)) continue
      if ((await this.#deps.projectOf(folder).catch(() => undefined)) !== project) return false
    }
    return true
  }
}

/** A look may spend time awaiting the account. Compare against this owner's exact bytes under the lock. */
class RulesJournal {
  readonly #path: string
  #baseline?: string

  constructor(path: string) {
    this.#path = path
  }

  async #current() {
    try {
      return await readFile(this.#path, "utf8")
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    }
  }

  async read(): Promise<State | undefined> {
    try {
      this.#baseline = await this.#current()
      if (this.#baseline === undefined) return { version: 2, agreed: {}, projects: {} }
      const state = StateSchema.parse(JSON.parse(this.#baseline))
      if (state.version === 1) {
        for (const [key, entry] of Object.entries(state.agreed)) state.agreed[key] = agreement(key, entry)
        state.version = 2
        await this.keep(state)
      }
      return state
    } catch {
      // An unreadable journal could hold an earlier binding. Never infer a new owner from it.
      return undefined
    }
  }

  async keep(state: State): Promise<void> {
    const output = JSON.stringify(state)
    if (output === this.#baseline) return
    await withFileLock(this.#path + ".lock", async () => {
      if (await this.#current() !== this.#baseline) throw new Error("Rules sync agreement changed.")
      await publishFile(this.#path, output, { mode: 0o600, dirMode: 0o700 })
      this.#baseline = output
    })
  }
}

/** The projects here that `rules` name: a layer's or a lesson's own, and each one a repository's trust is for. */
function projectsIn(rules: AccountRules, homes: ReadonlyMap<ProjectKey, readonly string[]>): Set<ProjectKey> {
  const used = new Set<ProjectKey>()
  for (const [key, entry] of Object.entries(rules)) {
    if (key.startsWith("trust:")) {
      for (const project of homes.keys()) if (key.endsWith(`:${repositoryOf(project)}`)) used.add(project)
      continue
    }
    const project = projectFor(key, entry)
    if (project) used.add(project)
  }
  return used
}

function agreedProject(key: string, entry: PreferenceEntry | undefined): ProjectKey | undefined {
  if (key.startsWith("memory:") && entry?.value != null) return FingerprintSchema.parse(entry.value).project
  return projectFor(key, entry)
}

function projectFor(key: string, entry: PreferenceEntry | undefined): ProjectKey | undefined {
  if (key.startsWith("you:") || key.startsWith("shared:")) return key.slice(key.indexOf(":") + 1)
  if (key.startsWith("memory:")) return AccountMemorySchema.safeParse(entry?.value).data?.project
  return undefined
}

/** The old and new repository could both have been edited since the last look. Keep uncertain edits off the wire. */
function detach(file: PersonRules, replaced: ReadonlyMap<string, ProjectKey | null>): boolean {
  let changed = false
  for (const [folder, project] of replaced) {
    const spelled = Object.keys(file.folders).find((each) => projectPathKey(each) === projectPathKey(folder))
    const layers = spelled === undefined ? undefined : file.folders[spelled]
    const memories = file.memories.filter((raw) => {
      const held = MemorySchema.safeParse(raw).data?.folder
      return held !== undefined && projectPathKey(held) === projectPathKey(folder)
    })
    if (!layers && !memories.length) continue
    file.detached ??= []
    file.detached.push({ folder, project, layers, memories })
    if (spelled !== undefined) delete file.folders[spelled]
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

/** Keep the same private comparisons for a received edit as for a local save. */
function takeWriters(file: PersonRules, memory: Memory, writers: { original?: string; editor?: string } | undefined): boolean {
  const key = writerKey(memory)
  const held = file.writers?.[key]
  const original = writers?.original && writerKey(memory, writers.original)
  const accountEditor = writers?.editor && writerKey(memory, writers.editor)
  const revision = writerKey(memory, undefined, true)
  if (!held?.editor && held?.original === original && held?.accountEditor === accountEditor && (!accountEditor || held?.revision === revision)) return false
  file.writers ??= {}
  if (original || accountEditor) file.writers[key] = { original, accountEditor, revision }
  else delete file.writers[key]
  return true
}

/** One of the account's entries (undefined: removed) written into the file, at every folder of its project. */
function apply(file: PersonRules, key: string, value: Value | undefined, at: number, homes: ReadonlyMap<ProjectKey, readonly string[]>): Memory | undefined {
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
      // Quotes and lesson kinds stay local.
      const kept = held && held.lesson === lesson.lesson ? memoryProvenance(held) : {}
      const memory: Memory = { id, scope: lesson.scope, ...(folder && { folder }), topic: lesson.topic, lesson: lesson.lesson, savedAt: lesson.savedAt, confirmedAt: lesson.confirmedAt, ...(lesson.by && { by: lesson.by }), ...kept }
      file.memories = [...memories, memory]
      return memory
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
    if (!held) {
      kept.set(topic, memory)
      continue
    }
    const newer = memory.confirmedAt > held.confirmedAt || (memory.confirmedAt === held.confirmedAt && memory.id > held.id)
    if (newer) kept.set(topic, memory)
    file.removedMemories ??= []
    file.removedMemories.push(newer ? held.id : memory.id)
  }
  file.memories = [...others, ...kept.values()]
}
