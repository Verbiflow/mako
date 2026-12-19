import { REQUEST_SKEW_MS } from "@mako/protocol/device-trust"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { hostLog } from "../base/host-log.js"
import { absolutePath } from "../base/path-style.js"
import { reservedCheckout, type ProjectPreview, type ProjectRequest } from "../contracts/synced-project.js"
import type { ProjectAnswer } from "./project-answers.js"
import { SYNC_WINDOW_MS } from "./sync-window.js"

export interface SignerWait {
  preview: ProjectPreview
  githubId: string
  eligible(): boolean
}

type Preparation = boolean | "retry" | "withheld" | SignerWait

interface Options {
  /** Only the initial, read-only lookup can report "retry" (temporary) or "withheld"
   * (this journal cannot speak for the project). Uncertain outcomes always stop. */
  prepare(request: ProjectRequest, current: () => boolean, signal: AbortSignal, resume?: SignerWait): Promise<Preparation>
  /** What the owner already answered about this exact placement, kept across restarts (`ProjectAnswers`). */
  answered?(request: ProjectRequest): ProjectAnswer | undefined
}

interface Candidate {
  request: ProjectRequest
  activity: number
  project: Project
}

interface Project {
  key: string
  rows: Map<string, Candidate>
  newest?: Candidate
  attempted?: Candidate
  withheld?: Map<string, ProjectRequest>
  failures: number
  since: number
}

interface Running {
  row: Candidate
  controller: AbortController
}

const RETRIES = [30_000, 120_000]
const INTERVAL_MS = 500
const MAX_WITHHELD = 3

// A desktop can hear a prompt before its own clock reaches the owner's timestamp.
// Keep the original time for ranking and expiry. A relist never extends the week.
function recentActivity(activity: number, now: number): boolean {
  return activity >= now - SYNC_WINDOW_MS && activity <= now + REQUEST_SKEW_MS
}

function samePlacement(a: ProjectRequest, b: ProjectRequest): boolean {
  return a.folder === b.folder && a.source.account === b.source.account && a.source.device === b.source.device &&
    a.source.generation === b.source.generation && a.source.session === b.source.session &&
    a.source.conversation === b.source.conversation && a.source.thread === b.source.thread
}

function newest(rows: Iterable<Candidate>) {
  let best: Candidate | undefined
  for (const row of rows) if (!best || row.activity > best.activity ||
      (row.activity === best.activity && row.request.source.session < best.request.source.session)) best = row
  return best
}

/**
 * A project is one folder on one owner in the current enrollment. Only the owner can name its repositories.
 * Keep the exact Session as the proof for a running or completed lookup. A later listing alone never renews it.
 */
export class RecentProjects {
  readonly #options: Options
  readonly #projects = new Map<string, Project>()
  readonly #conversations = new Map<string, Candidate[]>()
  readonly #pending = new Set<Project>()
  readonly #waiting = new Map<Project, SignerWait>()
  readonly #later = new Map<Project, number>()
  #ranked?: Project[]
  #account?: string
  #device?: string
  #allowed?: (request: ProjectRequest) => boolean
  #running?: Running
  #foreground = 0
  #closed = false
  #issued = 0
  #after = 0
  #timer?: ReturnType<typeof setTimeout>
  #wakeAt?: number

  constructor(options: Options) {
    this.#options = options
  }

  /** Replace the verified roster, or just the conversations named by the owner's change, including removals. */
  update(rows: Iterable<ListedSession>, account: string, device: string, only?: ReadonlySet<string>, allowed?: (request: ProjectRequest) => boolean): void {
    if (this.#closed) return
    if (!account || !device) return this.clear()
    if (account !== this.#account || device !== this.#device) {
      this.clear()
      if (only) return
      this.#account = account
      this.#device = device
    }
    this.#allowed = allowed
    const now = Date.now()
    const changed = new Set<Project>()
    for (const id of only ?? this.#conversations.keys()) {
      for (const { project, request } of this.#conversations.get(id) ?? []) {
        project.rows.delete(request.source.session)
        changed.add(project)
      }
      this.#conversations.delete(id)
    }
    for (const row of rows) {
      const { session, conversation, thread, generation, project: listed, runsOn } = row
      if (only && !only.has(conversation)) continue
      if (runsOn.kind !== "device" || runsOn.deviceId === device || !listed || row.move ||
          row.capture || row.state === "moving" || !absolutePath(listed.folder) || reservedCheckout(listed.folder)) continue
      const activity = Math.max(Date.parse(row.activityAt), row.promptedAt ? Date.parse(row.promptedAt) : 0)
      if (!recentActivity(activity, now)) continue
      const folder = listed.folder
      const key = runsOn.deviceId + "\n" + folder
      let project = this.#projects.get(key)
      if (!project) {
        project = { key, rows: new Map(), failures: 0, since: this.#issued }
        this.#projects.set(key, project)
      }
      const request = { source: { account, device: runsOn.deviceId, session, conversation, thread, generation }, folder }
      const candidate = { request, activity, project }
      project.rows.set(session, candidate)
      const group = this.#conversations.get(conversation)
      if (group) group.push(candidate)
      else this.#conversations.set(conversation, [candidate])
      changed.add(project)
    }
    for (const project of changed) {
      if (project.withheld) for (const [session, refused] of project.withheld) {
        const row = project.rows.get(session)
        if (!row || !samePlacement(row.request, refused)) project.withheld.delete(session)
      }
      const previous = project.newest
      project.newest = newest(project.rows.values())
      if (previous?.activity !== project.newest?.activity && this.#pending.has(project)) this.#ranked = undefined
      if (project.attempted && !this.#current(project.attempted)) {
        project.attempted = undefined
        project.failures = 0
        this.#waiting.delete(project)
        this.#later.delete(project)
      }
      if (!project.newest) {
        this.#projects.delete(project.key)
        this.#pending.delete(project)
      } else if (!project.attempted && !this.#pending.has(project)) {
        this.#pending.add(project)
        this.#ranked = undefined
      }
    }
    if (!only) hostLog("project-sync", "Recent project inventory", {
      projects: this.#projects.size, pending: this.#pending.size, sessions: this.#conversations.size,
    })
    this.#schedule()
  }

  preferred(request: ProjectRequest): ProjectRequest {
    const { source, folder } = request
    const held = this.#projects.get(source.device + "\n" + folder)?.withheld?.get(source.session)
    return held && samePlacement(request, held) ? this.alternative(request) ?? request : request
  }

  // A declined journal grants nothing. A different Session can prove this same project
  // independently, never another folder or another device. Only consult refusal storage
  // at dispatch, and stop at the first usable proof.
  alternative({ source, folder }: ProjectRequest): ProjectRequest | undefined {
    if (this.#account !== source.account) return
    const project = this.#projects.get(source.device + "\n" + folder)
    if (!project) return
    const others = [...project.rows.values()].filter(row => row.request.source.session !== source.session &&
      row.request.source.conversation !== source.conversation && this.#current(row))
    others.sort((a, b) => b.activity - a.activity)
    return others.find(row => this.#eligible(row))?.request
  }

  #eligible(row: Candidate) {
    if (row.project.withheld?.has(row.request.source.session) || this.#options.answered?.(row.request) === "refused") return false
    try {
      return this.#allowed?.(row.request) ?? true
    } catch {
      return false
    }
  }

  /** Interactive work never waits for background Git. Resume only after the last foreground operation ends. */
  foreground(): () => void {
    this.#foreground++
    this.#running?.controller.abort()
    this.#schedule()
    let released = false
    return () => {
      if (released) return
      released = true
      this.#foreground--
      this.#schedule()
    }
  }

  /** A trust or GitHub change can wake the exact stopped placement. Each new
   * attempt verifies access again. No Git, disk or account reads on refresh. */
  signerChanged(): void {
    let ready = false
    for (const [project, wait] of this.#waiting) {
      if (!project.attempted || !this.#current(project.attempted)) this.#waiting.delete(project)
      else if (!this.#pending.has(project) && wait.eligible()) {
        this.#pending.add(project)
        this.#ranked = undefined
        ready = true
      }
    }
    if (ready) this.#schedule()
  }

  clear(): void {
    this.#account = this.#device = undefined
    this.#allowed = undefined
    this.#projects.clear()
    this.#conversations.clear()
    this.#pending.clear()
    this.#waiting.clear()
    this.#later.clear()
    this.#ranked = undefined
    this.#running?.controller.abort()
    this.#alarm()
  }

  close(): void {
    this.#closed = true
    this.clear()
  }

  #current(row: Candidate) {
    const project = row.project
    if (this.#projects.get(project.key) !== project) return
    const held = project.rows.get(row.request.source.session)
    if (!held || !samePlacement(held.request, row.request)) return
    return recentActivity(held.activity, Date.now()) ? held : undefined
  }

  #alarm(at?: number): void {
    if (this.#wakeAt === at) return
    clearTimeout(this.#timer)
    this.#wakeAt = at
    if (at === undefined) return
    this.#timer = setTimeout(() => {
      this.#wakeAt = undefined
      this.#schedule(true)
    }, Math.max(0, at - Date.now())).unref()
  }

  #schedule(dispatch = false): void {
    if (this.#closed || this.#foreground || !this.#account) return this.#alarm()
    if (this.#running) {
      const { row, controller } = this.#running
      const held = this.#current(row)
      if (held) return this.#alarm(held.activity + SYNC_WINDOW_MS + 1)
      controller.abort()
      // A newer Session may have joined this project while its original proof aged out.
      const project = row.project
      if (project.attempted === row && project.newest && this.#current(project.newest)) {
        project.attempted = undefined
        this.#pending.add(project)
        this.#ranked = undefined
      }
      return this.#alarm()
    }
    const now = Date.now()
    let wake: number | undefined
    for (const [project, at] of this.#later) {
      if (at > now) {
        wake = Math.min(wake ?? at, at)
        continue
      }
      this.#later.delete(project)
      this.#pending.add(project)
      this.#ranked = undefined
    }
    while (this.#pending.size) {
      if (!dispatch || now < this.#after) return this.#alarm(this.#after)
      const project = this.#next()
      const resume = this.#waiting.get(project)
      this.#waiting.delete(project)
      let row = resume ? project.attempted : project.newest
      if (!row || !this.#current(row) || (project.withheld?.size ?? 0) >= MAX_WITHHELD) continue
      if (resume && !resume.eligible()) continue
      // Prepared before this roster started (a reconnect, a restart): nothing to ask the owner until it publishes anew.
      if (!resume && this.#options.answered?.(row.request) === "prepared") {
        project.attempted = row
        continue
      }
      if (!this.#eligible(row)) {
        if (resume) continue
        const other = this.alternative(row.request)
        if (!other && this.#options.answered?.(row.request) === "refused") {
          // The owner refused this placement already. A relist of the same placement is not the owner publishing again.
          project.attempted = row
          continue
        }
        if (!other) {
          // Rejection can also touch disk. Yield between projects on a stale inventory.
          this.#after = Date.now() + INTERVAL_MS
          continue
        }
        row = project.rows.get(other.source.session)!
      }
      const job = { row, controller: new AbortController() }
      project.attempted = row
      this.#running = job
      this.#issued++
      this.#alarm(row.activity + SYNC_WINDOW_MS + 1)
      void this.#run(job, resume)
      return
    }
    this.#alarm(wake)
  }

  #next(): Project {
    // New work may overtake an existing backlog. Give the oldest waiting batch a turn every eighth start.
    const ranked = this.#ranked ??= [...this.#pending].sort((a, b) => a.newest!.activity - b.newest!.activity)
    let index = ranked.length - 1
    if (this.#issued % 8 === 7) {
      for (let i = index - 1; i >= 0; i--) if (ranked[i]!.since < ranked[index]!.since) index = i
    }
    const project = ranked[index]!
    ranked.splice(index, 1)
    this.#pending.delete(project)
    return project
  }

  async #run({ row, controller }: Running, resume?: SignerWait): Promise<void> {
    const { project } = row
    const current = () => !controller.signal.aborted && !!this.#current(row) && (this.#allowed?.(row.request) ?? true)
    let result: Preparation | undefined
    try {
      result = await this.#options.prepare(row.request, current, controller.signal, resume)
    } catch {
      // An unknown outcome is never a request to repeat a checkout.
    } finally {
      this.#running = undefined
      this.#after = Date.now() + INTERVAL_MS
      if (!resume && this.#current(row) && project.attempted === row) {
        // Foreground interruption alone cannot tell us whether the checkout already wrote files.
        if (result === "withheld") {
          // Only a definitive refusal of the initial read, before Git. Keep the same
          // placement out of later attempts, even when the owner repeats its list.
          project.withheld ??= new Map()
          project.withheld.set(row.request.source.session, row.request)
          project.failures = 0
        }
        if (result === "withheld" || (controller.signal.aborted && result === "retry")) {
          project.attempted = undefined
          this.#pending.add(project)
          this.#ranked = undefined
        } else if (result === "retry") {
          const delay = RETRIES[project.failures++]
          if (delay !== undefined) this.#later.set(project, Date.now() + delay)
        } else if (result && result !== true && !controller.signal.aborted) {
          this.#waiting.set(project, result)
          // Verification may have finished during lookup or private folder cleanup.
          if (result.eligible()) {
            this.#pending.add(project)
            this.#ranked = undefined
          }
        }
      }
      this.#schedule()
    }
  }
}
