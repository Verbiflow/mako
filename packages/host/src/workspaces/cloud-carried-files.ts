import { createHash } from "node:crypto"
import { mkdir, readFile, realpath, stat } from "node:fs/promises"
import { basename, dirname } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { hostLog } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import type { CarriedFilesDecision, CarriedFilesSync, CarriedFilesView, CarriedFileView, CloudCarriedFile } from "../contracts/cloud-carried-files.js"
import { projectRoot, type ProjectRecipeRead } from "./thread-recipe.js"
import { holdsCredentials } from "./worktree-carry.js"
import { CarryError, carryError, checkPath, copyBytes, copyPaths, CARRIED_FILES_MAX, CARRIED_FILE_MAX_BYTES } from "./cloud-carry-read.js"

export { CARRIED_FILES_MAX, CARRIED_FILE_MAX_BYTES }

/** The account, repository and physical main checkout together identify the person's grant. */
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const changed = () => new CarryError("The account, project or sharing choice changed. Review In Mako Cloud under Settings → Projects & Git.")
const uncertain = () => new CarryError("Mako couldn’t confirm a project file change. Check In Mako Cloud under Settings → Projects & Git before continuing.")
const none = (): CarriedFilesSync => ({ sent: [], removed: [], unchanged: 0 })

/** A file that holds variables by `NAME=value` lines: env files and their kin, whose names (never values) are read. */
const VARIABLE_FILES = /^(\.env(\..+)?|\.dev\.vars(\..+)?|\.envrc)$/
const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,63})\s*=/

/** The variables an env-shaped file defines, by name: what a recipe's named secrets are checked against in the cloud. */
export function variableNames(path: string, bytes: Buffer): string[] {
  if (!VARIABLE_FILES.test(basename(path))) return []
  const names = new Set<string>()
  for (const line of bytes.toString("utf8").split(/\r?\n/)) {
    const name = ASSIGNMENT.exec(line)?.[1]
    if (name) names.add(name)
    if (names.size >= 200) break
  }
  return [...names].sort()
}

const ProjectStateSchema = z.lazy(() => z.object({
  decision: z.enum(["allowed", "declined"]),
  decidedAt: z.number(),
  checkout: z.string().optional(),
  /** Written before dispatch. An unanswered operation must survive even a restart. */
  sending: z.array(z.string()).default([]),
  removing: z.union([z.literal("all"), z.array(z.string())]).default([]),
  /** Files the person removed from the cloud, kept on this Mac until they copy them again. */
  kept: z.array(z.string()).default([]),
  /** Each file this Mac sent: its content's hash, and the version the cloud gave it. */
  sent: z.record(z.string(), z.object({ sha256: z.string(), version: z.string() })).default({}),
}))
type ProjectState = z.infer<typeof ProjectStateSchema>
const StateSchema = z.lazy(() => z.object({ accounts: z.record(z.string(), z.record(z.string(), ProjectStateSchema)).default({}) }))
type State = z.infer<typeof StateSchema>

/** The account's store, as this Mac's device reaches it (`CloudAccount.carriedFiles`). */
export interface CarriedFilesStore {
  accountId?(): string | undefined
  list(repository: string): Promise<CloudCarriedFile[]>
  put(repository: string, file: { path: string; data: Buffer; names: string[] }): Promise<CloudCarriedFile>
  remove(repository: string, path?: string): Promise<string[]>
}

export type CloudCarriedFilesOptions = {
  /** `<data root>/cloud/carried-files.json`. */
  file: string
  git: Git
  /** The signed-in account's ID and its store, or undefined while this Mac can't reach one. */
  account(): Promise<{ id: string; store: CarriedFilesStore } | undefined>
  /** The project's GitHub repository, which the cloud knows it by; throws for a folder the cloud can't run. */
  repositoryOf(folder: string): Promise<string>
  /** The project's recipe as its Threads run it: none, one, or one that couldn't be read, which says nothing of what goes. */
  recipe(checkout: string): Promise<ProjectRecipeRead>
}

/** A file read from the main checkout, to be sent. */
type Local = { path: string; data: Buffer; sha256: string; names: string[] }

type Account = { id: string; store: CarriedFilesStore }
type Target = { account: Account; folder: string; project: string; checkout: string; repository: string; key: string; order: number }
type Result = { sync: CarriedFilesSync; revision: string }
const pending = (state: ProjectState) => state.sending.length || state.removing.length

export class CloudCarriedFiles {
  readonly #options: CloudCarriedFilesOptions
  #writing: Promise<unknown> = Promise.resolve()
  #sequence = 0
  readonly #decisions = new Map<string, number>()
  readonly #shown = new Map<string, Target>()
  readonly #writers = new Map<string, Promise<unknown>>()

  constructor(options: CloudCarriedFilesOptions) {
    this.#options = options
  }

  async view(folder: string): Promise<CarriedFilesView> {
    const order = ++this.#sequence
    const account = await this.#options.account()
    const project = await this.#project(folder)
    const repository = await this.#options.repositoryOf(project).catch(() => null)
    const view: CarriedFilesView = { project, repository, decision: "unasked", files: [], staying: [] }
    const target = account && repository ? await this.#target(folder, account, project, repository, order) : undefined
    if (target && (this.#shown.get(project)?.order ?? 0) < order) this.#shown.set(project, target)
    const saved = target && await this.#state(target)
    const state = saved?.checkout === target?.checkout ? saved : undefined
    if (state) view.decision = state.decision
    if (saved && pending(saved)) view.problem = uncertain().message
    else if (saved?.decision === "allowed" && !state) view.problem = changed().message
    try {
      const { locals, staying } = await this.#locals(project)
      view.staying = staying
      let cloud: CloudCarriedFile[] = []
      if (target && state?.decision === "allowed") {
        await this.#verify(target)
        cloud = await target.account.store.list(target.repository).catch(() => {
          view.problem = "Reconnect to Mako Cloud to check this project’s files."
          return []
        })
        await this.#verify(target)
      }
      view.files = locals.map((local): CarriedFileView => {
        const there = cloud.find((file) => file.path === local.path)
        const sent = state?.sent[local.path]
        return {
          path: local.path,
          bytes: local.data.length,
          credentials: holdsCredentials(local.path),
          cloud: there ? { savedAt: there.savedAt, current: !view.problem && sent?.version === there.version && sent.sha256 === local.sha256 } : null,
          kept: state?.kept.includes(local.path) ?? false,
        }
      })
    } catch (error) {
      view.problem = carryError(error instanceof Error ? error : undefined).message
    }
    return view
  }

  decide(folder: string, decision: Exclude<CarriedFilesDecision, "unasked">): Promise<CarriedFilesView> {
    return this.#choose(folder, decision).catch((error: Error) => { throw carryError(error) })
  }

  keep(folder: string, path: string, keep: boolean): Promise<CarriedFilesView> {
    return this.#choose(folder, "allowed", { path, keep }).catch((error: Error) => { throw carryError(error) })
  }

  /** A changed choice fences earlier listings immediately. An upload already dispatched must settle before removal. */
  async #choose(folder: string, decision: "allowed" | "declined", file?: { path: string; keep: boolean }) {
    const order = ++this.#sequence
    const account = await this.#options.account()
    if (!account) throw new CarryError("Sign in to Mako Cloud to keep this project’s files there.")
    if (file) checkPath(file.path)
    const project = await this.#project(folder)
    const target = await this.#target(folder, account, project, await this.#options.repositoryOf(project), order)
    const shown = this.#shown.get(project)
    if (shown && (shown.key !== target.key || shown.checkout !== target.checkout || shown.account.store !== account.store)) throw changed()
    this.#current(target)
    this.#decisions.set(target.key, order)
    await this.#serialize(target, async () => {
      await this.#verify(target)
      const saved = await this.#state(target)
      const same = saved?.checkout === target.checkout
      if (file && (!same || saved?.decision !== "allowed")) throw changed()
      const state = ProjectStateSchema.parse({
        ...saved, decision, decidedAt: Date.now(), checkout: target.checkout, sent: same ? saved?.sent : {},
      })
      // Declining the first offer to copy is local. Only “Remove all” on an approved checkout erases remote files.
      const drop = (decision === "declined" && same && saved?.decision === "allowed") || file?.keep
      if (state.removing.length || (state.sending.length && !drop)) throw uncertain()
      if (file) {
        if (!state.sent[file.path] && !state.sending.includes(file.path) && !state.kept.includes(file.path) &&
          !(await this.#locals(project)).locals.some(({ path }) => path === file.path)) throw changed()
        const kept = new Set(state.kept)
        if (file.keep) kept.add(file.path)
        else kept.delete(file.path)
        state.kept = [...kept].sort()
      }
      if (drop) {
        state.removing = file ? [file.path] : "all"
        await this.#save(target, state)
        await this.#verify(target)
        this.#current(target)
        const removed = await account.store.remove(target.repository, file?.path).catch(() => { throw uncertain() })
        state.sending = state.sending.filter((path) => !removed.includes(path))
        state.removing = []
        if (file) delete state.sent[file.path]
        else state.sent = {}
      }
      await this.#save(target, state)
      if (pending(state)) throw uncertain()
    })
    if (decision === "allowed" && !file?.keep) await this.#refresh(target, "allowed")
    await this.#verify(target)
    return this.view(folder)
  }

  async sync(folder: string, why: string): Promise<CarriedFilesSync> {
    return (await this.#run(folder, why).catch((error: Error) => { throw carryError(error) })).sync
  }

  /** The machine places a snapshot on first boot. A prepared machine is reusable only for this exact listing. */
  async revision(folder: string, why: string, repository: string): Promise<string> {
    return (await this.#run(folder, why, repository).catch((error: Error) => { throw carryError(error) })).revision
  }

  async #run(folder: string, why: string, expected?: string): Promise<Result> {
    const order = ++this.#sequence
    const account = await this.#options.account()
    const empty = { sync: none(), revision: digest(JSON.stringify([account?.id, expected])) }
    if (account && expected) await this.#writers.get(JSON.stringify([account.id, expected]))
    const accounts = (await this.#read()).accounts
    if (!account) {
      if (Object.values(accounts).some((projects) => Object.entries(projects).some(([repository, state]) =>
        (!expected || expected === repository) && (state.decision === "allowed" || pending(state))))) throw changed()
      return empty
    }
    const projects = accounts[account.id]
    if (!projects || (expected && !projects[expected])) return empty
    const project = await this.#project(folder)
    const repository = await this.#options.repositoryOf(project)
    if (expected && repository !== expected) throw changed()
    const target = await this.#target(folder, account, project, repository, order)
    return this.#refresh(target, why)
  }

  async #refresh(target: Target, why: string): Promise<Result> {
    const { account, repository } = target
    await this.#writers.get(target.key)
    const before = await this.#state(target)
    await this.#identity(target)
    if (!before || (before.decision === "declined" && !pending(before))) return { sync: none(), revision: digest(target.key) }
    if (before.checkout !== target.checkout) throw changed()
    // Keep the read outside the write queue so revocation never waits on a slow listing.
    const listed = await account.store.list(repository)
    return this.#serialize(target, async () => {
      const state = await this.#state(target)
      if (!state || state.checkout !== target.checkout) throw changed()
      await this.#identity(target)
      const cloud = JSON.stringify(before) === JSON.stringify(state) ? listed : await account.store.list(repository)
      if (state.removing.length) {
        const removing = state.removing
        if (cloud.some(({ path }) => removing === "all" || removing.includes(path))) throw uncertain()
        state.removing = []
        await this.#save(target, state)
      }
      if (pending(state)) throw uncertain()
      if (state.decision !== "allowed") return { sync: none(), revision: digest(target.key) }
      const { locals, staying } = await this.#locals(target.project)
      const going = locals.filter((local) => !state.kept.includes(local.path))
      const versions = new Map(cloud.map((file) => [file.path, file.version]))
      const changedFiles = going.filter(({ path, sha256 }) => state.sent[path]?.sha256 !== sha256 || state.sent[path]?.version !== versions.get(path))
      const stale = cloud.filter(({ path }) => state.sent[path] && !going.some((local) => local.path === path))
      if (stale.some(({ path, version }) => state.sent[path]?.version !== version))
        throw new CarryError("Another device changed a file this project no longer carries. Review In Mako Cloud under Settings → Projects & Git.")
      if (cloud.some(({ path }) => state.kept.includes(path) || staying.some((entry) => entry.path === path || path.startsWith(entry.path + "/")))) throw changed()
      const sync = none()
      sync.unchanged = going.length - changedFiles.length
      if (changedFiles.length || stale.length) await this.#transfer(target, state, changedFiles, stale, versions, sync)
      await this.#verify(target)
      hostLog("cloud-carried-files", "the project’s carried files synced", { why, sent: sync.sent.length, removed: sync.removed.length, unchanged: sync.unchanged })
      return { sync, revision: digest(JSON.stringify([target.key, target.checkout, [...versions].sort()])) }
    })
  }

  /** Save the unanswered paths before dispatch. Keep every definite receipt even if another request failed. */
  async #transfer(target: Target, state: ProjectState, changedFiles: Local[], stale: CloudCarriedFile[], versions: Map<string, string>, sync: CarriedFilesSync) {
    const { account, repository } = target
    state.sending = changedFiles.map((file) => file.path)
    state.removing = stale.map((file) => file.path)
    await this.#save(target, state)
    try {
      await this.#verify(target)
    } catch (error) {
      state.sending = []
      state.removing = []
      await this.#save(target, state)
      throw error
    }
    const results = await Promise.allSettled([
      ...changedFiles.map(async (local) => {
        this.#current(target)
        const saved = await account.store.put(repository, { path: local.path, data: local.data, names: local.names })
        if (saved.path !== local.path) throw uncertain()
        state.sent[local.path] = { sha256: local.sha256, version: saved.version }
        versions.set(local.path, saved.version)
        return local.path
      }),
      ...stale.map(async ({ path }) => {
        this.#current(target)
        await account.store.remove(repository, path)
        delete state.sent[path]
        versions.delete(path)
        return path
      }),
    ])
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") (index < changedFiles.length ? sync.sent : sync.removed).push(result.value)
    }
    state.sending = state.sending.filter((path) => !sync.sent.includes(path))
    state.removing = state.removing.filter((path) => !sync.removed.includes(path))
    await this.#save(target, state)
    if (pending(state)) throw uncertain()
  }

  async #locals(project: string) {
    const read = await this.#options.recipe(project)
    if (read.kind === "unreadable" || (read.kind === "absent" && read.unapproved)) throw new CarryError("Check the project’s recipe and its approval in Settings → Projects & Git before copying files.")
    const entries = read.kind === "recipe" ? (read.recipe.carry ?? []) : []
    const staying = entries.filter((entry) => entry.link).map((entry) => ({ path: entry.path, why: "linked to the main folder, not copied" }))
    const paths = await copyPaths(this.#options.git, project, entries.filter((entry) => !entry.link).map((entry) => entry.path))
    const locals: Local[] = []
    for (const path of paths) {
      if (locals.length >= CARRIED_FILES_MAX) {
        staying.push({ path, why: `past the ${CARRIED_FILES_MAX} files a project keeps in the cloud` })
        continue
      }
      const data = await copyBytes(project, path)
      if (!data) staying.push({ path, why: `larger than ${CARRIED_FILE_MAX_BYTES / 1024} KiB` })
      else locals.push({ path, data, sha256: digest(data), names: variableNames(path, data) })
    }
    return { locals, staying }
  }

  async #project(folder: string) {
    return realpath(await projectRoot(this.#options.git, folder))
  }

  async #target(folder: string, account: Account, project: string, repository: string, order: number): Promise<Target> {
    const info = await stat(project)
    const checkout = digest(JSON.stringify([project, info.dev, info.ino]))
    return { folder, account, project, checkout, repository, order, key: JSON.stringify([account.id, repository]) }
  }

  #current(target: Target) {
    if ((this.#decisions.get(target.key) ?? 0) > target.order) throw changed()
    const { id, store } = target.account
    if (store.accountId && store.accountId() !== id) throw changed()
  }

  async #verify(target: Target) {
    this.#current(target)
    const project = await this.#project(target.folder)
    if (project !== target.project || await this.#options.repositoryOf(project) !== target.repository) throw changed()
    if ((await this.#target(target.folder, target.account, project, target.repository, target.order)).checkout !== target.checkout) throw changed()
    await this.#identity(target)
  }

  async #identity(target: Target) {
    const account = await this.#options.account()
    if (!account || account.id !== target.account.id || account.store !== target.account.store) throw changed()
    this.#current(target)
  }

  async #serialize<T>(target: Target, run: () => Promise<T>) {
    const previous = this.#writers.get(target.key) ?? Promise.resolve()
    const work = previous.then(run)
    const done = work.then(() => undefined, () => undefined)
    this.#writers.set(target.key, done)
    try {
      return await work
    } finally {
      if (this.#writers.get(target.key) === done) this.#writers.delete(target.key)
    }
  }

  async #state(target: Target) {
    return (await this.#read()).accounts[target.account.id]?.[target.repository]
  }

  async #read(): Promise<State> {
    try {
      return StateSchema.parse(JSON.parse(await readFile(this.#options.file, "utf8")))
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return { accounts: {} }
      throw new CarryError("Check access to Mako’s carried-files.json before copying project files.")
    }
  }

  #save(target: Target, project: ProjectState): Promise<void> {
    const work = this.#writing.then(async () => {
      const state = await this.#read()
      const projects = state.accounts[target.account.id] ?? {}
      projects[target.repository] = project
      state.accounts[target.account.id] = projects
      await mkdir(dirname(this.#options.file), { recursive: true })
      await writeFileAtomically(this.#options.file, `${JSON.stringify(state)}\n`, { mode: 0o600 })
    })
    this.#writing = work.catch(() => undefined)
    return work
  }
}

/** What the window asks of a project's carried files: what goes and where each stands, the person's word, a file kept here. */
export function declareCarriedFilesMethods(methods: MethodTable, carried: CloudCarriedFiles | undefined) {
  const unavailable = () => Promise.reject(new Error("This Mako can't keep a project's files in Mako Cloud."))
  methods.handle("mako:cloud-carried-files", (folder: string): Promise<CarriedFilesView> => carried?.view(folder) ?? unavailable())
  methods.handle("mako:cloud-carried-files-decide", (folder: string, allowed: boolean): Promise<CarriedFilesView> => carried?.decide(folder, allowed ? "allowed" : "declined") ?? unavailable())
  methods.handle("mako:cloud-carried-files-keep", (folder: string, path: string, keep: boolean): Promise<CarriedFilesView> => carried?.keep(folder, path, keep) ?? unavailable())
}
