import { cloudAccountStore, useCloudAccount } from "./cloud-account"
import type { ProjectDevice, SyncedProject } from "./synced-project"
import { newDraftKey, type ProjectDraft } from "./project-draft"
import { bindProjectDraft, projectDraftKey } from "./drafts"
import { createHook, createStore } from "@/state/store"

/**
 * Where the next new Thread runs: on this Mac, on a cloud machine working in a clone of the project's GitHub
 * repository, or on another of the account's devices (`device`, by its ID) in its checkout of the project's remote.
 * A project draft remembers its own destination. Others start fresh across launches.
 *
 * `bring`: the cloud start brings the folder's uncommitted files and unpushed commits onto its clone
 * (`CloudPlacement.bring`); otherwise they stay here. Asked per start, never remembered past it.
 */
export type ProjectTab = SyncedProject & { resume?: ProjectDraft; replacement?: string }

interface Place {
  cloud: boolean
  device?: string | undefined
  bring: boolean
  project?: (SyncedProject & { replacement?: string; tab: string; workspace: string; key: string; account: string | null }) | undefined
  /**
   * The chosen device's own folder of this folder's project (`identityOwners`), when it has one: the start goes there,
   * as a listed project's does, rather than to a checkout found or cloned there.
   */
  owner?: ProjectDevice | undefined
}

const here: Place = { cloud: false, device: undefined, bring: false, project: undefined, owner: undefined }
export const runPlaceStore = createStore<Place>(here)
export const useRunPlace = createHook(runPlaceStore)

/** The host tab's backing folder cannot describe another device's checkout. */
export function useRemoteProjectDraft() {
  return useRunPlace(({ project, device }) => project && (!project.local || device) ? project : undefined)
}

const saved = new Map<string, Place>()

/** A new project's destination belongs to its own draft, including when the device later disconnects. */
export function showTabPlace(tab: string, workspace?: string, project?: ProjectTab) {
  const current = runPlaceStore.get()
  if (current.project) saved.set(current.project.tab, current)
  if (project && workspace) {
    const { resume, ...location } = project
    if (resume) {
      const previous = projectTab(resume.key)
      if (previous) saved.delete(previous)
    }
    const account = resume ? resume.account : project.devices[0]?.source.account ?? accountId(cloudAccountStore.get()) ?? null
    const device = resume?.device
    runPlaceStore.set({ ...here, device, cloud: resume?.cloud ?? false,
      project: { ...location, key: resume?.key ?? newDraftKey(), account, tab, workspace } })
  } else if (current.project || saved.has(tab)) runPlaceStore.set(saved.get(tab) ?? here)
  saved.delete(tab)
}

export function forgetTabPlace(tab: string) {
  saved.delete(tab)
}

export function accountId({ account }: ReturnType<typeof cloudAccountStore.get>) {
  return account?.state.status === "signed-in" ? account.state.account.id : undefined
}

export function projectVisible(project: { account: string | null } | undefined, account: string | undefined): boolean {
  return !project || project.account === (account ?? null)
}

export function useProjectVisible() {
  const project = useRunPlace(place => place.project)
  return useCloudAccount(state => projectVisible(project, accountId(state)))
}

export function composerDraftKey(cwd: string, { project } = runPlaceStore.get()): string {
  if (project?.workspace !== cwd) return projectDraftKey(cwd)
  return projectVisible(project, accountId(cloudAccountStore.get())) ? project.key : ""
}

export function projectTab(key: string) {
  const current = runPlaceStore.get().project
  if (current?.key === key) return current.tab
  for (const [tab, place] of saved) if (place.project?.key === key) return tab
}

export function projectDestination({ project, device, cloud } = runPlaceStore.get()): ProjectDraft | undefined {
  if (!project) return
  const { key, account, folder, local, devices } = project
  return { key, account, folder, local, device, cloud, owner: devices.find(item => item.source.device === device) }
}

runPlaceStore.subscribe(() => bindProjectDraft(projectDestination()))
