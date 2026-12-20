/**
 * The host calls a fixture desk may make.
 *
 * A fixture host runs Mako's interface on a dedicated profile for agents to
 * look at. Every client of it (the desktop's and the agent views app's
 * windows, and browser pages behind the dev proxy) reaches the same handler
 * table on its socket, and that table refuses anything not listed here before
 * arguments are parsed. Each page client refuses the same calls itself first. Each entry was read: it answers from memory or the
 * profile's own stores and starts no provider, process, network request or
 * write. Reads that refresh from a provider, run git, or probe browsers,
 * accounts or applications are left out.
 *
 * Kept free of imports so the host and the dev proxy read one table.
 */
const fixtureReads = [
  /** Builds the workspace shell, which has no provider behind it. */
  "mako:boot",
  "mako:capabilities",
  /** Answers from memory: a fixture desk uploads nothing, so it's always off. */
  "mako:sync-status",
  /** Answers from memory: a fixture desk follows nothing. */
  "mako:sync-readings",
  /** Answers from memory: a fixture desk reports no sync area. */
  "mako:sync-areas",
  /** Answers from memory: a fixture desk listens on no network, so it says no direct route. */
  "mako:direct-routes",
  "mako:direct-routes-reading",
  /** Reads `ps` and memory: a fixture desk watches and writes nothing of its own. */
  "mako:mako-footprint",
  /** Answers from memory; the restart stays refused. */
  "mako:file-events-service",
  /** Answers from memory: a fixture desk presses no continue. */
  "mako:continue-readings",
  /** Answers from memory: a fixture desk turns no cloud on. */
  "mako:cloud-turn-on",
  "mako:lifecycle-state",
  "mako:installation-state",
  "mako:update-state",
  "mako:harness-descriptors",
  "mako:threads",
  "mako:thread-page",
  "mako:thread-preview",
  "mako:thread-entry",
  "mako:thread-original",
  "mako:thread-restore-plan",
  "mako:unread-records",
  /** Reads each shared store's format; writes nothing. */
  "mako:store-formats",
  "mako:stream-original",
  /** Reads a turn from the harness's own record on disk, through the read-only stores; starts nothing. */
  "mako:model-trace",
  /** Lists a session's child agents from the stores and the archive; reads no transcript. */
  "mako:thread-children",
  /** Formats a fixture Session's history from memory or the profile's own record. */
  "mako:transcript-document",
  "mako:thread-archives",
  "mako:thread-groups",
  "mako:thread-purposes",
  "mako:thread-origin",
  "mako:thread-splits",
  "mako:thread-marks",
  "mako:apexes",
  "mako:apex-plan-read",
  "mako:apex-rules-read",
  "mako:rule-layers",
  "mako:remembered",
  "mako:thread-titles",
  /** Read from the profile's own Thread index file, which its host fills from the read-only stores. */
  "mako:thread-index-search",
  "mako:thread-index-older",
  "mako:thread-index-open",
  "mako:worktrees",
  /** Reads and watches HEAD files; runs no git. Finds worktrees made outside Mako. */
  "mako:checkout-heads",
  "mako:workspace-moves",
  "mako:workspace-move-hold",
  /** Answers from memory: agents' asks to move their Thread to the cloud. */
  "mako:plan-builds",
  "mako:live-snapshot",
  "mako:live-state",
  "mako:live-locate",
  "mako:automations-read",
  "mako:native-requests",
  "mako:terminal-list",
  "mako:utility-model-settings",
  /** Read from the profile's own file; never a key. */
  "mako:model-connections",
  "mako:harness-order-saved",
  /** Read from the profile's own file. */
  "mako:fin-defaults",
  /** Read from the profile's own file; a fixture desk signs in only to a cloud on loopback. */
  "mako:access-choices",
  "mako:default-commit-prompt",
  /** Says telemetry is off on a fixture desk; answers from memory. */
  "mako:telemetry",
  /** The desktop's notice of a wake the host's own clock also gives it; writes and starts nothing. */
  "mako:machine-woke",
  /** The desktop's notice of a sleep or a shutdown: the cloud runtime says it's going quiet; writes and starts nothing. */
  "mako:machine-leaving",
] as const

export const fixtureDeskHostCalls: ReadonlySet<string> = new Set<string>(fixtureReads)

/**
 * The Mako account, so agents can look at signing in. These reach the network, but only a
 * cloud on this Mac's loopback: on a fixture desk `CloudAccounts` refuses any other, and it
 * keeps the sign-in in memory, so the profile isn't written.
 */
export const fixtureCloudHostCalls: ReadonlySet<string> = new Set<string>([
  "mako:cloud-account",
  "mako:account-usage-places",
  "mako:cloud-sign-in",
  "mako:cloud-sign-in-cancel",
  "mako:cloud-devices",
  "mako:cloud-device-remove",
  "mako:cloud-browser-sessions",
  "mako:cloud-browser-session-end",
  "mako:cloud-browser-sessions-end",
  "mako:cloud-sign-out",
])

/**
 * Calls the launcher makes on the host's socket to replace a fixture host
 * built from older source. They stop only that host. Pages never get them:
 * the dev proxy and the desktop's windows refuse them before the socket.
 */
export const fixtureLauncherHostCalls: ReadonlySet<string> = new Set<string>([
  "mako:lifecycle-command",
])

export const FIXTURE_REFUSED_CODE = "fixture-refused"

export class FixtureDeskRefusedError extends Error {}

/** The refusal for a channel a fixture desk may not call, or undefined when it may. */
export function fixtureDeskRefusal(channel: string, transport: "page" | "socket" = "page"): string | undefined {
  if (fixtureDeskHostCalls.has(channel) || fixtureCloudHostCalls.has(channel)) return undefined
  if (transport === "socket" && fixtureLauncherHostCalls.has(channel)) return undefined
  return `The fixture desk refused ${channel.slice(0, 80)} before it reached the host: a fixture desk only reads, and writes, provider calls and processes are not available in it.`
}
