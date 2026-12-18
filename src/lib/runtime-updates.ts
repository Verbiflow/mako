import type {
  HarnessUpdateInfo,
  HarnessUpdates,
} from "@mako/host/contracts/harness-updates"
import { versionBehind } from "@mako/host/contracts/runtime-version"

/**
 * What one runtime row says, decided from the host's reading alone.
 *
 * The host reads installed and public versions on its own clock and pushes
 * every change, so a row is a projection of that reading and nothing else:
 * no request in flight here decides what it shows. Kept React-free so the
 * words can be checked without a renderer.
 */
export interface RuntimeRowView {
  /** The installed version, or what stands in for it; absent until first read. */
  version?: string
  /** The reading's status in a few words, after the version. */
  detail: string
  /** The row's one control, when Mako can run something for this runtime: its update, or reading it again. */
  action?: { label: string; kind?: "update" | "check" }
  /** The detail names work still in flight: a check or an update. */
  busy: boolean
  /** A failed update's own words, under the row. */
  note?: string
  tone: "faint" | "muted" | "caution" | "negative"
}

/** How long a finished update is named in the row before it reads as merely current. */
const RECENT_UPDATE_MS = 5 * 60_000

export function runtimeRowView(
  info: HarnessUpdateInfo,
  now = Date.now()
): RuntimeRowView {
  // The person's own install beside Mako's copy: its version, and quietly how it stands against the copy Mako runs.
  if (info.theirs) {
    const standing = info.versions?.standing
    return {
      ...(info.installed !== undefined && { version: info.installed }),
      detail: info.error && !info.installed ? "Couldn’t read its version"
        : standing === "tested" ? "Yours · the same version Mako runs"
        : standing === "newer" ? "Yours · newer than Mako’s copy"
        : standing === "supported" || standing === "below-oldest" ? "Yours · older than Mako’s copy"
        : "Yours",
      busy: info.phase === "checking" && !info.installed,
      tone: "faint",
    }
  }
  const failed = info.result?.outcome === "failed" ? info.result : undefined
  const note = failed
    ? `Update failed: ${failed.message ?? "the updater did not finish"}`
    : undefined
  if (info.phase === "updating")
    return {
      version: info.installed,
      detail: "Updating…",
      busy: true,
      tone: "muted",
    }
  if (!info.installed && info.phase === "checking")
    return { detail: "Checking…", busy: true, tone: "faint" }
  if (info.error) {
    const checking = info.phase === "checking"
    return {
      version: info.installed ?? "—",
      // Without a version the executable's own words stay in the host log; the row says what they mean.
      detail: checking ? "Checking…" : info.installed ? info.error : "Couldn’t read the installed version",
      action: checking || info.installed ? undefined : { label: "Check again", kind: "check" },
      busy: checking,
      tone: checking ? "faint" : "caution",
      note,
    }
  }
  const version = info.installed ?? "—"
  // Too old to run: the one standing that asks for anything, said plainly.
  if (info.versions?.standing === "below-oldest") {
    const needs = info.versions.oldest ? `Mako needs ${info.versions.oldest} or newer` : "Older than Mako supports"
    const owner = ownerText(info)
    return {
      version,
      detail: info.update ? needs : `${needs} · ${owner ?? "update it outside Mako"}`,
      action: info.update ? { label: failed ? "Try again" : info.update.label } : undefined,
      busy: false,
      tone: "caution",
      note,
    }
  }
  if (info.latestError && !info.latest)
    return {
      version,
      detail: info.latestError.includes("different release channel")
        ? "No compatible update published"
        : "Couldn’t check for updates",
      action: info.update
        ? { label: failed ? "Try again" : "Check and update" }
        : undefined,
      busy: false,
      tone: "faint",
      note,
    }
  const behind = versionBehind(info.installed, info.latest)
  const owner = ownerText(info)
  if (behind === true) {
    return {
      version,
      detail: info.update
        ? `${info.latest} available`
        : `${info.latest} available · ${owner ?? "not installed through a package manager Mako runs"}`,
      action: info.update
        ? { label: failed ? "Try again" : info.update.label }
        : undefined,
      busy: false,
      tone: "muted",
      note,
    }
  }
  const recent =
    info.result && now - info.result.at < RECENT_UPDATE_MS
      ? info.result.outcome === "updated"
        ? `Updated from ${info.result.from ?? "an earlier version"}`
        : info.result.outcome === "installed"
          ? "Installed"
          : undefined
      : undefined
  // Newer than tested runs as it is, and Mako never moves it back: the row
  // says so in its quiet secondary text and nowhere else.
  if (info.versions?.standing === "newer")
    return {
      version,
      detail: recent ?? (owner ? `Newer than Mako has tested · ${owner}` : "Newer than Mako has tested"),
      busy: false,
      tone: "faint",
      note,
    }
  // The vendor shipped a build newer than the one this Mako runs and tests: never "Current". It goes once a Mako build
  // that moved to it is installed, which the harness bump brings by itself once the release passes.
  const released = releasedWords(info)
  if (released)
    return {
      version,
      detail: recent ?? released,
      busy: false,
      tone: "faint",
      note,
    }
  if (behind === false)
    return {
      version,
      detail: recent ?? (owner ? `Current · ${owner}` : "Current"),
      busy: false,
      tone: "faint",
      note,
    }
  // No public reading: the registry failed, or the runtime publishes none.
  if (info.channel === "self" && info.update)
    return {
      version,
      detail:
        recent ??
        (info.latestError
          ? "Latest version unknown"
          : "Checks with its own updater"),
      action: { label: failed ? "Try again" : "Check and update" },
      busy: false,
      tone: "faint",
      note,
    }
  const settled =
    recent ??
    owner ??
    (info.latestError
      ? "Latest version unknown"
      : info.checkedAt
        ? "No public version to compare"
        : undefined)
  return {
    version,
    detail: settled ?? "Checking…",
    busy: settled === undefined,
    tone: "faint",
    note,
  }
}

/** A vendor release newer than the build this Mako runs, in the row's words. */
export function releasedWords(info: HarnessUpdateInfo): string | undefined {
  if (!info.newerRelease) return undefined
  return `${info.releaseOf ? `${info.releaseOf} ` : ""}${info.newerRelease} is out · Mako is checking it`
}

function ownerText(info: HarnessUpdateInfo): string | undefined {
  // Mako's own copy, which moves only with Mako's own updates.
  if (info.channel === "managed" && info.managedBy === "Mako") return "Mako’s own copy"
  if (info.channel === "managed" && info.managedBy)
    return `Update through ${info.managedBy.replace(/\.app$/, "")}`
  if (info.channel === "app" && info.managedBy)
    return `Included with ${info.managedBy.replace(/\.app$/, "")}`
  if (info.channel === "brew" && !info.update) return "Installed with Homebrew"
  return undefined
}

/** Rows worth showing: runtimes found on this machine, or ones that would not say their version. */
export function runtimeRows(
  updates: HarnessUpdates | null
): Array<[string, HarnessUpdateInfo]> {
  return Object.entries(updates ?? {})
    .filter(([, info]) => info.binary || info.error)
    .sort(([left], [right]) => left.localeCompare(right))
}

/** The oldest installed reading among the rows, for the card's "checked … ago". */
export function runtimeCheckedAt(
  updates: HarnessUpdates | null
): number | undefined {
  let oldest: number | undefined
  for (const [, info] of runtimeRows(updates)) {
    if (!info.checkedAt) return undefined
    oldest =
      oldest === undefined ? info.checkedAt : Math.min(oldest, info.checkedAt)
  }
  return oldest
}

/** Whether any row is being read or updated right now. */
export function runtimeBusy(updates: HarnessUpdates | null): boolean {
  return Object.values(updates ?? {}).some((info) => info.phase !== undefined)
}

/** The runtimes with a newer public version than the one installed. */
export function runtimesBehind(updates: HarnessUpdates | null): string[] {
  return runtimeRows(updates)
    .filter(([, info]) => versionBehind(info.installed, info.latest) === true)
    .map(([provider]) => provider)
}

/**
 * Whether an installation says anything under its harness's header: a check or update working, a version it can't run
 * or read, a failed update, or a vendor release newer than the build Mako runs.
 */
export function runtimeSpeaks(info: HarnessUpdateInfo): boolean {
  const view = runtimeRowView(info)
  // A vendor release this Mako doesn't run yet is said too, quietly, so the version above it never reads as the newest.
  return view.busy || view.tone === "caution" || view.tone === "negative" || view.note !== undefined || view.detail === releasedWords(info)
}
