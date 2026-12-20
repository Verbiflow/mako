import { agentOrder, harnessesByRecency } from "@mako/host/contracts/agent-order"
import type { ThreadWorktrees } from "@mako/host/contracts/thread-worktrees"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { z } from "zod"
import { DeviceProjects, setUpOf, type StartProject } from "./device-projects"
export type { StartProject } from "./device-projects"
import type { AccountListState } from "./account-list"
import type { Catalog, OfferedHarness } from "./start"
import { choosable, CLOUD_PLACE, defaultPlace, placeList, type Place } from "@mako/host/contracts/run-places"
import { typedRepository } from "./account"
import { deviceReadings } from "./device-readings"

/**
 * Where a new Thread can run, from a phone or a browser: one of the account's devices that run Threads (its Macs and
 * the person's own Linux machines), by name, or the cloud, as every client lists them (`placeList`). The browser itself
 * runs nothing, so "here" is never offered; a device that's asleep, off or behind on Mako is listed, and can't be
 * chosen.
 */
export type { Place } from "@mako/host/contracts/run-places"
export type DevicePlace = Extract<Place, { kind: "device" }>

/** A place as the phone keeps it: a device by its ID, or the cloud. */
export type PlaceKey = string
export { CLOUD_PLACE }

export function placeKey(place: Place): PlaceKey {
  return place.key
}

type ListParts = Pick<AccountListState, "rows" | "devices" | "quiet" | "phase" | "asOf"> & Partial<Pick<AccountListState, "quietWhy">>

/** The account's computers: the devices that run Threads, its Macs and the machines of the person's own (not browsers or terminals). */
export function computerCount(list: Pick<AccountListState, "devices">): number {
  let count = 0
  for (const device of list.devices.values()) if (device.kind === "desktop" || device.kind === "runtime") count++
  return count
}

/**
 * Where a Thread can start: the account's devices that can take one, most recently worked on first, then those that
 * can't, then the cloud when the account has it. A device's state is the account's word on it (quiet since a time,
 * and why where it said), else what the list hears of it while it's current, else its own record (`deviceHealth`).
 */
export function places(list: ListParts, cloud: boolean, now = Date.now()): Place[] {
  const used = new Map<string, number>()
  for (const row of list.rows) if (row.runsOn.kind === "device") used.set(row.runsOn.deviceId, Math.max(used.get(row.runsOn.deviceId) ?? 0, Date.parse(row.activityAt)))
  return placeList({ devices: [...list.devices.values()], quiet: list.quiet, ...list.quietWhy && { why: list.quietWhy }, heard: deviceReadings(list, now).heard, used, cloud, now })
}

/** Whether a Thread can start there now: the cloud always can; a device while it's online and its Mako is current. */
export function startable(place: Place): boolean {
  return choosable(place)
}

/** The account's Macs that can answer now, the most recently used first: what reads a Mac's settings from here. */
export function awakeMacs(list: ListParts): DevicePlace[] {
  return places(list, false).filter((place): place is DevicePlace => place.kind === "device" && place.family === "mac" && choosable(place))
}

/**
 * Where a new Thread starts unless the person picks: the place they last started from on this phone, while it can
 * still start one; else the device they worked on most recently, if it can; else the cloud.
 */
export { defaultPlace }

/** The projects of the single device chosen for a new Apex. */
export function macProjects(rows: readonly ListedSession[], deviceId: string, worktrees: ThreadWorktrees | undefined): StartProject[] {
  return new DeviceProjects().read(rows, worktrees && new Map([[deviceId, worktrees]])).filter((each) => each.device === deviceId)
}

/**
 * The harnesses a Thread is offered with, in the order the desk offers them: the ones used most recently on the
 * account first, then the person's order, of those signed in there (`agentOrder`, the desk's own).
 */
export function harnessOrder(rows: readonly ListedSession[], signedIn: readonly string[], order: readonly string[]): string[] {
  return agentOrder({ signedIn, order, recent: harnessesByRecency(rows.map((row) => ({ harness: row.harness, updatedAt: row.activityAt }))) })
}

/** Once a draft has a project, a list update can never redirect it. A null
 * choice means the destination changed and needs a fresh choice. */
export function draftProject(projects: readonly StartProject[] | undefined, picked: string | null | undefined, remembered?: string): string | undefined {
  if (picked === undefined) return projects?.find((each) => each.id === remembered)?.id
  if (!picked) return undefined
  if (projects?.some((each) => each.id === picked)) return picked
  return (picked.startsWith("https://github.com/") && typedRepository(picked)) || setUpOf(picked) ? picked : undefined
}

/** What a phone remembers of its starts, per place: the project and the harness and model last started there. */
const StartMemorySchema = z.object({
  place: z.string().optional(),
  loadouts: z.record(z.string(), z.object({ project: z.string().optional(), harness: z.string().optional(), model: z.string().optional() })).default({}),
})
export type StartMemory = z.infer<typeof StartMemorySchema>
// The old unscoped key may hold another account's project paths. Never adopt it.
const startKey = (account: string) => `mako:web:start:${account}`

export function readStartMemory(account: string): StartMemory {
  try {
    return StartMemorySchema.parse(JSON.parse(localStorage.getItem(startKey(account)) ?? "{}"))
  } catch {
    return StartMemorySchema.parse({})
  }
}

/** A start, remembered: its place becomes the default, and its project and loadout the defaults there. */
export function rememberStart(account: string, place: PlaceKey, loadout: { project: string; harness: string; model: string | undefined }): void {
  const memory = readStartMemory(account)
  memory.place = place
  const kept: StartMemory["loadouts"][string] = { project: loadout.project, harness: loadout.harness }
  if (loadout.model) kept.model = loadout.model
  memory.loadouts[place] = kept
  try {
    localStorage.setItem(startKey(account), JSON.stringify(memory))
  } catch {
    // The Thread already started. Refused storage only loses the next default.
  }
}

/** A place's harnesses, signed-in first, in the desk's own order (`agentOrder`: recent on the account, then the person's). */
export function orderedHarnesses(catalog: Catalog, rows: readonly ListedSession[]): OfferedHarness[] {
  const order = harnessOrder(rows, catalog.harnesses.filter((each) => each.available || each.pending).map((each) => each.harness), catalog.order)
  const rank = (harness: string) => {
    const at = order.indexOf(harness)
    return at === -1 ? order.length + catalog.order.indexOf(harness) : at
  }
  return [...catalog.harnesses].sort((left, right) => rank(left.harness) - rank(right.harness))
}

/** A folder can belong to several computers. A routed start then needs a destination choice. */
export function projectPlace(rows: readonly ListedSession[], folder: string): PlaceKey | undefined {
  let place: PlaceKey | undefined
  for (const row of rows) {
    if (row.folder !== folder && row.project?.folder !== folder) continue
    const next = row.runsOn.kind === "cloud" ? CLOUD_PLACE : row.runsOn.deviceId
    if (place && place !== next) return undefined
    place = next
  }
  return place
}

/**
 * The Mac a new Apex in `folder` is made on: one of the person's devices that runs a Thread there, one that's awake
 * before one that's quiet, then the one worked in last. Undefined when none does.
 */
export function macOfFolder(rows: readonly ListedSession[], quiet: ReadonlyMap<string, unknown>, folder: string): string | undefined {
  let best: { mac: string; awake: boolean; at: string } | undefined
  for (const row of rows) {
    if (row.runsOn.kind !== "device" || (row.folder !== folder && row.project?.folder !== folder)) continue
    const here = { mac: row.runsOn.deviceId, awake: !quiet.has(row.runsOn.deviceId), at: row.activityAt }
    if (!best || (here.awake && !best.awake) || (here.awake === best.awake && here.at > best.at)) best = here
  }
  return best?.mac
}
