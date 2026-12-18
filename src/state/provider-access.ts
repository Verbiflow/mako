import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import type { LiveSessionMode, ThreadRef } from "@/lib/types"
import { chooseAccess } from "@/state/access-choices"
import type { ThreadsState } from "@/state/thread-state"
import { threadsStore } from "@/state/thread-store"
import { descriptorFor } from "@/state/descriptors"

const NO_MODES: LiveSessionMode[] = []

/**
 * The access ladder a new session with `harness` offers, as the host declared
 * it before any process starts. Returns the store's own array so a selector
 * built on it does not re-render on every token.
 */
export function providerAccessModes(
  state: Pick<ThreadsState, "descriptors">,
  harness: string
): LiveSessionMode[] {
  return descriptorFor(state, harness)?.modes ?? NO_MODES
}

/**
 * The saved choice for `harness`, only while the provider still offers it. Plan is never where a session starts by
 * default: one saved before that was held reads as no choice.
 */
export function savedProviderMode(
  saved: Readonly<Record<string, string>>,
  modes: readonly LiveSessionMode[],
  harness: string
): string | null {
  const id = saved[harness]
  return id && modes.some((mode) => mode.id === id && mode.access !== "plan") ? id : null
}

/**
 * The declared factory default, used when explicitly leaving plan mode.
 * Native configuration may override it; it is not an observed effective mode.
 */
export function providerDefaultMode(
  state: Pick<ThreadsState, "descriptors">,
  modes: readonly LiveSessionMode[],
  harness: string
): string | null {
  const id = descriptorFor(state, harness)?.defaultMode
  return id && modes.some((mode) => mode.id === id) ? id : null
}

/**
 * The mode a catalogued thread last ran under, as the host remembered it,
 * when the composer targets that thread's own provider and the provider still
 * offers the mode. It outranks the provider-wide choice because it is the
 * thread's own fact: the tier its last turn ran under.
 */
export function threadAccessMode(
  ref: Pick<ThreadRef, "harness" | "accessMode"> | undefined,
  modes: readonly LiveSessionMode[],
  harness: string
): string | null {
  const id = ref?.harness === harness ? ref.accessMode : undefined
  return id && modes.some((mode) => mode.id === id) ? id : null
}

/**
 * Save the access level the provider's next session starts with, for the
 * person's account: every window, the web app and a phone start there too. A
 * live session records its own switch here too, so the next session starts
 * where the last one was left. Plan is the session's alone, never saved: a
 * new Thread or Fin would otherwise open read-only in Plan.
 */
export function chooseProviderMode(harness: string, modeId: string): void {
  if (providerAccessModes(threadsStore.get(), harness).some((mode) => mode.id === modeId && mode.access === "plan")) return
  chooseAccess(harness, modeId)
}

/**
 * A choice made while viewing a thread that is not live is the thread's:
 * the host remembers it for that native session, for every host that serves
 * it, and the provider-wide default follows so a fresh session starts there
 * too — unless `forProvider` is false, as for plan mode, which is the
 * session's alone.
 */
export function chooseThreadMode(ref: Pick<ThreadRef, "path" | "harness">, modeId: string, forProvider = true): void {
  if (forProvider) chooseProviderMode(ref.harness, modeId)
  if (!hasBridge()) return
  getMako()
    .rememberThreadMode(ref.path, modeId)
    .catch((error) => toast.error(String(error)))
}
