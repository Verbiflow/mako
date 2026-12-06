import assert from "node:assert/strict"
import { hostCallSchema, HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"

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
const bridge = createMakoBridge({
  invoke: async (channel) => { routed.push(channel); throw Error("routing probe") },
  onEvent: () => () => {}, onTerminalEvent: () => () => {},
  pathForFile: () => null, resolveFileUrl: (url) => url,
})
const action = { ...queuedSteer, kind: "steer-queued" as const }
await assert.rejects(bridge.liveAction("conversation", action), /routing probe/)
await assert.rejects(bridge.liveAction("conversation", { ...action, kind: "steer" }), /routing probe/)
assert.deepEqual(routed, ["mako:live-steer-queued", "mako:live-action"], "web and desktop advertise queued steering separately while preserving ordinary steering")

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
