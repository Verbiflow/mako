import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync, readlinkSync } from "node:fs"
import { createServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { controlClient } from "@mako/control/control"
import { DeviceControlCallSchema, machineDeviceControlPath, machineDevicesPath, type DeviceControlAnswer } from "@mako/protocol/device-control"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { DeviceAccess } from "@mako/host/control/device-access"
import { cutFile, TransferStore } from "@mako/host/control/device-transfer"
import { machineDeviceReach, reconcileDeviceCalls } from "@mako/host/control/machine-devices"
import { RemoteControl, RemoteControlHost, type RemoteSessions } from "@mako/host/control/remote-control"

/**
 * A cloud Thread using the person's Mac (`@mako/protocol/device-control`), end to end in one process: the machine's
 * `RemoteControl` reaches the account over HTTP on its credential (`machineDeviceReach`), a stand-in for the account
 * relays each operation to the Mac's `RemoteControlHost` as the account's own call for that cloud Thread, and the Mac
 * runs it under its switch, at full access only, writing each down. Commands stream; files and folders move by
 * content, a repeat crossing nothing and an edit crossing its pieces; a port of the Mac's loopback is reached from the
 * machine's; and the SDK's calls are the same for a device wherever the caller runs.
 */

const root = mkdtempSync(join(tmpdir(), "mako-device-reach-"))
const servers: Server[] = []
const Answer = z.record(z.string(), z.json())
const Moved = z.object({ path: z.string(), files: z.number(), bytes: z.number(), sent: z.number(), reused: z.number(), written: z.number(), removed: z.number(), ms: z.number(), mbps: z.number(), wireMbps: z.number() })
const Listening = z.object({ port: z.number() })
const Read = z.object({ job: z.string(), next: z.number(), output: z.string(), running: z.boolean(), exitCode: z.number().nullable().optional() })

async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  return Listening.parse(server.address()).port
}

function same(a: string, b: string): void {
  assert.deepEqual(readdirSync(b).sort(), readdirSync(a).sort(), `${b} lists what ${a} does`)
  for (const entry of readdirSync(a, { withFileTypes: true })) {
    const from = join(a, entry.name)
    const to = join(b, entry.name)
    if (entry.isSymbolicLink()) assert.equal(readlinkSync(to), readlinkSync(from))
    else if (entry.isDirectory()) same(from, to)
    else assert.ok(readFileSync(from).equals(readFileSync(to)), `${to} holds ${from}'s bytes`)
  }
}

try {
  // ── Content-defined pieces: an edit in the middle of a file changes the pieces around it, never the rest.
  {
    const file = join(root, "cut.bin")
    const bytes = randomBytes(12 * 1024 * 1024)
    writeFileSync(file, bytes)
    const before = await cutFile(file)
    assert.ok(before.length >= 4 && before.every(([, size]) => size <= 4 * 1024 * 1024), "pieces of 256 KiB to 4 MiB")
    bytes[6 * 1024 * 1024] = (bytes[6 * 1024 * 1024]! + 1) % 256
    writeFileSync(file, Buffer.concat([bytes.subarray(0, 3_000_000), Buffer.from("inserted"), bytes.subarray(3_000_000)]))
    const after = await cutFile(file)
    const kept = new Set(before.map(([hash]) => hash))
    const changed = after.filter(([hash]) => !kept.has(hash)).length
    assert.ok(changed <= 3, `an insert and an edit change at most three pieces, not ${changed} of ${after.length}`)
  }
  console.log("pieces: cut by content, an insert and an edit change a few")

  // Validate the entire tree and stage every changed file before replacing any originals.
  {
    const dest = join(root, "checked")
    mkdirSync(dest)
    const store = new TransferStore(join(root, "checked-pieces"))
    const file = join(dest, "first")
    writeFileSync(file, "first")
    writeFileSync(join(dest, "second"), "second")
    const { entries } = await store.manifest(dest)
    const swapped = entries.map((entry) => ({ ...entry, path: entry.path === "first" ? "second" : "first" }))
    await store.assemble(dest, swapped, false)
    assert.equal(readFileSync(file, "utf8"), "second")
    assert.equal(readFileSync(join(dest, "second"), "utf8"), "first")
    const fresh = await store.manifest(dest)
    const original = fresh.entries.find((entry) => entry.kind === "file" && entry.path === "second")
    assert.ok(original?.kind === "file")
    await assert.rejects(store.assemble(dest, [{ ...original, path: "first" }, { ...original, pieces: [["0".repeat(64), original.size]] }], true), /Missing or damaged/)
    assert.equal(readFileSync(file, "utf8"), "second", "a missing piece leaves the whole destination alone")
    assert.deepEqual(readdirSync(dest).sort(), ["first", "second"])
    await assert.rejects(store.assemble(dest, [{ ...original, path: "A" }, { ...original, path: "a" }], false), /Two transfer entries/)
    await assert.rejects(store.assemble(dest, [{ ...original, path: "NUL.txt" }], false), /portable/)
    await assert.rejects(store.assemble(dest, [{ kind: "link", path: "link", target: ".." }], true), /leaves/)
    await assert.rejects(store.assemble(dest, [{ ...original, size: original.size + 1 }], false), /file size/)
  }

  // ── The Mac: its host, its store, its switch and audit.
  const macRoot = join(root, "mac")
  mkdirSync(macRoot, { recursive: true })
  const access = new DeviceAccess(macRoot)
  const sessions: RemoteSessions = {
    start: async () => {},
    running: () => true,
    call: async (_binding, command): Promise<JsonValue> => ({ ok: true, action: String(command.action) }),
    stop: async () => {},
  }
  const mac = new RemoteControlHost(sessions, () => "Mac", { store: new TransferStore(join(macRoot, "transfers")), access })

  {
    const file = join(macRoot, "scope")
    writeFileSync(file, "one approved file")
    const who = { thread: "scope", label: "Scope", tier: "full" as const }
    const scoped = new RemoteControlHost(sessions, () => "Mac", { store: new TransferStore(join(root, "scoped")) })
    const run = (command: JsonObject) => scoped.run("cloud:scope", who, command, new AbortController().signal)
    await run({ action: "xfer-manifest", path: file })
    const hash = (await cutFile(file))[0]![0]
    await run({ action: "xfer-get", hashes: [hash] })
    await assert.rejects(run({ action: "xfer-get", hashes: ["0".repeat(64)] }), /isn't one/)
    await assert.rejects(run({ action: "xfer-put", pieces: [[hash, ""]] }), /isn't one/)
    scoped.close()
  }

  // ── The account: the Mac's devices, and each operation relayed to the Mac as the account's call for one cloud Thread.
  let relayed = 0
  const lookups: string[] = []
  const account = createServer((request, response) => {
    const answer = (status: number, value: JsonValue | DeviceControlAnswer) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (request.headers.authorization !== "Bearer machine-credential") return answer(401, { title: "no" })
    if (request.method === "GET" && request.url === machineDevicesPath("m-1"))
      return answer(200, { devices: [{ id: "mac-id", name: "Mac", kind: "desktop", platform: "mac", link: { up: true, at: new Date().toISOString(), quiet: false }, takes: true }] })
    if (request.method === "POST" && request.url === machineDeviceControlPath("m-1")) {
      const chunks: Buffer[] = []
      request.on("data", (chunk: Buffer) => chunks.push(chunk))
      request.on("end", () => {
        relayed += 1
        const call = DeviceControlCallSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")))
        if (call.command.action === "device-receipt") {
          lookups.push(String(call.command.id))
          if (lookups.length === 1) return answer(200, { ok: true, value: { state: "answered" } })
          return answer(200, { ok: false, reason: "lost" })
        }
        mac.run("cloud:cloud-thread-1", call.caller, Answer.parse(call.command), AbortSignal.timeout(60_000)).then(
          (value: JsonValue) => answer(200, { ok: true, value } satisfies DeviceControlAnswer),
          (error: Error) => answer(200, { ok: false, reason: "failed", why: error.message } satisfies DeviceControlAnswer),
        )
      })
      return
    }
    answer(404, { title: "not found" })
  })
  const accountPort = await listen(account)

  // ── The machine: a cloud Thread's host, reaching the Mac only through the account.
  const machineData = join(root, "machine-data")
  mkdirSync(machineData, { recursive: true })
  let tier: "full" | "auto" = "full"
  const machine = new RemoteControl({
    ...machineDeviceReach(() => ({ gatewayUrl: `http://127.0.0.1:${accountPort}`, machine: "m-1", credential: "machine-credential" })),
    caller: () => ({ thread: "thread-1", label: "Checkout flow", tier }),
    dataDir: () => machineData,
    store: new TransferStore(join(root, "machine-transfers")),
    transferWaitMs: 50,
  })
  const signal = new AbortController().signal
  const Running = z.object({ running: z.literal(true), transfer: z.string() })
  /** One call on the Mac; a pull or push still running when its call answers is waited on until it's done. */
  const onMac = async (command: JsonObject): Promise<JsonValue> => {
    let answer = await machine.call("c1", "Mac", command, signal)
    for (let running = Running.safeParse(answer).data; running; running = Running.safeParse(answer).data) {
      transfersWaited += 1
      answer = await machine.call("c1", "Mac", { action: "transfer", transfer: running.transfer }, signal)
    }
    return answer
  }
  let transfersWaited = 0

  assert.deepEqual(await machine.list(), [{ name: "Mac", kind: "mac", online: true }], "a cloud machine lists the account's devices, none of them itself")

  // ── Commands: one round trip for a short one; a long one streams.
  {
    const ran = Read.parse(await onMac({ action: "exec", cmd: "echo out; echo err >&2; exit 3", waitMs: 5_000 }))
    assert.equal(ran.running, false)
    assert.equal(ran.exitCode, 3)
    assert.match(ran.output, /out\n/)
    assert.match(ran.output, /err\n/)
    const started = Read.parse(await onMac({ action: "exec", cmd: "for i in 1 2 3; do echo line$i; sleep 0.3; done", waitMs: 0 }))
    const pieces: string[] = [started.output]
    let read = started
    while (read.running) {
      read = Read.parse(await onMac({ action: "exec-read", job: started.job, after: read.next }))
      if (read.output) pieces.push(read.output)
    }
    assert.equal(pieces.join(""), "line1\nline2\nline3\n")
    assert.ok(pieces.filter(Boolean).length >= 2, "the output came as it was printed, not at the end")
    const stdin = Read.parse(await onMac({ action: "exec", cmd: "wc -c", stdin: "12345", waitMs: 5_000 }))
    assert.equal(stdin.output.trim(), "5")
  }
  console.log("commands: a short one in one call, a long one streamed, input given")

  // ── Folders by content: the first pull moves everything; a repeat nothing; an edit its pieces; a push the same.
  {
    const tree = join(macRoot, "work", "fixtures")
    mkdirSync(join(tree, "nested", "deeper"), { recursive: true })
    writeFileSync(join(tree, "big.bin"), randomBytes(24 * 1024 * 1024))
    for (let i = 0; i < 200; i += 1) writeFileSync(join(tree, "nested", `small-${i}.txt`), `file ${i}\n`.repeat(i + 1))
    writeFileSync(join(tree, "nested", "deeper", "empty"), "")
    symlinkSync("nested/small-1.txt", join(tree, "link"))
    mkdirSync(join(tree, "node_modules"))
    writeFileSync(join(tree, "node_modules", "skip.js"), "x")

    const first = Moved.parse(await onMac({ action: "pull", path: tree, local: "fixtures", exclude: ["node_modules"] }))
    const local = join(machineData, "fixtures")
    assert.equal(first.path, local)
    assert.equal(existsSync(join(local, "node_modules")), false, "an excluded folder doesn't come")
    rmSync(join(tree, "node_modules"), { recursive: true })
    same(tree, local)
    assert.ok(first.sent >= 24 * 1024 * 1024, "the first pull moves every byte")
    const again = Moved.parse(await onMac({ action: "pull", path: tree, local: "fixtures" }))
    assert.equal(again.sent, 0, "a repeat moves nothing")
    assert.equal(again.written, 0, "and writes nothing")
    const big = readFileSync(join(tree, "big.bin"))
    big[12 * 1024 * 1024] = (big[12 * 1024 * 1024]! + 1) % 256
    writeFileSync(join(tree, "big.bin"), big)
    const edited = Moved.parse(await onMac({ action: "pull", path: tree, local: "fixtures" }))
    assert.ok(edited.sent > 0 && edited.sent <= 8 * 1024 * 1024, `an edit moves its pieces, not the file (${edited.sent} bytes)`)
    assert.equal(edited.written, 1)
    same(tree, local)

    // Back to the Mac, somewhere new: what the Mac already holds (the tree it read) doesn't cross.
    const dest = join(macRoot, "work", "copy")
    const pushed = Moved.parse(await onMac({ action: "push", local: "fixtures", path: dest }))
    assert.ok(pushed.sent < 1024 * 1024, `pieces the Mac has in the tree it sent stay there (${pushed.sent} bytes crossed)`)
    same(local, dest)
    writeFileSync(join(dest, "stray.txt"), "not in the source")
    const replaced = Moved.parse(await onMac({ action: "push", local: "fixtures", path: dest, replace: true }))
    assert.equal(replaced.sent, 0)
    assert.equal(replaced.removed, 1, "replace removes what the source doesn't hold")
    same(local, dest)
    // One file, by its own name.
    const one = Moved.parse(await onMac({ action: "pull", path: join(tree, "nested", "small-9.txt") }))
    assert.equal(readFileSync(one.path, "utf8"), "file 9\n".repeat(10))
    assert.ok(transfersWaited > 0, "a transfer longer than its call's wait answered where it stood, and was waited on again")
    console.log(`folders: first ${Math.round(first.bytes / 1024 / 1024)} MB in ${first.ms} ms, repeat ${again.ms} ms with nothing sent, an edit ${edited.sent} bytes`)
  }

  // ── The Mac's loopback from the machine's.
  {
    const payload = randomBytes(3 * 1024 * 1024)
    const devServer = createServer((request, response) => {
      if (request.url === "/big") return response.end(payload)
      const chunks: Buffer[] = []
      request.on("data", (chunk: Buffer) => chunks.push(chunk))
      request.on("end", () => response.end(`hello ${request.method} ${Buffer.concat(chunks).length}`))
    })
    const devPort = await listen(devServer)
    const forward = z.object({ local: z.string(), port: z.number(), to: z.string() }).parse(await onMac({ action: "forward", port: devPort }))
    assert.equal(forward.to, `127.0.0.1:${devPort}`)
    const hello = await fetch(`http://${forward.local}/`)
    assert.equal(await hello.text(), "hello GET 0")
    const posted = await fetch(`http://${forward.local}/`, { method: "POST", body: randomBytes(1024 * 1024) })
    assert.equal(await posted.text(), `hello POST ${1024 * 1024}`)
    const large = Buffer.from(await (await fetch(`http://${forward.local}/big`)).arrayBuffer())
    assert.ok(large.equals(payload), "a large answer arrives whole")
    const again = z.object({ local: z.string() }).parse(await onMac({ action: "forward", port: devPort }))
    assert.equal(again.local, forward.local, "the same forward again is the one there is")
    const listed = z.array(z.object({ local: z.string(), connections: z.number() })).parse(await onMac({ action: "forwards" }))
    assert.equal(listed.length, 1)
    assert.deepEqual(await onMac({ action: "unforward", local: forward.port }), { closed: true })
    await assert.rejects(fetch(`http://${forward.local}/`), "closed, nothing listens there")
  }
  console.log("forward: the Mac's localhost dev server reached from the machine, requests and answers whole")

  // ── Below full access the Mac refuses; with its switch off it refuses everything; each is written down unsecret.
  {
    await onMac({ action: "exec", cmd: "API_TOKEN=abc123def456 echo $API_TOKEN --password hunter2", waitMs: 5_000 })
    tier = "auto"
    await assert.rejects(onMac({ action: "exec", cmd: "ls" }), /act only with full access: Checkout flow runs at auto/)
    tier = "full"
    await access.set(false)
    await assert.rejects(onMac({ action: "exec", cmd: "ls" }), /Mac doesn't take calls from Threads elsewhere: the person turned that off in Settings › Devices there\. Nothing ran\./)
    await access.set(true)
    const recent = await access.recent(100)
    const text = JSON.stringify(recent)
    assert.equal(text.includes("abc123def456"), false, "a token's value is never written down")
    assert.equal(text.includes("hunter2"), false, "nor a password's")
    assert.ok(recent.some((entry) => entry.action === "exec" && entry.what === "API_TOKEN=*** echo $API_TOKEN --password ***"))
    assert.ok(recent.some((entry) => entry.outcome === "refused" && entry.why === "access auto"))
    assert.ok(recent.some((entry) => entry.outcome === "refused" && entry.why === "switched off"))
    assert.ok(recent.every((entry) => entry.from === "cloud" && entry.via === "cloud-thread-1" && entry.label === "Checkout flow"))
    assert.ok(recent.some((entry) => entry.action === "xfer-manifest" && entry.bytes !== undefined), "a pull is written down with its size")
    assert.ok(recent.some((entry) => entry.action === "xfer-commit"), "a push is written down")
    assert.ok(recent.some((entry) => entry.action === "net-open"), "a connection is written down")
    assert.equal(recent.some((entry) => entry.action === "xfer-get" || entry.action === "net-read" || entry.action === "exec-read"), false, "its steps aren't")
  }
  console.log("access: full access only, the Mac's switch first, every call written down with no secret")

  // ── The SDK: run streams through exec and exec-read; pull, push and forward are a device's.
  {
    const calls: Array<{ action: string; command: JsonObject }> = []
    let reads = 0
    const client = controlClient(async (action, args): Promise<JsonValue> => {
      const command = Answer.parse(args.command ?? {})
      calls.push({ action, command })
      if (command.action === "exec") return { job: "j1", from: 0, next: 3, output: "a\n", running: true, ms: 5 }
      if (command.action === "exec-read") return ++reads < 2 ? { job: "j1", from: 3, next: 6, output: "b\n", running: true, ms: 10 } : { job: "j1", from: 6, next: 6, output: "", running: false, exitCode: 0, signal: null, ms: 20 }
      return { path: "/x", files: 1, bytes: 1, sent: 1, reused: 0, written: 1, removed: 0, ms: 1, mbps: 1, wireMbps: 1 }
    })
    const seen: string[] = []
    const result = await client.device("Mac").run({ cmd: "make", onOutput: (text: string) => seen.push(text) })
    assert.deepEqual(result, { exitCode: 0, signal: null, output: "a\nb\n", skipped: 0, ms: 20 })
    assert.deepEqual(seen, ["a\n", "b\n"])
    assert.deepEqual(calls.map((each) => each.command.action), ["exec", "exec-read", "exec-read"])
    await client.device("Mac").pull("~/work", "work", { exclude: ["node_modules"] })
    assert.deepEqual(calls.at(-1)!.command, { path: "~/work", local: "work", exclude: ["node_modules"], action: "pull" })
    await assert.rejects(client.pull("~/work"), /control.pull is for another device/)
  }
  console.log("the SDK: run follows a command's output; pull, push and forward are a device's")

  const receipts = ["a", "b", "c"].map((letter) => ({
    id: letter.repeat(43), device: "mac-id", action: "exec" as const, state: letter === "c" ? "answered" as const : "unknown" as const,
  }))
  const beforeRestore = relayed
  const reconciled = await reconcileDeviceCalls({ gatewayUrl: `http://127.0.0.1:${accountPort}`, machine: "m-1", credential: "machine-credential" }, "thread-1", receipts)
  assert.equal(relayed, beforeRestore + 2)
  assert.deepEqual(lookups.sort(), ["a".repeat(43), "b".repeat(43)])
  assert.equal(reconciled.filter((each) => each.state === "answered").length, 2, "a missing answer remains unknown")
  console.log(`${relayed} operations relayed through the account`)
  mac.close()
  machine.close()
} finally {
  for (const server of servers) server.close()
  rmSync(root, { recursive: true, force: true })
}
