import assert from "node:assert/strict"
import { hostCallSchema, HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { DIRECT_LIVE_FORM } from "@mako/protocol/direct-routes"
import { WHOLE_LIVE_FORM } from "@mako/protocol/live-form"

// A follower asks for the tail in the form it read before leaving the direct route.
const directTail = hostCallSchema("mako:direct-tail")
for (let form: number = WHOLE_LIVE_FORM; form <= DIRECT_LIVE_FORM; form++) {
  const args = ["conversation", 12, form]
  assert.deepEqual(directTail.parse(args), args, `direct tail accepts live form ${form}`)
}
assert.throws(() => directTail.parse(["conversation", 12, 0]))
assert.throws(() => directTail.parse(["conversation", 12, String(DIRECT_LIVE_FORM)]))

assert.deepEqual(
  hostCallSchema("mako:thread-page").parse(["/real/session", undefined, 100]),
  ["/real/session", undefined, 100]
)
assert.deepEqual(hostCallSchema("mako:open-tab").parse([]), [])
const kept = new HostCallInputs()
assert.equal(kept.of("mako:open-tab"), kept.of("mako:open-tab"), "a call's schema is built at its first use and kept by its holder")
assert.notEqual(hostCallSchema("mako:open-tab"), hostCallSchema("mako:open-tab"), "a schema asked for alone is built anew")
assert.deepEqual(hostCallSchema("mako:account-select").parse(["codex", null]), [
  "codex",
  null,
])
assert.deepEqual(hostCallSchema("mako:account-capture").parse(["codex", "work"]), ["codex", "work"])
assert.throws(() => hostCallSchema("mako:account-capture").parse(["claude", "work", "native"]), "capture takes no source")
assert.deepEqual(hostCallSchema("mako:account-login-start").parse(["claude"]), ["claude"])
assert.deepEqual(hostCallSchema("mako:account-login-start").parse(["claude", "work"]), ["claude", "work"], "a sign-in may renew a named account")
assert.throws(() => hostCallSchema("mako:account-login-start").parse(["claude", 1]))
assert.throws(() => hostCallSchema("mako:account-login-code").parse(["login"]))
assert.equal(hostCallReplay("mako:account-login-start"), "never", "a second sign-in must not start after an uncertain disconnect")
const kind = { id: "agent-platform", fields: { project: "my-project", location: "global" } }
assert.deepEqual(hostCallSchema("mako:account-kind-login-start").parse(["antigravity", kind]), ["antigravity", kind], "an account of another kind names it and what was entered")
assert.throws(() => hostCallSchema("mako:account-kind-login-start").parse(["antigravity", { id: "agent-platform", fields: { project: 1 } }]))
assert.equal(hostCallReplay("mako:account-kind-login-start"), "never")
assert.equal(hostCallReplay("mako:account-login-code"), "never", "a sign-in code is single-use")
assert.equal(hostCallReplay("mako:account-login-wait"), "read", "waiting on a sign-in changes nothing")
assert.equal(hostCallReplay("mako:account-login-cancel"), "replay", "cancelling an ended sign-in cancels nothing")
assert.equal(hostCallReplay("mako:cloud-sign-in"), "never", "a repeat would open the browser again")
assert.equal(hostCallReplay("mako:cloud-device-remove"), "never", "a second removal answers that the device is gone")
assert.equal(hostCallReplay("mako:cloud-sign-in-cancel"), "replay")
assert.equal(hostCallReplay("mako:cloud-sign-out"), "replay")
assert.equal(hostCallReplay("mako:cloud-account"), "read")
assert.deepEqual(hostCallSchema("mako:cloud-device-remove").parse(["d1"]), ["d1"])
assert.throws(() => hostCallSchema("mako:cloud-device-remove").parse([]))
assert.throws(() => hostCallSchema("mako:cloud-sign-in").parse(["https://elsewhere.example"]), "the cloud is the host's to choose")
assert.throws(() =>
  hostCallSchema("mako:thread-page").parse(["/real/session", "100"])
)
assert.throws(() => hostCallSchema("mako:open-tab").parse([{ cwd: 42 }]))
assert.throws(() =>
  hostCallSchema("mako:mcp-sync-preview").parse([
    "server",
    { provider: "claude", account: "default", scope: "arbitrary" },
  ])
)
assert.throws(() => hostCallSchema("mako:browser-control-connect").parse([]))
assert.throws(() => hostCallSchema("mako:boot").parse(["extra"]))
for (const action of ["fetch", "pull", "merge", "continue", "abort"]) {
  assert.deepEqual(hostCallSchema("mako:git-remote").parse([{ cwd: "/repo", branch: "main", head: "a".repeat(40), action }]), [{ cwd: "/repo", branch: "main", head: "a".repeat(40), action }])
}
assert.throws(() => hostCallSchema("mako:git-remote").parse([{ cwd: "/repo", branch: "main", action: "force-push" }]))
assert.equal(hostCallReplay("mako:git-remote"), "never", "Git writes must not be replayed after a disconnect")
console.log(
  "Host arguments: optional slots and null preserved; wrong primitive, missing argument, extra argument and invalid nested variant rejected before dispatch"
)

const queuedSteer = { kind: "steer-queued", id: "action", requestId: "running", queuedRequestId: "queued", text: "Keep this once", attachments: [] }
assert.deepEqual(hostCallSchema("mako:live-action").parse(["conversation", queuedSteer]), ["conversation", queuedSteer])
assert.throws(() => hostCallSchema("mako:live-action").parse(["conversation", { ...queuedSteer, queuedRequestId: undefined }]))
assert.deepEqual(hostCallSchema("mako:live-steer-queued").parse(["conversation", queuedSteer]), ["conversation", queuedSteer])
assert.throws(() => hostCallSchema("mako:live-steer-queued").parse(["conversation", { ...queuedSteer, kind: "steer" }]))
assert.equal(hostCallReplay("mako:live-steer-queued"), "replay", "queued steering retains its durable action id across a reconnect")

const { createMakoBridge } = await import("@mako/host/contracts/renderer-bridge")
const routed: string[] = []
let argumentsSent: unknown[] = []
const bridge = createMakoBridge({
  invoke: async (channel, ...args) => { routed.push(channel); argumentsSent = args; throw Error("routing probe") },
  onEvent: () => () => {},
  pathForFile: () => null, resolveFileUrl: (url) => url,
})
const action = { ...queuedSteer, kind: "steer-queued" as const }
await assert.rejects(bridge.liveAction("conversation", action), /routing probe/)
await assert.rejects(bridge.liveAction("conversation", { ...action, kind: "steer" }), /routing probe/)
assert.deepEqual(routed, ["mako:live-steer-queued", "mako:live-action"], "web and desktop advertise queued steering separately while preserving ordinary steering")

assert.ok(!("offerPreference" in bridge), "current windows never offer unowned settings")
await assert.rejects(bridge.preferences(), /routing probe/)
assert.equal(routed.at(-1), "mako:preferences")
assert.deepEqual(hostCallSchema("mako:preference-set").parse(["theme", "dark"]), ["theme", "dark"])
await assert.rejects(bridge.setPreference("rail.grouping", "project", "local"), /routing probe/)
assert.equal(routed.at(-1), "mako:preference-set")
assert.deepEqual(hostCallSchema("mako:preference-set").parse(["rail.grouping", "project", "local"]), ["rail.grouping", "project", "local"])
assert.deepEqual(hostCallSchema("mako:preference-offer").parse(["theme", "dark", 0]), ["theme", "dark", 0], "older windows still offer their theme to the shared host")

// The same desktop order edit also saves a harness order. Only a snapshot with an owner adds an argument.
await assert.rejects(bridge.saveHarnessOrder(["codex"], "first"), /routing probe/)
assert.deepEqual(hostCallSchema("mako:harness-order").parse(argumentsSent), [["codex"], "first"])
await assert.rejects(bridge.saveRoleRules("forFins", "Draft", "first"), /routing probe/)
assert.deepEqual(hostCallSchema("mako:fin-role-rules-save").parse(argumentsSent), ["forFins", "Draft", "first"])
await assert.rejects(bridge.saveRoleRules("forFins", "Draft"), /routing probe/)
assert.deepEqual(hostCallSchema("mako:fin-role-rules-save").parse(argumentsSent), ["forFins", "Draft"])

// The Shiver notice extends existing UI calls; old Thread calls remain valid, with bounded exact work for a new press.
const choice = { notice: "limit:fixture", place: "codex", waits: [{ thread: "21111111-1111-4111-8111-111111111111", request: "31111111-1111-4111-8111-111111111111" }] }
assert.deepEqual(hostCallSchema("mako:agents-next-place").parse(["conversation"]), ["conversation"])
assert.deepEqual(hostCallSchema("mako:agents-next-place").parse(["conversation", choice.notice]), ["conversation", choice.notice])
assert.deepEqual(hostCallSchema("mako:agents-continue-next").parse(["conversation", "operation"]), ["conversation", "operation"])
assert.deepEqual(hostCallSchema("mako:agents-continue-next").parse(["conversation", "operation", choice]), ["conversation", "operation", choice])
assert.throws(() => hostCallSchema("mako:agents-continue-next").parse(["conversation", "operation", { ...choice, waits: [] }]))
assert.throws(() => hostCallSchema("mako:agents-continue-next").parse(["conversation", "operation", { ...choice, waits: Array.from({ length: 65 }, () => choice.waits[0]) }]))
assert.throws(() => hostCallSchema("mako:agents-continue-next").parse(["conversation", "operation", { ...choice, waits: [{ thread: "foreign", request: "prose" }] }]))
// The limit card's Wait menu: at the reset or a time, for the Thread or a tree's exact waits.
const waits = { notice: choice.notice, waits: choice.waits }
assert.deepEqual(hostCallSchema("mako:agents-wait-until").parse(["conversation", "operation", { kind: "reset" }, waits]), ["conversation", "operation", { kind: "reset" }, waits])
assert.throws(() => hostCallSchema("mako:agents-wait-until").parse(["conversation", "operation", { kind: "reset" }]), "a tree's notice names its waits")
assert.deepEqual(hostCallSchema("mako:agents-wait-until").parse(["conversation", "operation", { kind: "at", at: 1_800_000_000_000 }, waits]), ["conversation", "operation", { kind: "at", at: 1_800_000_000_000 }, waits])
assert.throws(() => hostCallSchema("mako:agents-wait-until").parse(["conversation", "operation", { kind: "at" }, waits]))
assert.throws(() => hostCallSchema("mako:agents-wait-until").parse(["conversation", "operation", { kind: "at", at: -1 }, waits]))
assert.throws(() => hostCallSchema("mako:agents-wait-until").parse(["conversation", "operation", { kind: "reset" }, { ...waits, waits: [] }]))

// Electron's main checks only the calls it answers or acts on itself, with the host's own schemas, and forwards the
// rest unread for the host to check; it registers every call by name from a list that loads no schema.
const { HOST_CHANNELS } = await import("@mako/host/contracts/host-channels")
const { DesktopCallInputs, isDesktopCall } = await import("@mako/host/contracts/desktop-call-inputs")
const { DESKTOP_OWN_CALLS } = await import("@mako/host/contracts/desktop-own-calls")
const { CLIENT_CALLS } = await import("@mako/host/contracts/client-calls")
const { hostChannels } = await import("@mako/host/contracts/host-call-inputs")
const { z } = await import("zod")
assert.deepEqual([...HOST_CHANNELS], [...hostChannels], "main registers every call the schemas name, and only those")
const mainOwn = [...CLIENT_CALLS, ...DESKTOP_OWN_CALLS]
assert.deepEqual(HOST_CHANNELS.filter(isDesktopCall).sort(), [...mainOwn].sort(), "main holds the schemas of its own calls alone")
const own = new DesktopCallInputs()
for (const call of mainOwn)
  assert.deepEqual(z.toJSONSchema(own.of(call)), z.toJSONSchema(hostCallSchema(call)), `main checks ${call} as the host does`)
assert.throws(() => own.of("mako:pick-folder").parse([42]), "a folder chooser's default path is a path")
assert.throws(() => own.of("mako:open-url").parse([]), "a link to open is named")
assert.throws(() => own.of("mako:control-preview-frame").parse(["stream"]), "a frame read names its stream, key and place")

const previewSource = crypto.randomUUID()
for (const args of [["task", "page"], ["task", "page", previewSource]])
  assert.deepEqual(own.of("mako:control-preview-page").parse(args), args)
for (const args of [["task"], ["task", previewSource]])
  assert.deepEqual(hostCallSchema("mako:control-preview-source").parse(args), args)
for (const args of [["task", "viewer"], ["task", "viewer", { width: 640, height: 400 }], ["task", "viewer", null, previewSource]])
  assert.deepEqual(hostCallSchema("mako:control-video").parse(args), args)

// What main's relay branches on: each call is one it checks, or one it routes without reading its arguments.
const { readFile } = await import("node:fs/promises")
const relay = await readFile("electron/client-main.ts", "utf8")
const ROUTED_UNREAD = new Set(["mako:boot", "mako:control-preview", "mako:control-video"])
const branched = [...relay.matchAll(/channel === "(mako:[^"]+)"/g)].map((match) => match[1])
assert.ok(branched.length >= DESKTOP_OWN_CALLS.length, "the relay's branches are found")
for (const call of branched)
  assert.ok(isDesktopCall(call) || ROUTED_UNREAD.has(call), `main branches on ${call}, so it must check its arguments: add it to DESKTOP_OWN_CALLS`)
console.log(`Electron main: ${HOST_CHANNELS.length} calls registered by name, ${mainOwn.length} checked with the host's schemas, the rest checked by the host alone`)

// Main adds the desktop's word to a window's boot by text, never decoding the host's answer, and the window reads them together.
const { withDesktopBoot, bootMachine } = await import("@mako/host/contracts/desktop-boot")
const { UNSTATED_MACHINE_OFFER } = await import("@mako/host/contracts/machine-offer")
const hostBoot = JSON.stringify({ live: [{ id: "t", title: "a } \"quoted\" title" }], machine: { fileManager: null, chooseFolder: false }, sourceRoot: "/host/source" })
const sent = withDesktopBoot(hostBoot, { chooseFolder: true, sourceRoot: "/app/source" })
const read = JSON.parse(sent ?? "")
assert.deepEqual(read, { ...JSON.parse(hostBoot), desktop: { chooseFolder: true, sourceRoot: "/app/source" } }, "the host's fields cross as the host wrote them, the desktop's beside them")
assert.deepEqual(bootMachine(read), { machine: { fileManager: null, chooseFolder: true }, sourceRoot: "/app/source" }, "the desktop answers the folder chooser, and names its own source")
assert.deepEqual(bootMachine(JSON.parse(withDesktopBoot(hostBoot, { chooseFolder: true }) ?? "")).sourceRoot, undefined, "a packaged desktop names no source, whatever the host says")
assert.deepEqual(bootMachine({ sourceRoot: "/host/source" }), { machine: UNSTATED_MACHINE_OFFER, sourceRoot: "/host/source" }, "a browser reads the host's alone")
assert.deepEqual(bootMachine(JSON.parse(withDesktopBoot("{}", { chooseFolder: true }) ?? "")).machine, UNSTATED_MACHINE_OFFER, "a host from before the offer")
assert.equal(withDesktopBoot(undefined, { chooseFolder: true }), undefined)
console.log("Desktop boot: the desktop's folder chooser and source cross beside the host's boot, which main never decodes")
