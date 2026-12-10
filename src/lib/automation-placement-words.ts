import { awayOrderOf, placeDevice, placeIsSelf, automationGrace, type AutomationDefinition, type AutomationRun } from "@mako/host/contracts/automations"
import { graceWords, type AwayStep } from "@mako/protocol/automations-cloud"
import { localWords } from "@mako/protocol/computer-words"

/**
 * Where an automation runs, in the words its page says it (`docs/automations.md`, "Where a run happens"): its preferred
 * place, then each step of its away order, and for each run where it went and why.
 */

/** A device as these words need it: its name and whether its link is up. */
export interface PlaceDeviceState {
  name: string
  online: boolean
  self: boolean
}

/** A preferred place's name: this device's for `here`, the device's own, or "the cloud". */
export function placeName(place: string, self: string | undefined): string {
  if (place === "cloud") return "the cloud"
  return placeDevice(place) ?? self ?? localWords("this Mac")
}

const STEP_WORDS = {
  devices: "another device",
  cloud: "the cloud",
} as const satisfies Partial<Record<AwayStep, string>>

/**
 * "Runs on Studio · else another device · else the cloud · else waits up to 12 h": the preferred place, then its away
 * order; an empty order "else skipped".
 */
export function runsOnLine(definition: Pick<AutomationDefinition, "start" | "triggers">, self: string | undefined, now = Date.now()): string {
  const { place } = definition.start
  const first = place === "cloud" ? "Runs in the cloud" : `Runs on ${placeName(place, self)}`
  const order = awayOrderOf(definition.start).filter((step) => !(place === "cloud" && step === "cloud"))
  if (!order.length) return `${first} · else skipped`
  const grace = graceWords(automationGrace(definition, now))
  return [first, ...order.map((step) => (step === "wait" ? `else waits up to ${grace}` : `else ${STEP_WORDS[step]}`))].join(" · ")
}

/**
 * Where its next run would go right now, as "on Studio", "on another device", "in the cloud" or "waits for Studio":
 * its preferred place while that's online, else the first step of its order that has somewhere to go. Without the
 * person's devices (signed out), its preferred place.
 */
export function nextPlace(definition: Pick<AutomationDefinition, "start">, devices: readonly PlaceDeviceState[] | undefined, self: string | undefined): string {
  const { place } = definition.start
  if (place === "cloud") return "in the cloud"
  const preferred = placeName(place, self)
  if (!devices || placeIsSelf(place, self)) return `on ${preferred}`
  const named = devices.find((device) => device.name.toLowerCase() === preferred.toLowerCase())
  if (named?.online) return `on ${named.name}`
  for (const step of awayOrderOf(definition.start)) {
    if (step === "devices") {
      const other = devices.find((device) => device.online && device !== named)
      if (other) return `on ${other.name}`
    }
    if (step === "cloud") return "in the cloud"
    if (step === "wait") return `waits for ${preferred}`
  }
  return `skipped while ${preferred} is away`
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })

/** Why the steps before the one that took it didn't: "Studio was offline", "no device was online". */
function reasonWords(placed: NonNullable<AutomationRun["placed"]>): string | undefined {
  const preferred = placed.preferred === "cloud" ? "the cloud" : placed.preferred
  switch (placed.reason) {
    case "offline":
      return preferred ? `${preferred} was offline` : undefined
    case "declined":
      return preferred ? `${preferred} couldn't take it` : undefined
    case "no-device":
      return "no device was online"
    case "devices-declined":
      return "no device could take it"
    case "no-cloud":
      return "the cloud wasn't allowed"
    default:
      return undefined
  }
}

/**
 * Where a run went and why, in a phrase for its row: "Ran on MacBook (Studio was offline)", "Ran in the cloud (no
 * device was online)", "Waiting for Studio until 9:00 PM", "Missed: Studio was away past 12 h". Undefined for a run
 * its preferred place took, or one the account didn't place.
 */
export function placementWords(run: Pick<AutomationRun, "status" | "placed">): string | undefined {
  const placed = run.placed
  if (!placed) return undefined
  const preferred = placed.preferred === "cloud" ? "the cloud" : placed.preferred || "its device"
  if (run.status === "missed" || placed.step === "missed") return `Missed: ${preferred} was away past ${graceWords(placed.graceMs ?? 12 * 60 * 60_000)}`
  if (run.status === "queued" || placed.step === "wait") return placed.until !== undefined ? `Waiting for ${preferred} until ${TIME.format(placed.until)}` : `Waiting for ${preferred}`
  if (placed.step === "preferred" || !placed.where) return undefined
  const where = placed.where === "cloud" ? "Ran in the cloud" : `Ran on ${placed.where}`
  const why = reasonWords(placed)
  return why ? `${where} (${why})` : where
}

/** Whether a run waits for its preferred device: the account keeps it, to run when that device is back. */
export function waitingRun(run: Pick<AutomationRun, "status" | "cloud" | "placed">): boolean {
  return run.status === "queued" && run.cloud !== undefined
}

/** Whether a definition may run in the cloud: its place, or a step of its order. */
export function cloudAllowed(definition: Pick<AutomationDefinition, "start">): boolean {
  return definition.start.place === "cloud" || awayOrderOf(definition.start).includes("cloud")
}
