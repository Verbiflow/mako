import type { SessionSettings } from "@mako/sessions/settings"
import type { FinChoicesReading, FinPolicy, RoleRules, RunOut } from "@mako/host/contracts/fin-tuning"
import { getMako } from "@/lib/bridge"
import { quietly } from "@/lib/quiet-retry"
import { createHook, createStore } from "./store"

/**
 * Settings › Models as the host keeps it (`mako:fin-defaults`): the person's
 * model for each harness's Fins, the model they last used on each, and how
 * many Fins run at once. The
 * host decides what a Fin runs on from it; a window only shows and changes it.
 */
const store = createStore<{ reading: FinChoicesReading | undefined; failed: boolean }>({ reading: undefined, failed: false })
export const useFinDefaults = createHook(store)
export const finDefaultsStore = store

let latestRead = 0
export function loadFinDefaults(): Promise<void> {
  const read = ++latestRead
  const before = store.get()
  const current = () => read === latestRead && store.get() === before
  return getMako()
    .finDefaults()
    .then((reading) => { if (current()) store.set({ reading, failed: false }) })
    .catch(() => { if (current()) store.set({ failed: true }) })
}

/** A newer host reading may belong to a different sign-in. Never retry an account edit or undo that reading. */
async function saveReading(before: FinChoicesReading | undefined, save: () => Promise<FinChoicesReading>): Promise<void> {
  const pending = store.get()
  try {
    const reading = await save()
    if (pending === store.get()) store.set({ reading })
  } catch (error) {
    if (pending === store.get()) store.set({ reading: before })
    throw error
  }
}

/** Fins on `harness` run on `settings`, or with null, on what the person uses there. Shown at once, put back if the host refuses. */
export async function chooseFinDefault(harness: string, settings: SessionSettings | null): Promise<void> {
  const before = store.get().reading
  if (before) {
    const chosen = { ...before.chosen }
    if (settings) chosen[harness] = settings
    else delete chosen[harness]
    store.set({ reading: { ...before, chosen } })
  }
  await saveReading(before, () => getMako().chooseFinDefault(harness, settings))
}

/** When a plan runs out mid-work: shown at once, put back if the host refuses. */
export async function chooseRunOut(choice: RunOut): Promise<void> {
  const before = store.get().reading
  if (before) store.set({ reading: { ...before, onRunOut: choice, onRunOutChosen: true } })
  await saveReading(before, () => getMako().chooseRunOut(choice))
}

/** The person's standing rules for one role, saved alone: shown at once, put back if the host refuses them. */
export async function saveRoleRules(role: RoleRules, text: string): Promise<void> {
  const before = store.get().reading
  if (before) store.set({ reading: { ...before, policy: { ...before.policy, [role]: text || undefined } } })
  await saveReading(before, () => getMako().saveRoleRules(role, text))
}

/** The person's rules, saved whole: shown at once, put back if the host refuses them. */
export async function saveFinPolicy(policy: FinPolicy): Promise<void> {
  const before = store.get().reading
  if (before) store.set({ reading: { ...before, policy } })
  await saveReading(before, () => getMako().saveFinPolicy(policy))
}

/** This Mac's own number of Fins at once, or with null its capacity (Auto): shown at once, put back if the host refuses it. */
export async function setFinLimit(limit: number | null): Promise<void> {
  const before = store.get().reading
  if (before) {
    const next = { ...before }
    if (limit === null) delete next.limit
    else next.limit = limit
    store.set({ reading: next })
  }
  await saveReading(before, () => quietly("Fin limit", () => getMako().setFinLimit(limit)))
}

/** The person's Fins at once across every place: shown at once, put back if the host refuses it. */
export async function setFinCeiling(ceiling: number): Promise<void> {
  const before = store.get().reading
  if (before) store.set({ reading: { ...before, ceiling } })
  await saveReading(before, () => getMako().setFinCeiling(ceiling))
}
