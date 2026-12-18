import { recoveryHold } from "@mako/host/contracts/host-connection"
import type { FailureBoundary } from "@mako/host/contracts/error-message"
import { clientStorageScope } from "@/lib/client-storage-scope"
import { createHook, createStore } from "./store"

/** A hold belongs to one conversation in this profile. A later read cannot settle an earlier action. */
type Hold = "held" | "not-applied" | "unknown"
const changes = createStore({ revision: 0 })
const useChanges = createHook(changes)
const memory = new Map<string, { hold: Hold } | undefined>()
const prefix = "mako.cloud-recovery."
const key = (id: string) => prefix + encodeURIComponent(clientStorageScope()) + "." + id
const changed = () => changes.set(state => ({ revision: state.revision + 1 }))
globalThis.window?.addEventListener?.("storage", event => {
  if (event.key === null) memory.clear()
  else if (event.key.startsWith(prefix)) memory.delete(event.key)
  else return
  changed()
})

export function cloudRecovery(id: string) {
  const name = key(id)
  if (memory.has(name)) return memory.get(name)
  try {
    const value = globalThis.localStorage?.getItem(name)
    memory.set(name, value === "unknown" || value === "not-applied" || value === "held" ? { hold: value } : undefined)
  } catch { /* Use this window's record when storage is unavailable. */ }
  return memory.get(name)
}

export function cloudHold(id: string): Hold | undefined {
  return cloudRecovery(id)?.hold
}

export function useCloudHold(id?: string): Hold | undefined {
  return useChanges(() => id ? cloudHold(id) : undefined)
}

export function holdCloud(id: string, failure: FailureBoundary, action = false) {
  const error = recoveryHold(failure)
  if (!error) return
  const previous = cloudHold(id)
  const hold = action ? (error.unconfirmed || previous === "unknown" ? "unknown" : "not-applied") : previous ?? "held"
  const name = key(id)
  memory.set(name, { hold })
  try { globalThis.localStorage?.setItem(name, hold) } catch { /* Keep this window's record. */ }
  changed()
  return error
}

export function releaseCloud(id: string): void {
  const name = key(id)
  memory.delete(name)
  try { globalThis.localStorage?.removeItem(name) } catch { /* Recheck after storage is available. */ }
  changed()
}
