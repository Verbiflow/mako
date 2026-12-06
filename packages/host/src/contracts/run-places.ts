import { deviceFamily, deviceHealth, needsMakoUpdate, runPlace, type DeviceFamily, type DeviceRecord, type RunPlace } from "./account-devices.js"

/**
 * The places a new Thread can start, as every client lists them: the desk's place picker and a browser's or a phone's
 * sheet read this one list, so a place never reads as choosable on one and not on another. Nothing here asks the
 * cloud: it reads what the account's devices and list already hold.
 */

/** The key of the device a list is drawn on, when that's one that runs Threads (a Mac's desk). */
export const HERE_PLACE = "here"
/** The key of the cloud. */
export const CLOUD_PLACE = "cloud"

/**
 * Why a place can't take a Thread now, as the account says it today: quiet since a time (asleep and off are told apart
 * once the account tells them apart), never connected since it joined, or a Mako older than this build works with.
 */
export type PlaceStop = { kind: "quiet"; since: number } | { kind: "never" } | { kind: "update" }

/** One place a list offers. `key` is `HERE_PLACE`, `CLOUD_PLACE`, or the device's ID. */
export type Place =
  | { kind: "here"; key: typeof HERE_PLACE; name: string; mark: RunPlace }
  | { kind: "device"; key: string; deviceId: string; name: string; family: Extract<DeviceFamily, "mac" | "machine">; mark: RunPlace; usedAt: number; stop?: PlaceStop }
  | { kind: "cloud"; key: typeof CLOUD_PLACE; name: string; mark: RunPlace }

/** What a list is read from: the account's devices, and its word on each. */
export interface PlaceFacts {
  devices: readonly DeviceRecord[]
  /**
   * The device the list is drawn on, where that's one that runs Threads: listed first as `here` ("This Mac"), never as
   * one of the others. A browser or a phone runs nothing, so leaves it out.
   */
  current?: string | undefined
  /** What the device the list is drawn on is called first in it. */
  hereName?: string
  /** The account's word that a device is quiet, since when (its `device-quiet`), where the list hears it. */
  quiet?: ReadonlyMap<string, string>
  /** Devices heard from on a list that's current: there, whatever their record last wrote. */
  heard?: ReadonlySet<string>
  /** When the person last worked on each device, in ms since the epoch: the most recent first among those online. */
  used?: ReadonlyMap<string, number>
  /** The account has the cloud: listed last. */
  cloud: boolean
  now: number
}

/** The family of a device that runs Threads, a Mac or a machine of the person's own; a browser or a terminal is a client, never a place. */
function threadFamily(kind: string): "mac" | "machine" | undefined {
  const family = deviceFamily(kind)
  return family === "mac" || family === "machine" ? family : undefined
}

/**
 * The places, in the order every client lists them: the device the list is drawn on first, then the account's other
 * devices that run Threads (Macs and machines of the person's own), those that can take one first and the most
 * recently used first among each, then the cloud when the account has it.
 */
export function placeList(facts: PlaceFacts): Place[] {
  const here = facts.current === undefined ? undefined : facts.devices.find((device) => device.id === facts.current)
  const others: Array<Extract<Place, { kind: "device" }>> = []
  for (const device of facts.devices) {
    const family = threadFamily(device.kind)
    if (device.id === facts.current || !family) continue
    const place: Extract<Place, { kind: "device" }> = { kind: "device", key: device.id, deviceId: device.id, name: device.name, family, mark: runPlace(false, device.kind), usedAt: facts.used?.get(device.id) ?? 0 }
    const stop = placeStop(device, facts)
    if (stop) place.stop = stop
    others.push(place)
  }
  others.sort((left, right) => Number(left.stop !== undefined) - Number(right.stop !== undefined) || right.usedAt - left.usedAt || left.name.localeCompare(right.name))
  const list: Place[] = []
  if (here) list.push({ kind: "here", key: HERE_PLACE, name: facts.hereName ?? "This device", mark: runPlace(false, here.kind) })
  list.push(...others)
  if (facts.cloud) list.push({ kind: "cloud", key: CLOUD_PLACE, name: "Cloud", mark: "cloud" })
  return list
}

/** What keeps a device from taking a Thread now: its Mako behind first (it can't, awake or not), then its health. */
function placeStop(device: DeviceRecord, facts: PlaceFacts): PlaceStop | undefined {
  if (needsMakoUpdate(device.appVersion)) return { kind: "update" }
  const health = deviceHealth(device, { current: false, quietSince: facts.quiet?.get(device.id), heard: facts.heard?.has(device.id) ?? false, now: facts.now })
  if (health.state === "online") return undefined
  return health.state === "never" ? { kind: "never" } : { kind: "quiet", since: health.since }
}

/** Whether a Thread can start there now. */
export function choosable(place: Place): boolean {
  return place.kind !== "device" || place.stop === undefined
}

/**
 * A place's state as its row says it under its name: "Online", "Asleep or off since 2:14 PM" (the day too once it
 * isn't today's), "Never connected", "Needs Mako's update". Nothing for the device the list is drawn on, or the cloud,
 * whose rows say what a start there does instead.
 */
export function placeLine(place: Place, now: number): string | undefined {
  if (place.kind !== "device") return undefined
  const stop = place.stop
  if (!stop) return "Online"
  if (stop.kind === "update") return "Needs Mako's update"
  if (stop.kind === "never") return "Never connected"
  return `Asleep or off since ${sinceWords(stop.since, now)}`
}

/** "2:14 PM" today, "Dec 4, 2:14 PM" before, with the year once it isn't this one's. */
function sinceWords(since: number, now: number): string {
  const at = new Date(since)
  const today = new Date(now)
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  if (at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate()) return time
  const day = at.toLocaleDateString(undefined, { month: "short", day: "numeric", year: at.getFullYear() === today.getFullYear() ? undefined : "numeric" })
  return `${day}, ${time}`
}

/** Why a project can't start on another device: it has no remote there to clone. */
export function noRemoteLine(name: string): string {
  return `This project has no remote ${name} can clone`
}

/**
 * The place a start goes to unless the person picks: the one they last chose while it can still take one, else the
 * first that can.
 */
export function defaultPlace(all: readonly Place[], last: string | undefined): Place | undefined {
  const remembered = last ? all.find((place) => place.key === last && choosable(place)) : undefined
  return remembered ?? all.find(choosable)
}
