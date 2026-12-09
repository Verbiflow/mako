import type { PlaceUpdate } from "@mako/host/contracts/place-update"
import { placeLine, type Place } from "@mako/host/contracts/run-places"
import { localWords } from "@mako/protocol/computer-words"
import { quietFix } from "@/lib/quiet-device"
import type { DeviceWaker } from "@/state/device-wake"

/*
 * What a place picker's row offers for a device that can't take a Thread now (docs/device-network.md, section 4), one
 * set of rules for the desk's picker and the web app's sheet: the action this client can take that brings it back,
 * else what to do on the device, never a row that only says it's stuck. Pure: each client hands in what it can reach.
 */

type DevicePlace = Extract<Place, { kind: "device" }>

/**
 * What brings a device back, by what stops it:
 * - `wake`: asleep, or off without a word: woken from here where something can (`provideDeviceWake`), else on it;
 * - `setup`: a machine this Mac set up over SSH, set up again from this build (updated, its service started, joined
 *   again), `label` its action;
 * - `update`: a Mac on the account's link, asked to update itself (`mako:place-update`);
 * - `there`: only on it, `words` saying what to do there.
 */
export type PlaceFix = { kind: "wake" } | { kind: "setup"; label: string } | { kind: "update"; label: string } | { kind: "there"; words: string }

/** What a client can reach of a device: whether this Mac set it up over SSH, and whether it can ask its updater. */
export interface PlaceReach {
  setUp: boolean
  asksUpdates: boolean
}

/** The fix for a device that can't take a Thread now; undefined for one that can, this Mac and the cloud. */
export function placeFix(place: Place, reach: PlaceReach): PlaceFix | undefined {
  if (place.kind !== "device" || !place.stop) return undefined
  const { name } = place
  const stop = place.stop
  if (stop.kind === "update") {
    if (reach.setUp) return { kind: "setup", label: `Update ${name}` }
    // Quiet as well, it hears nothing over the account until it's back: what brings it back comes first.
    if (stop.quiet) return quietPlaceFix(place, stop.quiet.why, reach)
    if (place.family === "mac" && reach.asksUpdates) return { kind: "update", label: `Update ${name}` }
    return { kind: "there", words: updateThere(place) }
  }
  if (stop.kind === "never") return reach.setUp ? { kind: "setup", label: `Set up ${name} again` } : { kind: "there", words: quietFix(name, "sign-out") }
  return quietPlaceFix(place, stop.why, reach)
}

function quietPlaceFix(place: DevicePlace, why: "sleep" | "quit" | "sign-out" | undefined, reach: PlaceReach): PlaceFix {
  if (why === "sleep") return { kind: "wake" }
  // A machine this Mac set up: its service started again, or joined again, over SSH.
  if (reach.setUp) return { kind: "setup", label: why === "sign-out" ? `Sign ${place.name} in again` : `Start Mako on ${place.name}` }
  if (why === undefined) return { kind: "wake" }
  return { kind: "there", words: quietFix(place.name, why) }
}

/** What updates a device's Mako where nothing here can: a machine is set up again over SSH, a Mac updates itself. */
export function updateThere(place: Pick<DevicePlace, "name" | "family">): string {
  return place.family === "machine"
    ? `Update it from a Mac: Settings › Devices › Add a machine, over SSH to ${place.name}, sets it up again from that Mac's Mako. In a container, start it from the newer image.`
    : `Update Mako on ${place.name}: Settings › Maintenance there.`
}

/** An update asked from here, as it stands: the device's own answer, or a setup of it this Mac runs. */
export type PlaceUpdating =
  | { kind: "asking" }
  | { kind: "self"; update: PlaceUpdate }
  | { kind: "setup"; line: string; step: "working" | "approve" | "failed"; page?: string; run?: string }
  | { kind: "failed"; why: string }

/** What a row reads while an update or setup goes: its line, whether it stopped, and what to do on the device. */
export interface UpdatingLine {
  line: string
  failed?: true
  there?: string
}

/** What a row reads while an update or setup asked from here goes, or what stopped it. */
export function updatingLine(updating: PlaceUpdating, name: string): UpdatingLine {
  if (updating.kind === "asking") return { line: `Asking ${name} for its update…` }
  // What the transport says of a call that didn't arrive is its own (a Thread's reconnecting, a gateway's code): the
  // row says the device didn't answer, and Try again asks again.
  if (updating.kind === "failed") return { line: `${name} didn't answer. Try again once it's online.`, failed: true }
  if (updating.kind === "setup") return { line: updating.line, ...updating.step === "failed" && { failed: true as const }, ...updating.run && { there: localWords(`Run ${updating.run} in this Mac's Terminal, then try again.`) } }
  const update = updating.update
  switch (update.kind) {
    case "checking":
      return { line: `Looking for Mako's update on ${name}…` }
    case "downloading":
      return { line: `Downloading Mako${update.version ? ` ${update.version}` : ""} on ${name}${update.progress !== undefined ? ` · ${Math.round(update.progress)}%` : "…"}` }
    case "installing":
      return { line: `Updating… it installs once ${name}'s turns end, then Mako restarts there` }
    case "current":
      return { line: `${name} has the newest Mako released` }
    case "unsupported":
      return { line: "Needs Mako's update", there: updateThere({ name, family: "mac" }) }
    case "failed":
      return { line: update.why, failed: true }
  }
}

/** A row's state and fix, as a picker draws it (`PlaceRow`'s `line`, `fix` and `action`). */
export interface PlaceRowFix {
  line?: string | undefined
  /** What to do on the device, where nothing here can do it. */
  fix?: string | undefined
  action?: { label: string; run: () => void } | undefined
}

/** What a client hands `placeRowFix`: what it reaches, what it's doing, and how it does each fix. */
export interface PlaceFixDeps {
  reach(deviceId: string): PlaceReach
  /** An update or setup this client asked of the device, while it stands. */
  updating(deviceId: string): PlaceUpdating | undefined
  waker: DeviceWaker | undefined
  /** Runs a `setup` or `update` fix (`placeFix`), or asks it again after it stopped. */
  run(place: DevicePlace, fix: "setup" | "update"): void
  /** Opens a page in a browser here: a setup's approval. */
  open?(url: string): void
}

/**
 * A row's line and its fix (`PlaceRowFix`), the one helper every place picker builds its rows with: the state under
 * its name (`placeLine`), what's under way from here in its place, and the one action that brings the device back,
 * else what to do on it. A device that can take a Thread reads as `placeLine` alone.
 */
export function placeRowFix(place: Place, now: number, deps: PlaceFixDeps): PlaceRowFix {
  const line = placeLine(place, now)
  if (place.kind !== "device" || !place.stop) return { line }
  const reach = deps.reach(place.deviceId)
  const fix = placeFix(place, reach)
  const updating = deps.updating(place.deviceId)
  if (updating && (fix?.kind === "setup" || fix?.kind === "update")) {
    const said = updatingLine(updating, place.name)
    const again = { label: "Try again", run: () => deps.run(place, fix.kind === "setup" ? "setup" : "update") }
    if (updating.kind === "setup" && updating.step === "approve" && updating.page && deps.open) {
      const page = updating.page
      return { line: said.line, action: { label: "Open page", run: () => deps.open?.(page) } }
    }
    if (said.there) return { line: said.line, fix: said.there, ...said.failed && { action: again } }
    return { line: said.line, ...said.failed && { action: again } }
  }
  if (!fix) return { line }
  if (fix.kind === "there") return { line, fix: fix.words }
  if (fix.kind === "wake") {
    const why = place.stop.kind === "quiet" ? place.stop.why : place.stop.kind === "update" ? place.stop.quiet?.why : undefined
    const wake = deps.waker?.({ deviceId: place.deviceId, name: place.name, family: place.family })
    return wake ? { line, action: { label: wake.label, run: wake.run } } : { line, fix: quietFix(place.name, why) }
  }
  const kind = fix.kind
  return { line, action: { label: fix.label, run: () => deps.run(place, kind) } }
}
