import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Payload, type EventFrame, type Subscription } from "@mako/protocol"
import type { ListedSession } from "@mako/protocol/thread-listing"
import {
  cloudAddress,
  codePage,
  CONTAINER_APPARMOR_COMMAND,
  CONTAINER_LOGS_COMMAND,
  CONTAINER_START_COMMAND,
  containerCommand,
  DEVICE_MAKO_NEEDED,
  DEVICE_SECURITY_FOLDER,
  deviceFacts,
  deviceFamily,
  deviceHealth,
  deviceKindWords,
  HEARD_FRESH_MS,
  healthWords,
  HOST_COMMAND,
  joinCommand,
  MACHINE_IMAGE,
  needsMakoUpdate,
  runPlace,
} from "@mako/host/contracts/account-devices"
import { listedSummary } from "@mako/host/contracts/listed-conversations"
import { choosable, CLOUD_PLACE, defaultPlace, HERE_PLACE, placeLine, placeList } from "@mako/host/contracts/run-places"
import { cloneableMembers, setUpLine, unclonableLine, type FolderSource } from "@mako/host/contracts/place-checkout"
import { cloneableRemote } from "@mako/host/contracts/place-checkout"
import { PlaceHarnessesSchema, placeHarnessBlock, placeHarnessWords } from "@mako/host/contracts/place-harnesses"
import type { HarnessProfile } from "@mako/host/contracts/providers-acp"
import type { JsonValue } from "@mako/host/contracts/json"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { HostMethods } from "@mako/host/transport/methods"
import { z } from "zod"
import { declareDeviceHarnessMethods, placeHarnesses } from "@mako/host/harnesses/place-harnesses"
import { PlaceSignIns, type PlaceSignInDeps } from "@mako/host/harnesses/place-sign-in"
import { followPlaceSignIn, PLACE_SIGN_IN_WAIT_MS, type PlaceSignInWaited } from "@mako/host/contracts/place-sign-in"
import type { AccountCatalog, AccountLoginResult } from "@mako/host/contracts/accounts"
import { answerOf } from "@mako/host/conversations/machine-tool"
import { deviceNameOk, MACHINE_NODE, machineArch, machineNodeBuild, MachineSetups, packedBuild, shellWord, sshDestination, sshProblem } from "@mako/host/usage/machine-setup"
import { MACHINE_SETUP_SCRIPT } from "@mako/host/usage/machine-setup-script"
import { deviceEvidence, placeCounts } from "../src/lib/device-places"
import { placeFix, placeRowFix, updateThere, type PlaceUpdating } from "../src/lib/place-fixes"
import type { DeviceWaker } from "../src/state/device-wake"
import { askDeviceUpdate, deviceUpdatesStore } from "../src/state/device-updates"
import { placeUpdate, type PlaceUpdateDeps } from "@mako/host/application/place-update"
import type { PlaceUpdate } from "@mako/host/contracts/place-update"
import type { UpdateState } from "@mako/host/contracts/automations-usage-updates"
import type { LifecycleCommand, LifecycleState } from "@mako/host/contracts/app-lifecycle"
import type { QuietWhy } from "@mako/protocol/thread-listing"
import { localWords } from "@mako/protocol/computer-words"
import { selectAcpPresence } from "../src/state/acp-presence"
import { acpStore } from "../src/state/acp-state"
import { listLive } from "../src/state/live-recovery"
import { AccountList, accountListStore } from "../src/web-client/account-list"
import { deviceReadings } from "../src/web-client/device-readings"
import { Gateway, type WebConnection } from "../src/web-client/gateway"
import { rowDetail } from "../src/web-client/rows"
import { foldThreads } from "../src/web-client/threads"

/**
 * The account's devices as Settings › Devices & sync › Devices reads them, on a Mac and in a browser by the same rules: what kind a
 * device is, how it stands, whether its Mako is behind, the lines that add a machine, and the mark a Thread on a
 * machine of the person's own wears from the account's list to a rail row and a phone's.
 */

// Mid-afternoon wherever this runs, so "three hours ago" is the same day in every time zone.
const T = new Date(2026, 10, 6, 14, 0, 0).getTime()
const at = (minutes: number) => new Date(T + minutes * 60_000).toISOString()

test("a device's kind is its family and its system", () => {
  assert.equal(deviceFamily("desktop"), "mac")
  assert.equal(deviceFamily("runtime"), "machine")
  assert.equal(deviceFamily("cli"), "terminal")
  assert.equal(deviceFamily("browser"), "browser")
  assert.equal(deviceFamily("watch"), "other", "a kind a newer cloud adds is read, never refused")
  assert.equal(deviceKindWords({ kind: "desktop", platform: "macOS 26.0" }), "Mac")
  assert.equal(deviceKindWords({ kind: "runtime", platform: "Linux x64 · Ubuntu 24.04" }), "Linux machine")
  assert.equal(deviceKindWords({ kind: "runtime", platform: "macOS 26.0" }), "Mac with no window")
  assert.equal(deviceKindWords({ kind: "runtime", platform: "FreeBSD 15" }), "Machine")
  assert.equal(deviceKindWords({ kind: "watch", platform: "watchOS" }), "Device")
})

test("a row's facts say each thing once", () => {
  assert.deepEqual(deviceFacts({ kind: "runtime", platform: "Linux x64 · Ubuntu 24.04", appVersion: "0.4.0" }), ["Linux machine", "x64", "Ubuntu 24.04", "Mako 0.4.0"], "Linux is said by the kind, not again by the system")
  assert.deepEqual(deviceFacts({ kind: "runtime", platform: "Linux", appVersion: null }), ["Linux machine"])
  assert.deepEqual(deviceFacts({ kind: "desktop", platform: "macOS 26.0", appVersion: "0.4.0" }), ["Mac", "macOS 26.0", "Mako 0.4.0"])
  assert.deepEqual(deviceFacts({ kind: "cli", platform: "Linux", appVersion: null }), ["Terminal", "Linux"], "a terminal's system is all that says Linux")
  assert.deepEqual(deviceFacts({ kind: "runtime", platform: "macOS 26.0", appVersion: undefined }), ["Mac with no window", "macOS 26.0"])
})

test("health: this device, the account's word, then when it was last seen", () => {
  const joined = { createdAt: at(-60 * 24), lastSeenAt: at(-60 * 24) }
  assert.deepEqual(deviceHealth(joined, { current: true, now: T }), { state: "online" }, "this device is here")
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-2) }, { current: false, now: T }), { state: "online" })
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-180) }, { current: false, now: T }), { state: "quiet", since: T - 180 * 60_000 })
  // The account's word on its link wins over a record's write: up is online, quiet is quiet since the link went, and a
  // link down a moment (not yet quiet) leaves it to the record.
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-180), link: { up: true, at: at(-300), quiet: false } }, { current: false, now: T }), { state: "online" }, "a live link with a stale record")
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-2), link: { up: false, at: at(-7), quiet: true } }, { current: false, now: T }), { state: "quiet", since: T - 7 * 60_000 }, "said quiet though its record is fresh")
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-2), link: { up: false, at: at(0), quiet: false } }, { current: false, now: T }), { state: "online" }, "down a moment")
  assert.deepEqual(deviceHealth(joined, { current: false, now: T }), { state: "never" }, "seen only as it joined: it never connected")
  // The account's own word wins over a sign-in taken a moment ago, and is never later than now.
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-1) }, { current: false, quietSince: at(-30), now: T }), { state: "quiet", since: T - 30 * 60_000 })
  assert.deepEqual(deviceHealth({}, { current: false, quietSince: at(5), now: T }), { state: "quiet", since: T })
  // A list that holds no times of a device (a browser's kept one): there if it lists Sessions, else unknown as never.
  assert.deepEqual(deviceHealth({}, { current: false, heard: true, now: T }), { state: "online" })
  assert.deepEqual(deviceHealth({}, { current: false, now: T }), { state: "never" })
  assert.equal(healthWords({ state: "online" }, T), "Online now")
  assert.equal(healthWords({ state: "never" }, T), "Never connected")
  assert.match(healthWords({ state: "quiet", since: T - 3 * 3_600_000 }, T), /^Quiet since \d{1,2}[:.]\d{2}/)
  assert.match(healthWords({ state: "quiet", since: T - 12 * 24 * 3_600_000 }, T), /^Quiet since \D+ ?\d|^Quiet since \d+ \D+/, "another day's says the day")
  // A device that said why it went names it.
  assert.match(healthWords({ state: "quiet", since: T - 3 * 3_600_000 }, T, "sleep"), /^Asleep since \d{1,2}[:.]\d{2}/)
  assert.match(healthWords({ state: "quiet", since: T - 3 * 3_600_000 }, T, "quit"), /^Mako closed since /)
  assert.match(healthWords({ state: "quiet", since: T - 3 * 3_600_000 }, T, "sign-out"), /^Signed out since /)
})

test("only a known older release needs Mako's update", () => {
  assert.equal(needsMakoUpdate("0.1.37"), true)
  assert.equal(needsMakoUpdate("0.1.9"), true, "numbers, not text: 9 is below 38")
  assert.equal(needsMakoUpdate(DEVICE_MAKO_NEEDED), false)
  assert.equal(needsMakoUpdate("0.4.0"), false)
  assert.equal(needsMakoUpdate("1.0"), false)
  assert.equal(needsMakoUpdate("0.1.38-beta.2"), false)
  assert.equal(needsMakoUpdate("0.0.1"), false, "a checkout's build has no release to compare")
  assert.equal(needsMakoUpdate("0.0.1+development"), false)
  assert.equal(needsMakoUpdate(null), false, "a device that never said its version isn't called behind")
  assert.equal(needsMakoUpdate(undefined), false)
  assert.equal(needsMakoUpdate("nightly"), false)
  assert.equal(needsMakoUpdate("0.4.0", "0.5.0"), true)
})

test("the places a new Thread can start: this Mac, the others that can take one by when they were used, the rest saying why, then the cloud", () => {
  const up = { up: true, at: at(-30), quiet: false }
  const devices = [
    { id: "mac", kind: "desktop", name: "MacBook", platform: "macOS 26.0", appVersion: "0.4.0", createdAt: at(-60 * 24 * 30), lastSeenAt: at(-1) },
    { id: "studio", kind: "desktop", name: "Studio", platform: "macOS 26.0", appVersion: "0.4.0", createdAt: at(-60 * 24 * 10), lastSeenAt: at(-180) },
    { id: "box", kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04", appVersion: "0.4.0", link: up },
    { id: "loft", kind: "desktop", name: "Loft", platform: "macOS 26.0", appVersion: "0.4.0", link: up },
    { id: "rig", kind: "runtime", name: "gpu-rig", platform: "Linux x64 · Debian 13", appVersion: "0.4.0", link: { up: false, at: at(-134), quiet: true } },
    { id: "den", kind: "desktop", name: "Den", platform: "macOS 26.0", appVersion: "0.4.0", link: { up: false, at: at(-20), quiet: true, why: "sleep" as const } },
    { id: "nas", kind: "runtime", name: "nas", platform: "Linux arm64 · Alpine 3.22", appVersion: "0.1.37", link: up },
    { id: "term", kind: "cli", name: "ada-terminal", platform: "Linux", appVersion: null },
    { id: "phone", kind: "browser", name: "Safari", platform: "iOS" },
    { id: "fresh", kind: "runtime", name: "fresh", platform: "Linux x64", appVersion: "0.4.0", createdAt: at(-60 * 24), lastSeenAt: at(-60 * 24) },
  ]
  const used = new Map([["studio", T - 1_000], ["box", T - 50_000], ["loft", T - 10_000]])
  const list = placeList({ devices, current: "mac", hereName: "This Mac", used, cloud: true, now: T })
  assert.deepEqual(list.map((place) => place.key), [HERE_PLACE, "loft", "box", "studio", "den", "fresh", "rig", "nas", CLOUD_PLACE], "this Mac, those that can start by use, those that can't, the cloud; never a terminal or a browser")
  const of = (key: string) => list.find((place) => place.key === key)!
  assert.deepEqual([of(HERE_PLACE).name, of(HERE_PLACE).mark, choosable(of(HERE_PLACE)), placeLine(of(HERE_PLACE), T)], ["This Mac", "device", true, undefined])
  assert.deepEqual([of("box").mark, choosable(of("box")), placeLine(of("box"), T)], ["machine", true, "Online"], "a Linux machine is a place, under its server")
  assert.deepEqual([of("loft").mark, placeLine(of("loft"), T)], ["device", "Online"])
  assert.equal(choosable(of("studio")), false, "quiet by its record")
  assert.match(placeLine(of("studio"), T)!, /^Off since \d{1,2}[:.]\d{2}/, "quiet without a word is off")
  assert.match(placeLine(of("rig"), T)!, /^Off since \d{1,2}[:.]\d{2}/, "the account's word on its link")
  assert.match(placeLine(of("den"), T)!, /^Asleep since \d{1,2}[:.]\d{2}/, "its link says why it went")
  assert.deepEqual([choosable(of("nas")), placeLine(of("nas"), T)], [false, "Needs Mako's update"], "behind on Mako, though online")
  assert.deepEqual([choosable(of("fresh")), placeLine(of("fresh"), T)], [false, "Never connected"])
  assert.match(placeLine({ kind: "device", key: "x", deviceId: "x", name: "x", family: "mac", mark: "device", usedAt: 0, stop: { kind: "quiet", since: T - 3 * 24 * 3_600_000 } }, T)!, /^Off since \D+ ?\d|^Off since \d+ \D+/, "another day's says the day")
  assert.equal(placeLine(of(CLOUD_PLACE), T), undefined)
  // The account's word that a device is quiet wins over its link, and a list that hears it now says it's there.
  const said = placeList({ devices, current: "mac", quiet: new Map([["box", at(-5)]]), heard: new Set(["studio"]), cloud: false, now: T })
  assert.deepEqual(said.map((place) => place.key), [HERE_PLACE, "loft", "studio", "box", "den", "fresh", "rig", "nas"], "no cloud without it")
  const quietBox = said.find((place) => place.key === "box")
  assert.equal(quietBox?.kind === "device" ? quietBox.stop?.kind : undefined, "quiet")
  // A browser lists no "here", and keeps what it chose while that can still start one.
  const browser = placeList({ devices, cloud: true, now: T })
  assert.equal(browser.some((place) => place.kind === "here"), false)
  assert.equal(browser.find((place) => place.key === "mac")?.kind, "device", "a browser's list holds the Mac a desk calls this one")
  assert.equal(defaultPlace(browser, "studio")?.key, "box", "remembered but quiet: the first that can")
  assert.equal(defaultPlace(browser, "loft")!.key, "loft")
  assert.equal(defaultPlace(browser, "nas")!.key, "box", "remembered but behind: the first that can")
})

test("a device without the project says what it would clone, or exactly why it can't, never that it's away", () => {
  const project = (members: { path: string; remote?: string }[]): Extract<FolderSource, { kind: "project" }> => ({ kind: "project", name: "monorepo", members })
  const whole = project([{ path: "docs", remote: "https://github.com/acme/docs.git" }, { path: "mako", remote: "git@github.com:acme/mako.git" }, { path: "api", remote: "https://github.com/acme/api" }])
  assert.equal(unclonableLine("build-box", whole), undefined)
  assert.deepEqual(cloneableMembers(whole), whole.members)
  assert.equal(setUpLine(whole), "Uses its folder of this project, or clones its 3 repositories there")
  assert.equal(unclonableLine("build-box", project([{ path: "docs" }, { path: "mako", remote: "https://github.com/acme/mako.git" }])), "build-box doesn't have this project yet, and docs has no remote build-box can clone.")
  assert.equal(unclonableLine("build-box", project([{ path: "docs" }, { path: "web", remote: "/Users/someone/web.git" }, { path: "mako", remote: "https://github.com/acme/mako.git" }])), "build-box doesn't have this project yet, and docs and web have no remote build-box can clone.")
  assert.equal(unclonableLine("build-box", project([{ path: "docs" }, { path: "web" }])), "build-box doesn't have this project yet, and its repositories have no remote build-box can clone.")
  assert.equal(cloneableMembers(project([{ path: "docs" }, { path: "mako", remote: "https://github.com/acme/mako.git" }])), undefined, "all or nothing")
  assert.equal(unclonableLine("build-box", { kind: "none", why: "no-remote" }), "build-box doesn't have this project yet, and its repository has no remote build-box can clone.")
  assert.equal(unclonableLine("build-box", { kind: "none", why: "not-git" }), "build-box doesn't have this folder, and it isn't a Git repository build-box can clone.")
  assert.equal(unclonableLine("build-box", { kind: "repository", remote: "git@github.com:acme/shop.git" }), undefined)
  assert.match(unclonableLine("build-box", { kind: "repository", remote: "/Users/someone/shop.git" })!, /remote is a folder on this computer/)
  for (const line of [unclonableLine("build-box", { kind: "none", why: "too-many" })!, unclonableLine("build-box", project([{ path: "docs" }]))!])
    assert.doesNotMatch(line, /offline|asleep|off since|unavailable|reconnect/i)
})

test("each row that can't take a Thread offers what brings its device back: an action from here, else what to do on it", async () => {
  const quiet = (why?: QuietWhy) => ({ up: false, at: at(-20), quiet: true, ...why && { why } })
  const devices = [
    { id: "den", kind: "desktop", name: "Den", platform: "macOS 26.0", appVersion: "0.4.0", link: quiet("sleep") },
    { id: "loft", kind: "desktop", name: "Loft", platform: "macOS 26.0", appVersion: "0.4.0", link: quiet("quit") },
    { id: "attic", kind: "desktop", name: "Attic", platform: "macOS 26.0", appVersion: "0.4.0", link: quiet("sign-out") },
    { id: "rig", kind: "runtime", name: "gpu-rig", platform: "Linux x64", appVersion: "0.4.0", link: quiet() },
    { id: "box", kind: "runtime", name: "build-box", platform: "Linux x64", appVersion: "0.4.0", link: quiet("quit") },
    { id: "old", kind: "desktop", name: "Old Mac", platform: "macOS 26.0", appVersion: "0.1.37", link: { up: true, at: at(-20), quiet: false } },
    { id: "nas", kind: "runtime", name: "nas", platform: "Linux arm64", appVersion: "0.1.37", link: { up: true, at: at(-20), quiet: false } },
    { id: "vm", kind: "runtime", name: "vm", platform: "Linux x64", appVersion: "0.1.37", link: { up: true, at: at(-20), quiet: false } },
    { id: "sleepy", kind: "desktop", name: "Sleepy", platform: "macOS 26.0", appVersion: "0.1.37", link: quiet("sleep") },
  ]
  const list = placeList({ devices, cloud: true, now: T })
  const of = (key: string) => list.find((place) => place.key === key)!
  const setUp = new Set(["box", "nas"])
  const ran: string[] = []
  let waker: DeviceWaker | undefined
  let updating = new Map<string, PlaceUpdating>()
  const row = (key: string) => {
    const fix = placeRowFix(of(key), T, { reach: (device) => ({ setUp: setUp.has(device), asksUpdates: true }), updating: (device) => updating.get(device), waker, run: (place, kind) => ran.push(`${kind} ${place.name}`) })
    return { line: fix.line, fix: fix.fix, action: fix.action?.label }
  }
  assert.match(row("den").line!, /^Asleep since /)
  assert.deepEqual(row("den").fix, "Wake Den: press a key or open its lid. Mako reconnects by itself.", "nothing here wakes it: how, on it")
  assert.deepEqual([row("loft").fix, row("loft").action], ["Open Mako on Loft.", undefined])
  assert.match(row("loft").line!, /^Mako closed since /)
  assert.deepEqual([row("attic").fix, row("attic").line?.startsWith("Signed out since ")], ["Sign in to Mako on Attic with this account.", true])
  assert.deepEqual([row("rig").fix, row("rig").line?.startsWith("Off since ")], ["Wake gpu-rig or check its network; Mako reconnects by itself.", true])
  assert.deepEqual([row("box").action, row("box").fix], ["Start Mako on build-box", undefined], "a machine this Mac set up: its service started over SSH")
  assert.deepEqual([row("old").line, row("old").action], ["Needs Mako's update", "Update Old Mac"], "a Mac on its link updates itself")
  assert.deepEqual([row("nas").action], ["Update nas"], "a machine this Mac set up is set up again from this build")
  assert.deepEqual([row("vm").action, row("vm").fix], [undefined, updateThere({ name: "vm", family: "machine" })], "a machine joined by hand: what updates it")
  assert.match(row("vm").fix!, /Settings › Devices › Add a machine, over SSH to vm/)
  assert.deepEqual([row("sleepy").line, row("sleepy").fix], ["Needs Mako's update", "Wake Sleepy: press a key or open its lid. Mako reconnects by itself."], "behind and asleep: woken first, since nothing reaches it")
  // The Wake slot filled: each sleeping or silent device's row offers its action, and pressing it runs it.
  waker = (device) => (device.family === "mac" ? { label: `Wake ${device.name}`, run: () => ran.push(`wake ${device.name}`) } : undefined)
  assert.deepEqual([row("den").action, row("den").fix], ["Wake Den", undefined])
  assert.deepEqual([row("rig").action, row("rig").fix], [undefined, "Wake gpu-rig or check its network; Mako reconnects by itself."], "the waker says which it wakes")
  placeRowFix(of("den"), T, { reach: () => ({ setUp: false, asksUpdates: true }), updating: () => undefined, waker, run: () => {} }).action?.run()
  placeRowFix(of("nas"), T, { reach: (device) => ({ setUp: setUp.has(device), asksUpdates: true }), updating: () => undefined, waker, run: (place, kind) => ran.push(`${kind} ${place.name}`) }).action?.run()
  assert.deepEqual(ran, ["wake Den", "setup nas"])
  // While it goes, the row says how, with no second press; stopped, it says why, and Try again asks again.
  updating = new Map<string, PlaceUpdating>([["old", { kind: "self", update: { kind: "installing", version: "0.4.1" } }], ["nas", { kind: "setup", line: "Installing Mako's host on nas", step: "working" }]])
  assert.deepEqual(row("old"), { line: "Updating… it installs once Old Mac's turns end, then Mako restarts there", fix: undefined, action: undefined })
  assert.deepEqual(row("nas"), { line: "Installing Mako's host on nas", fix: undefined, action: undefined })
  updating = new Map<string, PlaceUpdating>([["old", { kind: "self", update: { kind: "unsupported", why: "Mako there doesn't update itself." } }], ["nas", { kind: "setup", line: "nas didn't accept this Mac's SSH key.", step: "failed", run: "ssh-copy-id ada@nas" }]])
  assert.deepEqual(row("old"), { line: "Needs Mako's update", fix: "Update Mako on Old Mac: Settings › Maintenance there.", action: undefined })
  assert.deepEqual(row("nas"), { line: "nas didn't accept this Mac's SSH key.", fix: localWords("Run ssh-copy-id ada@nas in this Mac's Terminal, then try again."), action: "Try again" })
  assert.deepEqual(placeFix(list.find((place) => place.kind === "cloud")!, { setUp: false, asksUpdates: true }), undefined)
})

test("a device asked for its update looks, then installs it once its turns end; asked again it says how that stands", async () => {
  let state: UpdateState = { status: "current", version: "0.4.0" }
  let operation: LifecycleState["operation"] = { kind: "idle" }
  const commands: LifecycleCommand[] = []
  const deps: PlaceUpdateDeps = {
    updates: { state: () => state, check: async () => state },
    lifecycle: { snapshot: () => ({ work: [], revision: "r", operation }), command: async (command) => {
      commands.push(command)
      if (command.kind === "wait") operation = { kind: "waiting", action: command.action }
      return { work: [], revision: "r", operation }
    } },
  }
  assert.deepEqual(await placeUpdate(deps), { kind: "current", version: "0.4.0" })
  state = { status: "downloading", version: "0.4.0", available: "0.4.1", progress: 40 }
  assert.deepEqual(await placeUpdate(deps), { kind: "downloading", version: "0.4.1", progress: 40 })
  state = { status: "ready", version: "0.4.0", available: "0.4.1" }
  assert.deepEqual(await placeUpdate(deps), { kind: "installing", version: "0.4.1" })
  assert.deepEqual(commands, [{ kind: "wait", action: "install" }], "it waits for the turns to end, as Install once agents finish does")
  assert.deepEqual(await placeUpdate(deps), { kind: "installing", version: "0.4.1" }, "asked again, the same install")
  assert.equal(commands.length, 1)
  state = { status: "unsupported", version: "0.0.1" }
  operation = { kind: "idle" }
  assert.deepEqual(await placeUpdate(deps), { kind: "unsupported", why: "Mako there doesn't update itself." })
  // Followed from the asking client until its Mako is current: asked again while it goes, cleared once it's current.
  let asks = 0
  let current = false
  const answers: PlaceUpdate[] = [{ kind: "checking" }, { kind: "downloading", progress: 50 }, { kind: "installing" }]
  await askDeviceUpdate("old", async () => answers[Math.min(asks++, answers.length - 1)]!, { refresh: () => (current = asks >= 3), current: () => current, wait: async () => {} })
  assert.equal(asks, 3)
  assert.equal(deviceUpdatesStore.get().updating.old, undefined, "current: nothing more to say")
  await askDeviceUpdate("gone", async () => { throw new Error("Studio didn't answer.") }, { refresh: () => {}, current: () => false, wait: async () => {} })
  assert.deepEqual(deviceUpdatesStore.get().updating.gone, { kind: "failed", why: "Studio didn't answer." })
})

test("only a remote another device can clone is asked of it: a URL or an scp-like address, never a path", () => {
  assert.equal(cloneableRemote("git@github.com:acme/app.git"), true)
  assert.equal(cloneableRemote("https://github.com/acme/app"), true)
  assert.equal(cloneableRemote("ssh://git@gitlab.example.com:2222/acme/app.git"), true)
  assert.equal(cloneableRemote("/Users/ada/src/app"), false)
  assert.equal(cloneableRemote("file:///Users/ada/src/app"), false)
  assert.equal(cloneableRemote("../app"), false)
  assert.equal(cloneableRemote("--upload-pack=touch /tmp/x"), false)
  assert.equal(cloneableRemote(""), false)
})

test("the lines that add a machine name the account's cloud", () => {
  assert.equal(cloudAddress("cloud.example.com"), "https://cloud.example.com")
  assert.equal(cloudAddress("127.0.0.1:8787"), "http://127.0.0.1:8787")
  assert.equal(cloudAddress("localhost:8787"), "http://localhost:8787")
  assert.equal(cloudAddress("https://cloud.example.com/"), "https://cloud.example.com")
  assert.equal(joinCommand("cloud.example.com"), "mako-host join --cloud https://cloud.example.com")
  assert.equal(joinCommand(undefined), "mako-host join", "a window that can't say the cloud leaves it to the host's build")
  const seccomp = "docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device-seccomp.json | \\\n  docker run -d --init --name mako-device -v mako-device:/data \\\n  --security-opt seccomp=/dev/stdin --security-opt apparmor=mako-device \\\n"
  assert.equal(containerCommand("cloud.example.com"), `${seccomp}  -e MAKO_CLOUD_URL=https://cloud.example.com mako-device`)
  assert.equal(containerCommand(undefined), `${seccomp}  -e MAKO_CLOUD_URL="$MAKO_CLOUD_URL" mako-device`, "a window that can't say the cloud passes the shell's own on")
  assert.equal(CONTAINER_APPARMOR_COMMAND, "docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device.apparmor | \\\n  sudo sh -c 'tee /etc/apparmor.d/mako-device | apparmor_parser -r'")
  assert.equal(codePage("cloud.example.com"), "https://cloud.example.com/device")
})

/** A Docker seccomp profile's rules, as `runtime/host/device-seccomp.json` writes them. */
const Conditions = z.object({ caps: z.array(z.string()).optional(), arches: z.array(z.string()).optional() }).optional()
const SeccompProfileSchema = z.object({
  defaultAction: z.string(),
  syscalls: z.array(z.object({
    names: z.array(z.string()),
    action: z.string(),
    errnoRet: z.number().optional(),
    args: z.array(z.object({ index: z.number(), value: z.number(), valueTwo: z.number().optional(), op: z.string() })).optional(),
    comment: z.string().optional(),
    includes: Conditions,
    excludes: Conditions,
  })),
})
type SeccompRule = z.infer<typeof SeccompProfileSchema>["syscalls"][number]

test("the device container's profiles add to Docker's defaults only the namespaces and mounts the sandboxes make", () => {
  const profile = SeccompProfileSchema.parse(JSON.parse(readFileSync("runtime/host/device-seccomp.json", "utf8")))
  assert.equal(profile.defaultAction, "SCMP_ACT_ERRNO", "what no rule names is refused")
  // The rules a container with Docker's default capabilities gets, on x64 or arm64: none holds CAP_SYS_ADMIN.
  const DEFAULT_CAPS = ["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_FSETID", "CAP_FOWNER", "CAP_MKNOD", "CAP_NET_RAW", "CAP_SETGID", "CAP_SETUID", "CAP_SETFCAP", "CAP_SETPCAP", "CAP_NET_BIND_SERVICE", "CAP_SYS_CHROOT", "CAP_KILL", "CAP_AUDIT_WRITE"]
  const applies = (rule: SeccompRule) =>
    (rule.includes?.caps ?? []).every((cap) => DEFAULT_CAPS.includes(cap)) && !(rule.excludes?.caps ?? []).some((cap) => DEFAULT_CAPS.includes(cap))
    && (!rule.includes?.arches || rule.includes.arches.includes("amd64")) && !rule.excludes?.arches?.includes("amd64")
  const allowing = (name: string) => profile.syscalls.filter((rule) => applies(rule) && rule.action === "SCMP_ACT_ALLOW" && rule.names.includes(name))
  // Mako's rules are the four its comments name; everything else is Docker's.
  const mako = profile.syscalls.filter((rule) => rule.comment?.startsWith("Mako:"))
  assert.deepEqual(mako.map((rule) => rule.names.join(",")), ["clone", "clone", "unshare", "mount,umount2,pivot_root"])
  const NEWUTS = 0x04000000, NEWCGROUP = 0x02000000, NEWUSER = 0x10000000
  // clone: any namespace but UTS and cgroup (on s390 its flags are its second argument).
  for (const rule of mako.slice(0, 2)) assert.deepEqual(rule.args?.map(({ value, valueTwo, op }) => ({ value, valueTwo, op })), [{ value: NEWUTS | NEWCGROUP, valueTwo: 0, op: "SCMP_CMP_MASKED_EQ" }])
  assert.deepEqual(mako[2].args, [{ index: 0, value: NEWUSER, op: "SCMP_CMP_EQ" }], "unshare makes a user namespace alone")
  // Each of the four applies only without CAP_SYS_ADMIN, where Docker's own rule doesn't.
  for (const rule of mako) assert.deepEqual(rule.excludes?.caps, ["CAP_SYS_ADMIN"])
  for (const name of ["mount", "umount2", "pivot_root", "unshare"]) assert.deepEqual(allowing(name).map((rule) => rule.comment?.startsWith("Mako:")), [true], `${name} is allowed only by Mako's rule`)
  // clone3 answers ENOSYS still, as Docker's does: callers fall back to clone, whose flags the profile reads.
  assert.deepEqual(profile.syscalls.filter((rule) => applies(rule) && rule.names.includes("clone3")).map((rule) => [rule.action, rule.errnoRet]), [["SCMP_ACT_ERRNO", 38]])
  // What Docker's default refuses and a sandbox never calls stays refused.
  for (const name of ["setns", "keyctl", "add_key", "request_key", "bpf", "io_uring_setup", "perf_event_open", "open_by_handle_at", "fsopen", "move_mount", "open_tree", "mount_setattr"])
    assert.deepEqual(allowing(name), [], `${name} stays refused`)

  // AppArmor: docker-default with its `deny mount` given up for bubblewrap's mounts and pivot_root, by the name the
  // line starts the container with, and the image's copy where the lines read it.
  const apparmor = readFileSync("runtime/host/device.apparmor", "utf8")
  assert.match(apparmor, new RegExp(`^profile ${MACHINE_IMAGE} flags=\\(attach_disconnected,mediate_deleted\\) \\{$`, "m"))
  assert.match(apparmor, /^abi <abi\/3\.0>,$/m, "AppArmor's 3.0 policy, whose network rule covers Unix sockets")
  assert.doesNotMatch(apparmor, /^\s*deny mount,/m)
  assert.deepEqual(apparmor.match(/^\s*(mount|pivot_root)\b.*$/gm)?.map((rule) => rule.trim().split(/[\s,]+/)[0]), ["mount", "mount", "mount", "mount", "mount", "mount", "mount", "pivot_root"])
  for (const kept of ["deny @{PROC}/sysrq-trigger rwklx,", "deny /sys/firmware/** rwklx,", "deny /sys/kernel/security/** rwklx,", "deny network vsock,"]) assert.ok(apparmor.includes(kept), kept)
  assert.match(readFileSync("runtime/host/Dockerfile", "utf8"), new RegExp(`^COPY device/ ${DEVICE_SECURITY_FOLDER}/$`, "m"))
})

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const BOX = uuid(900)
const STUDIO = uuid(901)
const row = (n: number, runsOn: ListedSession["runsOn"]): ListedSession => ({
  session: uuid(n), thread: uuid(100 + n), conversation: uuid(200 + n), harness: "codex", title: `Session ${n}`, state: "idle", folder: "/srv/api",
  createdAt: at(-90), activityAt: at(-5), generation: 1, runsOn, listedAt: at(-5),
})

test("a Thread on a machine of the person's own is marked from the account's list to a row", () => {
  assert.equal(runPlace(true, undefined), "cloud")
  assert.equal(runPlace(false, "runtime"), "machine")
  assert.equal(runPlace(false, "desktop"), "device")
  assert.equal(runPlace(false, undefined), "device", "a device the list hasn't named reads as a computer")

  // As a Mac's host lists it to its window, and the window's rail reads it.
  const onBox = listedSummary(row(1, { kind: "device", deviceId: BOX }), "build-box", undefined, "runtime")
  const onStudio = listedSummary(row(2, { kind: "device", deviceId: STUDIO }), "Studio", undefined, "desktop")
  const inCloud = listedSummary(row(3, { kind: "cloud", threadId: `t-${"0".repeat(16)}` }), "a cloud machine", undefined, "runtime")
  assert.equal(onBox.elsewhereKind, "runtime")
  assert.equal(onStudio.elsewhereKind, "desktop")
  assert.equal(inCloud.elsewhereKind, undefined, "a cloud Thread's machine is no device of the account")
  assert.equal(listedSummary(row(4, { kind: "device", deviceId: BOX }), "build-box", undefined).elsewhereKind, undefined, "a host before it says none")
  listLive([onBox, onStudio, inCloud])
  const presences = new Map(selectAcpPresence(acpStore.get()).map((presence) => [presence.key, presence]))
  assert.equal(presences.get(uuid(201))?.elsewhereKind, "runtime")
  assert.equal(presences.get(uuid(201))?.elsewhere, "build-box")
  assert.equal(presences.get(uuid(202))?.elsewhereKind, "desktop")
  assert.equal(presences.get(uuid(203))?.elsewhereKind, undefined)

  // As a browser folds the same list: the machine's Thread, and a Thread split between a machine and a Mac.
  const devices = new Map([
    [BOX, { id: BOX, kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04" }],
    [STUDIO, { id: STUDIO, kind: "desktop", name: "Studio", platform: "macOS 26.0" }],
  ])
  const split = { ...row(5, { kind: "device", deviceId: STUDIO }), thread: uuid(106) }
  const list = { rows: [row(1, { kind: "device", deviceId: BOX }), row(2, { kind: "device", deviceId: STUDIO }), row(6, { kind: "device", deviceId: BOX }), split], devices, quiet: new Map<string, string>(), waiting: new Map(), archived: [] }
  const threads = new Map(foldThreads(list).threads.map((thread) => [thread.id, thread]))
  assert.equal(threads.get(uuid(101))?.machine, true)
  assert.equal(threads.get(uuid(101))?.sessions[0]?.summary.elsewhereKind, "runtime")
  assert.equal(threads.get(uuid(102))?.machine, undefined)
  assert.equal(threads.get(uuid(106))?.machine, undefined, "only a Thread wholly on machines wears the server")
  assert.equal(rowDetail(threads.get(uuid(101))!, true).place, "machine")
  assert.equal(rowDetail(threads.get(uuid(102))!, true).place, "device")
})

const DAY = 24 * 60 * 60_000

/** How a test's gateway answers its reads: as it should, refusing each, or never answering one. */
type Answering = "up" | "down" | "silent"

/**
 * A browser's own list (`AccountList`) on its own gateway class, with what the gateway would answer given here: the
 * two reads the list makes and the account's stream it follows. The machine is as the gateway lists one that joined
 * 20 minutes ago and never renewed: its `lastSeenAt` is its join's. `storage` is the browser's, kept between visits.
 */
function browserList(storage: Map<string, string>) {
  const joined = new Date(Date.now() - 20 * 60_000).toISOString()
  const machine = { id: BOX, kind: "runtime", name: "review-build-box", platform: "Linux x64", appVersion: "0.4.0", enrolledBy: "device-code", createdAt: joined, lastSeenAt: joined, enrolledFrom: null }
  const held = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } })
  const reads = { devices: 0, sessions: 0 }
  let deviceRead: Promise<void> | undefined
  let answering: Answering = "up"
  const frames: EventFrame[] = []
  const waiting: Array<{ resolve: (frame: EventFrame) => void; reject: (error: Error) => void }> = []
  const subscription: Subscription = {
    next: () => new Promise((resolve, reject) => (frames.length ? resolve(frames.shift()!) : waiting.push({ resolve, reject }))),
    close: () => {},
  }
  const gateway = new Gateway({ origin: "https://app.example.com", connect: async () => ({ token: "t", expiresAt: Date.now() + 300_000, deviceId: uuid(1), account: { id: "ana", name: "Ana", email: "ana@example.com", image: null, entitlements: [] } }) })
  Object.defineProperty(gateway, "rest", {
    value: async (_method: string, path: string) => {
      if (answering === "silent") return new Promise(() => {})
      if (answering === "down") throw new Error("The gateway couldn't be reached")
      if (path === "/v1/sessions") {
        reads.sessions += 1
        return { sessions: [], seq: 0 }
      }
      if (path === "/v1/devices") {
        reads.devices += 1
        if (deviceRead) await deviceRead
        return { devices: [machine] }
      }
      throw new Error(`no ${path} in this test`)
    },
  })
  Object.defineProperty(gateway, "session", { value: { removed: () => {}, subscribe: () => subscription, close: () => {}, wake: () => {}, probe: () => {} } })
  const before = accountListStore.get()
  const list = new AccountList(gateway, "ana")
  return {
    list,
    reads,
    holdDevices(until: Promise<void>) { deviceRead = until },
    /** How the gateway answers its reads from now on. */
    answer(how: Answering) {
      answering = how
    },
    /** An event of the account's stream, as the gateway sends it. */
    send(seq: number, event: Parameters<typeof Payload.of>[0]) {
      // SAFETY: an event frame as the list reads one: its number and its payload, nothing else of the envelope.
      const frame = { seq, event: Payload.of(event) } as EventFrame
      const next = waiting.shift()
      if (next) next.resolve(frame)
      else frames.push(frame)
    },
    /** The stream ends: its socket dropped. */
    drop() {
      waiting.shift()?.reject(new Error("The connection closed"))
    },
    /** A Session the machine runs now, as its report lists it. */
    working: () => ({ ...row(7, { kind: "device", deviceId: BOX }), state: "working", createdAt: new Date().toISOString(), activityAt: new Date().toISOString(), listedAt: new Date().toISOString() }),
    /** The machine's health as Settings › Devices & sync › Devices reads it, from the list as it stands: the list's word, then its record. */
    health(now = Date.now()) {
      const state = accountListStore.get()
      const readings = deviceReadings(state, now)
      return deviceHealth(state.devices.get(BOX)!, { current: false, quietSince: readings.quiet.get(BOX), heard: readings.heard.has(BOX), now })
    },
    close() {
      list.stop()
      accountListStore.set(before)
      if (held) Object.defineProperty(globalThis, "localStorage", held)
      else Reflect.deleteProperty(globalThis, "localStorage")
    },
  }
}

async function until(what: string, check: () => boolean) {
  const deadline = Date.now() + 3_000
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Runs `run` with this process's clock moved forward by `ms`, as the list and a window read it. */
async function later<Result>(ms: number, run: () => Result | Promise<Result>): Promise<Result> {
  const read = Date.now
  Date.now = () => read() + ms
  try {
    return await run()
  } finally {
    Date.now = read
  }
}

test("a device with a live Session is there, however old its record: a live stream past the timestamp's threshold, through the browser's own list", async () => {
  const browser = browserList(new Map())
  try {
    browser.list.start()
    await until("the list followed", () => accountListStore.get().phase === "live" && accountListStore.get().devices.has(BOX))
    assert.deepEqual(browser.health(), { state: "never" }, "joined and nothing heard of it: it never connected")

    // It runs a Session now, said on the account's stream. Its record isn't read again; the list is the evidence.
    browser.send(1, { type: "sessions-listed", sessions: [browser.working()] })
    await until("its Session listed", () => accountListStore.get().rows.length === 1)
    assert.equal(browser.reads.devices, 1, "its record was read once, 20 minutes stale by its own time")
    assert.deepEqual(deviceReadings(accountListStore.get(), Date.now()).runs.get(BOX), { threads: 1, fins: 0 })
    assert.deepEqual(browser.health(), { state: "online" }, "a device with a live Session is there")

    // The account stops hearing from it: quiet since then, its own word, over the row it still lists.
    const since = new Date(Date.now() - 3 * 60_000).toISOString()
    browser.send(2, { type: "device-quiet", deviceId: BOX, since })
    await until("the account's word on it", () => accountListStore.get().quiet.has(BOX))
    assert.deepEqual(browser.health(), { state: "quiet", since: Date.parse(since) })

    // Heard from again: there, by the same row.
    browser.send(3, { type: "device-quiet", deviceId: BOX, since: null })
    await until("heard from again", () => !accountListStore.get().quiet.has(BOX))
    assert.deepEqual(browser.health(), { state: "online" })
  } finally {
    browser.close()
  }
})

test("a row is evidence of when it was heard, never of now: a list from the browser's cache a day later doesn't say a device is there", async () => {
  const storage = new Map<string, string>()
  const visit = browserList(storage)
  try {
    visit.list.start()
    await until("the list followed", () => accountListStore.get().phase === "live" && accountListStore.get().devices.has(BOX))
    visit.send(1, { type: "sessions-listed", sessions: [visit.working()] })
    await until("its Session listed", () => accountListStore.get().rows.length === 1)
    assert.deepEqual(visit.health(), { state: "online" }, "live and working: it's there")
    // The page goes: what it heard is kept for the next visit to paint.
    visit.list.save()
  } finally {
    visit.close()
  }
  assert.ok(storage.get("mako:web:list:ana"), "the list was kept")

  // The next day the browser opens again, and paints what it kept before the gateway has answered anything.
  await later(DAY, async () => {
    const next = browserList(storage)
    next.answer("silent")
    try {
      const state = accountListStore.get()
      assert.equal(state.phase, "cached")
      assert.equal(state.rows.length, 1, "yesterday's row is painted")
      assert.deepEqual(deviceReadings(state, Date.now()).runs.get(BOX), { threads: 1, fins: 0 }, "and still counted")
      assert.deepEqual(next.health(), { state: "never" }, "a Session heard yesterday doesn't say the machine is there now: its record speaks")
      next.list.start()
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.equal(accountListStore.get().phase, "cached", "nothing has confirmed it yet")
      assert.notEqual(next.health().state, "online")
    } finally {
      next.close()
    }
  })
})

test("rows kept while the stream is followed again say nothing of now: a failing subscription a day on doesn't say a device is there", async () => {
  const browser = browserList(new Map())
  try {
    browser.list.start()
    await until("the list followed", () => accountListStore.get().phase === "live" && accountListStore.get().devices.has(BOX))
    browser.send(1, { type: "sessions-listed", sessions: [browser.working()] })
    await until("its Session listed", () => accountListStore.get().rows.length === 1)
    assert.deepEqual(browser.health(), { state: "online" })

    // The stream drops and the gateway can't be reached: the list keeps what it last heard, and follows again.
    browser.answer("down")
    browser.drop()
    await until("the list following again", () => accountListStore.get().phase === "reconnecting")
    assert.equal(accountListStore.get().rows.length, 1, "the row is kept as last heard")
    assert.notEqual(browser.health().state, "online", "a list that isn't being followed says nothing of now, at once")
    await later(DAY, () => {
      assert.equal(accountListStore.get().phase, "reconnecting")
      assert.deepEqual(deviceReadings(accountListStore.get(), Date.now()).runs.get(BOX), { threads: 1, fins: 0 }, "what ran there is still counted")
      assert.deepEqual(browser.health(), { state: "never" }, "and a day on, still nothing but its record")
    })
  } finally {
    browser.close()
  }
})

test("a device removal hides its projects even when the refresh fails and the browser reopens offline", async () => {
  const storage = new Map<string, string>()
  const browser = browserList(storage)
  try {
    browser.list.start()
    await until("the list followed", () => accountListStore.get().phase === "live" && accountListStore.get().devices.has(BOX))
    const held = Promise.withResolvers<void>()
    browser.holdDevices(held.promise)
    const previous = browser.list.refreshDevices()
    browser.answer("down")
    browser.send(1, { type: "device-removed", deviceId: BOX, reason: "removed", by: STUDIO })
    await until("device gone", () => !accountListStore.get().devices.has(BOX))
    held.resolve()
    await previous
    assert.equal(accountListStore.get().devices.has(BOX), false, "an earlier refresh cannot put a removed device back")
  } finally {
    browser.close()
  }
  const reopened = browserList(storage)
  try {
    assert.equal(accountListStore.get().phase, "cached")
    assert.equal(accountListStore.get().devices.has(BOX), false)
  } finally {
    reopened.close()
  }
})

test("a live list that has gone silent stops speaking for its devices, and speaks again once it's read again", async () => {
  const browser = browserList(new Map())
  try {
    browser.list.start()
    await until("the list followed", () => accountListStore.get().phase === "live" && accountListStore.get().devices.has(BOX))
    browser.send(1, { type: "sessions-listed", sessions: [browser.working()] })
    await until("its Session listed", () => accountListStore.get().rows.length === 1)
    assert.deepEqual(browser.health(), { state: "online" })
    // A page asleep for an hour still says it's live; nothing was heard meanwhile.
    await later(60 * 60_000, async () => {
      assert.equal(accountListStore.get().phase, "live")
      assert.deepEqual(browser.health(), { state: "never" }, "an hour of silence isn't evidence")
      // Settings › Devices & sync › Devices reads the devices again as it shows: the list is current once more, and so is its word.
      await browser.list.refreshDevices()
      assert.deepEqual(browser.health(), { state: "online" }, "followed and read again: the machine's live Session counts")
    })
    // Within the window, a quiet list that's still followed keeps its word: an idle device doesn't flicker.
    await later(HEARD_FRESH_MS - 30_000, () => assert.deepEqual(browser.health(), { state: "online" }))
  } finally {
    browser.close()
  }
})

test("a Mac's window says the account's word on a device only while its own link to the account is up", () => {
  const devices = [{ id: uuid(1), name: "This Mac" }, { id: BOX, name: "build-box" }, { id: STUDIO, name: "Studio" }]
  const since = Date.parse("2026-11-06T18:00:00.000Z")
  const counts = placeCounts([
    { kind: "live", key: "a", threadId: "t1" },
    { kind: "live", key: "b", threadId: "t1" },
    { kind: "live", key: "c", elsewhere: "build-box", threadId: "t2" },
    { kind: "live", key: "d", elsewhere: "build-box", threadId: "t3", parent: { thread: "t2" } },
    { kind: "live", key: "e", elsewhere: "Studio", threadId: "t4", quietSince: since, quietWhy: "sleep" },
    { kind: "live", key: "f", elsewhere: "a cloud machine", threadId: "t5" },
    { kind: "starting", key: "g" },
  ])
  const linked = deviceEvidence(counts, devices, uuid(1), true)
  assert.deepEqual([...linked.runs], [[uuid(1), { threads: 1, fins: 0 }], [BOX, { threads: 1, fins: 1 }], [STUDIO, { threads: 1, fins: 0 }]], "Sessions fold into Threads, a Fin is a Fin, the cloud's are nobody's")
  assert.deepEqual([...linked.heard], [BOX], "a machine that lists work the account doesn't call quiet is there")
  assert.deepEqual([...linked.quiet], [[STUDIO, new Date(since).toISOString()]], "a quiet Mac is quiet since the account last heard it")
  assert.deepEqual([...linked.why], [[STUDIO, "sleep"]], "and why it went, as it said going")
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-600) }, { current: false, heard: linked.heard.has(BOX), now: T }), { state: "online" })

  // The Mac's link to the account is down: the conversations its host listed are from before. What ran there is
  // still counted; nothing says a device is there or quiet but its own record.
  const unlinked = deviceEvidence(counts, devices, uuid(1), false)
  assert.deepEqual([...unlinked.runs], [...linked.runs])
  assert.equal(unlinked.heard.size, 0, "no device is called there on rows from before")
  assert.equal(unlinked.quiet.size, 0, "nor quiet")
  assert.equal(unlinked.why.size, 0, "nor why")
  assert.deepEqual(deviceHealth({ createdAt: at(-600), lastSeenAt: at(-600) }, { current: false, heard: unlinked.heard.has(BOX), now: T }), { state: "never" })
})

test("the lines a browser shows name the cloud its gateway says of itself, and every line runs as it's written", async () => {
  // The hosted page's own options: its origin, which passes on only the app's routes, and a `connect` that hands on
  // the gateway's answer to this browser's sign-in as it came.
  const answer = (cloud?: string): WebConnection => ({ token: "t", expiresAt: Date.now() + 300_000, deviceId: uuid(1), account: { id: "ana", name: "Ana", email: "ana@example.com", image: null, entitlements: [] }, ...(cloud && { cloud }) })
  const page = (cloud?: string) => new Gateway({ origin: "https://app.example.com", connect: async () => answer(cloud) })

  // A gateway that says its address: the lines name it, never the page's origin, where a machine can't join.
  const hosted = page("https://api.example.com")
  const said = (await hosted.connection()).cloud
  hosted.close()
  assert.equal(joinCommand(said), "mako-host join --cloud https://api.example.com")
  assert.match(containerCommand(said), /-e MAKO_CLOUD_URL=https:\/\/api\.example\.com mako-device$/)

  // A gateway from before it said so, as the hosted page's options are today: no address reaches the browser.
  const older = page()
  const unsaid = (await older.connection()).cloud
  older.close()
  assert.equal(unsaid, undefined)

  // Every line the sheet can show is shell a person can run as written: no placeholder a shell reads as a redirection.
  const folder = mkdtempSync(join(tmpdir(), "mako-machine-lines-"))
  try {
    // A stand-in for each program a line names, saying how the shell called it.
    for (const program of ["docker", "mako-host", "sudo"]) {
      writeFileSync(join(folder, program), `#!/bin/sh\nprintf '%s\\n' "${program}" "$@"\n`)
      chmodSync(join(folder, program), 0o755)
    }
    const run = (line: string, environment: Record<string, string> = {}) => spawnSync("/bin/sh", ["-c", line], { cwd: folder, env: { PATH: `${folder}:/usr/bin:/bin`, ...environment }, encoding: "utf8" })
    for (const cloud of [said, unsaid]) {
      for (const line of [joinCommand(cloud), HOST_COMMAND, CONTAINER_APPARMOR_COMMAND, containerCommand(cloud), CONTAINER_LOGS_COMMAND]) {
        const ran = run(line, { MAKO_CLOUD_URL: "https://set-by-hand.example.com" })
        assert.equal(ran.status, 0, `${line}: ${ran.stderr}`)
        assert.equal(ran.stderr, "", line)
        assert.doesNotMatch(line, /[<>]/, "nothing a shell reads as a redirection")
      }
    }
    // The run line's own `docker run`, its seccomp profile read from the pipe the image's copy is written into.
    assert.deepEqual(run(containerCommand(said)).stdout.trim().split("\n"), ["docker", "run", "-d", "--init", "--name", "mako-device", "-v", "mako-device:/data", "--security-opt", "seccomp=/dev/stdin", "--security-opt", "apparmor=mako-device", "-e", "MAKO_CLOUD_URL=https://api.example.com", "mako-device"])
    assert.deepEqual(run(containerCommand(said).split(" | ")[0]).stdout.trim().split("\n"), ["docker", "run", "--rm", "--entrypoint", "cat", "mako-device", "/usr/local/share/mako/device-seccomp.json"])
    // The AppArmor line: root writes the image's profile where it loads at boot, and loads it now.
    assert.deepEqual(run(CONTAINER_APPARMOR_COMMAND).stdout.trim().split("\n"), ["sudo", "sh", "-c", "tee /etc/apparmor.d/mako-device | apparmor_parser -r"])
    // Without the gateway's word, the container takes the address the person set in their shell.
    assert.deepEqual(run(containerCommand(unsaid), { MAKO_CLOUD_URL: "https://set-by-hand.example.com" }).stdout.trim().split("\n").slice(-3), ["-e", "MAKO_CLOUD_URL=https://set-by-hand.example.com", "mako-device"])
    assert.deepEqual(run(joinCommand(unsaid)).stdout.trim().split("\n"), ["mako-host", "join"])
    // A container whose code ran out is started again, by the name the run line gave it; the run line can't run
    // twice, since that name is taken.
    assert.equal(CONTAINER_START_COMMAND, "docker start mako-device")
    assert.equal(/--name (\S+) /.exec(containerCommand(said))?.[1], CONTAINER_START_COMMAND.split(" ").at(-1), "it starts the container the run line named")
    assert.notEqual(CONTAINER_START_COMMAND, containerCommand(said))
    assert.deepEqual(run(CONTAINER_START_COMMAND).stdout.trim().split("\n"), ["docker", "start", "mako-device"])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

test("a machine set up over SSH: the destination as ssh takes it, each line quoted, ssh's failures each with their fix", () => {
  assert.deepEqual(sshDestination("ada@build-box"), { destination: "ada@build-box" })
  assert.deepEqual(sshDestination(" build-box "), { destination: "build-box" })
  assert.deepEqual(sshDestination("ada@10.0.0.4:2222"), { destination: "ada@10.0.0.4", port: 2222 })
  assert.deepEqual(sshDestination("ssh://ada@[fe80::1]:22"), { destination: "ada@[fe80::1]", port: 22 })
  // Never one ssh would read as an option, nor a second word.
  for (const refused of ["-oProxyCommand=touch /tmp/x", "ada@box; rm -rf ~", "ada@box other", "", "ada@box:0", "ada@box:70000", "@box"]) assert.equal(sshDestination(refused), undefined, refused)
  for (const word of ["plain", "it's", "a b", "$(touch /tmp/x)", "`x`", "'"]) assert.equal(spawnSync("/bin/sh", ["-c", `printf %s ${shellWord(word)}`], { encoding: "utf8" }).stdout, word)
  assert.equal(machineArch("x86_64"), "x64")
  assert.equal(machineArch("aarch64"), "arm64")
  assert.equal(machineArch("armv7l"), undefined)
  assert.ok(deviceNameOk("build box 2") && !deviceNameOk("-x") && !deviceNameOk("a\nb"))
  assert.deepEqual(sshProblem("ada@box: Permission denied (publickey,password).", "ada@box").fix, { kind: "run", line: "ssh-copy-id ada@box", why: "Adds this Mac's key there. It asks for the machine's password once." })
  assert.equal(sshProblem("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.", "box").problem, "ssh-host-key")
  assert.deepEqual(sshProblem("ssh: Could not resolve hostname nobox: nodename nor servname provided", "nobox"), { problem: "unreachable", message: "This Mac can't find nobox.", fix: { kind: "retry" } })
  assert.equal(sshProblem("ssh: connect to host box port 22: Connection refused", "box").fix.kind, "retry")
})

test("a machine set up over SSH runs the image's Node, pointer-compressed on arm64 where its glibc runs that build", () => {
  const dockerfile = readFileSync(join(import.meta.dirname, "../runtime/host/Dockerfile"), "utf8")
  const arg = (name: string) => new RegExp(`^ARG ${name}=(\\S+)$`, "m").exec(dockerfile)?.[1]
  assert.equal(arg("NODE_VERSION"), MACHINE_NODE.version)
  assert.equal(arg("NODE_SHA256_X64"), MACHINE_NODE.x64.sha256)
  assert.equal(arg("NODE_SHA256_ARM64"), MACHINE_NODE.arm64.sha256)
  const unofficial = (name: string) => `https://unofficial-builds.nodejs.org/download/release/v${MACHINE_NODE.version}/node-v${MACHINE_NODE.version}-linux-${name}.tar.gz`
  assert.equal(MACHINE_NODE.x64.url, unofficial("x64-pointer-compression"))
  assert.equal(MACHINE_NODE.arm64PointerCompressed.url, unofficial("arm64-pointer-compression"))
  assert.equal(MACHINE_NODE.arm64.url, `https://nodejs.org/dist/v${MACHINE_NODE.version}/node-v${MACHINE_NODE.version}-linux-arm64.tar.gz`)
  // Node's arm64 pointer-compressed build asks for GLIBC_2.38: Ubuntu 24.04 and Debian 13 run it, Debian 12 (2.36) can't.
  assert.equal(machineNodeBuild("x64", "2.28").name, "x64-pointer-compression")
  assert.equal(machineNodeBuild("arm64", "2.36").name, "arm64")
  assert.equal(machineNodeBuild("arm64", "2.38").name, "arm64-pointer-compression")
  assert.equal(machineNodeBuild("arm64", "2.41").sha256, MACHINE_NODE.arm64PointerCompressed.sha256)
  assert.equal(machineNodeBuild("arm64", "3.0").name, "arm64-pointer-compression")
})

test("a machine's setup goes from SSH to its approval to ready, and a key it refuses stops with the line that adds it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "mako-machine-setup-"))
  try {
    // A built checkout as small as a setup reads it.
    const root = join(folder, "build")
    for (const file of ["package.json", "package-lock.json", "scripts/patch-cursor-sdk.mjs", "scripts/lib/anchored-patch.mjs", "scripts/patch-sdk-schemas.mjs", "scripts/linux-host/prune-install.mjs", "packages/host/dist/mako-host.js", "packages/web-client/dist/app.js"]) {
      mkdirSync(join(root, file, ".."), { recursive: true })
      writeFileSync(join(root, file), "{}")
    }
    writeFileSync(join(root, "packages/host/package.json"), JSON.stringify({ name: "@mako/host", files: ["dist"] }))
    writeFileSync(join(root, "packages/web-client/package.json"), JSON.stringify({ name: "@mako/web-client", files: ["dist"] }))
    const packed = await packedBuild(root)
    assert.ok(packed.paths.includes("packages/host/dist") && !packed.paths.includes("packages/web-client/dist"), "the host's files go, the browser's stay behind")
    // ssh as the machine's script answers it: what each step prints, and stdin read to its end.
    const ssh = join(folder, "ssh")
    writeFileSync(
      ssh,
      `#!/bin/sh
cat >/dev/null
case "$*" in
  *refuse@box*) echo "refuse@box: Permission denied (publickey)." >&2; exit 255 ;;
esac
case "$*" in
  *"'probe'"*) echo 'MAKO-PROBE {"os":"Linux","arch":"aarch64","glibc":"2.39","systemd":true,"build":"","node":"${MACHINE_NODE.version}","host":"box","user":"ada"}' ;;
  *"'install'"*) echo 'MAKO-HAVE {}' ;;
  *"'sandbox'"*) echo 'MAKO-SANDBOX {"bubblewrap":"installed","root":true,"works":true}' ;;
  *"'join'"*) echo '{"code":"BCDF-GHJK","page":"https://cloud.example.com/device?code=BCDF-GHJK","codePage":"https://cloud.example.com/device","expiresAt":"2026-11-30T00:10:00Z"}'; sleep 0.3; echo '{"joined":{"id":"d-box","name":"box","kind":"runtime"},"already":false}' ;;
  *"'start'"*) echo 'MAKO-STARTED {"service":"systemd","linger":true}' ;;
  *"'agents'"*) echo '{"harness":"claude","outcome":"installed"}' ;;
  *"'leave'"*) echo 'MAKO-LEFT {"left":true}' ;;
esac
`
    )
    chmodSync(ssh, 0o755)
    const seen: string[] = []
    const logged: { message: string; fields?: object }[] = []
    const setups = new MachineSetups({ buildRoot: () => root, cloud: () => "https://cloud.example.com", cacheRoot: join(folder, "cache"), harnesses: async () => ["claude"], changed: (setup) => seen.push(setup.state.step), ssh, log: (message, fields) => logged.push({ message, ...(fields && { fields }) }) })
    const setup = setups.start({ ssh: "ada@box" })
    assert.equal(setups.start({ ssh: "ada@box" }).id, setup.id, "a second add while it runs is the same setup")
    const approving = await setups.settled(setup.id)
    assert.deepEqual(approving?.state, { step: "approve", code: "BCDF-GHJK", page: "https://cloud.example.com/device?code=BCDF-GHJK", expiresAt: "2026-11-30T00:10:00Z" })
    const told = answerOf(approving!)
    assert.equal("outcome" in told && told.outcome, "approve", "the tool tells the agent to send the person to the page")
    while (setups.get(setup.id)?.state.step !== "ready") await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(setups.get(setup.id)?.state, { step: "ready", device: { id: "d-box", name: "box" }, already: false, service: "systemd", linger: true, agents: [{ harness: "claude", outcome: "installed" }] })
    assert.deepEqual([...new Set(seen)], ["send", "install", "approve", "start", "agents", "ready"])
    assert.deepEqual(logged.find((line) => line.message === "machine setup sandbox")?.fields, { setup: setup.id, bubblewrap: "installed", root: true, works: true },
      "bubblewrap for Codex's sandbox is seen to, as part of the install, and what came of it is logged")
    // Ready, it's recorded by its device: Remove in Settings takes Mako off it, over the same SSH, and forgets it.
    const known = () => JSON.parse(readFileSync(join(folder, "cache", "machines.json"), "utf8"))
    assert.deepEqual(known(), { "d-box": "ada@box" })
    // The place picker's Update, Start Mako and Sign in again: the machine set up again by its device, over the same SSH.
    assert.deepEqual(await setups.machines(), ["d-box"], "the devices this Mac set up")
    assert.equal(await setups.again("d-other"), undefined, "a device this Mac didn't set up isn't set up from here")
    const again = await setups.again("d-box", "box")
    assert.deepEqual([again?.ssh, again?.name], ["ada@box", "box"])
    while (!["approve", "ready", "failed"].includes(setups.get(again!.id)?.state.step ?? "")) await new Promise((resolve) => setTimeout(resolve, 50))
    setups.stop(again!.id)
    assert.equal(await setups.uninstall("d-other"), undefined, "a device this Mac didn't set up isn't touched")
    assert.deepEqual(await setups.uninstall("d-box"), { left: true })
    assert.deepEqual(known(), {}, "once it's off, the record goes")
    // The machine's own script, run as ssh would run it there, in a home of the test's: Remove signs the host out and
    // takes it off, and of its data keeps the person's history alone, never a secret, sign-in, key or setting.
    const box = join(folder, "box-home")
    for (const [path, text] of [
      [".mako-host/bin/mako-host", "#!/bin/sh\nexit 0\n"],
      [".mako/threads.sqlite", "threads"], [".mako/threads.sqlite-wal", "wal"], [".mako/session-memory.sqlite", "memory"],
      [".mako/records/r.jsonl", "records"], [".mako/attribution/a.json", "{}"],
      [".mako/secrets/cloud-credential", "mako_dc_secret"], [".mako/accounts/claude.json", "{}"], [".mako/mcp-account.json", "{}"],
      [".mako/borrowing/lease.json", "{}"], [".mako/preferences.json", "{}"], [".mako/logs/host.log", "log"], [".mako/.hidden-key", "k"],
      [".claude/projects/p/s.jsonl", "the person's own session"],
    ] as const) {
      mkdirSync(join(box, path, ".."), { recursive: true })
      writeFileSync(join(box, path), text)
    }
    chmodSync(join(box, ".mako-host/bin/mako-host"), 0o755)
    const realSsh = join(folder, "ssh-real")
    // The destination is ssh's second-to-last word; the command its last, run with the script on stdin.
    writeFileSync(realSsh, `#!/bin/sh\nfor last; do :; done\nHOME='${box}' exec sh -c "$last"\n`)
    chmodSync(realSsh, 0o755)
    const remover = new MachineSetups({ buildRoot: () => root, cloud: () => "https://cloud.example.com", cacheRoot: join(folder, "cache-real"), changed: () => {}, ssh: realSsh })
    assert.deepEqual(await remover.remove("ada@box"), { left: true })
    const kept = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((entry) => statSync(join(dir, entry)).isFile()).sort()
    assert.deepEqual(kept(join(box, ".mako")), ["attribution/a.json", "records/r.jsonl", "session-memory.sqlite", "threads.sqlite", "threads.sqlite-wal"], "only the person's history stays")
    assert.ok(!existsSync(join(box, ".mako-host")), "the host's install is gone")
    assert.equal(readFileSync(join(box, ".claude/projects/p/s.jsonl"), "utf8"), "the person's own session", "a harness's own store isn't Mako's to touch")

    // The sandbox step as the machine runs it: bubblewrap installed by the package manager through sudo that asks no
    // password, once, then had; with no such sudo, missing, and never asked for a password.
    const tools = join(folder, "tools")
    mkdirSync(tools, { recursive: true })
    const asked = join(folder, "asked.log")
    const stub = (name: string, body: string) => {
      writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`)
      chmodSync(join(tools, name), 0o755)
    }
    stub("id", `[ "$1" = -u ] && { echo 1000; exit 0; }; exec /usr/bin/id "$@"`)
    stub("sudo", `[ "$1" = -n ] && shift; [ -f '${folder}/no-sudo' ] && { echo "sudo: a password is required" >&2; exit 1; }; echo "sudo $*" >> '${asked}'; exec "$@"`)
    stub("apt-get", `echo "apt-get $*" >> '${asked}'; case "$*" in *install*bubblewrap*) printf '#!/bin/sh\\nexit 0\\n' > '${tools}/bwrap'; chmod 755 '${tools}/bwrap' ;; esac`)
    const sandboxStep = (home: string) => {
      mkdirSync(join(home, ".mako-host"), { recursive: true })
      return execFileSync("sh", ["-s", "--", "sandbox"], { input: MACHINE_SETUP_SCRIPT, env: { HOME: home, PATH: `${tools}:/usr/bin:/bin` }, encoding: "utf8" }).trim()
    }
    assert.equal(sandboxStep(join(folder, "sandbox-home")), 'MAKO-SANDBOX {"bubblewrap":"installed","root":true,"works":true}')
    assert.match(readFileSync(asked, "utf8"), /^sudo true\nsudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends bubblewrap\n/, "installed through sudo -n, with nothing asked")
    assert.equal(sandboxStep(join(folder, "sandbox-home")), 'MAKO-SANDBOX {"bubblewrap":"had","root":true,"works":true}', "once there, it's had")
    rmSync(join(tools, "bwrap"))
    writeFileSync(join(folder, "no-sudo"), "")
    assert.equal(sandboxStep(join(folder, "sandbox-home")), 'MAKO-SANDBOX {"bubblewrap":"missing","root":false,"works":false}', "with no sudo that asks no password, it's left missing")

    const refused = setups.start({ ssh: "refuse@box" })
    const stopped = await setups.settled(refused.id)
    assert.equal(stopped?.state.step === "failed" && stopped.state.problem, "ssh-key")
    assert.deepEqual(stopped?.state.step === "failed" && stopped.state.fix, { kind: "run", line: "ssh-copy-id refuse@box", why: "Adds this Mac's key there. It asks for the machine's password once." })
    // What a setup can't start without is its first state, never a throw.
    const signedOut = new MachineSetups({ buildRoot: () => root, cloud: () => undefined, cacheRoot: join(folder, "cache"), changed: () => {}, ssh })
    const unsigned = await signedOut.settled(signedOut.start({ ssh: "ada@box" }).id)
    assert.equal(unsigned?.state.step === "failed" && unsigned.state.problem, "no-cloud")
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

const AnyJson = z.json()
/** What an install asked of a device names; its client key is its own. */
const InstallAsked = z.object({ action: z.string(), harness: z.string() })

test("a device's harnesses, as another device's composer offers them, and what keeps one from starting there", async () => {
  const profile = (id: string, more: Partial<HarnessProfile> = {}): HarnessProfile => ({ id, label: id, available: true, transport: "acp", models: [], ...more })
  const there = placeHarnesses({
    harnesses: ["claude", "codex", "cursor", "grok"],
    updates: { claude: { binary: "/usr/bin/claude" }, codex: { binary: "/usr/bin/codex" }, cursor: { install: { label: "npm", command: "npm", args: ["i", "-g", "cursor"] } }, grok: {} },
    profiles: [
      profile("claude", { models: [{ id: "sonnet", label: "Sonnet", options: [] }, { id: "old", label: "Old", options: [], unavailable: "Retired." }], defaultModel: "sonnet" }),
      profile("codex", { available: false, signInRequired: true, error: "Sign in to Codex." }),
    ],
    accounts: { providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", nativeLogin: true }], accounts: [
      { harness: "claude", name: "default", email: "ada@example.com", dir: "/home/ada/.claude", active: true, source: "mako" },
      { harness: "claude", name: "gone", missing: true, dir: "", active: false, source: "mako" },
      { harness: "claude", name: "leaving", removing: true, dir: "", active: false, source: "mako" },
      { harness: "claude", name: "work", dir: "/home/ada/.mako/accounts/claude/work", active: false, source: "mako" },
      { harness: "claude", name: "key.947ec83a-c7ab-4c4e-9d1a-0123456789ab", label: "Anthropic API key ••••c7ab", dir: "/home/ada/.mako/accounts/claude/key", active: false, source: "mako", authType: "api" },
      { harness: "claude", name: "key.1f2e3d4c-0000-4000-8000-0123456789ab", dir: "/home/ada/.mako/accounts/claude/key2", active: false, source: "mako", authType: "api" },
    ] },
    signsIn: true,
  })
  const of = (harness: string) => there.harnesses.find((each) => each.harness === harness)
  assert.deepEqual(of("claude"), { harness: "claude", installed: true, installable: false, installing: false, ready: true, signIn: false, models: [{ id: "sonnet", label: "Sonnet" }], defaultModel: "sonnet", accounts: [
    { name: "default", label: "ada@example.com", active: true },
    { name: "work", label: "Account added in Mako", active: false },
    { name: "key.947ec83a-c7ab-4c4e-9d1a-0123456789ab", label: "Anthropic API key ••••c7ab", active: false },
    { name: "key.1f2e3d4c-0000-4000-8000-0123456789ab", label: "API key", active: false },
  ] }, "its models there, never one it refuses, and its accounts named as every surface names them: never Mako's id for one, nor its folder")
  assert.deepEqual([of("codex")?.ready, of("codex")?.why, of("codex")?.signIn], [false, "Sign in to Codex.", true], "its own sign-in runs there at another device's ask")
  assert.equal(of("cursor")?.signIn, false, "nothing to sign in where it isn't installed")
  assert.deepEqual([of("cursor")?.installed, of("cursor")?.installable], [false, true])
  assert.deepEqual([of("grok")?.installed, of("grok")?.installable], [false, false])
  assert.ok(!JSON.stringify(there).includes("/home/ada"), "no account folder leaves the device")

  const label = (harness: string) => ({ claude: "Claude Code", codex: "Codex", cursor: "Cursor", grok: "Grok" })[harness] ?? harness
  const order = ["codex", "cursor", "claude", "grok"]
  assert.equal(placeHarnessBlock(there, "claude", order, label, "build-box"), undefined, "ready there: nothing to say")
  assert.deepEqual(placeHarnessBlock(there, "cursor", order, label, "build-box"), { kind: "install", harness: "cursor", line: "Cursor isn't installed on build-box" })
  assert.deepEqual(placeHarnessBlock(there, "codex", order, label, "build-box"), { kind: "sign-in", harness: "codex", line: "Codex isn't signed in on build-box" }, "signed in there from here, ahead of another harness")
  assert.deepEqual(placeHarnessWords({ kind: "sign-in", harness: "codex", line: "Codex isn't signed in on build-box" }, label, "build-box"), { line: "Codex isn't signed in on build-box.", action: "Sign in on build-box" })
  const noSignIn = { harnesses: there.harnesses.map((each) => ({ ...each, signIn: false })) }
  assert.deepEqual(placeHarnessBlock(noSignIn, "codex", order, label, "build-box"), { kind: "switch", harness: "codex", line: "Codex isn't signed in on build-box", instead: "claude" }, "a device that can't sign it in from elsewhere: the nearest that's ready")
  // A harness whose profile lists models whatever its login (Codex's), its active account read signed out: not ready.
  const signedOut = placeHarnesses({
    harnesses: ["codex"],
    updates: { codex: { binary: "/usr/bin/codex" } },
    profiles: [profile("codex", { models: [{ id: "gpt", label: "GPT", options: [] }] })],
    accounts: { providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", nativeLogin: true }], accounts: [{ harness: "codex", name: "default", dir: "/home/ada/.codex", active: true, source: "cli", signedOut: true }] },
    signsIn: true,
  })
  assert.deepEqual([signedOut.harnesses[0]?.ready, signedOut.harnesses[0]?.signIn], [false, true], "an active account read signed out keeps it from starting there, with its own sign-in")
  assert.deepEqual(placeHarnessBlock(signedOut, "codex", order, label, "build-box"), { kind: "sign-in", harness: "codex", line: "Codex isn't signed in on build-box" })
  const machine = placeHarnesses({ harnesses: ["codex"], updates: { codex: { binary: "/usr/bin/codex" } }, profiles: [profile("codex", { available: false, signInRequired: true })], accounts: { providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", nativeLogin: true }], accounts: [] }, signsIn: false })
  assert.equal(machine.harnesses[0]?.signIn, false, "a cloud machine signs nothing in of its own")
  assert.deepEqual(placeHarnessBlock(there, "grok", order, label, "build-box"), { kind: "switch", harness: "grok", line: "Grok isn't installed on build-box", instead: "claude" }, "nothing installs it there: the nearest that's ready")
  const nothingReady = { harnesses: noSignIn.harnesses.filter((each) => each.harness !== "claude") }
  assert.equal(placeHarnessBlock(nothingReady, "codex", order, label, "build-box")?.kind, "here", "none ready there: run it here")
  assert.deepEqual(placeHarnessWords({ kind: "switch", harness: "codex", line: "Codex isn't signed in on build-box", instead: "claude" }, label, "build-box"), { line: "Codex isn't signed in on build-box.", action: "Use Claude Code" })

  // The window's calls, relayed to the device: its own catalog read, and an install there as the person.
  const sent: Array<{ device: string; channel: string; args: JsonValue[] }> = []
  let installAnswer: JsonValue = { outcome: "started", action: "install", harness: "cursor", next: "…" }
  const table = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareDeviceHarnessMethods(table, async (device, channel, args) => {
    sent.push({ device, channel, args })
    return channel === "mako:place-harnesses" ? PlaceHarnessesSchema.parse(there) : installAnswer
  })
  const call = async (channel: "mako:device-harnesses" | "mako:device-harness-install", ...args: string[]): Promise<JsonValue> => AnyJson.parse(decodeRuntimeValue(await table.invoke(channel, args)))
  assert.deepEqual(await call("mako:device-harnesses", "box-id"), there)
  assert.deepEqual(await call("mako:device-harness-install", "box-id", "cursor"), { kind: "installing" })
  assert.deepEqual(sent.map((each) => [each.device, each.channel]), [["box-id", "mako:place-harnesses"], ["box-id", "mako:harnesses-act"]])
  assert.deepEqual(sent[1]!.args[0], { kind: "person" })
  assert.deepEqual(InstallAsked.parse(sent[1]!.args[1]), { action: "install", harness: "cursor" })
  installAnswer = { refused: "failed", why: "npm isn't on PATH." }
  assert.deepEqual(await call("mako:device-harness-install", "box-id", "cursor"), { kind: "failed", why: "npm isn't on PATH." })
})

/** A sign-in's ID as `start` names it. */
const StartedLogin = z.object({ login: z.object({ id: z.string() }).loose() })

test("a harness signed in on another device from this one: its own sign-in runs there, its page and code relayed", async () => {
  // The device's side: its own sign-in, begun, a code taken, then the account it landed made the harness's there.
  const started: Array<{ harness: string; renew?: string }> = []
  const pasted: string[] = []
  const selected: Array<[string, string | null]> = []
  const refreshed: string[] = []
  let land: (result: AccountLoginResult) => void = () => {}
  const accounts: AccountCatalog = { providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", nativeLogin: true }, { provider: "grok", label: "Grok", mode: "observed", loginCommand: "grok login" }], accounts: [] }
  const deps = (cloudMachine: boolean): PlaceSignInDeps => ({
    logins: {
      start: async (harness, renew) => {
        started.push({ harness, ...renew !== undefined && { renew } })
        return { id: `login-${started.length}`, harness, url: "https://auth.example.com/device", openPage: false, paste: "code", pasteOnly: true }
      },
      wait: () => new Promise<AccountLoginResult>((resolve) => (land = resolve)),
      submitCode: (_id, code) => void pasted.push(code),
      cancel: async () => {},
    },
    accounts: { catalog: async () => accounts, select: async (harness, name) => void selected.push([harness, name]) },
    refresh: async (harness) => void refreshed.push(harness),
    cloudMachine,
  })
  const device = new PlaceSignIns(deps(false))
  await assert.rejects(new PlaceSignIns(deps(true)).act({ action: "start", harness: "codex" }), /cloud machine/, "a cloud machine runs on the account's sign-ins")
  await assert.rejects(device.act({ action: "start", harness: "grok" }), /doesn't sign in from another device/)
  const begun = StartedLogin.parse(await device.act({ action: "start", harness: "codex" }))
  assert.deepEqual(begun, { login: { id: "login-1", harness: "codex", url: "https://auth.example.com/device", paste: "code", pasteOnly: true } }, "the page and how it hands back: nothing else of the login")
  assert.deepEqual(await device.wait({ id: "login-1", waitMs: 5 }), { kind: "waiting" })
  await device.act({ action: "code", id: "login-1", code: "ABCD-1234" })
  assert.deepEqual(pasted, ["ABCD-1234"])
  land({ status: "added", name: "account-1", email: "ada@example.com" })
  assert.deepEqual(await device.wait({ id: "login-1", waitMs: 1_000 }), { kind: "signed-in", email: "ada@example.com" })
  assert.deepEqual([selected, refreshed], [[["codex", "account-1"]], ["codex"]], "the harness runs on it there from now, read again")
  assert.deepEqual(await device.wait({ id: "login-1" }), { kind: "signed-in", email: "ada@example.com" }, "asked again, the same end")
  await assert.rejects(device.wait({ id: "someone-else's" }), /isn't one this device runs/)
  // Its account there, signed out: signed in again rather than another added.
  accounts.accounts.push({ harness: "codex", name: "work", dir: "/home/ada/.mako/accounts/codex/work", active: true, source: "mako", signedOut: true })
  await device.act({ action: "start", harness: "codex" })
  assert.deepEqual(started.at(-1), { harness: "codex", renew: "work" })
  // Another device's Settings › Accounts uses one of its accounts for new Threads there: one press; one it can't run on is refused.
  accounts.accounts.push({ harness: "codex", name: "team", dir: "/home/ada/.mako/accounts/codex/team", active: false, source: "mako" })
  assert.equal(await device.act({ action: "use", harness: "codex", name: "team" }), null)
  assert.deepEqual([selected.at(-1), refreshed.at(-1)], [["codex", "team"], "codex"], "chosen there and read again")
  await assert.rejects(device.act({ action: "use", harness: "codex", name: "work" }), /signed out on this device/)
  await assert.rejects(device.act({ action: "use", harness: "codex", name: "gone" }), /isn't on this device/)

  // The window's side: relayed to the device by its ID, a wait held there well within a call through the account.
  const sent: Array<{ device: string; channel: string; args: JsonValue[] }> = []
  const table = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declareDeviceHarnessMethods(table, async (to, channel, args): Promise<JsonValue> => {
    sent.push({ device: to, channel, args })
    if (channel === "mako:place-sign-in-wait") return { kind: "waiting" }
    return JSON.stringify(args[0]).includes('"start"') ? { login: { id: "login-9", harness: "codex", url: "https://auth.example.com/device" } } : null
  })
  const relay = async (channel: string, ...args: JsonValue[]): Promise<JsonValue> => AnyJson.parse(decodeRuntimeValue(await table.invoke(channel, args)))
  assert.deepEqual(await relay("mako:device-sign-in", "box-id", { action: "start", harness: "codex" }), { login: { id: "login-9", harness: "codex", url: "https://auth.example.com/device" } })
  assert.equal(await relay("mako:device-sign-in", "box-id", { action: "code", id: "login-9", code: "ABCD-1234" }), null)
  assert.deepEqual(await relay("mako:device-sign-in-wait", "box-id", "login-9"), { kind: "waiting" })
  assert.deepEqual(sent.map((each) => [each.device, each.channel]), [["box-id", "mako:place-sign-in"], ["box-id", "mako:place-sign-in"], ["box-id", "mako:place-sign-in-wait"]])
  assert.deepEqual(sent[2]!.args[0], { id: "login-9", waitMs: PLACE_SIGN_IN_WAIT_MS })

  // Followed to its end: asked again while it waits, and past a call that didn't come back.
  const answers: Array<PlaceSignInWaited | Error> = [{ kind: "waiting" }, new Error("The device didn't answer in time."), { kind: "waiting" }, { kind: "signed-in" }]
  const end = await followPlaceSignIn(async () => {
    const next = answers.shift()!
    if (next instanceof Error) throw next
    return next
  }, () => false, async () => {})
  assert.deepEqual([end, answers.length], [{ kind: "signed-in" }, 0])
  const lost = await followPlaceSignIn(async () => Promise.reject(new Error("The device is off.")), () => false, async () => {})
  assert.deepEqual(lost, { kind: "failed", why: "The device is off." }, "three calls lost in a row: said, with the last one's words")
  assert.equal(await followPlaceSignIn(async () => ({ kind: "waiting" }), () => true), undefined, "let go of by the client: nothing more is asked")
})
