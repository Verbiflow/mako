/** @jsxRuntime automatic */
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { toast } from "sonner"
import { CONTAINER_APPARMOR_COMMAND, CONTAINER_LOGS_COMMAND, containerCommand, HOST_COMMAND, JOIN_WAIT_MS, joinCommand, type DeviceRecord, type JoinedDevice } from "@mako/host/contracts/account-devices"
import type { DeviceAccessView } from "@mako/host/contracts/device-access"
import type { DeviceTrustView } from "@mako/host/contracts/device-trust"
import type { MachineSetup } from "@mako/host/contracts/machine-setups"
import { wakeTrouble, type WakeDevice } from "@mako/protocol/wake"
import { AccountSection, BrowserRow, Browsers, SignedOutView } from "@/components/settings/account-section"
import { DeviceAccessPanel } from "@/components/settings/device-access"
import { DeviceGrantsPanel } from "@/components/settings/device-grants"
import { Devices, MachineJoined, MachineSteps, MachineWaiting, type DevicesProps, type MachineSheetProps } from "@/components/settings/devices"
import { SetupProgress } from "@/components/settings/machine-ssh-setup"
import { TooltipProvider } from "@/components/ui/tooltip"
import { WakeAction } from "@/components/ui/wake-action"
import { devicesNote, joinedLine, joinedWhileAdding, joinWaitLapsed, orderDevices, placeWords, removalWords, runsWords } from "@/lib/device-words"
import { quietFix, quietTitle } from "@/lib/quiet-device"
import { setWakeDriver, startWake, unableWords, wakeState, type WakeResult } from "@/lib/wake-device"
import { wakingWords } from "@/lib/wake-state"
import { dropTags, unescapeMarkup } from "./lib/markup-text"
import type { CloudBrowserSession } from "@/lib/types"
import { accountsStore } from "@/state/accounts"
import { cloudAccountStore, heardAccountEvent } from "@/state/cloud-account"
import { deviceAccessStore } from "@/state/device-access"
import { deviceTrustStore } from "@/state/device-trust"

/**
 * Settings › Devices & sync › Devices, drawn without a window: the one `Devices` component a Mac's window and the web app
 * both draw, in each form, from an account's list held here. Every device, this one first, with its kind, system,
 * Mako, health, what runs there and how it joined; the words Remove and Add a machine say, the lines a machine runs
 * and when Add a machine turns into the machine that joined; Wake on a quiet device and what it says as it goes;
 * this Mac's use from elsewhere and its trusted devices; the browsers signed in to the account; and the toast a device
 * that joins from elsewhere raises (none while Add a machine waits for it). Once `test-account-devices-ui.mjs`,
 * `test-web-devices-ui.mjs` and `test-device-wake-ui.mjs`, whose words and rules these are.
 */

// The words a Mac says ("If this Mac set it up", "This Mac was signed out"), wherever this runs.
process.env.MAKO_COMPUTER_WORDS = "mac"

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
/** Markup as a person reads it: tags gone, entities read, spaces as one. */
const text = (html: string) =>
  unescapeMarkup(dropTags(html, " "))
    .replace(/\s+/g, " ")
    .trim()
/** Each device's row, by its name, as it reads. */
const rowsOf = (html: string) => {
  const rows = new Map<string, { text: string; family: string | undefined; html: string }>()
  const starts = [...html.matchAll(/<[a-z]+ [^>]*data-device-row[^>]*>/g)].map((match) => match.index)
  starts.forEach((start, index) => {
    const slice = html.slice(start, starts[index + 1] ?? html.length)
    const name = /data-device-name[^>]*>([^<]*)</.exec(slice)?.[1]?.replace(/&#x27;/g, "'")
    if (name) rows.set(name, { text: text(slice), family: /data-device-family="([a-z]+)"/.exec(slice)?.[1], html: slice })
  })
  return rows
}
const all = (pattern: RegExp, html: string) => [...html.matchAll(pattern)].map((match) => text(match[1]!))

const frankfurt = { city: "Frankfurt", region: "Hesse", country: "DE" }
const home = { city: "San Francisco", region: "California", country: "US" }
const BROWSER = "a0000000-0000-4000-8000-0000000000b0"
const MAC = "a0000000-0000-4000-8000-0000000000d1"
const STUDIO = "a0000000-0000-4000-8000-0000000000d2"
const ONLINE = "a0000000-0000-4000-8000-0000000000e1"
const QUIET = "a0000000-0000-4000-8000-0000000000e2"
const BEHIND = "a0000000-0000-4000-8000-0000000000e3"
const TERMINAL = "a0000000-0000-4000-8000-0000000000c1"

/** The account's devices as the fixture desk held them: this Mac, three machines, a Mac seen five hours ago and a terminal that never connected. */
const devices: DeviceRecord[] = [
  { id: MAC, kind: "desktop", name: "Ada's MacBook Pro", platform: "macOS 26.0", appVersion: "0.4.0", enrolledBy: "browser", enrolledFrom: home, createdAt: minutesAgo(60 * 24 * 9), lastSeenAt: minutesAgo(1), apiRuns: false },
  { id: ONLINE, kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04", appVersion: "0.4.0", enrolledBy: "device-code", enrolledFrom: frankfurt, createdAt: minutesAgo(60 * 24 * 6), lastSeenAt: minutesAgo(2), apiRuns: false },
  { id: QUIET, kind: "runtime", name: "gpu-rig", platform: "Linux x64 · Debian 13", appVersion: "0.4.0", enrolledBy: "device-code", enrolledFrom: frankfurt, createdAt: minutesAgo(60 * 24 * 21), lastSeenAt: minutesAgo(60 * 3), apiRuns: false },
  { id: BEHIND, kind: "runtime", name: "nas", platform: "Linux arm64 · Alpine 3.22", appVersion: "0.1.37", enrolledBy: "device-code", enrolledFrom: home, createdAt: minutesAgo(60 * 24 * 70), lastSeenAt: minutesAgo(4), apiRuns: false },
  { id: STUDIO, kind: "desktop", name: "Studio", platform: "macOS 15.5", appVersion: "0.3.9", enrolledBy: "browser", enrolledFrom: home, createdAt: minutesAgo(60 * 24 * 9), lastSeenAt: minutesAgo(60 * 5), apiRuns: false },
  { id: TERMINAL, kind: "cli", name: "ada-terminal", platform: "Linux", appVersion: null, enrolledBy: "device-code", enrolledFrom: frankfurt, createdAt: minutesAgo(60 * 24 * 40), lastSeenAt: minutesAgo(60 * 24 * 40) },
]

/** What holds Add a machine: drawn whether open or not, so what it would show is read. */
function Sheet({ open, title, children }: MachineSheetProps) {
  return (
    <section data-machine-sheet data-open={open}>
      <h2>{title}</h2>
      {children}
    </section>
  )
}

const base: DevicesProps = {
  form: "desk",
  devices,
  current: MAC,
  currentLabel: "This Mac",
  runs: new Map(),
  removing: undefined,
  busy: false,
  failure: undefined,
  unread: undefined,
  eyebrow: false,
  onRemove: async () => true,
  cloud: "http://127.0.0.1:8787",
  joined: undefined,
  openUrl: () => {},
  Sheet,
}
const draw = (props: Partial<DevicesProps> = {}) => renderToStaticMarkup(<TooltipProvider>{<Devices {...base} {...props} />}</TooltipProvider>)

// The desk's Devices: this Mac first, each with its kind, system, Mako, health and how it joined.
{
  const html = draw({
    holds: new Map([[STUDIO, [{ harness: "claude", name: "Claude Code", kind: "sign-in" as const }]]]),
    paired: new Set([ONLINE]),
    onTakeBack: () => {},
    onApiRuns: () => {},
  })
  const rows = rowsOf(html)
  assert.deepEqual([...rows.keys()], ["Ada's MacBook Pro", "build-box", "nas", "gpu-rig", "Studio", "ada-terminal"], "this Mac first, then by when each was last seen")
  assert.match(rows.get("Ada's MacBook Pro")!.text, /^Ada's MacBook Pro This Mac Mac · macOS 26\.0 · Mako 0\.4\.0 Online now /)
  assert.match(rows.get("build-box")!.text, /^build-box Linux machine · x64 · Ubuntu 24\.04 · Mako 0\.4\.0 Online now Accept API runs Joined .+ from Frankfurt, Germany, with a code you approved Remove$/)
  assert.match(rows.get("gpu-rig")!.text, / Linux machine · x64 · Debian 13 · Mako 0\.4\.0 Quiet since (?:[A-Z][a-z]{2} \d{1,2}, )?\d{1,2}[:.]\d{2}/)
  assert.match(rows.get("gpu-rig")!.text, / Wake gpu-rig or check its network; Mako reconnects by itself\. /, "quiet without a word: what brings it back, under it")
  assert.match(rows.get("nas")!.text, /^nas Needs Mako's update Linux machine · arm64 · Alpine 3\.22 · Mako 0\.1\.37 Online now/)
  assert.match(rows.get("Studio")!.text, / Mac · macOS 15\.5 · Mako 0\.3\.9 Quiet since /)
  // What it holds of the account's sign-ins, each one taken back from there with one click.
  assert.match(rows.get("Studio")!.text, / Signed in to Claude Code × /)
  assert.match(rows.get("Studio")!.html, /data-take-back="claude"/)
  assert.match(rows.get("ada-terminal")!.text, / Terminal · Linux Never connected /)
  assert.deepEqual(Object.fromEntries([...rows].map(([name, row]) => [name, row.family])), { "Ada's MacBook Pro": "mac", "build-box": "machine", "gpu-rig": "machine", nas: "machine", Studio: "mac", "ada-terminal": "terminal" }, "each kind its own mark")
  assert.equal(rows.get("Ada's MacBook Pro")!.text.includes("Remove"), false, "this device has no Remove")
  // A fact keeps its dot behind it: none of a row's facts starts with one.
  assert.deepEqual(all(/<span class="whitespace-nowrap">(.*?)<\/span>/g, html).filter((fact) => fact.startsWith("·")), [])
  // The section's own title says Devices, so the list doesn't say it again: Add a machine stands alone above it.
  assert.match(text(html), /^Add a machine Ada's MacBook Pro/)
  assert.equal(all(/data-devices-note[^>]*>(.*?)<\/p>/g, html)[0], "Remove signs a device out of your account within seconds, wherever it is. To take its key off your trusted devices while it stays signed in, revoke it under Trusted devices.")
  // "Accept API runs": off by default on each device that runs Mako's host, none on a terminal.
  assert.deepEqual(
    Object.fromEntries([...rows].map(([name, row]) => [name, /data-device-api-runs="(on|off)"/.exec(row.html)?.[1] ?? null])),
    { "Ada's MacBook Pro": "off", "build-box": "off", "gpu-rig": null, nas: null, Studio: null, "ada-terminal": null }
  )
  const machine = devices.map((device): DeviceRecord => device.id === ONLINE ? { ...device, apiRuns: true, link: { up: true, at: minutesAgo(1), quiet: false, threads: "off" } } : device)
  const controls = { devices: machine, onThreads: () => {}, onApiRuns: () => {} }
  const paired = rowsOf(draw({ ...controls, paired: new Set([ONLINE]) })).get("build-box")!
  assert.match(paired.html, /data-device-api-runs="on"/)
  assert.match(paired.html, /data-device-threads="off"/)
  const unpaired = rowsOf(draw(controls)).get("build-box")!
  assert.doesNotMatch(unpaired.html, /data-device-(api-runs|threads)=/)
  assert.match(unpaired.text, /Cloud Threads off · API runs on · Manage on build-box or a trusted desktop/)
  // Add a machine, as it opens in a window with no way over SSH: the host's lines with the account's cloud, waiting.
  const sheet = /<section data-machine-sheet[^>]*>([\s\S]*)<\/section>/.exec(html)![1]!
  assert.deepEqual(all(/<pre[^>]*>([\s\S]*?)<\/pre>/g, sheet), ["mako-host join --cloud http://127.0.0.1:8787", "mako-host"])
  assert.match(text(sheet), /^Add a machine A Linux machine of your own joins your account as a device\. Your other devices watch and steer its Threads, and start new ones there\.[\s\S]*It prints a page and a code[\s\S]*approve it only once the code matches the machine in front of you[\s\S]*Never approve a code someone sent you[\s\S]*Waiting for a machine to join Close$/)
  assert.match(sheet, /data-machine-waiting="waiting"/)
}

// The web app's form: this browser first, what runs on each device, and the line under a quiet machine.
{
  const web = [{ id: BROWSER, kind: "browser", name: "Safari on iPhone", platform: "iOS 26.0", appVersion: null, enrolledBy: "browser" as const, enrolledFrom: home, createdAt: minutesAgo(60 * 24 * 2), lastSeenAt: minutesAgo(1) }, ...devices.filter((device) => device.id !== STUDIO)]
  const runs = new Map([[ONLINE, { threads: 2, fins: 0 }], [MAC, { threads: 1, fins: 0 }]])
  for (const form of ["touch", "desk"] as const) {
    const html = draw({ form, devices: web, current: BROWSER, currentLabel: "This browser", runs, quiet: new Map([[QUIET, minutesAgo(60 * 3)]]), eyebrow: true, cloud: "https://cloud.example.com" })
    const rows = rowsOf(html)
    assert.doesNotMatch(html, /data-device-(api-runs|threads)=/)
    assert.equal([...rows.keys()][0], "Safari on iPhone", `${form}: this browser first`)
    assert.match(rows.get("Safari on iPhone")!.text, /^Safari on iPhone This browser Browser · iOS 26\.0 Online now /)
    assert.match(rows.get("build-box")!.text, /^build-box Linux machine · x64 · Ubuntu 24\.04 · Mako 0\.4\.0 Online now · 2 Threads API runs off · Manage on build-box or a trusted desktop\. Joined .+ from Frankfurt, Germany, with a code you approved/)
    assert.match(rows.get("gpu-rig")!.text, / Quiet since [^·]+ Wake gpu-rig or check its network; Mako reconnects by itself\. /)
    assert.match(rows.get("Ada's MacBook Pro")!.text, / Mac · macOS 26\.0 · Mako 0\.4\.0 Online now · 1 Thread /)
    assert.match(html, new RegExp(`data-testid="account-devices" data-form="${form}"`))
    assert.match(text(html), /Devices/, `${form}: the list says Devices where the page's title doesn't`)
  }
  // A machine that said why it went: its line names the stage, and under it the one thing that brings it back.
  for (const [why, words, fix] of [["sleep", "Asleep", "Wake gpu-rig: press a key or open its lid. Mako reconnects by itself."], ["quit", "Mako closed", "Open Mako on gpu-rig."], ["sign-out", "Signed out", "Sign in to Mako on gpu-rig with this account."]] as const) {
    const said = rowsOf(draw({ form: "touch", quiet: new Map([[QUIET, minutesAgo(60 * 3)]]), quietWhy: new Map([[QUIET, why]]) })).get("gpu-rig")!.text
    assert.match(said, new RegExp(` ${words} since [^·]+? ${fix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `), `${why}: ${said}`)
  }
  // This browser alone, or no device at all: the line says what a machine is for, and empty its own words.
  const purpose = "Add a machine of your own, and Threads can run there while you watch and steer them from here."
  const one = draw({ form: "touch", devices: web.slice(0, 1), current: BROWSER, currentLabel: "This browser", eyebrow: true })
  assert.equal(rowsOf(one).size, 1)
  assert.equal(all(/data-devices-note[^>]*>(.*?)<\/p>/g, one)[0], purpose)
  const none = draw({ form: "touch", devices: [], current: BROWSER, currentLabel: "This browser", eyebrow: true })
  assert.equal(all(/data-devices-empty[^>]*>(.*?)<\/p>/g, none)[0], "No devices yet.")
  assert.equal(all(/data-devices-note[^>]*>(.*?)<\/p>/g, none)[0], purpose)
  assert.equal(devicesNote(false), purpose)
  // A removal that failed is said under the list, in place of the note.
  assert.match(draw({ failure: { device: QUIET, message: "Mako Cloud couldn't be reached. Try again in a moment." } }), /data-device-remove-failed[^>]*>Mako Cloud couldn&#x27;t be reached\. Try again in a moment\.</)
}

// The words, apart from the rows.
assert.deepEqual(orderDevices([{ id: "a", lastSeenAt: minutesAgo(5) }, { id: "b", lastSeenAt: minutesAgo(1) }, { id: "me", lastSeenAt: minutesAgo(60) }, { id: "c" }], "me").map((device) => device.id), ["me", "b", "a", "c"])
assert.equal(placeWords({ city: "Frankfurt", country: "DE" }), "Frankfurt, Germany")
assert.equal(placeWords({ city: null, country: "JP" }), "Japan")
assert.equal(placeWords(null), "")
assert.equal(placeWords({ city: "Atlantis", country: "Atlantis" }), "Atlantis, Atlantis", "a code the runtime doesn't know is shown as it came")
assert.match(joinedLine({ createdAt: minutesAgo(60), enrolledFrom: home, enrolledBy: "browser" })!, /^Joined [A-Z][a-z]{2} \d{1,2} from San Francisco, United States, through the browser$/)
assert.match(joinedLine({ createdAt: minutesAgo(60), enrolledFrom: null, enrolledBy: "device-code" })!, /^Joined [A-Z][a-z]{2} \d{1,2}, with a code you approved$/, "a device that joined before the cloud kept where")
assert.match(joinedLine({ createdAt: "2019-03-04T12:00:00Z" })!, /^Joined Mar \d, 2019$/, "another year says its year")
assert.equal(joinedLine({}), undefined)
assert.equal(runsWords(undefined), undefined)
assert.equal(runsWords({ threads: 0, fins: 0 }), undefined)
assert.equal(runsWords({ threads: 1, fins: 0 }), "1 Thread")
assert.equal(runsWords({ threads: 2, fins: 3 }), "2 Threads · 3 Fins")
// Remove asks first, and says what stops: the device's sign-in, wherever it is, its Threads and its Fins.
assert.equal(removalWords({ name: "gpu-rig", kind: "runtime" }, undefined), "gpu-rig is signed out within seconds and can't be reached until it joins again. If this Mac set it up, Mako comes off it too, and Mako's sign-ins, keys and settings there are deleted. Its Threads' history stays.")
assert.equal(removalWords({ name: "build-box", kind: "runtime" }, { threads: 2, fins: 0 }), "build-box is signed out within seconds and can't be reached until it joins again. Its 2 Threads leave your other devices and stay on build-box. If this Mac set it up, Mako comes off it too, and Mako's sign-ins, keys and settings there are deleted. Its Threads' history stays.")
assert.equal(removalWords({ name: "Studio", kind: "desktop" }, { threads: 1, fins: 2 }), "Studio is signed out within seconds and can't be reached until it joins again. Its Thread leaves your other devices and stays on Studio. Its 2 Fins can't report until then.", "a Mac isn't one this Mac set up")

// Add a machine: what it turns into, and when it stops saying it waits.
{
  const now = Date.now()
  const adding = { before: 100, known: new Set([MAC, ONLINE]), since: now }
  const joined = (extra: Partial<JoinedDevice> = {}): JoinedDevice => ({ id: "f0000000-0000-4000-8000-000000000001", kind: "runtime", name: "render-box", platform: "Linux x64 · Ubuntu 24.04", enrolledBy: "device-code", from: frankfurt, at: 200, ...extra })
  assert.equal(joinedWhileAdding(adding, joined())?.name, "render-box", "a machine that joins while it waits")
  assert.equal(joinedWhileAdding(undefined, joined()), undefined, "closed, nothing to turn")
  assert.equal(joinedWhileAdding(adding, joined({ at: 100 })), undefined, "the join heard before it opened isn't what it waits for")
  assert.equal(joinedWhileAdding(adding, joined({ id: ONLINE })), undefined, "a device it already listed")
  assert.equal(joinedWhileAdding(adding, joined({ enrolledBy: "browser" })), undefined, "a browser signing in isn't a machine joining")
  assert.equal(joinWaitLapsed(adding, now + JOIN_WAIT_MS - 1), false)
  assert.equal(joinWaitLapsed(adding, now + JOIN_WAIT_MS), true, "past a code's life it stops saying it waits")
  assert.equal(joinWaitLapsed(undefined, now + JOIN_WAIT_MS), false)
  // A machine that joins late (past the wait) still turns it, as nothing about the wait is in the rule.
  assert.equal(joinedWhileAdding({ ...adding, since: now - 2 * JOIN_WAIT_MS }, joined())?.name, "render-box")
}

// The lines a machine runs, for the host and for a container, with the account's cloud or leaving it to the machine.
{
  const steps = (way: "host" | "container", cloud: string | undefined) => renderToStaticMarkup(<MachineSteps form="touch" way={way} cloud={cloud} onCopied={() => {}} openUrl={() => {}} />)
  /** Each line to run, whole as it's set, breaks and all. */
  const raw = (way: "host" | "container", cloud: string | undefined) => [...steps(way, cloud).matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map((match) => unescapeMarkup(match[1]!))
  assert.deepEqual(raw("host", "https://cloud.example.com"), ["mako-host join --cloud https://cloud.example.com", HOST_COMMAND])
  assert.deepEqual(raw("container", "https://cloud.example.com"), [CONTAINER_APPARMOR_COMMAND, containerCommand("https://cloud.example.com"), CONTAINER_LOGS_COMMAND])
  assert.equal(raw("container", "https://cloud.example.com")[1], "docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device-seccomp.json | \\\n  docker run -d --init --name mako-device -v mako-device:/data \\\n  --security-opt seccomp=/dev/stdin --security-opt apparmor=mako-device \\\n  -e MAKO_CLOUD_URL=https://cloud.example.com mako-device")
  assert.equal(raw("container", "https://cloud.example.com")[0], "docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device.apparmor | \\\n  sudo sh -c 'tee /etc/apparmor.d/mako-device | apparmor_parser -r'")
  assert.equal(raw("container", "https://cloud.example.com")[2], "docker logs -f mako-device")
  assert.doesNotMatch(text(steps("container", "https://cloud.example.com")), /Set MAKO_CLOUD_URL/)
  // A gateway from before it said its own address: the lines leave the cloud to the machine, each still running as
  // it's written, with no placeholder a shell would misread.
  assert.deepEqual(raw("host", undefined), [joinCommand(undefined), HOST_COMMAND])
  assert.deepEqual(raw("host", undefined), ["mako-host join", "mako-host"])
  assert.equal(raw("container", undefined)[1], 'docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device-seccomp.json | \\\n  docker run -d --init --name mako-device -v mako-device:/data \\\n  --security-opt seccomp=/dev/stdin --security-opt apparmor=mako-device \\\n  -e MAKO_CLOUD_URL="$MAKO_CLOUD_URL" mako-device')
  assert.match(text(steps("container", undefined)), /Set MAKO_CLOUD_URL to your Mako cloud's address first\./)
  assert.equal(raw("container", undefined).some((line) => /[<>]/.test(line)), false, "nothing a shell reads as a redirection")
  // The wait, and past a code's life how to try again: the join line again, or a container started again by its name.
  const waiting = (way: "host" | "container", lapsed: boolean) => renderToStaticMarkup(<MachineWaiting way={way} lapsed={lapsed} />)
  assert.match(waiting("host", false), /data-machine-waiting="waiting"/)
  assert.match(waiting("host", false), /shimmer-text/, "it shimmers while a code can still be confirmed")
  assert.equal(text(waiting("host", true)), "No machine yet. A code lasts 10 minutes, so run the join line again for a new one.")
  assert.doesNotMatch(waiting("host", true), /shimmer-text/, "nothing shimmers once nothing is on its way")
  assert.equal(text(waiting("container", true)), "No machine yet. A code lasts 10 minutes, so run docker start mako-device for a new one.")
  assert.match(waiting("container", true), /<code[^>]*>docker start mako-device<\/code>/, "set as a line to run")
  assert.equal(/--name (\S+) /.exec(raw("container", undefined)[1]!)?.[1], "mako-device", "the container it starts is the one the run line named")
}

// What joined, and Remove failing where it was pressed.
{
  const device: JoinedDevice = { id: "f0000000-0000-4000-8000-000000000001", kind: "runtime", name: "render-box", platform: "Linux x64 · Ubuntu 24.04", enrolledBy: "device-code", from: frankfurt, at: 1 }
  const joined = (failure?: string) => renderToStaticMarkup(<MachineJoined form="desk" device={device} removing={false} failure={failure} onRemove={() => {}} onDone={() => {}} />)
  assert.equal(text(joined()), "render-box is a device of your account A machine on Linux x64 · Ubuntu 24.04, from Frankfurt, Germany, with a code you approved. It's in your devices now. Not yours? Remove Done")
  assert.match(text(joined("Mako Cloud couldn't be reached. Try again in a moment.")), /render-box is still on your account: Mako Cloud couldn't be reached\. Try again in a moment\./)
  // Drawn by Devices, the sheet says it as its title, and a removal that fails there isn't said behind it as well.
  // (Add a machine opens on a press, so the list's own note stands in for "behind it" here.)
  assert.match(draw({ failure: { device: device.id, message: "x" } }), /data-device-remove-failed/, "a failure of a device not in the sheet is said under the list")
}

// Add a machine over SSH, as a Mac's host says its setup: the steps done up to the approval, which shows the code; a
// key the machine refuses stops at reaching it, with the line that adds the key and Try again.
{
  const progress = (state: MachineSetup["state"]) => renderToStaticMarkup(<SetupProgress state={state} openUrl={() => {}} copy={() => {}} onDone={() => {}} />)
  const approving = progress({ step: "approve", code: "BCDF-GHJK", page: "https://cloud.example.com/device?code=BCDF-GHJK", expiresAt: "2026-11-30T00:10:00Z" })
  assert.deepEqual([...approving.matchAll(/data-machine-ssh-step="([a-z]+)" data-state="([a-z]+)"/g)].map((match) => `${match[1]}:${match[2]}`), ["reach:done", "send:done", "install:done", "approve:working", "start:later"])
  assert.match(approving, /data-machine-ssh-approve[\s\S]*<code[^>]*>BCDF-GHJK<\/code>/)
  const refused = progress({ step: "failed", at: "reach", problem: "ssh-key", message: "denied@build-2 didn't accept this Mac's SSH key.", fix: { kind: "run", line: "ssh-copy-id denied@build-2", why: "Adds this Mac's key there. It asks for the machine's password once." } })
  assert.match(refused, /data-machine-ssh-failed="ssh-key"/)
  assert.deepEqual([...refused.matchAll(/data-machine-ssh-step="([a-z]+)" data-state="([a-z]+)"/g)].map((match) => `${match[1]}:${match[2]}`), ["reach:stopped", "send:later", "install:later", "approve:later", "start:later"])
  assert.equal(text(/data-machine-ssh-failed="ssh-key"[^>]*>([\s\S]*?)<\/li>/.exec(refused)![1]!).replace(/^[^d]*/, ""), "denied@build-2 didn't accept this Mac's SSH key. Adds this Mac's key there. It asks for the machine's password once. Run it in Terminal, then Try again. ssh-copy-id denied@build-2 Copy")
  assert.match(progress({ step: "ready", device: { id: "d-b2", name: "build-2" }, already: false, service: "systemd", linger: true, agents: [] }), /build-2 joined your account/)
}

// Wake, wherever a quiet device shows: Wake in the fix's place, "Waking Studio…" while it's sent, gone once it
// answers; one that doesn't answer says why and the fix, with Wake again; with nothing to wake it, the fix stands.
{
  const wired = (mac: string, lan = "a1b2c3d4e5f60718") => ({ links: [{ mac, medium: "ethernet" as const, lan }], wakes: "on" as const, setup: true, at: 1 })
  let listed: WakeDevice[] = [
    { id: MAC, name: "Mac mini", online: true, wake: wired("02:00:00:00:00:01") },
    { id: STUDIO, name: "Studio", online: false, wake: wired("02:00:00:00:00:02") },
    { id: QUIET, name: "gpu-rig", online: false, wake: wired("02:00:00:00:00:03", "0f0e0d0c0b0a0908") },
  ]
  const listeners = new Set<() => void>()
  let answer: (result: WakeResult) => void = () => {}
  let refuse: (error: Error) => void = () => {}
  const sent: string[] = []
  setWakeDriver({
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    devices: () => listed,
    wake: (target, plan) => {
      sent.push(`${target.name} by ${plan.peer.name}`)
      return new Promise((resolve, reject) => {
        answer = resolve
        refuse = reject
      })
    },
  })
  const studio = { id: STUDIO, name: "Studio", quiet: true }
  const shown = (state = wakeState(studio)) => text(renderToStaticMarkup(<WakeAction state={state} explain />))
  assert.equal(wakeState(studio).kind, "ready")
  assert.equal(shown(), "Wake Studio", "Wake in the fix's place")
  assert.equal(quietTitle("Studio", "sleep"), "Studio is asleep")
  startWake(STUDIO, true)
  assert.deepEqual(sent, ["Studio by Mac mini"], "sent through the device awake on its network")
  const waking = wakeState(studio)
  assert.equal(waking.kind === "waking" && wakingWords(waking), "Waking Studio…")
  assert.equal(shown(), "Waking Studio…")
  startWake(STUDIO, true)
  assert.equal(sent.length, 1, "pressed again while it goes, nothing more is sent")
  // It answers: the run is gone, and with the account hearing it again there's nothing to wake.
  answer({ answered: true })
  await Promise.resolve()
  listed = listed.map((device) => (device.id === STUDIO ? { ...device, online: true } : device))
  for (const listener of listeners) listener()
  assert.equal(wakeState({ id: STUDIO, name: "Studio" }).kind, "none", "back, the line goes")
  // One that never answers: why and the fix, with Wake again.
  listed = listed.map((device) => (device.id === STUDIO ? { ...device, online: false } : device))
  for (const listener of listeners) listener()
  startWake(STUDIO, true)
  const trouble = wakeTrouble("Studio", wired("02:00:00:00:00:02"), wired("02:00:00:00:00:02").links)
  answer({ answered: false, why: trouble.why, fix: trouble.fix })
  await Promise.resolve()
  const failed = shown()
  assert.match(failed, /Studio didn't wake\. It may be shut down, or a laptop asleep on battery with its lid closed\./)
  assert.match(failed, /Press a key on Studio or open its lid; Mako reconnects by itself\./)
  assert.match(failed, /Wake again$/)
  // Wake again; a send that fails outright says why, with the fix done on the device.
  startWake(STUDIO, true)
  refuse(new Error("Mac mini couldn't be reached."))
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(shown(), "Mac mini couldn't be reached. Press a key on Studio or open its lid; Mako reconnects by itself. Wake again")
  // Back, what was said of waking it goes: its next quiet starts afresh.
  listed = listed.map((device) => (device.id === STUDIO ? { ...device, online: true } : device))
  for (const listener of listeners) listener()
  assert.equal(wakeState({ id: STUDIO, name: "Studio" }).kind, "none")
  assert.equal(wakeState(studio).kind, "ready", "a device that's back drops what was said of waking it: quiet again, it offers Wake, not Wake again")
  // Nothing on gpu-rig's network is awake: Settings says what would let it; elsewhere the line's own fix stands.
  const rig = wakeState({ id: QUIET, name: "gpu-rig", quiet: true })
  assert.equal(shown(rig), "To wake gpu-rig from here, keep another of your Macs or machines awake on its network.")
  assert.equal(renderToStaticMarkup(<WakeAction state={rig} />), "", "only Settings explains")
  assert.equal(unableWords("gpu-rig", "no-peer"), "To wake gpu-rig from here, keep another of your Macs or machines awake on its network.")
  assert.equal(quietFix("Studio", "sleep"), "Wake Studio: press a key or open its lid. Mako reconnects by itself.", "with no device that can wake it, the fix stands")
  setWakeDriver(undefined)
  assert.equal(wakeState(studio).kind, "none")
}

// This Mac's own row: set not to wake, it offers turning that on; on, it says who can wake it.
{
  const own = (wakes: "on" | "off", medium: "ethernet" | "wifi" = "ethernet") => rowsOf(draw({ ownWake: { facts: { links: [{ mac: "02:00:00:00:00:01", medium, lan: "x" }], wakes, setup: true, at: 1 }, busy: false, turnOn: () => {} } })).get("Ada's MacBook Pro")!.html
  assert.match(own("off"), /data-own-wake="off"/)
  assert.match(text(own("off")), /Your other devices can't wake Ada's MacBook Pro while it sleeps\. Let them wake it/)
  assert.match(text(own("on")), /Your other devices on this network can wake Ada's MacBook Pro while it sleeps\./)
  assert.match(text(own("on", "wifi")), /over Ethernet, or on Wi-Fi with an Apple TV or HomePod on this network\./)
}

// Use from elsewhere: this Mac's switch, and what Threads elsewhere did here, newest first, from where, which Thread
// and what, secrets as they came masked, an answer said.
{
  const now = Date.now()
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString()
  const access: DeviceAccessView = {
    setting: { elsewhere: true },
    recent: [
      { at: at(1), from: "cloud", via: "c-1", thread: "t-1", label: "Checkout flow", tier: "full", action: "net-open", what: "127.0.0.1:5173", outcome: "done", ms: 41 },
      { at: at(3), from: "cloud", via: "c-1", thread: "t-1", label: "Checkout flow", tier: "full", action: "xfer-manifest", what: "read ~/work/shop/fixtures", outcome: "done", ms: 220, bytes: 1_073_741_824 },
      { at: at(4), from: "cloud", via: "c-1", thread: "t-1", label: "Checkout flow", tier: "full", action: "exec", what: "npm run seed -- --token=***", outcome: "done", ms: 1_830 },
      { at: at(40), from: "cloud", via: "c-2", thread: "t-2", label: "Docs", tier: "auto", action: "exec", what: "ls ~/Downloads", outcome: "done", approval: "once", ms: 2 },
    ],
  }
  deviceAccessStore.set({ view: access, readAt: now })
  const html = renderToStaticMarkup(<DeviceAccessPanel devices={[]} label="this Mac" />)
  assert.match(text(html), /^Use from elsewhere Threads on your other devices and in the cloud can use this Mac Commands, files, its network and its browser, under a grant this Mac gives\. Below full access, each call that acts asks you first\. Each use is listed below\./)
  assert.deepEqual(all(/<[a-z]+ [^>]*data-device-audit[^>]*>([\s\S]*?)<\/(?:div|li)>(?=<[a-z]+ [^>]*data-device-audit|<\/)/g, html), [
    "1m ago Cloud · Checkout flow · 127.0.0.1:5173",
    "3m ago Cloud · Checkout flow · read ~/work/shop/fixtures",
    "4m ago Cloud · Checkout flow · npm run seed -- --token=***",
    "40m ago Cloud · Docs · ls ~/Downloads allowed once",
  ])
  assert.match(html, /role="switch"[^>]*aria-checked="true"/)
  deviceAccessStore.set({ view: { ...access, setting: { elsewhere: false } } })
  assert.match(renderToStaticMarkup(<DeviceAccessPanel devices={[]} label="this Mac" />), /role="switch"[^>]*aria-checked="false"/)
}

// Trusted devices: an ask waiting with its answers, a refused Thread to allow again, another device asking to join
// (its name unverified; Approve held until six digits and the tick), a call below full access as it is, and each
// trusted device's grants with time left.
{
  const now = Date.now()
  const DAY = 86_400_000
  const trust: DeviceTrustView = {
    available: true,
    actAlways: false,
    allowed: [],
    mode: "enforce",
    key: { id: "k-this-mac", posture: "secure-enclave", quantum: "keychain", listed: true },
    devices: [
      { id: MAC, name: "Ada's MacBook Pro", listed: true, posture: "secure-enclave", quantum: "keychain", you: true, grants: [
        { id: "8f0e7c43-58a4-4c43-9a43-1f2b9b0e7c01", device: MAC, scope: "thread", label: "Checkout flow", caps: ["run", "files", "ports", "computer"], at: now - DAY, expires: now + 6 * DAY, revoked: false, mine: true },
        { id: "8f0e7c43-58a4-4c43-9a43-1f2b9b0e7c02", device: MAC, scope: "apex", label: "Release captain", caps: ["run", "files", "ports", "computer"], at: now - 2 * DAY, expires: now + 28 * DAY, revoked: false, mine: true },
      ] },
    ],
    refused: [{ key: "thread:t-old", label: "Scrape the dashboard", why: "revoked", until: now + 3 * DAY }],
    asks: [
      { id: "ask-1", label: "Docs refresh", from: "cloud", place: "the cloud", needs: "run commands", apex: "Release captain", verified: false, at: now },
      { id: "ask-2", from: "cloud", label: "Checkout flow", place: "the cloud", needs: "run commands", verified: false, at: now, call: { action: "exec", what: "npm run seed -- --token=***", cwd: "~/work/shop", reason: "Seed the local database so the checkout test has products." } },
    ],
    pairings: [{ id: "8f0e7c43-58a4-4c43-9a43-1f2b9b0e7c09", role: "trusted", name: "gpu-rig", answered: true, ready: true, tries: 0, expires: now + 240_000 }],
  }
  deviceTrustStore.set({ view: trust, readAt: now })
  const html = renderToStaticMarkup(<DeviceGrantsPanel label="this Mac" />)
  const said = text(html)
  assert.match(said, /Let Docs refresh use this Mac\? A Thread in the cloud wants to run commands here\. Its name was given by Mako's cloud and isn't verified\. Don't allow Allow for this Apex for 30 days Allow for this Thread/)
  assert.match(said, /gpu-rig asks to join your trusted devices Its name is what it says about itself, and isn't verified/)
  assert.match(said, /Never approve a code someone sent you\./)
  assert.match(said, /Scrape the dashboard You revoked its grant\. It isn't asked about again until you allow it\. Allow again/)
  assert.match(said, /Checkout flow · this Thread commands, files, ports, screen and browser · 6 days left/)
  assert.match(said, /Release captain · Apex and its Fins/)
  // A key whose halves are held apart says where each is, never all of it in the enclave.
  assert.match(text(/data-device-key="listed"[^>]*>([\s\S]*?)<\/(?:div|li)>/.exec(html)![1]!), /Held in the Secure Enclave, its post-quantum half in the system keychain\. It signs its own grants/)
  assert.match(html, /<button[^>]*type="submit"[^>]*disabled=""[^>]*>Approve<\/button>|<button[^>]*disabled=""[^>]*type="submit"[^>]*>Approve<\/button>/, "Approve waits for the code and the tick")
  // A cloud Thread below full access, one call: the card shows it as it is, its folder and the agent's reason, then its answers.
  assert.equal(text(/data-call-ask="exec"[^>]*>([\s\S]*?)<\/(?:div|li)>\s*(?:<[a-z]+ [^>]*data-grant-refused|<\/)/.exec(html)?.[1] ?? html.slice(html.indexOf('data-call-ask="exec"'), html.indexOf("data-grant-refused"))).replace(/^[^C]*/, ""), "Checkout flow wants to run npm run seed -- --token=*** in ~/work/shop “Seed the local database so the checkout test has products.” A Thread in the cloud below full access asks before each call that acts here. Don't allow Always allow Allow for this Thread Allow once")
  // Always allowed, Settings says so, with the one way back to asking.
  deviceTrustStore.set({ view: { ...trust, asks: [], actAlways: true } })
  assert.match(text(renderToStaticMarkup(<DeviceGrantsPanel label="this Mac" />)), /Threads elsewhere act here without asking Below full access, each call that acts on this Mac goes ahead and is written down below\. Ask each time/)
}

// The browsers signed in to the account: named, where each signed in and was last used; Sign out all where there's more than one.
{
  const browser = (session: Partial<CloudBrowserSession> & Pick<CloudBrowserSession, "id">): CloudBrowserSession => ({
    method: "github", browser: "Chrome", os: "macOS", signedInAt: minutesAgo(60 * 24 * 9), signedInFrom: home, lastSeenAt: minutesAgo(2), lastSeenFrom: home, expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), ...session,
  })
  cloudAccountStore.set({ browsers: [
    browser({ id: "b1" }),
    browser({ id: "b2", browser: "Safari", os: "iOS", method: "google", signedInAt: minutesAgo(60 * 24 * 4), lastSeenAt: minutesAgo(60 * 26) }),
    browser({ id: "b3", browser: "Firefox", os: "Windows", signedInAt: minutesAgo(60 * 50), signedInFrom: { city: "Tokyo", region: "Tokyo", country: "JP" }, lastSeenAt: minutesAgo(60 * 3), lastSeenFrom: { city: "Osaka", region: "Osaka", country: "JP" } }),
  ] })
  const html = renderToStaticMarkup(<Browsers connection="connected" account="u1" />)
  const rows = [...html.matchAll(/data-browser-name[^>]*>([^<]*)<\/span>([\s\S]*?)(?=<button)/g)].map((match) => text(`${match[1]} ${match[2]}`))
  assert.match(rows[0]!, /^Chrome on macOS Used now from San Francisco, United States Signed in .+ from San Francisco, United States, with GitHub$/)
  assert.match(rows[2]!, /^Firefox on Windows Last used 3 ?h(?:r|ours?)? ago from Osaka, Japan Signed in .+ from Tokyo, Japan, with GitHub$/)
  assert.match(text(html), /^Browsers Sign out all /)
  // Signing one out, or all, is asked first, in the row: it goes at once, and is asked to sign in again.
  const firefox = browser({ id: "b3", browser: "Firefox", os: "Windows" })
  assert.equal(text(renderToStaticMarkup(<BrowserRow session={firefox} confirming="this" onConfirm={() => {}} />)), "Firefox on Windows It will be signed out at once, and asked to sign in again. Cancel Sign out")
  assert.equal(text(renderToStaticMarkup(<BrowserRow session={firefox} confirming="all" onConfirm={() => {}} />)), "Firefox on Windows It will be signed out at once, and asked to sign in again.", "every row says it goes, the one Sign out above the list")
  assert.equal(text(renderToStaticMarkup(<BrowserRow session={browser({ id: "b4", browser: null, os: "Linux" })} confirming={undefined} onConfirm={() => {}} />)).split(" Used")[0], "A browser on Linux")
  cloudAccountStore.set({ browsers: [] })
  assert.match(text(renderToStaticMarkup(<Browsers connection="connected" account="u1" />)), /No browser is signed in to your account\./)
}

// Signed out because the sign-in was used from somewhere else: said, with Sign in.
assert.match(text(renderToStaticMarkup(<SignedOutView state={{ status: "signed-out", notice: { kind: "reused", message: "This Mac's sign-in was used from somewhere else, so Mako signed it out to keep your account safe. Sign in again, then check Devices for any you don't know." } }} cloud={null} />)), /This Mac was signed out [\s\S]*used from somewhere else[\s\S]*Sign in/)

// A device that joins from elsewhere is said at once, with Remove; while Add a machine waits for it, the sheet says it
// and no toast does as well.
{
  const joined = (id: string, name: string) => ({ event: { type: "device-joined" as const, device: { id, kind: "runtime" as const, name, platform: "Linux x64 · Ubuntu 24.04", enrolledBy: "device-code" as const, from: frankfurt } }, mine: false })
  const toasts = () => toast.getHistory().filter((each) => "title" in each && String(each.title).endsWith("joined your account"))
  cloudAccountStore.set({ addingMachine: true })
  heardAccountEvent(joined("f0000000-0000-4000-8000-000000000002", "render-box"))
  assert.equal(cloudAccountStore.get().joined?.name, "render-box", "what Add a machine waits for")
  assert.deepEqual(toasts(), [], "the sheet says it, not a toast as well")
  cloudAccountStore.set({ addingMachine: false })
  heardAccountEvent(joined("f0000000-0000-4000-8000-000000000003", "render-box"))
  const [said] = toasts()
  assert.ok(said && "title" in said)
  assert.equal(said.title, "render-box joined your account")
  assert.equal(said.description, "A machine on Linux x64 · Ubuntu 24.04, from Frankfurt, Germany, with a code you approved. If it isn't yours, remove it.")
  // Its action, as Sonner keeps it: a label and what a press runs, the label all that survives as JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(said.action)), { label: "Remove" })
  heardAccountEvent({ ...joined("f0000000-0000-4000-8000-000000000004", "mine"), mine: true })
  assert.equal(toasts().length, 1, "this device's own join isn't said to it")
}

// A cloud report may still be in memory when compute access changes.
accountsStore.set({ accounts: [
  { harness: "cursor", name: "work", email: "work@example.com", active: false },
  { harness: "cursor", name: "team", email: "team@example.com", active: true },
] })
function accountPane(entitlements: string[], kind: "desktop" | "browser" = "desktop", kept: "keychain" | "fixture" = "keychain", deviceSharing = true, pending = false) {
  cloudAccountStore.set({
    account: {
      cloud: "cloud.example.com",
      state: {
        status: "signed-in", kept, connection: "connected",
        account: { id: "ada", name: "Ada", email: "ada@example.com", image: null, entitlements },
        device: { id: MAC, kind, name: "Studio", platform: "macOS", appVersion: null, enrolledBy: "browser", createdAt: minutesAgo(10), lastSeenAt: minutesAgo(1) },
      },
    },
    signIns: { sharing: true, enrollment: MAC, deviceSharing, offlineRenewals: [
      { harness: "cursor", account: "work", approval: "opaque-work", enabled: false, reconnect: true, ...(pending && { pending: "enable" }) },
      { harness: "cursor", account: "team", approval: "opaque-team", enabled: true, reconnect: false, ...(pending && { pending: "disable" }) },
    ], harnesses: [{ harness: "cursor", status: "sent", label: "Shared sign-in", expiresAt: null }] },
  })
  return renderToStaticMarkup(<TooltipProvider><AccountSection /></TooltipProvider>)
}
for (const entitlements of [[], ["cloud"]]) {
  const pane = accountPane(entitlements)
  assert.match(pane, /aria-label="Share agent accounts"/)
  assert.match(text(pane), /including OAuth sign-ins and saved API keys, with your other devices/)
  assert.match(text(pane), /Each device keeps its own account selection/)
  assert.match(text(pane), /may need to be online/)
  assert.match(text(pane), /Mako’s service stores its refresh token and takes over renewal/)
  assert.match(text(pane), /Turning it off may require you to sign in again/)
  assert.match(pane, /Offline renewal for .*? · work@example.com" aria-checked="false" disabled/)
  assert.match(pane, /Offline renewal for .*? · team@example.com" aria-checked="true"/)
  assert.match(pane, /Sign in again to .*? for work@example.com/)
  assert.doesNotMatch(pane, /opaque-/)
  for (const detail of ["also controls sharing with cloud Threads", "Shared sign-in", "Handing off"]) {
    assert.equal(text(pane).includes(detail), entitlements.includes("cloud"), detail)
  }
  const waiting = accountPane(entitlements, "desktop", "keychain", true, true)
  assert.match(text(waiting), /Waiting for Mako to confirm offline renewal/)
  assert.match(text(waiting), /Waiting for Mako to confirm that renewal has stopped/)
  assert.match(waiting, /Sign in again to .*? for work@example.com/)
  assert.doesNotMatch(waiting, /aria-label="Offline renewal for/)
  assert.match(waiting, /Cancel offline renewal request for [^"]+ · work@example.com/)
  assert.equal(waiting.match(/Cancel offline renewal request/g)?.length, 1)
  const legacy = accountPane(entitlements, "desktop", "keychain", false)
  assert.doesNotMatch(legacy, /Offline renewal/)
  assert.match(legacy, /aria-label="Share agent accounts" aria-checked="false"/)
  assert.equal(text(legacy).includes("Stop sharing with cloud Threads"), entitlements.includes("cloud"))
  assert.doesNotMatch(accountPane(entitlements, "browser"), /Share agent accounts/)
  assert.doesNotMatch(accountPane(entitlements, "desktop", "fixture"), /Share agent accounts/)
}

console.log("Account devices pane: every device with its kind, health, runs and joining, Remove's and Add a machine's words and lines, the machine that joined, Wake as it goes, use from elsewhere, trusted devices, account sharing, browsers, a reused sign-out and a join's toast")
