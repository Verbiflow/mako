import type { GlobalInstructionsView } from "@mako/host/contracts/cloud-global-instructions"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * The person's own instruction files on cloud machines (`mako:cloud-global-instructions`): which would go, which stay
 * and why, and their word. The host keeps the truth; this mirrors its answers for Settings › Rules & skills.
 */
interface GlobalInstructionsState {
  view?: GlobalInstructionsView
  busy: boolean
  failed?: string
}

export const globalInstructionsStore = createStore<GlobalInstructionsState>({ busy: false })
export const useGlobalInstructions = createHook(globalInstructionsStore)

async function settle(work: () => Promise<GlobalInstructionsView>): Promise<void> {
  globalInstructionsStore.set({ busy: true })
  try {
    globalInstructionsStore.set({ view: await work(), busy: false, failed: undefined })
  } catch (error) {
    globalInstructionsStore.set({ busy: false, failed: error instanceof Error ? error.message : String(error) })
  }
}

/** Reads them again; nothing where the host doesn't send them (a cloud machine, the web). */
export function readGlobalInstructions(): Promise<void> {
  return hasBridge() ? settle(() => getMako().cloudGlobalInstructions()) : Promise.resolve()
}

/** The person's word: send them to cloud machines, or keep them on this Mac. */
export function decideGlobalInstructions(allowed: boolean): Promise<void> {
  return settle(() => getMako().cloudGlobalInstructionsDecide(allowed))
}
