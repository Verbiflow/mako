import { cloudAccountStore, useCloudAccount } from "./cloud-account"
import type { SyncedProject } from "./synced-project"
import { projectDraftKey } from "./drafts"
import { createHook, createStore } from "@/state/store"

/**
 * Where the next new Thread runs: on this Mac, on a cloud machine working in a clone of the project's GitHub
 * repository, or on another of the account's devices (`device`, by its ID) in its checkout of the project's remote.
 * Not kept across launches, so nothing starts somewhere by a choice someone made days ago and forgot.
 *
 * `bring`: the cloud start brings the folder's uncommitted files and unpushed commits onto its clone
 * (`CloudPlacement.bring`); otherwise they stay here. Asked per start, never remembered past it.
 */
interface Place {
  cloud: boolean
  device?: string | undefined
  bring: boolean
  project?: (SyncedProject & { tab: string; workspace: string }) | undefined
}

const here: Place = { cloud: false, device: undefined, bring: false, project: undefined }
export const runPlaceStore = createStore<Place>(here)
export const useRunPlace = createHook(runPlaceStore)

/** The host tab's backing folder cannot describe another device's checkout. */
export function useRemoteProjectDraft() {
  return useRunPlace(({ project, device }) => project && (!project.local || device) ? project : undefined)
}

const saved = new Map<string, Place>()

/** A new project's destination belongs to its own draft, including when the device later disconnects. */
export function showTabPlace(tab: string, workspace?: string, project?: SyncedProject) {
  const current = runPlaceStore.get()
  if (current.project) saved.set(current.project.tab, current)
  if (project && workspace) {
    const device = !project.local && project.devices.length === 1 ? project.devices[0]!.source.device : undefined
    runPlaceStore.set({ ...here, device, project: { ...project, tab, workspace } })
  } else if (current.project || saved.has(tab)) runPlaceStore.set(saved.get(tab) ?? here)
  saved.delete(tab)
}

export function forgetTabPlace(tab: string) {
  saved.delete(tab)
}

export function accountId({ account }: ReturnType<typeof cloudAccountStore.get>) {
  return account?.state.status === "signed-in" ? account.state.account.id : undefined
}

export function projectVisible(project: SyncedProject | undefined, account: string | undefined): boolean {
  return !project?.devices.length || project.devices[0]?.source.account === account
}

export function useProjectVisible() {
  const project = useRunPlace(place => place.project)
  return useCloudAccount(state => projectVisible(project, accountId(state)))
}

export function composerDraftKey(cwd: string, { project } = runPlaceStore.get()): string {
  if (project?.workspace !== cwd) return projectDraftKey(cwd)
  return projectVisible(project, accountId(cloudAccountStore.get())) ? project.tab : ""
}

export function draftProject(tab: string) {
  const current = runPlaceStore.get().project
  return current?.tab === tab ? current : saved.get(tab)?.project
}
