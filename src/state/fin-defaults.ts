import type { SessionSettings } from "@mako/sessions/settings"
import type { FinChoicesReading, FinPolicy, RoleRules, RunOut } from "@mako/host/contracts/fin-tuning"
import { getMako } from "@/lib/bridge"
import { quietly } from "@/lib/quiet-retry"
import { preferenceScope, type PreferenceScope } from "./preference"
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

/** Apply a draft only for its original owner. A newer host reading supersedes its reply or rollback. */
async function saveReading(
  scope: PreferenceScope,
  preview: (before: FinChoicesReading) => FinChoicesReading,
  save: () => Promise<FinChoicesReading>
): Promise<void> {
  if (scope !== preferenceScope.get()) return
  const before = store.get().reading
  if (before) store.set({ reading: preview(before) })
  if (scope !== preferenceScope.get()) return
  const pending = store.get()
  const current = () => scope === preferenceScope.get() && pending === store.get()
  try {
    const reading = await save()
    if (current()) store.set({ reading })
  } catch (error) {
    if (current()) store.set({ reading: before })
    throw error
  }
}

/** Fins on `harness` run on `settings`, or with null, on what the person uses there. */
export function chooseFinDefault(harness: string, settings: SessionSettings | null, scope = preferenceScope.get()): Promise<void> {
  return saveReading(scope, (before) => {
    const chosen = { ...before.chosen }
    if (settings) chosen[harness] = settings
    else delete chosen[harness]
    return { ...before, chosen }
  }, () => getMako().chooseFinDefault(harness, settings, scope.localScope))
}

export function chooseRunOut(choice: RunOut, scope = preferenceScope.get()): Promise<void> {
  return saveReading(scope, (before) => ({ ...before, onRunOut: choice, onRunOutChosen: true }), () => getMako().chooseRunOut(choice, scope.localScope))
}

/** Save one role without replacing another role's rules. */
export function saveRoleRules(role: RoleRules, text: string, scope = preferenceScope.get()): Promise<void> {
  return saveReading(scope, (before) => ({
    ...before, policy: { ...before.policy, [role]: text || undefined },
  }), () => getMako().saveRoleRules(role, text, scope.localScope))
}

export function saveFinPolicy(policy: FinPolicy, scope = preferenceScope.get()): Promise<void> {
  return saveReading(scope, (before) => ({ ...before, policy }), () => getMako().saveFinPolicy(policy, scope.localScope))
}

/** The device's own limit can be retried independently of the sign-in. */
export function setFinLimit(limit: number | null): Promise<void> {
  return saveReading(preferenceScope.get(), (before) => {
    const next = { ...before }
    if (limit === null) delete next.limit
    else next.limit = limit
    return next
  }, () => quietly("Fin limit", () => getMako().setFinLimit(limit)))
}

export function setFinCeiling(ceiling: number, scope = preferenceScope.get()): Promise<void> {
  return saveReading(scope, (before) => ({ ...before, ceiling }), () => getMako().setFinCeiling(ceiling, scope.localScope))
}
