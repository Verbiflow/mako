import "./test-device-observer.ts"
import "./test-device-browser.ts"
import "./test-device-mcp.ts"
import "./test-device-operations.ts"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { controlClient } from "@mako/control/control"
import { z } from "zod"
import { CLOUD_CALL_UNCONFIRMED_MESSAGE, OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { RemoteControl, RemoteControlHost, RemoteCallerSchema, type AccountDevice, type RemoteSessions } from "@mako/host/control/remote-control"

/**
 * Mako Control on the person's other devices (`control.devices()`, `control.device(name)`), two hosts in memory: the
 * caller's `RemoteControl` sends each operation over a stand-in for the account's link straight into the other
 * host's `RemoteControlHost`, which runs it in a control session of the calling Thread's own. The SDK's bound
 * client sends the same calls for a device as for here; an offline device answers at once; looking is served at any
 * access, acting only at full; a recording and files come back into the calling Thread's data folder.
 */

/** An answer read as the object it is. */
const Answer = z.record(z.string(), z.json())
const CommandSchema = z.looseObject({ action: z.string() })

const root = mkdtempSync(join(tmpdir(), "mako-remote-control-"))
try {
  // ── The SDK: the same API for a device, every call wrapped for it; devices() and files on the caller's own call.
  {
    const calls: { action: string; args: JsonObject }[] = []
    const commandOf = (args: JsonObject) => CommandSchema.safeParse(args.command).data?.action
    const client = controlClient(async (action, args): Promise<JsonValue> => {
      calls.push({ action, args })
      if (action === "devices") return [{ name: "here", kind: "mac", online: true, you: true }, { name: "studio", kind: "mac", online: true }]
      if (action === "device" && commandOf(args) === "files") return { path: "/data/devices/studio/App.ips", bytes: 3 }
      if (action === "device" && commandOf(args) === "dispatch") return { status: "completed", effects: [], outcome: "applied" }
      return { apps: [] }
    })
    assert.deepEqual((await client.devices()).map((device) => device.name), ["here", "studio"])
    const studio = client.device("studio")
    await studio.apps()
    assert.deepEqual(calls.at(-1), { action: "device", args: { device: "studio", command: { kind: "apps", action: "targets" } } }, "a device's call is this device's call, wrapped with its name")
    await studio.files.get("~/Library/Logs/DiagnosticReports/App.ips")
    assert.deepEqual(calls.at(-1), { action: "device", args: { device: "studio", command: { op: "get", path: "~/Library/Logs/DiagnosticReports/App.ips", action: "files" } } })
    assert.deepEqual((await studio.devices()).length, 2, "devices() from a device's client still asks here")
    assert.equal(calls.at(-1)!.action, "devices")
    await assert.rejects(client.files.get("/x"), /control.files is for another device/, "here, files are read directly")
    await studio.shell({ cmd: "xcrun simctl list booted", cwd: "~/work/app" }).catch(() => undefined)
    assert.deepEqual(calls.at(-1)!.args.command, { operation: { kind: "command", language: "shell", source: "xcrun simctl list booted", cwd: "~/work/app" }, action: "dispatch" }, "shell is a command, as on this device")
  }
  console.log("the SDK: the same API on a device, shell as a command, files and devices on the caller's own call")

  // ── Two hosts: studio runs what a Thread here asks of it.
  {
    const videoDir = join(root, "studio-recordings")
    mkdirSync(videoDir, { recursive: true })
    const video = join(videoDir, "checkout.mp4")
    writeFileSync(video, "mp4-bytes")
    const ran: { binding: string; command: JsonObject }[] = []
    const started: string[] = []
    const sessions: RemoteSessions = {
      start: async (binding) => void started.push(binding),
      running: (binding) => started.includes(binding),
      call: async (binding, command): Promise<JsonValue> => {
        ran.push({ binding, command })
        if (command.action === "recording") return { id: "r1", status: "finished", video, directory: videoDir }
        return { ok: true, action: String(command.action) }
      },
      stop: async () => {},
    }
    const studio = new RemoteControlHost(sessions, () => "studio")
    const now = Date.parse("2026-11-28T12:00:00Z")
    const devices: AccountDevice[] = [
      { id: "here-id", name: "Kitchen Mac", kind: "desktop", platform: "mac", lastSeenAt: new Date(now).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
      { id: "studio-id", name: "studio", kind: "desktop", platform: "mac", lastSeenAt: new Date(now - 60_000).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
      { id: "air-id", name: "air", kind: "desktop", platform: "mac", lastSeenAt: new Date(now - 2 * 3_600_000).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
      { id: "phone-id", name: "phone", kind: "browser", lastSeenAt: new Date(now).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
      // A Linux machine of the person's own, set up as a device (`mako-host join`, or over SSH from a Mac).
      { id: "box-id", name: "build-box", kind: "runtime", platform: "Linux arm64 · Ubuntu 24.04", lastSeenAt: new Date(now - 30_000).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
    ]
    let tier: "full" | "ask" = "full"
    const sent: { device: string; args: readonly JsonValue[] }[] = []
    const data = join(root, "thread-data")
    let listReads = 0
    const caller = new RemoteControl({
      devices: async () => {
        listReads++
        return { devices, current: "here-id" }
      },
      // The account's link, in memory: the call arrives at studio's host as a desktop's, as `mako:control-remote` takes it.
      call: async (device, _channel, args) => {
        sent.push({ device: device.id, args })
        return studio.run("desktop:here-id", RemoteCallerSchema.parse(args[0]), Answer.parse(args[1]), new AbortController().signal)
      },
      caller: () => ({ thread: "thread-1", label: "Mobile", tier }),
      dataDir: () => data,
      now: () => now,
    })
    assert.deepEqual(await caller.list(), [
      { name: "here", kind: "mac", online: true, you: true },
      { name: "studio", kind: "mac", online: true },
      { name: "air", kind: "mac", online: false, lastSeen: "2h" },
      { name: "build-box", kind: "Linux arm64 · Ubuntu 24.04", online: true },
    ], "every desktop and machine of the account, this one first; a phone or browser isn't one to control")
    const signal = new AbortController().signal

    // Looking and acting, in a session of the calling Thread's own on studio.
    assert.deepEqual(await caller.call("c1", "studio", { action: "targets", kind: "apps" }, signal), { ok: true, action: "targets" })
    assert.deepEqual(started, ["remote:desktop:here-id:thread-1"], "one session per calling device and Thread, kept across calls")
    await caller.call("c1", "Studio", { action: "observe" }, signal)
    assert.equal(started.length, 1, "the same session for the next call, the name read in any case")
    assert.equal(sent.at(-1)!.device, "studio-id")
    assert.equal(listReads, 1, "operations on a device the list just named online don't read the account's list again")
    // A machine of the person's own is reached the same way: its host runs the call, as a desktop's.
    assert.deepEqual(await caller.call("c1", "build-box", { action: "targets", kind: "apps" }, signal), { ok: true, action: "targets" })
    assert.equal(sent.at(-1)!.device, "box-id")

    // A finished recording comes back into this Thread's data folder.
    const receipt = Answer.parse(await caller.call("c1", "studio", { action: "recording", op: "stop", id: "r1" }, signal))
    assert.equal(receipt.video, join(data, "devices", "studio", "checkout.mp4"), "its video's path is here now")
    assert.equal(readFileSync(String(receipt.video), "utf8"), "mp4-bytes")
    assert.equal("artifacts" in receipt, false)

    // Files both ways.
    const log = join(root, "studio-home-log.ips")
    writeFileSync(log, "crash")
    const got = Answer.parse(await caller.call("c1", "studio", { action: "files", op: "get", path: log }, signal))
    assert.equal(got.path, join(data, "devices", "studio", "studio-home-log.ips"))
    assert.equal(readFileSync(String(got.path), "utf8"), "crash")
    writeFileSync(join(data, "order.json"), "{\"id\":1}")
    const target = join(root, "studio-work", "fixtures", "order.json")
    const put = Answer.parse(await caller.call("c1", "studio", { action: "files", op: "put", local: "order.json", path: target }, signal))
    assert.deepEqual(put, { path: target, bytes: 8 })
    assert.equal(readFileSync(target, "utf8"), "{\"id\":1}")

    // Below full access: looking still goes; acting and writing are refused, saying how to get there.
    tier = "ask"
    assert.deepEqual(await caller.call("c1", "studio", { action: "capture" }, signal), { ok: true, action: "capture" })
    await assert.rejects(caller.call("c1", "studio", { action: "dispatch", operation: { kind: "command", language: "shell", source: "rm -rf build" } }, signal),
      /studio lets a Thread on another device look at it, and act only with full access: Mobile runs at ask\. Ask the person to give it full access, or start a Fin there/)
    await assert.rejects(caller.call("c1", "studio", { action: "files", op: "put", local: "order.json", path: target }, signal), /act only with full access/)
    assert.ok(await caller.call("c1", "studio", { action: "files", op: "get", path: log }, signal), "reading a file is looking")
    tier = "full"

    // An offline device answers at once; an unknown name lists the real ones; this device is control itself.
    const before = sent.length
    await assert.rejects(caller.call("c1", "air", { action: "targets", kind: "apps" }, signal), /^Error: air is offline \(last seen 2h ago\); it can't be woken remotely\. Choose another device, or start a Fin for it with place: device:air/)
    assert.equal(sent.length, before, "nothing was sent to a device that's off")
    await assert.rejects(caller.call("c1", "tower", { action: "status" }, signal), /No device named tower on your account\. control\.devices\(\) lists them: studio, air, phone/)
    await assert.rejects(caller.call("c1", "here", { action: "status" }, signal), /here is this device: use control itself/)
    assert.equal(existsSync(join(data, "devices", "air")), false)
    studio.close()
  }

  // ── A device's link in the device's words: off (nothing ran), dropped mid-call (unknown), silent past the deadline.
  {
    const now = Date.parse("2026-11-29T12:00:00Z")
    const devices: AccountDevice[] = [{ id: "here-id", name: "Mobile", kind: "desktop" }, { id: "studio-id", name: "studio", kind: "desktop", lastSeenAt: new Date(now - 60_000).toISOString() }]
    let answer: () => Promise<JsonValue> = async () => ({ ok: true })
    let listReads = 0
    let quiet: string | undefined
    const caller = new RemoteControl({
      devices: async () => {
        listReads++
        return { devices, current: "here-id" }
      },
      call: () => answer(),
      caller: () => ({ thread: "thread-1", label: "Mobile", tier: "full" }),
      dataDir: () => root,
      quietSince: (id) => (id === "studio-id" ? quiet : undefined),
      now: () => now,
    })
    const signal = new AbortController().signal
    answer = async () => { throw new OwnerUnavailableError(false, undefined, "That runtime isn't connected") }
    await assert.rejects(caller.call("c1", "studio", { action: "observe" }, signal), /^Error: studio isn't connected to your account now \(asleep, offline or Mako closed there\), so nothing ran\. Choose another device, or start a Fin for it with place: device:studio/)
    answer = async () => { throw new OwnerUnavailableError(true, undefined, CLOUD_CALL_UNCONFIRMED_MESSAGE) }
    await assert.rejects(caller.call("c1", "studio", { action: "dispatch" }, signal), (error: Error) => !error.message.includes("cloud Thread") && error.message.startsWith("studio's connection dropped before it answered; whether it ran there isn't known"))
    assert.equal(listReads, 2, "a device found off has the account's list read again for the next operation")
    // The account's stream says it went quiet five minutes ago: its record, seen a minute ago, doesn't make it online.
    quiet = new Date(now - 5 * 60_000).toISOString()
    assert.deepEqual((await caller.list()).find((device) => device.name === "studio"), { name: "studio", kind: "mac", online: false, lastSeen: "5m" })
    answer = async () => assert.fail("nothing is sent to a device the account holds quiet")
    await assert.rejects(caller.call("c1", "studio", { action: "observe" }, signal), /^Error: studio is offline \(last seen 5m ago\)/)
    quiet = undefined
    // Its record last written two hours ago, its link up as the account holds it: online, and the call goes.
    devices[1] = { ...devices[1]!, lastSeenAt: new Date(now - 2 * 3_600_000).toISOString(), link: { up: true, at: new Date(now - 3 * 3_600_000).toISOString(), quiet: false } }
    assert.deepEqual((await caller.list()).find((device) => device.name === "studio"), { name: "studio", kind: "mac", online: true }, "a live link is online whatever the record says")
    answer = async () => ({ ok: true })
    assert.deepEqual(await caller.call("c1", "studio", { action: "observe" }, signal), { ok: true })
    // Its link down and said quiet: offline since the link went, though the record was written a minute ago.
    devices[1] = { ...devices[1]!, lastSeenAt: new Date(now - 60_000).toISOString(), link: { up: false, at: new Date(now - 7 * 60_000).toISOString(), quiet: true } }
    await assert.rejects(caller.call("c1", "studio", { action: "observe" }, signal), /^Error: studio is offline \(last seen 7m ago\)/)
    devices[1] = { ...devices[1]!, link: { up: true, at: new Date(now).toISOString(), quiet: false } }
    const cancel = new AbortController()
    const dispatched = Promise.withResolvers<void>()
    answer = () => { dispatched.resolve(); return new Promise(() => undefined) }
    const hung = caller.call("c1", "studio", { action: "observe" }, cancel.signal)
    await dispatched.promise
    cancel.abort()
    await assert.rejects(hung, /^Error: Cancelled before studio answered; whether it ran there isn't known/)
  }
  console.log("two hosts: one session per calling Thread, looking at any access and acting at full, a recording and files back here, an offline device answered at once")
} finally {
  rmSync(root, { recursive: true, force: true })
}
