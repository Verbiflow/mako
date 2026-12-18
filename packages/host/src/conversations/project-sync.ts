import type { Git } from "@mako/git"
import type { Json } from "@mako/protocol"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { AdmissionRefusedError, peerReadRefusal, RuntimeDisconnectedError } from "../contracts/host-connection.js"
import { workspaceLog, workspaceFailure, type WorkspaceReason } from "../base/workspace-log.js"
import { hostClient } from "../base/host-client.js"
import type { ThreadStore } from "../threads/index.js"
import type { PeerHistoryAccess } from "./peer-history-access.js"
import { isJsonObject } from "../base/json-values.js"
import type { CloudAccount } from "../contracts/cloud-account.js"
import { isProjectContainer, type ProjectPreview, type ProjectRequest, type ProjectSyncScope } from "../contracts/synced-project.js"
import type { PlacedCheckouts } from "./placed-checkouts.js"
import type { ProjectLinks } from "./project-links.js"
import { RecentProjects, type SignerWait } from "./recent-projects.js"
import { prepareSyncedProject, projectHere, readProjectSource, withPublishedProject } from "./synced-project.js"

type Preflight = "publication" | "connection" | "foreground" | "withheld"

const unavailable = "The project is no longer available."

function withheld(error: Error) {
  if (error instanceof RuntimeDisconnectedError) return false
  return peerReadRefusal(error.message) === "sharing" || error.message === unavailable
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
}

/** Undefined is the gap before the first report for this enrollment. An empty report is authoritative. */
export function publishedProject({ source, folder }: ProjectRequest, account: string | undefined, device: string | undefined,
  rows: readonly ReportedSession[] | undefined, cwd?: string) {
  if (device !== source.device || account !== source.account) return false
  return rows?.some(row => row.project?.folder === folder && (cwd === undefined || row.folder === cwd) &&
    row.session === source.session && row.thread === source.thread && row.conversation === source.conversation &&
    row.generation === source.generation && !row.move && row.state !== "moving")
}

export async function desktopProjectSource(project: Pick<ProjectDesktop, "current" | "git">, links: ProjectLinks,
  access: () => PeerHistoryAccess | undefined, store: ThreadStore, request: ProjectRequest, mode?: "candidate" | "paired" | "sync") {
  const { source, folder } = request
  const enabled = async () => {
    const allowed = await links.enabled(source.account, source.device, source.device, folder)
    if (!allowed) workspaceLog(project.git).note("project-sync", "source", "skipped", "opt-out")
    return allowed
  }
  const current = await project.current(request)
  if (mode === "sync" && current !== false) {
    if (!hostClient().startsWith("gateway:desktop:")) throw new Error("Open the project on a paired desktop.")
    if (!await enabled()) return null
    if (current === undefined) return { publicationPending: true }
  }
  if (!current) {
    workspaceLog(project.git).note("project-sync", "source", "refused", "stale-placement")
    throw new Error(unavailable)
  }
  const members = await (mode && mode !== "sync"
    ? withPublishedProject(access, store, request, () => links.identity(project.git, folder, mode === "candidate"))
    : readProjectSource(project.git, access, store, request)).catch(error => {
    workspaceLog(project.git).note("project-sync", "source", "refused", workspaceFailure({ error }, "unsupported-checkout"))
    throw error
  })
  if (!await project.current(request)) {
    workspaceLog(project.git).note("project-sync", "source", "refused", "stale-placement")
    throw new Error("The project’s device changed.")
  }
  if (mode === "sync") return await enabled() ? { sync: members } : null
  return members
}

/** One owner of automatic preparation, even with no window or several windows open. */
export class ProjectSync {
  readonly desktop: ProjectDesktop
  readonly links: ProjectLinks
  readonly recent: RecentProjects
  readonly checkouts: PlacedCheckouts
  private watching: { profile: string; stop(): void } | undefined

  constructor(desktop: ProjectDesktop, links: ProjectLinks, checkouts: PlacedCheckouts) {
    this.desktop = desktop
    this.links = links
    this.checkouts = checkouts
    this.recent = new RecentProjects({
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
      this.refresh()
    }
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
        return project.read(proof)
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
        if (!initial) return project.read(request)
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
          const reply = await desktop.read(request, "sync")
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
    if (!await links.automatic(request, device, result.folder, result.repositories, state.account.githubId))
      return workspaceLog(desktop.git).note("project-sync", "mapping", "skipped", "unverified", { started })
    await destination()
    await links.remember(request, { device, repositories: result.repositories, github: false }, result.folder).catch(error => {
      workspaceLog(desktop.git).note("project-sync", "mapping", "failed", "unavailable", { started })
      throw error
    })
    if (!valid()) return workspaceLog(desktop.git).note("project-sync", "mapping", "skipped", "stale-placement", { started })
    desktop.changed(source.conversation)
    workspaceLog(desktop.git).note("project-sync", "prepare", "ok", undefined, { started, repositories: result.repositories.length })
    return result.folder
  }
}
