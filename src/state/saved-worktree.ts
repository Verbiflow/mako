import type { SavedWorktreeRequest } from "@mako/host/contracts/synced-project"
import { getMako } from "@/lib/bridge"
import { acpStore, activeLiveAcp, refreshingCopy } from "./acp-state"
import { cloudAccountStore } from "./cloud-account"
import { hostConnectionStore } from "./host-connection"
import { createHook, createStore } from "./store"
import { transcriptOwner } from "./transcript-owner"

// Invalidate mounted previews as well as pending reads. File contents never enter the tab cache.
const policy = createStore({ version: 0 })
export const useSavedWorktreePolicy = createHook(policy)

export function invalidateSavedWorktree() {
  policy.set(({ version }) => ({ version: version + 1 }))
}

export function savedWorktreeReader(id: string, generation: number, version: number) {
  const active = activeLiveAcp(acpStore.get())
  const account = cloudAccountStore.get().account?.state
  const { source, project, worktree } = active?.rail ?? {}
  if (!active?.copy || active.key !== id || active.readRefusal || refreshingCopy(active) || !worktree || !source || !project ||
      source.thread !== active.threadId || source.session !== active.sessionId ||
      account?.status !== "signed-in" || source.account !== account.account.id || source.device === account.device.id ||
      hostConnectionStore.get().kind !== "connected") return
  const current = () => acpStore.get().activeKey === id && transcriptOwner(id).generation === generation && policy.get().version === version
  const branch = worktree.branch
  return {
    branch,
    async read(file?: SavedWorktreeRequest["file"]) {
      if (!current()) return null
      try {
        const answer = await getMako().savedWorktree({ id, source, folder: project.folder, branch, file })
        return current() ? answer : null
      } catch {
        return null
      }
    },
  }
}
