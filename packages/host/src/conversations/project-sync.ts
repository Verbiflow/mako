import type { Git } from "@mako/git"
import type { Json } from "@mako/protocol"
import { isJsonObject } from "../base/json-values.js"
import type { CloudAccount } from "../contracts/cloud-account.js"
import type { ProjectRequest, ProjectSyncScope } from "../contracts/synced-project.js"
import type { PlacedCheckouts } from "./placed-checkouts.js"
import type { ProjectLinks } from "./project-links.js"
import { RecentProjects } from "./recent-projects.js"
import { prepareSyncedProject } from "./synced-project.js"

export interface ProjectDesktop {
  git: Git
  destination(request: ProjectRequest): Promise<string>
  read(request: ProjectRequest, mode?: "candidate" | "paired" | "sync"): Promise<Json | undefined>
  folders(): Iterable<string>
  current(request: ProjectRequest, cwd?: string): Promise<boolean>
  account(): CloudAccount["state"] | undefined
  watch(recent: RecentProjects): () => void
  changed(conversation: string): void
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
      prepare: async (request, current, signal) => !!await this.prepare(request, { current, signal }),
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

  async prepare(request: ProjectRequest, recent?: { current(): boolean; signal: AbortSignal }) {
    const { source, folder } = request
    const { desktop, links } = this
    const policy = links.signal()
    const active = recent ? AbortSignal.any([recent.signal, policy]) : policy
    const state = desktop.account()
    if (state?.status !== "signed-in" || state.account.id !== source.account || state.connection !== "connected") return
    const device = state.device.id
    const valid = () => {
      const now = desktop.account()
      return !active.aborted && (!recent || recent.current()) && now?.status === "signed-in" && now.connection === "connected" &&
        now.account.id === source.account && now.device.id === device && now.account.githubId === state.account.githubId
    }
    const destination = async () => {
      if (!valid() || !await links.enabled(source.account, device, source.device, folder) ||
          await desktop.destination(request) !== device || !valid()) throw new Error("Project sync stopped.")
      return device
    }
    await destination()
    const result = await prepareSyncedProject(desktop.git, this.checkouts, request, destination,
      async () => {
        const reply = await desktop.read(request, "sync")
        return isJsonObject(reply) ? reply.sync : undefined
      }, preview => links.approved(request, preview, state.account.githubId, recent ? "recent" : "preview"), active)
    if (!result || !await links.enabled(source.account, device, device, result.folder) ||
        !await links.automatic(request, device, result.folder, result.repositories, state.account.githubId)) return
    await destination()
    await links.remember(request, { device, repositories: result.repositories, github: false }, result.folder)
    if (!valid()) return
    desktop.changed(source.conversation)
    return result.folder
  }
}
