import { previewFiles, type OpenFiles } from "./open-files.js"
import { dirname, join, sep } from "node:path"
import { withFileLock } from "../base/file-lock.js"
import { diskFiles } from "../base/physical-files.js"
import { relativeInFolder, strictlyInside } from "../base/real-folders.js"
import { setImmediate } from "node:timers/promises"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { localWords } from "@mako/protocol/computer-words"
import type { ThreadId } from "../contracts/thread-identity.js"
import type { ReclaimItem } from "../contracts/storage.js"
import type { WorktreeRetentionEdit, RetiredWork, ThreadWorktree, WorktreeRetentionReport, WorktreeRetentionSettings, WorktreeRetirement } from "../contracts/thread-worktrees.js"
import { editWorktreeRetention, PROJECT_CHECKOUT_FILE, projectCheckoutText, worktreeCheckout } from "../contracts/thread-worktrees.js"
import { TreeWalks } from "./tree-walks.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { lstat, mkdir, readFile, realpath, rm, rmdir } = diskFiles

export const WORKTREE_RETENTION_MS = 60 * 60_000
export const MIN_RETIREMENT_PASS_MS = 10 * 60_000
type FetchPass = Map<string, Promise<void>>
type Inspection =
  | { kind: "preview" | "plan"; openFiles: OpenFiles }
  | { kind: "confirm"; paths: string[] }
export const WorktreeRetentionSettingsSchema = z.lazy(() => z.object({
  mode: z.enum(["preview", "packages", "checkout"]),
  days: z.number().int().min(0).max(3650),
  kept: z.array(z.string().min(1)).max(10_000),
}).strict())

/** A project goes whole. Keeping a member also protects the checkout around it. */
export function explicitlyKept(settings: Pick<WorktreeRetentionSettings, "kept">, path: string): boolean {
  return settings.kept.some(kept => relativeInFolder(kept, path) !== undefined || relativeInFolder(path, kept) !== undefined)
}

// A queued approval from before Keep all cannot approve a new manual review.
function checkoutId(path: string, settings: WorktreeRetentionSettings): string {
  return settings.finishedFins === false ? `worktrees:review:${path}` : `worktrees:${path}`
}

const DEFAULT_WORKTREE_RETENTION: WorktreeRetentionSettings = { mode: "preview", days: 7, kept: [] }

/** The reader supplies defaults for missing files. Never substitute a shorter period on a read failure. */
export function sessionRetentionDays(retention: Pick<WorktreeRetention, "settings"> | null) {
  return async () => retention ? (await retention.settings()).days : DEFAULT_WORKTREE_RETENTION.days
}

/**
 * Whether the worktrees of Fins closed as finished are kept, in a file of its own beside the settings: a build from
 * before it reads the settings strictly and writes them whole, so a member added there would stop it reading them and
 * be dropped by its next save, turning removal back on. Absent, they're retired.
 */
const FinishedFinsSchema = z.lazy(() => z.object({ keep: z.boolean() }))
const ProjectCheckoutSchema = z.lazy(() => z.object({ project: z.string().min(1) }))
/** A path is at most a few KB; a larger file by that name is nothing Mako wrote, and isn't read. */
const MARKER_MAX_BYTES = 16 * 1024
/** A checkout with more entries than this isn't judged in one pass; it's kept. */
const WALK_LIMIT = 50_000

interface Deps {
  file: string
  root: string
  worktrees(): ThreadWorktree[]
  finished(thread: ThreadId): number | undefined
  /**
   * Whether a Thread is a Fin whose edge Mako closed as finished (`closedFinished`): its checkout is retired without
   * the person choosing removal. Without it no checkout is, as before.
   */
  closedFinished?(thread: ThreadId): boolean
  /**
   * Every Session of the Thread archived: its one repository's worktree is retired by default too, under the same guards
   * and with the same record, so a message after it's brought back makes the worktree again.
   */
  archived?(thread: ThreadId): boolean
  title?(thread: ThreadId): string | undefined
  using(path: string): Promise<string[]>
  /** A complete, bounded current-user open-file snapshot; unreadable means kept. */
  openFiles: OpenFiles
  repository(worktree: ThreadWorktree, refresh: (common: string) => Promise<void>): Promise<{ head: string; blocked: string | null; remote: boolean; kept?: RetiredWork; ignored: string[] }>
  fetch(common: string): Promise<void>
  /**
   * `finished`: what the checkout was is kept to make it again (a checkout of several repositories whole), as for any
   * retirement now. `person`: the person chose this checkout's removal, in Settings › Maintenance or its removal setting,
   * so its Thread needn't be a finished Fin or archived.
   */
  remove(path: string, finished: boolean, person: boolean | undefined, check: () => Promise<void>): Promise<void>
  /** Where a checkout's files are walked: the host's one walk worker, or one of this store's own. */
  walks?: TreeWalks
  now?(): number
}

/** The legacy packages setting never authorizes deleting an install. Its contents can include local edits. */
export class WorktreeRetention {
  readonly store = "worktrees"
  readonly #deps: Deps
  readonly #walks: TreeWalks
  #pass: Promise<WorktreeRetentionReport> | undefined
  #last: WorktreeRetentionReport | undefined
  #event: NodeJS.Timeout | undefined
  #closed = false
  #lastStart: number | undefined

  constructor(deps: Deps) {
    this.#deps = deps
    this.#walks = deps.walks ?? new TreeWalks()
  }

  async settings(): Promise<WorktreeRetentionSettings> {
    const text = await readFile(this.#deps.file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    const settings = text === null ? { ...DEFAULT_WORKTREE_RETENTION, kept: [] } : WorktreeRetentionSettingsSchema.parse(JSON.parse(text))
    const fins = await readFile(this.#finsFile(), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null
      throw error
    })
    // Unreadable, it throws, and nothing is removed: a setting that may say keep is never read as remove.
    return fins !== null && FinishedFinsSchema.parse(JSON.parse(fins)).keep ? { ...settings, finishedFins: false } : settings
  }

  async configure(edit: WorktreeRetentionEdit): Promise<void> {
    const file = this.#deps.file
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    // Profiles can run separate hosts against the same file. Hold only the read and writes, never the preview.
    await withFileLock(`${file}.edit.lock`, async () => {
      const { finishedFins, ...rest } = editWorktreeRetention(await this.settings(), edit)
      const settings = WorktreeRetentionSettingsSchema.parse(rest)
      // Only an explicit mode change may release the keep. Write it first when enabling it.
      if (edit.kind === "mode" && finishedFins === false)
        await writeFileAtomically(this.#finsFile(), JSON.stringify(FinishedFinsSchema.parse({ keep: true })), { mode: 0o600 })
      await writeFileAtomically(file, JSON.stringify(settings), { mode: 0o600 })
      if (edit.kind === "mode" && finishedFins === true) await rm(this.#finsFile(), { force: true })
    })
  }

  #finsFile(): string {
    return `${this.#deps.file.replace(/\.json$/, "")}-fins.json`
  }

  // A pass can spend minutes fetching and inspecting files. Check again with the
  // checkout set aside, after those checks and before committing to removal.
  #guard(path: string, thread: ThreadId, settings: WorktreeRetentionSettings, finished: boolean) {
    return async () => {
      const current = await this.settings()
      this.#checkOpen()
      if (current.mode !== settings.mode || current.days !== settings.days || current.finishedFins !== settings.finishedFins ||
        explicitlyKept(current, path) || (finished && !this.#finished(current, thread)))
        throw new Error("The checkout's retirement conditions changed; it was kept.")
    }
  }

  /** Whether this pass retires a checkout for its Thread being a Fin closed as finished, or archived. */
  #finished(settings: WorktreeRetentionSettings, thread: ThreadId): boolean {
    return settings.finishedFins !== false && (this.#deps.closedFinished?.(thread) === true || this.#deps.archived?.(thread) === true)
  }

  /**
   * Settings › Maintenance's rows, judged as if the person had chosen removal, without fetching: `now` where Mako retires it
   * by itself (a finished Fin's or an archived Thread's one worktree, clean, pushed and quiet), `approve` where only the
   * person's choice is missing, `keep` with the guard that holds it otherwise.
   */
  async items(): Promise<ReclaimItem[]> {
    const settings = await this.settings()
    const report = await this.#preview(settings, new Map(), "preview")
    const rows = this.#deps.worktrees()
    return report.checkouts.map((row) => {
      const member = rows.find((candidate) => candidate.path === row.path) ?? rows.find((candidate) => worktreeCheckout(candidate) === row.path)
      const verdict = this.#verdict(row, settings)
      return {
        id: checkoutId(row.path, settings), store: "worktrees", path: row.path, label: this.#deps.title?.(row.thread) ?? row.branch ?? row.path.slice(row.path.lastIndexOf(sep) + 1),
        thread: row.thread, project: member?.project.slice(member.project.lastIndexOf(sep) + 1), bytes: null,
        ...(member?.createdAt !== undefined && { usedAt: this.#deps.finished(row.thread) ?? member.createdAt }), ...verdict,
      }
    })
  }

  #verdict(row: WorktreeRetirement, settings: WorktreeRetentionSettings): Pick<ReclaimItem, "class" | "reason"> {
    const blocked = row.skip ?? row.checkoutSkip
    if (blocked) return { class: "keep", reason: blocked }
    if (row.localOnly) return { class: "approve", reason: localWords("Clean and quiet, with commits only on this Mac: Mako keeps them on a ref of its own, and a message makes the worktree again.") }
    if (settings.finishedFins === false) return { class: "approve", reason: "Keep all is on. Only your approval can remove this clean, quiet checkout." }
    if (row.finished) return { class: "now", reason: "Clean, pushed and quiet; its Thread finished or is archived, and a message makes it again." }
    return { class: "approve", reason: "Clean, pushed and quiet; its Thread isn't archived, and a message makes it again." }
  }

  /** A single checkout uses the same quiet period and Git checks as Maintenance. Only confirmation fetches. */
  async reviewCheckout(path: string, confirm: boolean, fetches: FetchPass = new Map()) {
    this.#checkOpen()
    const settings = { ...(await this.settings()), mode: "checkout" as const }
    const rows = this.#deps.worktrees()
    const members = rows.filter(row => worktreeCheckout(row) === path)
    if (!members.length) throw new Error("The checkout is no longer registered.")
    const inspection: Inspection = confirm
      ? { kind: "confirm", paths: await this.#deps.openFiles(path) }
      : { kind: "preview", openFiles: this.#deps.openFiles }
    return this.#verdict(await this.#inspect(path, members, rows, settings, fetches, true, inspection), settings)
  }

  /**
   * Removes the checkouts asked for, each inspected again with a fetch first, under the same lock as a pass. `now` takes
   * only what still reads `now`; `approve` also what only the person's choice was missing.
   */
  async reclaim(items: readonly ReclaimItem[], consent: "now" | "approve"): Promise<Map<string, true | string>> {
    const outcome = new Map<string, true | string>()
    const lockPath = `${this.#deps.file}.lock`
    await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 })
    const lock = await mkdir(lockPath, { mode: 0o700 }).then(() => true).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false
      throw error
    })
    if (!lock) {
      for (const item of items) outcome.set(item.id, "Another retirement owns the store, or its previous owner needs review.")
      return outcome
    }
    const identity = await lstat(lockPath)
    const fetches: FetchPass = new Map()
    try {
      for (const item of items) {
        try {
          this.#checkOpen()
          const settings = await this.settings()
          if (item.id !== checkoutId(item.path, settings)) throw new Error("Retention settings changed. Review this checkout again.")
          const rows = this.#deps.worktrees()
          const members = rows.filter((row) => worktreeCheckout(row) === item.path)
          if (!members.length) throw new Error("The checkout is no longer registered.")
          if (members[0]?.thread !== item.thread) throw new Error("The checkout's ownership changed.")
          const row = await this.#inspect(item.path, members, rows, settings, fetches, true, { kind: "confirm", paths: await this.#deps.openFiles(item.path) })
          const verdict = this.#verdict(row, settings)
          if (verdict.class === "keep" || (verdict.class === "approve" && (consent === "now" || item.class !== "approve"))) throw new Error(verdict.reason)
          // Kept on record whatever the class, so the next message makes it again.
          const check = this.#guard(item.path, row.thread, settings, !!row.finished)
          await check()
          await this.#deps.remove(item.path, true, verdict.class === "approve", check)
          outcome.set(item.id, true)
        } catch (error) { outcome.set(item.id, error instanceof Error ? error.message : "Retirement could not finish; the checkout was kept.") }
      }
    } finally {
      const current = await lstat(lockPath)
      if (current.dev === identity.dev && current.ino === identity.ino) await rmdir(lockPath)
    }
    return outcome
  }

  last(): WorktreeRetentionReport | undefined { return this.#last }

  changed(): void {
    if (this.#event || this.#closed) return
    this.#event = setTimeout(() => {
      this.#event = undefined
      void this.run().catch(() => { /* Unknown guards keep their folders. */ })
    }, MIN_RETIREMENT_PASS_MS)
    this.#event.unref()
  }

  close(): void { this.#closed = true; clearTimeout(this.#event); this.#event = undefined }

  #checkOpen(): void {
    if (this.#closed) throw new Error("The host is stopping; retirement was cancelled.")
  }

  /** Read-only: checkout proof uses refs as of their last fetch, never fetching or pruning here. */
  async preview(): Promise<WorktreeRetentionReport> {
    return this.#preview(await this.settings(), new Map(), "preview")
  }

  async #preview(settings: WorktreeRetentionSettings, fetches: FetchPass, kind: "preview" | "plan"): Promise<WorktreeRetentionReport> {
    this.#checkOpen()
    const rows = this.#deps.worktrees()
    const groups = new Map<string, ThreadWorktree[]>()
    for (const row of rows) {
      const path = worktreeCheckout(row)
      groups.set(path, [...groups.get(path) ?? [], row])
    }
    // The default background pass looks only at finished Fins and archived Threads.
    if (kind === "plan" && settings.mode === "preview") {
      for (const [path, members] of groups) if (!members.some((member) => this.#finished(settings, member.thread))) groups.delete(path)
    }
    const checkout = kind === "preview" || settings.mode === "checkout"
    // When every finished Thread is still recent the default pass doesn't need a process snapshot.
    // An incomplete snapshot keeps every checkout that needed one.
    const inspection: Inspection = { kind, openFiles: previewFiles(this.#deps.openFiles, files => this.#previewFiles(files)) }
    const checkouts: WorktreeRetirement[] = []
    for (const [path, members] of groups) {
      this.#checkOpen()
      checkouts.push(await this.#inspect(path, members, rows, settings, fetches, checkout, inspection))
    }
    // Never publish or act on a partial inspection, even if shutdown began in the last checkout.
    this.#checkOpen()
    checkouts.sort((a, b) => a.path.localeCompare(b.path))
    return { settings, everyMs: WORKTREE_RETENTION_MS, minimumPassMs: MIN_RETIREMENT_PASS_MS, repositoryFetches: fetches.size, at: this.#now(), checkouts }
  }

  // Discard unrelated handles once for the whole plan. Each removal still gets a fresh, complete snapshot.
  async #previewFiles(files: string[]): Promise<string[]> {
    const relevant: string[] = []
    // A prefix test first: `strictlyInside` resolves both paths, and lsof lists tens of thousands.
    const inside = `${this.#deps.root}${sep}`
    for (const [index, file] of files.entries()) {
      if (index && index % 512 === 0) {
        await setImmediate()
        this.#checkOpen()
      }
      if (file.startsWith(inside) && strictlyInside(this.#deps.root, file)) relevant.push(file)
    }
    return relevant
  }

  run(): Promise<WorktreeRetentionReport> {
    this.#pass ??= this.#run().finally(() => { this.#pass = undefined })
    return this.#pass
  }

  async #run(): Promise<WorktreeRetentionReport> {
    const settings = await this.settings()
    const empty: WorktreeRetentionReport = { settings, everyMs: WORKTREE_RETENTION_MS, minimumPassMs: MIN_RETIREMENT_PASS_MS, repositoryFetches: 0, at: this.#now(), checkouts: [] }
    if (settings.finishedFins === false || this.#closed) return empty
    if (settings.mode === "preview" && !this.#deps.worktrees().some(row => this.#finished(settings, row.thread))) return empty
    if (this.#lastStart !== undefined && this.#now() - this.#lastStart < MIN_RETIREMENT_PASS_MS) return this.#last ?? empty
    this.#lastStart = this.#now()
    const fetches: FetchPass = new Map()
    const report = await this.#preview(settings, fetches, "plan")
    const lockPath = `${this.#deps.file}.lock`
    await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 })
    const lock = await mkdir(lockPath, { mode: 0o700 }).then(() => true).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false
      throw error
    })
    if (!lock) {
      for (const row of report.checkouts) if (!row.skip) row.skip = "Another retirement owns the store, or its previous owner needs review."
      this.#last = report
      return report
    }
    const identity = await lstat(lockPath)
    for (const planned of report.checkouts) {
      if (planned.skip) continue
      const current = async () => {
        this.#checkOpen()
        const settings = await this.settings()
        const rows = this.#deps.worktrees()
        const members = rows.filter(row => worktreeCheckout(row) === planned.path)
        const open = await this.#deps.openFiles(planned.path)
        const row = members.length ? await this.#inspect(planned.path, members, rows, settings, fetches, true, { kind: "confirm", paths: open }) : undefined
        if (settings.days !== report.settings.days || settings.mode !== report.settings.mode || settings.finishedFins !== report.settings.finishedFins || !row || row.skip || row.finished !== planned.finished || JSON.stringify(row.owners) !== JSON.stringify(planned.owners))
          throw new Error("The checkout's retirement conditions changed; it was kept.")
        return row
      }
      try {
        // Commits only on this Mac go only with the person's OK (`reclaim`), never by a pass of Mako's own.
        if ((report.settings.mode === "checkout" || planned.finished) && !planned.checkoutSkip && !planned.localOnly) {
          const row = await current()
          if (row.checkoutSkip || JSON.stringify(row.heads) !== JSON.stringify(planned.heads)) throw new Error(row.checkoutSkip ?? "The repository changed during inspection.")
          // Kept on record whatever the mode, a checkout of several repositories whole, so a message to it makes it again.
          const check = this.#guard(planned.path, row.thread, report.settings, !!row.finished)
          await check()
          await this.#deps.remove(planned.path, true, planned.finished ? undefined : true, check)
        }
      } catch (error) {
        planned.skip = error instanceof Error ? error.message : "Retirement could not finish; the checkout was kept."
      }
    }
    const current = await lstat(lockPath)
    if (current.dev !== identity.dev || current.ino !== identity.ino) throw new Error("The retirement claim changed; it was retained.")
    await rmdir(lockPath)
    report.repositoryFetches = fetches.size
    this.#last = report
    return report
  }

  #fetch(pass: FetchPass, common: string): Promise<void> {
    const held = pass.get(common)
    if (held) return held
    const work = Promise.resolve().then(() => this.#deps.fetch(common))
    pass.set(common, work)
    return work
  }

  async #inspect(path: string, members: ThreadWorktree[], rows: ThreadWorktree[], settings: WorktreeRetentionSettings, fetches: FetchPass, checkout: boolean, inspection: Inspection): Promise<WorktreeRetirement> {
    const first = members[0]!
    const result: WorktreeRetirement = { path, thread: first.thread, branch: first.branch, heads: [], packages: [], packageIdentities: [], packageSkip: null, checkoutSkip: null, owners: members.map(({ path, thread, createdAt }) => ({ path, thread, createdAt })), skip: null }
    // A Fin closed as finished: its checkout is judged for removal whatever the mode, by the same guards.
    const finished = this.#finished(settings, first.thread)
    if (finished) result.finished = true
    const judged = checkout || finished
    try {
      if (!strictlyInside(this.#deps.root, path) || await realpath(path) !== path) throw new Error("The checkout is outside its owned root or uses a link.")
      if (explicitlyKept(settings, path)) throw new Error("Explicitly kept.")
      if (rows.some(row => row.thread !== first.thread && (relativeInFolder(path, row.path) !== undefined || relativeInFolder(worktreeCheckout(row), path) !== undefined))) throw new Error("Shared with another Thread.")
      const finishedAt = this.#deps.finished(first.thread)
      if (finishedAt === undefined) throw new Error("The Thread is not finished, or its state is unknown.")
      const cutoff = this.#now() - settings.days * 86_400_000
      const recentThread = `The Thread finished within ${settings.days} days.`
      if (inspection.kind === "plan" && settings.mode === "preview" && finishedAt > cutoff) throw new Error(recentThread)
      const open = inspection.kind === "confirm" ? inspection.paths : await inspection.openFiles(path).catch(() => undefined)
      this.#checkOpen()
      if (!open) throw new Error("Open-file state is unavailable.")
      if (open.some(file => relativeInFolder(path, file) !== undefined) || (await this.#deps.using(path)).length) throw new Error("A process, provider, terminal or app still has the checkout open.")
      // Every entry of the checkout is read on the walk worker; only what it found comes back here.
      const walked = await this.#walks.checkout({
        path, members: members.map((member) => member.path), marker: join(path, PROJECT_CHECKOUT_FILE), markerMaxBytes: MARKER_MAX_BYTES, cutoff, limit: WALK_LIMIT,
      })
      for (const packages of walked.packages) {
        result.packages.push(packages.path)
        result.packageIdentities.push(packages)
      }
      // Mako's own file, to the byte, whichever project it names: a checkout started from another Thread's is recorded
      // as made from that one (`first.project`) and names the project that one is of.
      if (walked.outside || (walked.markerText !== undefined && !namesProject(walked.markerText))) result.checkoutSkip = "Files outside the repositories keep this project checkout."
      if (walked.stopped !== undefined) {
        result.packageSkip = walked.stopped
        result.checkoutSkip ??= walked.stopped
      }
      const recent = walked.recent
      this.#checkOpen()
      if (result.packages.length) result.packageSkip ??= "Installed packages may contain local edits."
      if (judged && !result.checkoutSkip) {
        try {
          // Age alone can rule out a checkout. Only skip Git while planning. Removal always checks again in full.
          const requireQuiet = (ended: number) => {
            if (ended > cutoff) throw new Error(recentThread)
            if (recent || members.some(member => member.createdAt > cutoff)) throw new Error(`The checkout changed within ${settings.days} days.`)
          }
          if (inspection.kind !== "confirm") requireQuiet(finishedAt)
          const refresh = inspection.kind !== "preview"
          for (const member of members) {
            this.#checkOpen()
            if (member.path !== path && !strictlyInside(path, member.path)) throw new Error("A repository is outside its checkout.")
            if (await realpath(member.path) !== member.path) throw new Error("A repository uses a link.")
            const facts = await this.#deps.repository(member, common => refresh ? this.#fetch(fetches, common) : Promise.resolve())
            result.heads.push(facts.head)
            if (facts.blocked) throw new Error(facts.blocked)
            // Pushed, landed by a squash merge, or nothing of its own: it all comes back. Commits only here are kept by a ref.
            if (!facts.remote) {
              if (facts.kept !== "local") throw new Error("Its current HEAD is not reachable from a fetched remote ref.")
              result.localOnly = true
            }
            if (facts.ignored.length)
              throw new Error("Ignored private files or folders keep this checkout.")
          }
          for (const [index, member] of members.entries()) {
            this.#checkOpen()
            const facts = await this.#deps.repository(member, common => refresh ? this.#fetch(fetches, common) : Promise.resolve())
            if (facts.blocked || (!facts.remote && facts.kept !== "local") || facts.ignored.length || facts.head !== result.heads[index]) throw new Error("The repository changed during inspection.")
          }
          requireQuiet(this.#deps.finished(first.thread) ?? Infinity)
        } catch (error) { result.checkoutSkip = error instanceof Error ? error.message : "The checkout's Git state is unavailable." }
      }
      if (result.packages.length) result.checkoutSkip ??= result.packageSkip
      if (!judged) result.checkoutSkip ??= "Checkout removal was not requested."
      this.#checkOpen()
      if ((await this.#deps.using(path)).length || this.#deps.finished(first.thread) === undefined) throw new Error("The Thread resumed while its retirement was checked.")
      if (finished && !this.#finished(settings, first.thread)) throw new Error("The Fin was opened again while its retirement was checked.")
      const current = this.#deps.worktrees().filter(row => worktreeCheckout(row) === path)
      if (JSON.stringify(current) !== JSON.stringify(members)) throw new Error("The checkout's ownership changed.")
    } catch (error) { result.skip = error instanceof Error ? error.message : "A retirement guard could not be read." }
    return result
  }

  #now(): number { return (this.#deps.now ?? Date.now)() }
}

/** Whether `text` is what Mako writes in a project checkout's `PROJECT_CHECKOUT_FILE` for some project, to the byte. */
function namesProject(text: string): boolean {
  let named: ReturnType<typeof ProjectCheckoutSchema.safeParse>
  try {
    named = ProjectCheckoutSchema.safeParse(JSON.parse(text))
  } catch {
    return false
  }
  return named.success && text === projectCheckoutText(named.data.project)
}
