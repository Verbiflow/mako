import type { DeviceFollowed, PlaceUpdate, PlaceVersion } from "@mako/host/contracts/place-update"
import type { PlaceUpdating } from "@/lib/place-fixes"
import { localWords } from "@mako/protocol/computer-words"

/*
 * What a Settings › Devices row says of a device's Mako while it's brought along by itself (docs/device-network.md
 * § 4): one set of words for a Mac's window, which reads its host's follower (`DeviceFollow`), and the web app, which
 * asks each device (`mako:place-version`). Pure: each client hands in what it read.
 */

/**
 * A row's word on its Mako: `updating` ("Updating…"), `current` ("Up to date"), or `behind` ("Needs Mako's update",
 * with `line` saying when it goes on by itself). `line` is a few words under the row; `title` the chip's longer word.
 */
export interface FollowedRow {
  chip: "updating" | "current" | "behind"
  line?: string
  title?: string
}

/** The words for each chip. */
export const FOLLOWED_CHIP = { updating: "Updating…", current: "Up to date", behind: "Needs Mako's update" } satisfies Record<FollowedRow["chip"], string>

/** What a device's own word on its update says while it goes. */
function updateTitle(update: PlaceUpdate | undefined, name: string): string {
  if (update?.kind === "downloading") return `Downloading Mako${update.version ? ` ${update.version}` : ""} on ${name}${update.progress !== undefined ? ` · ${Math.round(update.progress)}%` : ""}`
  if (update?.kind === "checking") return `Looking for Mako's update on ${name}`
  return `It installs once ${name}'s turns end, then Mako restarts there`
}

/**
 * A row's word from this Mac's follower (`DeviceFollowed`): Updating… while its setup runs or its update goes, with
 * the setup's own step (`setupLine`) or the device's word under it; Up to date once current; and where a try didn't
 * land, when it's tried again by itself. Nothing where the follower has nothing to say: the row reads as before.
 */
export function followedRow(followed: DeviceFollowed | undefined, name: string, setupLine?: string): FollowedRow | undefined {
  if (!followed) return undefined
  switch (followed.state) {
    case "updating":
      return followed.how === "ssh"
        ? { chip: "updating", ...setupLine && { line: setupLine }, title: localWords(`Setting ${name} up again from this Mac's build`) }
        : { chip: "updating", line: updateTitle(followed.update, name), title: updateTitle(followed.update, name) }
    case "current":
      return { chip: "current", title: followed.version ? `${name} runs Mako ${followed.version}` : localWords(`${name} runs this Mac's Mako`) }
    case "retrying": {
      const at = followed.retryAt ? new Date(followed.retryAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : undefined
      return { chip: "behind", line: `${followed.why ? `${followed.why.replace(/\.$/, "")}. ` : ""}${at ? `Mako tries again at ${at}.` : "Mako tries again soon."}` }
    }
    case "waiting":
      return followed.target ? { chip: "behind", line: `Updates once ${name} is back online.` } : undefined
    case "unsupported":
    case "unknown":
      return undefined
  }
}

/**
 * A row's word from the device's own answer (`mako:place-version`), where no follower of this client's speaks for it:
 * Updating… while its own update goes, Up to date once its updater says it's current.
 */
export function versionRow(version: PlaceVersion | undefined, name: string): FollowedRow | undefined {
  const update = version?.update
  if (!update) return undefined
  if (update.kind === "checking" || update.kind === "downloading" || update.kind === "installing") return { chip: "updating", line: updateTitle(update, name), title: updateTitle(update, name) }
  if (update.kind === "current") return { chip: "current", title: `${name} runs Mako ${version.version}` }
  return undefined
}

/** A place picker row's word while this Mac's follower brings the device along (`PlaceUpdating`), where it does. */
export function followedUpdating(followed: DeviceFollowed | undefined): PlaceUpdating | undefined {
  if (followed?.state !== "updating" || followed.how !== "asked") return undefined
  return { kind: "self", update: followed.update ?? { kind: "installing" } }
}
