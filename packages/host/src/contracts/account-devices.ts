import type { QuietWhy } from "@mako/protocol/thread-listing"
import type { CloudDevice } from "./cloud-account.js"

/**
 * The account's devices as a list of them reads each: what a Mac's Settings and a browser's both show, by one set of
 * rules, so a device never reads as a Mac on one and a machine on the other. Nothing here asks the cloud: every
 * function reads what a list already holds.
 */

/** One of the account's devices as `GET /v1/devices` answers it. A kind a newer cloud adds is read as it came. */
export type DeviceRecord = Pick<CloudDevice, "id" | "name" | "platform"> & { kind: string } & Partial<Pick<CloudDevice, "appVersion" | "enrolledBy" | "createdAt" | "lastSeenAt" | "enrolledFrom" | "link" | "wake" | "apiRuns">>

/**
 * What a device is to its person: a Mac running the app, a machine of their own running Mako's host with no window
 * (the `runtime` kind), a terminal, a browser, or a kind this build doesn't know.
 */
export type DeviceFamily = "mac" | "machine" | "terminal" | "browser" | "other"

export function deviceFamily(kind: string): DeviceFamily {
  if (kind === "desktop") return "mac"
  if (kind === "runtime") return "machine"
  if (kind === "cli") return "terminal"
  return kind === "browser" ? "browser" : "other"
}

/** A device's kind in words: "Mac", "Linux machine", "Terminal". A machine says its system when its platform does. */
export function deviceKindWords(device: Pick<DeviceRecord, "kind" | "platform">): string {
  const family = deviceFamily(device.kind)
  if (family === "mac") return "Mac"
  if (family === "terminal") return "Terminal"
  if (family === "browser") return "Browser"
  if (family === "other") return "Device"
  if (/^linux/i.test(device.platform)) return "Linux machine"
  return /^(macos|darwin)/i.test(device.platform) ? "Mac with no window" : "Machine"
}

/**
 * A device's facts as its row lists them, each a few words: its kind, its system and its Mako. The system is its
 * platform's parts, less what the kind already said, so a Linux machine reads "Linux machine", "x64", "Ubuntu 24.04"
 * and says Linux once. A row keeps each fact whole when its line breaks.
 */
export function deviceFacts(device: Pick<DeviceRecord, "kind" | "platform" | "appVersion">): string[] {
  const kind = deviceKindWords(device)
  const system = device.platform.split(" · ").map((part) => part.trim())
  if (kind === "Linux machine" && system[0] !== undefined) system[0] = system[0].replace(/^linux\s*/i, "")
  return [kind, ...system.filter(Boolean), ...(device.appVersion ? [`Mako ${device.appVersion}`] : [])]
}

/**
 * Where a Thread or a Fin runs when it isn't here, as its mark draws it: a cloud machine, a machine of the person's
 * own, or another of their computers.
 */
export type RunPlace = "cloud" | "machine" | "device"

/** The place a Session's row names: the cloud, else by its device's kind (one the list doesn't know reads as a computer). */
export function runPlace(cloud: boolean, deviceKind: string | undefined): RunPlace {
  if (cloud) return "cloud"
  return deviceKind !== undefined && deviceFamily(deviceKind) === "machine" ? "machine" : "device"
}

/**
 * How a device stands with the account: there now, quiet since a time, or enrolled and never heard from. `quiet`
 * carries when the cloud last heard from it.
 */
export type DeviceHealth = { state: "online" } | { state: "quiet"; since: number } | { state: "never" }

/** A device renews its connection every few minutes while it's on, which moves `lastSeenAt`: within this, it's there. */
const SEEN_NOW_MS = 10 * 60_000
/**
 * How long a list's word on its devices stays current after it last said anything: its rows are evidence of when
 * they were heard, never of now. A browser's list says something with each event of the account's stream, and reads
 * its devices again each minute while Settings shows, so a list that has been silent this long isn't being followed.
 */
export const HEARD_FRESH_MS = 5 * 60_000

/** The cloud writes `lastSeenAt` as a device joins: one that never moved past that never connected. */
const JOIN_WRITE_MS = 60_000

/**
 * A device's health from what a list holds of it. `quietSince` is the account's own word (its `device-quiet`), where
 * the list hears it; `heard` says it lists Sessions on a list that is current (followed live, said something lately). Without either, `lastSeenAt` decides: moved
 * in the last few minutes it's there, never moved since it joined it never connected, else it's quiet since then.
 */
export function deviceHealth(device: Pick<DeviceRecord, "createdAt" | "lastSeenAt" | "link">, facts: { current: boolean; quietSince?: string | undefined; heard?: boolean; now: number }): DeviceHealth {
  if (facts.current) return { state: "online" }
  const quiet = facts.quietSince === undefined ? Number.NaN : Date.parse(facts.quietSince)
  if (Number.isFinite(quiet)) return { state: "quiet", since: Math.min(quiet, facts.now) }
  if (facts.heard) return { state: "online" }
  // The account's own word on its link, when the list carries it: up is there, whatever its record last wrote; said
  // quiet is quiet since its link went. A link down a moment (a network change) leaves it to the record.
  if (device.link?.up) return { state: "online" }
  const down = device.link?.quiet ? Date.parse(device.link.at) : Number.NaN
  if (Number.isFinite(down)) return { state: "quiet", since: Math.min(down, facts.now) }
  const seen = device.lastSeenAt === undefined ? Number.NaN : Date.parse(device.lastSeenAt)
  if (!Number.isFinite(seen)) return { state: "never" }
  if (facts.now - seen < SEEN_NOW_MS) return { state: "online" }
  const joined = device.createdAt === undefined ? Number.NaN : Date.parse(device.createdAt)
  if (Number.isFinite(joined) && seen - joined < JOIN_WRITE_MS) return { state: "never" }
  return { state: "quiet", since: Math.min(seen, facts.now) }
}

/** How a quiet device's line starts, by what it said as it went (`QuietDevice.why`); one that said nothing is quiet. */
export const QUIET_SINCE = { sleep: "Asleep", quit: "Mako closed", "sign-out": "Signed out" } satisfies Record<QuietWhy, string>

/**
 * "Online now", "Quiet since 14:02" (the day too once it isn't today's), "Never connected". A quiet device that said
 * why it went names it: "Asleep since 14:02", "Mako closed since 14:02", "Signed out since 14:02".
 */
export function healthWords(health: DeviceHealth, now: number, why?: QuietWhy): string {
  if (health.state === "online") return "Online now"
  if (health.state === "never") return "Never connected"
  const said = why ? QUIET_SINCE[why] : "Quiet"
  const since = new Date(health.since)
  const today = new Date(now)
  const sameDay = since.getFullYear() === today.getFullYear() && since.getMonth() === today.getMonth() && since.getDate() === today.getDate()
  const time = since.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
  if (sameDay) return `${said} since ${time}`
  const day = since.toLocaleDateString(undefined, { month: "short", day: "numeric", year: since.getFullYear() === today.getFullYear() ? undefined : "numeric" })
  return `${said} since ${day}, ${time}`
}

/**
 * The oldest Mako a device may run for this build to work with it. Releases up to 0.1.37 shipped before devices could
 * reach each other through the account, so one of them is listed and can't be watched, steered or started on. Raise it
 * when a build starts asking devices for something an older host refuses.
 */
export const DEVICE_MAKO_NEEDED = "0.1.38"

/** A checkout's build says 0.0.1 (`+development` where a build stamps it): no release to compare, so never behind. */
const DEVELOPMENT_VERSION = /^0\.0\.1(?:\+|$)|\+development$/

/**
 * Whether a device's Mako is behind what this build needs (`DEVICE_MAKO_NEEDED`). A device that never said its
 * version, a development build, and a version that doesn't read as numbers are never called behind: only a known
 * older release is.
 */
export function needsMakoUpdate(appVersion: string | null | undefined, needed: string = DEVICE_MAKO_NEEDED): boolean {
  if (!appVersion || DEVELOPMENT_VERSION.test(appVersion)) return false
  const parts = (version: string) => version.split(/[-+]/, 1)[0]!.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN))
  const has = parts(appVersion)
  const wants = parts(needed)
  if (has.some(Number.isNaN) || wants.some(Number.isNaN)) return false
  for (let index = 0; index < Math.max(has.length, wants.length); index++) {
    const difference = (has[index] ?? 0) - (wants[index] ?? 0)
    if (difference !== 0) return difference < 0
  }
  return false
}

/**
 * Two of Mako's release versions compared: below zero when `a` is older, zero when they're the same release, above when
 * newer. Undefined where either isn't a release this can order (a checkout's 0.0.1, a development build, words): two
 * builds of a checkout are told apart by their build, never by a version they share.
 */
export function compareMakoVersions(a: string | null | undefined, b: string | null | undefined): number | undefined {
  if (!a || !b || DEVELOPMENT_VERSION.test(a) || DEVELOPMENT_VERSION.test(b)) return undefined
  const parts = (version: string) => version.split(/[-+]/, 1)[0]!.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN))
  const left = parts(a)
  const right = parts(b)
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) return undefined
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/** What runs on a device, as far as a list knows: its Threads, and the Fins placed there (none where the list can't say). */
export interface DeviceRuns {
  threads: number
  fins: number
}

/** A device that joined the account, as its stream says it (`device-joined`), and when this window heard. */
export interface JoinedDevice {
  id: string
  kind: string
  name: string
  platform: string
  enrolledBy: "browser" | "device-code"
  from: { city: string | null; region: string | null; country: string | null } | null
  /** When this window heard of it, in ms since the epoch. */
  at: number
}

/*
 * Adding a machine: what a person runs there, in one place, so Settings, the web and the guide say the same lines.
 * `docs/linux-device.md` is the guide; a line here changes with it.
 */

/** How long the code a joining machine prints can be confirmed, as the cloud gives it out (`docs/linux-device.md`). */
export const JOIN_CODE_MINUTES = 10

/**
 * How long Add a machine says it's waiting before it stops saying so: the code's life and a little to run the line.
 * The account says when a machine joins and never that one didn't, so past this nothing is on its way that a window
 * can know of, and the wait is no longer claimed.
 */
export const JOIN_WAIT_MS = (JOIN_CODE_MINUTES + 2) * 60_000

/** The guide to running Mako on a machine of one's own: building its host or its image, the service, the sign-in's key. */
export const MACHINE_GUIDE_URL = "https://github.com/Verbiflow/mako/blob/main/docs/linux-device.md"

/** The cloud's address as a command takes it, from the host a window shows (`cloud.example.com`, `127.0.0.1:8787`). */
export function cloudAddress(cloud: string): string {
  if (/^https?:\/\//.test(cloud)) return cloud.replace(/\/+$/, "")
  const host = cloud.replace(/:\d+$/, "")
  const loopback = host === "localhost" || host === "[::1]" || host.startsWith("127.") || host.endsWith(".localhost")
  return `${loopback ? "http" : "https"}://${cloud}`
}

/**
 * The line that joins a machine to the account, run where Mako's host is installed: it prints a page and a code to
 * confirm. `cloud` is the account's cloud; left out, the host joins the cloud its build names.
 */
export function joinCommand(cloud: string | undefined): string {
  return cloud ? `mako-host join --cloud ${cloudAddress(cloud)}` : "mako-host join"
}

/** The line after it: the host, running as the device it joined as. */
export const HOST_COMMAND = "mako-host"

/** The image's name as the guide builds it, and the container's. */
export const MACHINE_IMAGE = "mako-device"

/** Where the device image keeps the container's seccomp and AppArmor profiles (`runtime/host/`), which its lines read. */
export const DEVICE_SECURITY_FOLDER = "/usr/local/share/mako"

/**
 * The same in a container of the host's image, its data on a volume so a new container is the same device: it joins on
 * its first start, then runs. Where the window doesn't know the cloud, the line passes the shell's own
 * `MAKO_CLOUD_URL` on, for the person to set: every line here runs as it's written, so none holds a placeholder a
 * shell would read as something else. It lets the container make the user namespaces and mounts that Codex's sandbox
 * (bubblewrap) and Chromium's need and nothing more of what Docker's default profiles refuse: its seccomp profile,
 * which the image carries and Docker reads from the pipe, and its AppArmor profile by name, which
 * `CONTAINER_APPARMOR_COMMAND` loads where Docker has AppArmor and Docker ignores where it hasn't (docs/linux-device.md).
 */
export function containerCommand(cloud: string | undefined): string {
  return `docker run --rm --entrypoint cat ${MACHINE_IMAGE} ${DEVICE_SECURITY_FOLDER}/device-seccomp.json | \\\n  docker run -d --init --name ${MACHINE_IMAGE} -v ${MACHINE_IMAGE}:/data \\\n  --security-opt seccomp=/dev/stdin --security-opt apparmor=${MACHINE_IMAGE} \\\n  -e MAKO_CLOUD_URL=${cloud ? cloudAddress(cloud) : '"$MAKO_CLOUD_URL"'} ${MACHINE_IMAGE}`
}

/**
 * The line that loads the container's AppArmor profile, once, on a machine whose Docker has AppArmor (Ubuntu, Debian):
 * into /etc/apparmor.d, so it loads again at boot, and into the kernel. Docker there refuses to start a container
 * whose profile isn't loaded.
 */
export const CONTAINER_APPARMOR_COMMAND = `docker run --rm --entrypoint cat ${MACHINE_IMAGE} ${DEVICE_SECURITY_FOLDER}/device.apparmor | \\\n  sudo sh -c 'tee /etc/apparmor.d/${MACHINE_IMAGE} | apparmor_parser -r'`

/**
 * The line that starts a stopped container again. A join code that runs out unconfirmed ends the join, and with it
 * the container, which keeps its name: the run line can't run twice ("name is already in use"), and this one starts
 * the same container, which asks for a new code.
 */
export const CONTAINER_START_COMMAND = `docker start ${MACHINE_IMAGE}`

/** Where a container says the page and the code to confirm. */
export const CONTAINER_LOGS_COMMAND = `docker logs -f ${MACHINE_IMAGE}`

/** The page where a signed-in person types a machine's code, when they didn't open the link it printed. */
export function codePage(cloud: string): string {
  return `${cloudAddress(cloud)}/device`
}
