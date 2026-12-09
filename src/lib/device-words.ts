import { localWords } from "@mako/protocol/computer-words"
import { deviceFamily, JOIN_WAIT_MS, type DeviceRecord, type DeviceRuns, type JoinedDevice } from "@mako/host/contracts/account-devices"
import { finsWord } from "@mako/host/contracts/agents"

/*
 * What Settings › Devices & sync › Devices says of a device and of a machine being added, apart from the component
 * (`devices.tsx`), so `test-account-devices-pane.tsx` checks the words and rules without a window.
 */

/** Every device of the account, this one first, then by when each was last seen, newest first. */
export function orderDevices<Device extends Pick<DeviceRecord, "id" | "lastSeenAt">>(devices: readonly Device[], current: string | undefined): Device[] {
  return [...devices].sort((left, right) => (left.id === current ? -1 : right.id === current ? 1 : (right.lastSeenAt ?? "").localeCompare(left.lastSeenAt ?? "")))
}

/** A place as the cloud read it, in words: "Frankfurt, Germany"; empty when it couldn't say. */
export function placeWords(from: { city: string | null; country: string | null } | null | undefined): string {
  if (!from) return ""
  let country = from.country
  try {
    if (country) country = new Intl.DisplayNames(undefined, { type: "region" }).of(country) ?? country
  } catch {
    // A code the runtime doesn't know is shown as it came.
  }
  return [from.city, country].filter(Boolean).join(", ")
}

/**
 * How a device came to be signed in as you, in one line: when, from where (as the cloud read its address, never the
 * address), and how. "Joined Oct 21 from San Jose, United States, through the browser". Where is left out for a
 * device that joined before the cloud kept it.
 */
export function joinedLine(device: Pick<DeviceRecord, "createdAt" | "enrolledFrom" | "enrolledBy">): string | undefined {
  if (!device.createdAt) return undefined
  const at = new Date(device.createdAt)
  const when = at.toLocaleDateString(undefined, { month: "short", day: "numeric", year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })
  const place = placeWords(device.enrolledFrom ?? null)
  const how = device.enrolledBy === undefined ? "" : device.enrolledBy === "browser" ? ", through the browser" : ", with a code you approved"
  return `Joined ${when}${place ? ` from ${place}` : ""}${how}`
}

/** "2 Threads · 1 Fin", or nothing where nothing runs there that this window knows of. */
export function runsWords(runs: DeviceRuns | undefined): string | undefined {
  if (!runs || (!runs.threads && !runs.fins)) return undefined
  return [runs.threads ? `${runs.threads} Thread${runs.threads === 1 ? "" : "s"}` : undefined, runs.fins ? finsWord(runs.fins) : undefined].filter(Boolean).join(" · ")
}

/**
 * What removing a device stops, said before it's removed: its sign-in at once; its Threads for every other device,
 * which stay on the device itself; and its Fins' way to their Apex.
 */
export function removalWords(device: Pick<DeviceRecord, "name" | "kind">, runs: DeviceRuns | undefined): string {
  const parts = [`${device.name} is signed out within seconds and can't be reached until it joins again.`]
  if (runs?.threads) parts.push(`Its ${runs.threads === 1 ? "Thread leaves" : `${runs.threads} Threads leave`} your other devices and ${runs.threads === 1 ? "stays" : "stay"} on ${device.name}.`)
  if (runs?.fins) parts.push(`Its ${finsWord(runs.fins)} can't report until then.`)
  // A machine this Mac set up over SSH has Mako taken off it as well (`MachineSetups.uninstall`).
  if (deviceFamily(device.kind) === "machine") parts.push(localWords("If this Mac set it up, Mako comes off it too, and Mako's sign-ins, keys and settings there are deleted. Its Threads' history stays."))
  return parts.join(" ")
}

/** The line under the list: how Remove works where there's another device to remove, else what a machine is for. */
export function devicesNote(removable: boolean): string {
  return removable
    ? "Remove signs a device out of your account within seconds, wherever it is. To take its key off your trusted devices while it stays signed in, revoke it under Trusted devices."
    : "Add a machine of your own, and Threads can run there while you watch and steer them from here."
}

/** Add a machine, open: the join heard last before it opened, the devices there then, and when its wait began. */
export interface MachineAdding {
  before: number | undefined
  known: ReadonlySet<string>
  since: number
}

/**
 * The machine Add a machine turns into: one heard joining after it opened (late included), not a device it already
 * listed, and one that joined with a code, not a browser signing in.
 */
export function joinedWhileAdding(adding: MachineAdding | undefined, joined: JoinedDevice | undefined): JoinedDevice | undefined {
  return adding && joined && joined.at !== adding.before && !adding.known.has(joined.id) && joined.enrolledBy === "device-code" ? joined : undefined
}

/** Whether Add a machine has waited past a code's life with no machine, so it stops saying it waits. */
export function joinWaitLapsed(adding: MachineAdding | undefined, now: number): boolean {
  return adding !== undefined && now - adding.since >= JOIN_WAIT_MS
}
