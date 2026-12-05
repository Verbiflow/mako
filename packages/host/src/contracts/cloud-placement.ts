import { localWords } from "@mako/protocol/computer-words"

/**
 * Whether a harness runs on a Mako Cloud machine: the one declaration every place that puts work in the cloud reads
 * (`HarnessDefinition.cloud`, the contract's `cloud` entry, `HarnessDescriptor.cloud`). A Thread started, moved or
 * continued in the cloud, a Fin placed there or moved there, a cloud Fin's fallback and an automation's cloud run all
 * take only a harness that says `available`; one that says `unavailable` is never chosen for the cloud, and asked for
 * by name it's refused with its reason and the nearest harness that does run there. The expectation is `available`:
 * a harness says `unavailable` only while what's missing is named, and the checklist counts it a gap to close.
 */
export type CloudPlacement =
  /** Its build is in the machine image, its sign-in reaches a machine, and a session there was proven (`verified`). */
  | { kind: "available"; via: string; verified: string }
  /** Not run in the cloud: `harness` where the harness itself can't, `mako` where Mako hasn't made or proven it. */
  | { kind: "unavailable"; lacks: "harness" | "mako"; reason: string }

export type CloudUnavailable = Extract<CloudPlacement, { kind: "unavailable" }>
/** What a client needs of a declaration to decide: available, or unavailable with why (`src/dev/harness-cloud.ts`). */
export type CloudStanding = { kind: "available" } | CloudUnavailable
/** Each harness's standing by its id, as a client that holds no host reads them (`src/dev/harness-cloud.ts`). */
export type HarnessCloudTable = Readonly<Record<string, CloudStanding>>

export const cloudAvailable = (via: string, verified: string): CloudPlacement => ({ kind: "available", via, verified })
/** The harness can't run on a machine at all. */
export const cloudHarnessLacks = (reason: string): CloudUnavailable => ({ kind: "unavailable", lacks: "harness", reason })
/** Mako hasn't made it run on a machine, or hasn't proven that it does: a gap to close. */
export const cloudMakoLacks = (reason: string): CloudUnavailable => ({ kind: "unavailable", lacks: "mako", reason })

/** What a harness this Mako doesn't install reads as. */
export const cloudUnknown = (harness: string): CloudUnavailable => cloudMakoLacks(`This Mako doesn't install ${harness}, so it doesn't know whether a cloud machine runs it.`)

/** Whether `placement` lets a harness run in the cloud; undefined (not declared here) never does. */
export const runsInCloud = (placement: CloudStanding | undefined): boolean => placement?.kind === "available"

/**
 * The harness nearest the person's choice that runs in the cloud: the first in `order` (the person's order, else
 * Mako's), other than `from`, that `cloudOf` says is available and `fits` takes. Undefined when none does.
 */
export function nearestCloudHarness(order: readonly string[], cloudOf: (harness: string) => CloudStanding | undefined, from?: string, fits: (harness: string) => boolean = () => true): string | undefined {
  return order.find((harness) => harness !== from && runsInCloud(cloudOf(harness)) && fits(harness))
}

/** The one quiet line a surface shows where Cloud can't take the harness: "Cursor can't run in the cloud yet". */
export function cloudUnavailableLine(label: string): string {
  return `${label} can't run in the cloud yet`
}

/** The switch offered beside that line: "Use Claude Code". */
export function cloudSwitchLabel(label: string): string {
  return `Use ${label}`
}

/** The refusal a person reads where a cloud start, move or switch can't take the harness: why, then what to do instead. */
export function cloudStartRefusal(label: string, placement: CloudUnavailable, nearestLabel: string | undefined): string {
  return localWords(`${cloudUnavailableLine(label)}: ${placement.reason} ${nearestLabel ? `Choose ${nearestLabel}, or run it on this Mac.` : "Run it on this Mac."}`)
}

/**
 * The refusal an agent reads when it asks for the cloud on a harness without it: what's missing, then what to offer
 * the person, the nearest harness that runs there or the harness elsewhere (`elsewhere`), so it neither fails
 * silently nor swaps the harness the person named on its own.
 */
export function harnessCloudRefusal(label: string, placement: CloudUnavailable, nearest: { harness: string; label: string } | undefined, elsewhere = `${label} on this device (leave place out)`): string {
  const offer = nearest ? `${nearest.label} in the cloud (harness: ${nearest.harness}) or ${elsewhere}` : elsewhere
  return `${cloudUnavailableLine(label)}: ${placement.reason} Tell the person, and offer ${offer}.`
}
