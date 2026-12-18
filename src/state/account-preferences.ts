import type { PreferenceSnapshot } from "@mako/host/contracts/preferences"
import { getMako, hasBridge } from "@/lib/bridge"
import { FOLLOWED, followedDefault, restoreLocalPaths, prefsStore, setPref } from "@/state/prefs"
import { preferenceScope } from "./preference"
import { applyProjectOrder } from "@/state/project-order"
import { applyProjectIcons } from "@/state/repo-avatars"
import { applyModelOrder } from "@/state/model-order"
import { applyUsagePrices } from "@/state/usage-prices"
import { applyCloudSpend } from "@/state/cloud-spend"
import { applyHarnessOrder } from "@/state/harness-order"
import { noteAgentAppearance, undoneAppearance } from "@/state/appearance"

/** Undo of an agent's change of palette: what was in effect before it, as the person's own choice. */
export function undoAppearance(): void {
  const appearance = prefsStore.get().appearance
  if (appearance?.by) setPref("appearance", undoneAppearance(appearance))
}

/**
 * The preferences that follow the person's account (`contracts/preferences.ts`) as this window shows them. The host
 * keeps them for the account; this window applies what it says and hands it the person's changes: the theme, the
 * keyboard's chords and each harness's model defaults, chosen here, are every window's and every Mac's, the web app's
 * and the phone's too, and so are the order the rail's projects were dragged to and the Apexes' folders.
 */

let following = false
let latest = 0
const last = new Map<string, string>()

/** Every host answer is a full snapshot. Missing keys revert to defaults without sending them back as edits. */
export function applyPreferences(values: PreferenceSnapshot): void {
  latest++
  const scope = values.localScope
  const previous = preferenceScope.get()
  const switched = !previous.generation || scope !== previous.localScope
  if (switched) preferenceScope.set({ localScope: scope, generation: previous.generation + 1 })
  applyProjectIcons(values["rail.projectIcons"])
  applyHarnessOrder(values.harnessOrder)
  applyModelOrder(values["models.order"])
  applyUsagePrices(values["usage.prices"])
  applyCloudSpend(values["cloud.dailySpendCents"])
  const before = prefsStore.get()
  prefsStore.batch(() => {
    if (switched) restoreLocalPaths(scope)
    const local = prefsStore.get().localProjectOrder
    applyProjectOrder(local.length ? local : values["rail.projectSlots"] !== undefined ? undefined : values["rail.projectOrder"])
    for (const [name, key] of FOLLOWED) {
      const value = values[name] ?? followedDefault(key, scope === "local")
      const next = JSON.stringify(value)
      last.set(name, next)
      if (next !== JSON.stringify(before[key])) setPref(key, value)
    }
  })
  if (values.appearance) noteAgentAppearance(before.appearance, values.appearance, undoAppearance)
}

export async function loadPreferences(): Promise<void> {
  if (!hasBridge()) return
  const mako = getMako()
  // A reconnect can start another read before the previous host has replied.
  const at = ++latest
  const values = await mako.preferences()
  if (latest === at) applyPreferences(values)
  if (following || !last.size) return
  following = true
  prefsStore.subscribe(() => {
    for (const [name, key] of FOLLOWED) {
      const value = prefsStore.get()[key]
      const next = JSON.stringify(value)
      if (next === last.get(name)) continue
      last.set(name, next)
      // The host announces changes synchronously. A delayed reply can belong to an earlier enrollment.
      void getMako().setPreference(name, value, preferenceScope.get().localScope).catch(() => {})
    }
  })
}
