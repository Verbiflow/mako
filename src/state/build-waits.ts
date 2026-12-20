import type { BuildWait } from "@mako/host/contracts/build-gate"
import { createHook, createStore } from "@/state/store"

/**
 * Each conversation's build waiting for room on its machine, as its host says it (`build-wait`): the build lane holds
 * it at its call's gate until a slot frees, and it's gone once the build runs.
 */
export const buildWaitsStore = createStore<{ waiting: Readonly<Record<string, BuildWait>> }>({ waiting: {} })
export const useBuildWaits = createHook(buildWaitsStore)

export function buildWaited(conversationId: string, wait: BuildWait | null): void {
  const { [conversationId]: was, ...rest } = buildWaitsStore.get().waiting
  if (!wait && !was) return
  buildWaitsStore.set({ waiting: wait ? { ...rest, [conversationId]: wait } : rest })
}
