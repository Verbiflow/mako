import { useMemo } from "react"
import { toast } from "sonner"
import { modelByIdentity } from "@mako/sessions/settings"
import {
  harnessesOf,
  modelOrder,
  movedEntry,
  sameEntry,
  savedModelOrder,
  SHORTCUT_SLOTS,
  withPin,
  withPins,
  type ModelEntry,
} from "@mako/host/contracts/model-order"
import { getMako } from "@/lib/bridge"
import type { HarnessProfile } from "@/lib/types"
import { chooseComposerModel, currentSettingsTarget, harnessDefaults } from "@/state/composer-settings"
import { currentHarnessOrder, loadHarnessOrder, knownHarnessOrder, saveHarnessOrder, useHarnessOrder } from "@/state/harness-order"
import { prefsStore, setPref } from "@/state/prefs"
import { profileUnread, providerProfileKey, providerStore, providers, useProviders } from "@/state/providers"
import { createHook, createStore } from "@/state/store"
import { threadsStore } from "@/state/thread-store"

export type { ModelEntry } from "@mako/host/contracts/model-order"

/**
 * Your models (`contracts/model-order.ts`) as this window shows them: each signed-in harness's default, the models the
 * person pinned, in the one order Mako picks harnesses, moves work on when a plan runs out, and the composer's picker
 * lists them. The rows of a harness that isn't signed in wait, out of sight, in their place.
 */
const saved = createStore<{ list: ModelEntry[] | undefined; read: boolean }>({ list: undefined, read: false })
const useSaved = createHook(saved)

/** What the account says the list is (`models.order`), as each read of the preferences says it. */
export function applyModelOrder(list: readonly ModelEntry[] | undefined): void {
  const next = list?.map((entry) => ({ ...entry }))
  if (!saved.get().read || JSON.stringify(next) !== JSON.stringify(saved.get().list)) saved.set({ list: next, read: true })
  void mergeLoadout()
}

export function currentModelOrder(): ModelEntry[] {
  return modelOrder(saved.get().list, currentHarnessOrder())
}

export function useModelOrder(): ModelEntry[] {
  const list = useSaved((state) => state.list)
  const order = useHarnessOrder()
  return useMemo(() => modelOrder(list, order), [list, order])
}

/** A row the person sees: its place in the whole list, and its chord, 1 to 5, for the first five. */
export interface ModelRow {
  entry: ModelEntry
  index: number
  slot: number | undefined
}

/** Signed in, or still being asked: a slow start never hides a row, and neither does a listing that failed. */
function shown(profile: HarnessProfile | undefined): boolean {
  return Boolean(profile && (profile.pending || profile.available || profile.listingFailed))
}

export function modelRows(list: readonly ModelEntry[], profiles: Record<string, HarnessProfile>): ModelRow[] {
  const rows: ModelRow[] = []
  for (const [index, entry] of list.entries()) {
    if (!shown(profiles[entry.harness])) continue
    rows.push({ entry, index, slot: rows.length < SHORTCUT_SLOTS ? rows.length + 1 : undefined })
  }
  return rows
}

export function useModelRows(): ModelRow[] {
  const list = useModelOrder()
  const profiles = useProviders((state) => state.profiles)
  return useMemo(() => modelRows(list, profiles), [list, profiles])
}

/** The harnesses with a row that isn't shown: installed or known, but not signed in. */
export function hiddenHarnesses(list: readonly ModelEntry[], profiles: Record<string, HarnessProfile>): string[] {
  return harnessesOf(list).filter((harness) => profiles[harness] && !shown(profiles[harness]))
}

/** The model a row runs: its pinned one, or what its harness starts new conversations on. */
export function entryModel(entry: ModelEntry, profile: HarnessProfile | undefined): string | undefined {
  if (entry.model !== undefined) return entry.model
  const { resolved, model } = harnessDefaults(entry.harness, profile, prefsStore.get().providerSettings[entry.harness])
  return model?.id ?? (resolved.model.kind === "known" ? String(resolved.model.value) : undefined)
}

export type RowAvailability =
  | { kind: "loading"; label: string; reason: string }
  /** `retry`: signed in, and its models didn't load; asking again is the one thing to do. */
  | { kind: "unavailable"; label: string; reason: string; retry?: true }
  /** `model`: none where the harness starts on its own default and hasn't said which. */
  | { kind: "ready"; label: string; model: string | undefined }

export function rowAvailability(entry: ModelEntry, profile: HarnessProfile | undefined): RowAvailability {
  const id = entryModel(entry, profile)
  if (!profile || profileUnread(profile)) return { kind: "loading", label: entry.model ?? "Default", reason: "Checking model availability…" }
  const model = modelByIdentity(profile.models, id)
  const label = model?.label ?? id ?? "Its own default"
  // A catalog whose defaults went unreported still sends, so it still switches.
  if (!profile.available && profile.listingFailed) return { kind: "unavailable", label, reason: `Its models didn't load. ${profile.error ?? ""}`.trim(), retry: true }
  if (!profile.available) return { kind: "unavailable", label, reason: profile.error ?? "Not signed in." }
  if (entry.model !== undefined && !model) return { kind: "unavailable", label, reason: "No longer offered. Choose another model or remove this one." }
  if (model?.unavailable) return { kind: "unavailable", label, reason: model.unavailable }
  // A native variant is a valid saved choice; it keeps its tuning identity.
  return { kind: "ready", label, model: entry.model ?? model?.id ?? id }
}

/** The menu and the chord both check the current workspace's catalog before changing anything. */
export function readyModel(entry: ModelEntry, cwd: string): { model: string | undefined } | undefined {
  const state = providerStore.get()
  const profile = state.contexts[providerProfileKey(entry.harness, cwd)] ?? state.profiles[entry.harness]
  const availability = rowAvailability(entry, profile)
  if (availability.kind === "ready") return { model: availability.model }
  if (availability.kind === "loading") void providers.load(entry.harness, false, cwd).catch(() => {})
  toast(availability.label, { description: availability.reason })
  return undefined
}

/**
 * Saves `list`: the harness order beside it, which every build reads, and the whole list while a row is pinned. In
 * effect here at once; put back as it was if the host refuses it.
 */
export async function saveModelOrder(list: readonly ModelEntry[]): Promise<void> {
  const before = saved.get()
  const { harnessOrder, models } = savedModelOrder(list, knownHarnessOrder())
  saved.set({ list: models ?? undefined, read: before.read })
  try {
    await Promise.all([saveHarnessOrder(harnessOrder ?? []), getMako().setPreference("models.order", models)])
  } catch (error) {
    saved.set(before)
    throw error
  }
}

function saving(list: readonly ModelEntry[]): void {
  void saveModelOrder(list).catch((error: Error) => toast.error("Your models weren't saved", { description: error.message }))
}

/** Whether `model` is in the list: pinned, or its harness's default. */
export function listedModel(list: readonly ModelEntry[], harness: string, model: string): "pinned" | "default" | undefined {
  if (list.some((entry) => sameEntry(entry, { harness, model }))) return "pinned"
  const profile = providerStore.get().profiles[harness]
  return entryModel({ harness }, profile) === model ? "default" : undefined
}

/** The picker's pin: the model lands at the end of the list, once. */
export function pinModel(harness: string, model: string): void {
  const list = currentModelOrder()
  if (listedModel(list, harness, model)) return
  saving(withPin(list, { harness, model }))
}

export function unpinModel(entry: ModelEntry): void {
  if (entry.model === undefined) return
  saving(currentModelOrder().filter((held) => !sameEntry(held, entry)))
}

/** A pinned row's model changed in place; a model already listed is the row it's in. */
export function changePinnedModel(entry: ModelEntry, model: string): void {
  if (entry.model === undefined || entry.model === model) return
  const list = currentModelOrder()
  if (listedModel(list, entry.harness, model)) {
    saving(list.filter((held) => !sameEntry(held, entry)))
    return
  }
  saving(list.map((held) => (sameEntry(held, entry) ? { harness: entry.harness, model } : held)))
}

/** The row at `from` dropped at `to`, places in the whole list. */
export function moveModel(from: number, to: number): void {
  saving(movedEntry(currentModelOrder(), from, to))
}

/**
 * ⌃⌘1–5 takes the row in that place. On the composer's harness it's a model choice; on another, it moves the
 * composer's next conversation there. An open conversation never changes harness silently.
 */
export function applyModelSlot(slot: number): void {
  const row = modelRows(currentModelOrder(), providerStore.get().profiles).find((each) => each.slot === slot)
  if (!row) return
  const { entry } = row
  const target = currentSettingsTarget()
  const ready = readyModel(entry, target.cwd)
  if (!ready) return
  const label = rowAvailability(entry, providerStore.get().profiles[entry.harness]).label
  if (entry.harness === target.harness) {
    if (ready.model) chooseComposerModel(target, ready.model)
    toast(`Model: ${label}`)
    return
  }
  if (target.kind !== "new") {
    toast(`${label} applies to a new conversation`, { description: "This conversation keeps its harness." })
    return
  }
  setPref("composerHarness", entry.harness)
  if (ready.model) chooseComposerModel({ kind: "new", harness: entry.harness, cwd: target.cwd }, ready.model)
  toast(`Model: ${label}`)
}

let merging = false

/**
 * A window's loadout from before this list (`Prefs.modelLoadout`), merged in once the account's list and the harness
 * order are read: each model the person pinned there lands after its harness's first row, so the order they chose
 * stays. The loadout is cleared only once the host kept the merge.
 */
async function mergeLoadout(): Promise<void> {
  const pins = prefsStore.get().modelLoadout
  if (merging || !pins.length || !saved.get().read) return
  merging = true
  try {
    await loadHarnessOrder()
    if (!currentHarnessOrder().length) await known()
    const list = currentModelOrder()
    const profiles = providerStore.get().profiles
    const merged = withPins(list, pins, (pin) => entryModel({ harness: pin.harness }, profiles[pin.harness]) === pin.model)
    if (JSON.stringify(merged) !== JSON.stringify(list)) await saveModelOrder(merged)
    setPref("modelLoadout", [])
  } catch {
    // Kept for the next launch: a fixture desk refuses the write, and a host that went away is asked again.
  } finally {
    merging = false
  }
}

/** Until the host has said which harnesses it knows. */
function known(): Promise<void> {
  return new Promise((done) => {
    const check = () => {
      if (!currentHarnessOrder().length) return
      stops.forEach((stop) => stop())
      done()
    }
    const stops = [threadsStore.subscribe(check), providerStore.subscribe(check)]
    check()
  })
}
