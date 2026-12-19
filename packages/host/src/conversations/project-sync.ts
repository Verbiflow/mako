import type { Git } from "@mako/git"
import type { Json } from "@mako/protocol"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { randomUUID } from "node:crypto"
import { AdmissionRefusedError, peerReadRefusal, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { workspaceLog, workspaceFailure, type WorkspaceReason } from "../base/workspace-log.js"
import { hostClient, hostCorrelation, withCorrelation } from "../base/host-client.js"
import { hostLog } from "../base/host-log.js"
import { safeCorrelation } from "../contracts/correlation.js"
import type { ThreadStore } from "../threads/index.js"
import type { PeerHistoryAccess } from "./peer-history-access.js"
import { isJsonObject } from "../base/json-values.js"
import type { CloudAccount } from "../contracts/cloud-account.js"
import { definitiveProjectRefusal, isProjectContainer, PROJECT_SOURCE_MOVED, PROJECT_SOURCE_PENDING, PROJECT_SOURCE_STALE, type ProjectPreview, type ProjectRequest, type ProjectSyncScope } from "../contracts/synced-project.js"
import { ProjectAnswers } from "./project-answers.js"
import type { PlacedCheckouts } from "./placed-checkouts.js"
import type { ProjectLinks } from "./project-links.js"
import { RecentProjects, type SignerWait } from "./recent-projects.js"
import { prepareSyncedProject, projectHere, readProjectSource, withPublishedProject } from "./synced-project.js"

type Preflight = "publication" | "connection" | "foreground" | "withheld"
type SourceMode = "candidate" | "paired" | "sync"

/** The longest one owner's list is read again for its stale answers: one read covers every project it refused meanwhile. */
const RELIST_MS = 60_000

/** A refusal another of the owner's Sessions may not share: the journal it named can't speak for the project. */
function withheld(error: Error) {
  if (error instanceof RuntimeDisconnectedError) return false
  return peerReadRefusal(error.message) === "sharing" || error.message === PROJECT_SOURCE_STALE
}

/** The owner's own word on this exact placement; the same request gets it again. */
function refused(error: unknown) {
  if (!(error instanceof Error) || error instanceof RuntimeDisconnectedError) return false
  return peerReadRefusal(error.message) === "sharing" || definitiveProjectRefusal(error.message)
}

/** Why the owner's published list doesn't hold the requested placement, for its log line; undefined when it does. */
export function publicationMismatch({ source, folder }: ProjectRequest, account: string | undefined, device: string | undefined,
  rows: readonly ReportedSession[] | undefined, cwd?: string): string | undefined {
  if (account !== source.account) return "account"
  if (device !== source.device) return "device"
  if (!rows) return "pending"
  const row = rows.find(each => each.session === source.session)
  if (!row) return "unlisted"
  if (row.generation !== source.generation) return "generation"
  if (row.thread !== source.thread || row.conversation !== source.conversation) return "thread"
  if (row.move || row.state === "moving") return "moving"
  if (row.project?.folder !== folder) return "folder"
  if (cwd !== undefined && row.folder !== cwd) return "cwd"
  return undefined
}

export interface ProjectDesktop {
  git: Git
  destination(request: ProjectRequest): Promise<string>
  read(request: ProjectRequest, mode?: "candidate" | "paired" | "sync"): Promise<Json | undefined>
  folders(): Iterable<string>
  current(request: ProjectRequest, cwd?: string): Promise<boolean | undefined>
  account(): CloudAccount["state"] | undefined
  watch(recent: RecentProjects): () => void
  changed(conversation: string): void
  /** Reads the account's list again: an owner's stale answer means this device's view of it trails the owner. */
  relist?(): Promise<void>
  /** Why this device's published list doesn't hold a request it refuses, for the refusal's log line. */
  mismatch?(request: ProjectRequest, cwd?: string): Promise<string | undefined>
}

/** Undefined is the gap before the first report for this enrollment. An empty report is authoritative. */
export function publishedProject({ source, folder }: ProjectRequest, account: string | undefined, device: string | undefined,
  rows: readonly ReportedSession[] | undefined, cwd?: string) {
  if (device !== source.device || account !== source.account) return false
  return rows?.some(row => row.project?.folder === folder && (cwd === undefined || row.folder === cwd) &&
    row.session === source.session && row.thread === source.thread && row.conversation === source.conversation &&
    row.generation === source.generation && !row.move && row.state !== "moving")
}

/**
 * The owner's one line per project request, never folded: with the caller's correlation ID (the call's own), so the
 * reader's line for the same request (`ProjectSync.ask`) and this one are found together on both devices.
 */
function answered(outcome: "ok" | "refused" | "deferred" | "skipped", reason: WorkspaceReason | undefined,
  request: ProjectRequest, mode: SourceMode | undefined, fields: Record<string, string | number | undefined> = {}) {
  hostLog("project-sync", "answered a project request", {
    op: "project-source", stage: "answer", outcome, reason, mode: mode ?? "preview",
    reader: hostClient(), session: request.source.session, generation: request.source.generation, ...fields,
  })
}

export async function desktopProjectSource(project: Pick<ProjectDesktop, "current" | "git" | "mismatch">, links: ProjectLinks,
  access: () => PeerHistoryAccess | undefined, store: ThreadStore, request: ProjectRequest, mode?: SourceMode) {
  const { source, folder } = request
  const enabled = async () => {
    const allowed = await links.enabled(source.account, source.device, source.device, folder)
    if (!allowed) answered("skipped", "opt-out", request, mode)
    return allowed
  }
  const stale = async (message: string) => {
    answered("refused", "stale-placement", request, mode, { mismatch: await project.mismatch?.(request) })
    return new Error(message)
  }
  const current = await project.current(request)
  if (mode === "sync" && current !== false) {
    if (!hostClient().startsWith("gateway:desktop:")) throw new Error("Open the project on a paired desktop.")
    if (!await enabled()) return null
    if (current === undefined) {
      answered("deferred", "publication", request, mode)
      return { publicationPending: true }
    }
  }
  if (current === undefined) {
    // Not published yet isn't stale: the reader may ask again once this device has listed its projects.
    answered("deferred", "publication", request, mode)
    throw new Error(PROJECT_SOURCE_PENDING)
  }
  if (!current) throw await stale(PROJECT_SOURCE_STALE)
  const members = await (mode && mode !== "sync"
    ? withPublishedProject(access, store, request, () => links.identity(project.git, folder, mode === "candidate"))
    : readProjectSource(project.git, access, store, request)).catch(error => {
    answered("refused", workspaceFailure({ error }, "unsupported-checkout"), request, mode)
    throw error
  })
  if (!await project.current(request)) throw await stale(PROJECT_SOURCE_MOVED)
  if (mode === "sync" && !await enabled()) return null
  answered("ok", undefined, request, mode, Array.isArray(members) ? { repositories: members.length } : {})
  return mode === "sync" ? { sync: members } : members
}

/** One owner of automatic preparation, even with no window or several windows open. */
export class ProjectSync {
  readonly desktop: ProjectDesktop
  readonly links: ProjectLinks
  readonly recent: RecentProjects
  readonly checkouts: PlacedCheckouts
  readonly answers: ProjectAnswers
  private watching: { profile: string; stop(): void } | undefined
  /** When each owner's list was last read again for a stale answer, by owner device. */
  private readonly relisted = new Map<string, number>()
  /** Placements a passive lookup skipped for a kept refusal, logged once each. */
  private readonly skipped = new Set<string>()
  private closed = false

  constructor(desktop: ProjectDesktop, links: ProjectLinks, checkouts: PlacedCheckouts, answers = new ProjectAnswers()) {
    this.desktop = desktop
    this.links = links
    this.checkouts = checkouts
    this.answers = answers
    if (!answers.ready) void answers.loaded.then(() => { if (!this.closed) this.refresh() })
    this.recent = new RecentProjects({
      answered: request => this.answers.answer(request),
      prepare: async (request, current, signal, resume) => {
        let pending: "retry" | "withheld" | SignerWait | undefined
        const folder = await this.prepare(request, { current, signal, resume, wait(missing) {
          pending = missing
          workspaceLog(desktop.git).note("project-sync", "checkout", "deferred", "signer")
        }, retry(reason) {
          pending = reason === "withheld" ? "withheld" : "retry"
        } }).catch(() => undefined)
        return pending ?? !!folder
      },
    })
  }

  refresh() {
    // Each owner's earlier answers come first, or a start would ask about every project it already answered.
    if (!this.answers.ready) return
    const state = this.desktop.account()
    const profile = state?.status === "signed-in" && state.connection === "connected" &&
      JSON.stringify([state.account.id, state.device.id, state.account.githubId])
    if (profile && this.watching?.profile === profile) return
    this.stop()
    if (profile) this.watching = { profile, stop: this.desktop.watch(this.recent) }
  }

  private stop() {
    this.watching?.stop()
    this.watching = undefined
  }

  close() {
    this.closed = true
    this.stop()
    this.recent.close()
  }

  check(scope: ProjectSyncScope) {
    const state = this.desktop.account()
    if (state?.status !== "signed-in" || state.account.id !== scope.account || state.device.id !== scope.device)
      throw new Error("The account changed. Open the project again.")
  }

  async setting(scope: ProjectSyncScope, enabled?: boolean) {
    this.check(scope)
    if (enabled === undefined) return this.links.sync(scope)
    this.stop()
    try {
      return await this.links.sync(scope, enabled)
    } finally {
      // What an owner answered was answered under the old choice: each project is a question again.
      this.answers.forget()
      this.refresh()
    }
  }

  /**
   * One request to a project's owner, and the only way any lookup here asks: its line names the placement and carries
   * the correlation ID the owner logs its answer under. The owner's refusal of an exact placement is kept
   * (`ProjectAnswers`), so a passive lookup never asks about it again until the owner publishes a different one. A
   * stale answer means this device's view of the owner trails it: the account's list is read again, once per owner a
   * minute, never the same request.
   */
  async ask(request: ProjectRequest, mode: SourceMode | undefined, passive: boolean): Promise<Json | undefined> {
    const { source } = request
    const fields = { op: "project-source", mode: mode ?? "preview", owner: source.device, session: source.session, generation: source.generation }
    if (passive && this.answers.answer(request) === "refused") {
      const key = JSON.stringify([source.device, source.session, source.generation, request.folder])
      if (!this.skipped.has(key)) {
        this.skipped.add(key)
        hostLog("project-sync", "didn't ask a project's owner again: it refused this placement", { ...fields, outcome: "skipped", reason: "refused" })
      }
      throw new Error(PROJECT_SOURCE_STALE)
    }
    const correlationId = safeCorrelation(hostCorrelation()) ?? randomUUID()
    return withCorrelation(correlationId, async () => {
      const started = performance.now()
      try {
        const reply = await this.desktop.read(request, mode)
        const pending = isJsonObject(reply) && reply.publicationPending === true
        hostLog("project-sync", "asked a project's owner", { ...fields, outcome: pending ? "deferred" : reply === null ? "skipped" : "ok",
          reason: pending ? "publication" : reply === null ? "opt-out" : undefined, elapsedMs: Math.round(performance.now() - started) })
        return reply
      } catch (error) {
        const definitive = refused(error)
        const stale = error instanceof Error && (error.message === PROJECT_SOURCE_STALE || error.message === PROJECT_SOURCE_MOVED)
        hostLog("project-sync", "asked a project's owner", { ...fields, outcome: definitive ? "refused" : "failed",
          reason: workspaceFailure({ error }), elapsedMs: Math.round(performance.now() - started) })
        if (definitive) this.answers.remember(request, "refused")
        if (stale) await this.relist(source.device)
        throw error
      }
    })
  }

  private async relist(owner: string) {
    const relist = this.desktop.relist
    if (!relist) return
    const now = Date.now()
    if (now - (this.relisted.get(owner) ?? Number.NEGATIVE_INFINITY) < RELIST_MS) return
    this.relisted.set(owner, now)
    hostLog("project-sync", "reading the account's list again: an owner no longer publishes what this device asked for", { owner })
    await relist().catch((error: Error) => hostLog("project-sync", "the account's list wasn't read again", { owner, error: error.message }))
  }

  /** A passive refusal is deliberately invisible on an unopened row. Validate the
   * selected placement first. Only a sharing refusal can leave another Session
   * eligible to describe the same project. Never use this for a Thread operation. */
  async source(request: ProjectRequest) {
    if (isProjectContainer(request.folder)) throw new Error("Start on the original device or choose a local project folder.")
    try {
      await this.desktop.destination(request)
    } catch (error) {
      if (!(error instanceof AdmissionRefusedError) || peerReadRefusal(error.message) !== "sharing") throw error
      const other = this.recent.alternative(request)
      if (!other) throw error
      return other
    }
    return this.recent.preferred(request)
  }

  async here(selected: ProjectRequest, approved?: ProjectPreview) {
    const release = this.recent.foreground()
    try {
      const project = this.desktop
      const start = project.account()
      const github = start?.status === "signed-in" ? start.account.githubId : null
      let request = await this.source(selected)
      if (!approved) {
        const local = await this.prepare(request).catch(() => undefined)
        if (local) return { folder: local }
      }
      // Resolve the proof before handing it to checkout. Approval still has to match
      // this destination and the entire fresh repository set, including every slot.
      const inspect = async (proof: ProjectRequest) => {
        await project.destination(proof)
        return this.ask(proof, undefined, false)
      }
      let repositories: Json | undefined
      try {
        repositories = await inspect(request)
      } catch (error) {
        const other = error instanceof Error && withheld(error) && this.recent.alternative(request)
        if (!other) throw error
        request = other
        repositories = await inspect(request)
      }
      let initial = true
      const result = await projectHere(project.git, this.checkouts, request, approved, () => project.destination(request), async () => {
        if (!initial) return this.ask(request, undefined, false)
        initial = false
        return repositories
      }, github)
      if (approved && "folder" in result) {
        const now = project.account()
        const identity = github && now?.status === "signed-in" && now.account.githubId === github ? github : null
        await this.links.remember(request, approved, result.folder, identity).catch(() =>
          workspaceLog(project.git).note("project-sync", "mapping", "failed", "unavailable"))
        project.changed(request.source.conversation)
      }
      return result
    } finally {
      release()
    }
  }

  async prepare(request: ProjectRequest, recent?: {
    current(): boolean
    signal: AbortSignal
    retry?(reason: Preflight): void
    resume?: SignerWait
    wait?(missing: SignerWait): void
  }) {
    const { source, folder } = request
    const started = performance.now()
    const { desktop, links } = this
    const policy = links.signal()
    const active = recent ? AbortSignal.any([recent.signal, policy]) : policy
    const state = desktop.account()
    if (state?.status !== "signed-in" || state.account.id !== source.account || state.connection !== "connected")
      return workspaceLog(desktop.git).note("project-sync", "prepare", "skipped", "offline")
    const device = state.device.id
    const valid = () => {
      const now = desktop.account()
      return !active.aborted && (!recent?.resume || recent.resume.eligible()) && (!recent || recent.current()) && now?.status === "signed-in" && now.connection === "connected" &&
        now.account.id === source.account && now.device.id === device && now.account.githubId === state.account.githubId
    }
    const destination = async () => {
      let reason: WorkspaceReason = "stale-placement"
      try {
        if (!valid()) throw new Error("Project sync stopped.")
        if (!await links.enabled(source.account, device, source.device, folder)) {
          if (!active.aborted) reason = "opt-out"
          throw new Error("Project sync stopped.")
        }
        if (await desktop.destination(request) !== device || !valid()) throw new Error("Project sync stopped.")
        return device
      } catch (error) {
        workspaceLog(desktop.git).note("project-sync", "placement", "skipped", workspaceFailure({ error }, reason), { started })
        throw error
      }
    }
    await destination()
    // The helper also reads the source again after cloning. Only the first read can schedule another attempt.
    let initial = true
    let stage: "owner" | "verification" | "checkout" = "owner"
    let failure: WorkspaceReason | undefined
    let deferred: Preflight | undefined
    const defer = (reason: Preflight) => {
      deferred = reason
      recent?.retry?.(reason)
    }
    const result = await prepareSyncedProject(desktop.git, this.checkouts, request, destination,
      async () => {
        const preflight = initial
        initial = false
        if (!preflight) stage = "verification"
        try {
          const reply = await this.ask(request, "sync", !!recent)
          if (!isJsonObject(reply)) {
            failure = reply === null ? "opt-out" : "unavailable"
            return
          }
          if (preflight && recent?.signal.aborted && (reply.publicationPending === true || Array.isArray(reply.sync))) {
            defer("foreground")
            return
          }
          if (reply.publicationPending === true) {
            failure = "publication"
            if (preflight && valid()) defer("publication")
            return
          }
          if (preflight && Array.isArray(reply.sync)) stage = "checkout"
          return reply.sync
        } catch (error) {
          failure = workspaceFailure({ error })
          if (!preflight || !recent || !valid()) return
          if (error instanceof RuntimeDisconnectedError) {
            if (!error.unconfirmed) defer("connection")
          } else if (error instanceof Error && withheld(error)) defer("withheld")
          return
        }
      }, preview => links.approved(request, preview, state.account.githubId, recent ? "recent" : "preview"), active, recent)
    if (!result) return workspaceLog(desktop.git).note("project-sync", stage, deferred ? "deferred" : "skipped",
      failure ?? deferred ?? (active.aborted ? "stale-placement" : "unverified"), { started })
    if (!await links.enabled(source.account, device, device, result.folder))
      return workspaceLog(desktop.git).note("project-sync", "mapping", "skipped", active.aborted ? "stale-placement" : "opt-out", { started })
    if (!await links.automatic(request, device, result.folder, result.repositories, state.account.githubId)) {
      // The checkout is here and waits for the person's own Open: asking the owner again changes nothing.
      if (recent) this.answers.remember(request, "prepared")
      return workspaceLog(desktop.git).note("project-sync", "mapping", "skipped", "unverified", { started })
    }
    await destination()
    await links.remember(request, { device, repositories: result.repositories, github: false }, result.folder).catch(error => {
      workspaceLog(desktop.git).note("project-sync", "mapping", "failed", "unavailable", { started })
      throw error
    })
    if (!valid()) return workspaceLog(desktop.git).note("project-sync", "mapping", "skipped", "stale-placement", { started })
    this.answers.remember(request, "prepared")
    desktop.changed(source.conversation)
    workspaceLog(desktop.git).note("project-sync", "prepare", "ok", undefined, { started, repositories: result.repositories.length })
    return result.folder
  }
}
