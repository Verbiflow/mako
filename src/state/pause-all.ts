import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Pause all (design §21), as the host holds it: since when, or not at all. The rail's footer menu and the phone's
 * header pause and resume everything; an Apex's Overview resumes that Apex alone.
 */
export const pauseAllStore = createStore<{ paused: { at: number } | null }>({ paused: null })
export const usePauseAll = createHook(pauseAllStore)

export function applyPauseAll(paused: { at: number } | null): void {
  pauseAllStore.set({ paused })
}

export async function loadPauseAll(): Promise<void> {
  if (!hasBridge()) return
  const paused = await getMako().pauseAllState().catch(() => undefined)
  if (paused !== undefined) applyPauseAll(paused)
}

/** Every turn stops and every message waits; the line says how many it reached. */
export async function pauseAll(): Promise<void> {
  const touched = await getMako().pauseAll().catch((error: Error) => {
    toast(`Couldn't pause: ${error.message}`)
    return undefined
  })
  if (touched === undefined) return
  applyPauseAll(pauseAllStore.get().paused ?? { at: Date.now() })
}

/** Resume: everything, or one Apex and its Fins by their conversations. */
export async function resumeAll(conversations?: string[]): Promise<void> {
  await getMako().resumeAll(conversations).catch((error: Error) => toast(`Couldn't resume: ${error.message}`))
}

/** "Do this first" on a Fin's row: it's served as Now, ahead of everything waiting, until its work ends. */
export async function doThisFirst(conversation: string, nativeId: string): Promise<void> {
  const first = await getMako().agentsFirst(conversation, nativeId).catch(() => false)
  if (first) toast("It goes first: ahead of everything waiting, until its work ends")
}
