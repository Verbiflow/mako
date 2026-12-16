import type { ListedProjectSource } from "@mako/host/contracts/live-conversations"
import { worktreePathKey } from "@mako/host/contracts/worktree-paths"
import { acpStore } from "./acp-state"
import { cloudAccountStore } from "./cloud-account"
import { createHook, createStore } from "./store"

export interface ProjectDevice {
  name: string
  folder: string
  source: ListedProjectSource
  offline: boolean
}

export interface SyncedProject {
  folder: string
  devices: ProjectDevice[]
  local?: string
}

export const syncedProjectStore = createStore<{ project: SyncedProject | null }>({ project: null })
export const useSyncedProject = createHook(syncedProjectStore)

/** A refused message belongs to this account's original device, even when a local folder has the same path. */
export function listedDraftKey(source: ListedProjectSource, folder: string): string {
  return "listed:" + JSON.stringify([source.account, source.device, worktreePathKey(folder)])
}

/** Only on a project action. A display name or a worktree's own cwd is never a project mapping. */
export function listedProject(folder: string): SyncedProject | undefined {
  const key = worktreePathKey(folder)
  const account = cloudAccountStore.get().account?.state
  const devices = new Map<string, ProjectDevice>()
  let listed = false
  let local: string | undefined
  for (const session of Object.values(acpStore.get().conversations)) {
    const root = session.rail?.project?.folder
    if (worktreePathKey(session.cwd) !== key && (!root || worktreePathKey(root) !== key)) continue
    if (!session.elsewhere) {
      if (session.kind === "live" && session.session.nativeId && worktreePathKey(session.cwd) === key) local = session.cwd
      continue
    }
    listed = true
    const source = session.rail?.source
    if (!source || !root || worktreePathKey(root) !== key || account?.status !== "signed-in" ||
        source.account !== account.account.id || source.device === account.device.id ||
        source.conversation !== session.key || source.thread !== session.threadId || source.session !== session.sessionId) continue
    const offline = !!session.quietSince || account.connection !== "connected"
    if (!devices.has(source.device) || devices.get(source.device)?.offline && !offline)
      devices.set(source.device, { name: session.elsewhere, folder: root, source, offline })
  }
  if (listed) return { folder, local, devices: [...devices.values()] }
}
