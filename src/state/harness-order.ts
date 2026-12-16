import { getMako } from "@/lib/bridge"
import { harnessOrder, isDefaultOrder } from "@mako/host/contracts/harness-defaults"
import { providerStore, useProviders } from "./providers"
import { createPreference, type PreferenceScope } from "./preference"
import { shallowEqual } from "./store"
import { threadsStore, useThreads } from "./thread-store"

/**
 * The order Mako tries harnesses in when it picks one itself (setting a project up, where work goes when a plan runs
 * out): each harness at its first row in Settings › Models (`model-order.ts`). The host keeps the person's order, so
 * every window reads the same one; until it answers, and until the person reorders, it is Mako's own.
 */
const saved = createPreference<string[]>([], shallowEqual)
const loaded = Promise.resolve()
let loading: Promise<void> | null = null

/** A full preference snapshot supersedes any older read of the compatibility file. */
export function applyHarnessOrder(order: string[] = []): void {
  loading = loaded
  saved.apply(order)
}

export function loadHarnessOrder(): Promise<void> {
  if (loading) return loading
  const read = getMako()
    .savedHarnessOrder()
    .then((order) => { if (loading === read) applyHarnessOrder(order) })
    .catch(() => {
      if (loading === read) loading = null
    })
  loading = read
  return read
}

/** These harnesses, by default every one Mako knows, in the person's order. */
export function currentHarnessOrder(known?: readonly string[]): string[] {
  const descriptors = threadsStore.get().descriptors
  return harnessOrder(saved.get(), known ? inMakoOrder(known, descriptors) : knownHarnesses(Object.keys(providerStore.get().profiles), descriptors))
}

/** `known` in the order the host describes harnesses in; any it doesn't describe follow. */
function inMakoOrder(known: readonly string[], descriptors: readonly { provider: string }[]): string[] {
  const described = descriptors.map((entry) => entry.provider)
  return [...described.filter((harness) => known.includes(harness)), ...known.filter((harness) => !described.includes(harness))]
}

/** Every registered harness in Mako's order, the host's descriptor order, listed before its catalog arrives. */
function knownHarnesses(profiles: readonly string[], descriptors: readonly { provider: string }[]): string[] {
  return [...new Set([...descriptors.map((entry) => entry.provider), ...profiles])]
}

/** Every harness Mako knows, in Mako's own order. */
export function knownHarnessOrder(): string[] {
  return knownHarnesses(Object.keys(providerStore.get().profiles), threadsStore.get().descriptors)
}

export function useHarnessOrder(): string[] {
  const profiles = useProviders((state) => Object.keys(state.profiles), shallowEqual)
  const descriptors = useThreads((state) => state.descriptors)
  const order = saved.useValue()
  return harnessOrder(order, knownHarnesses(profiles, descriptors))
}

/** Save a new order; Mako's own is saved as none, so later defaults still reach it. */
export function saveHarnessOrder(order: string[], scope: PreferenceScope): Promise<void> {
  const known = knownHarnessOrder()
  const next = isDefaultOrder(order, known) ? [] : order
  // An initial read that hasn't returned yet predates this choice.
  loading = loaded
  return saved.save(next, scope, (owner) => getMako().saveHarnessOrder(next, owner))
}

export const subscribeHarnessOrder = saved.subscribe
