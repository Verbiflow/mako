import assert from "node:assert/strict"
import { createHook } from "node:async_hooks"
import { mkdtemp, writeFile, readFile, stat, rm, readdir, mkdir, appendFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { emptyBroker, chooseGrant, LeaseSchema, needKey, RETIRE_MS, stepAll, type BorrowAnswer, type BrokerState, type Grant, type Need } from "@mako/protocol/borrow"
import { atOnce } from "@mako/sessions/slices"
import { EVENTS_ROTATE_BYTES, LocalBorrowing } from "@mako/host/base/local-borrowing"
import { BorrowingSnapshot } from "@mako/host/base/borrowing-snapshot"
import { compactGrants, type BorrowingState } from "@mako/host/base/borrowing-state"

/**
 * The answers a build from before lease answers were kept as IDs reads from a snapshot: the answers pass of the
 * protocol's `clone` as 418e26541d (2026-12-22) has it, unchanged since need keys took their `v2` form (1b51b43066).
 * A lease's answer is read by its ID, its lease taken from the state's leases and checked there.
 */
function olderAnswers(state: BrokerState) {
  const answers: BrokerState["answers"] = {}
  for (const [key, answer] of Object.entries(state.answers)) {
    if (!key.startsWith("borrow-need:v2:") || key.includes("\0") || !("lease" in answer)) continue
    const held = state.leases[answer.lease.id]
    const lease = LeaseSchema.safeParse(held?.lease)
    if (held && lease.success && lease.data.borrower.account === state.account && needKey(lease.data.borrower, held.correlation) === key) answers[key] = { lease: lease.data }
  }
  return answers
}

const root = await mkdtemp(join(tmpdir(), "mako-borrowing-snapshot-"))
const clock = 1_800_000_000_000
const grant = (id: string, ref = "items"): Grant => ({ id, resource: { kind: "tree", ref }, scope: { level: "account", account: "local" }, source: { kind: "device", device: "mac" }, within: "source-device", mode: "copy", access: "read", lifetime: { until: "revoked" }, ask: "never", secret: false, grantedBy: { kind: "person", account: "local" }, grantedAt: clock - 1_000, version: 1 })
const need = (ref = "items/file", correlationId = "launch"): Need => ({ kind: "tree", ref, mode: "copy", for: { account: "local", repository: "example/project", thread: "thread", place: { kind: "device", device: "mac" } }, correlationId, why: "a fixture" })
const empty = (): BorrowingState => ({ state: emptyBroker("local"), waiting: [], unanswered: [] })
const options = { device: "mac", account: "local", sources: { tree: async () => ({ answer: "yes" as const, version: "a".repeat(64) }) }, now: () => clock }
const brokers: LocalBorrowing[] = []
const broker = (folder: string) => { const made = new LocalBorrowing({ ...options, folder }); brokers.push(made); return made }
try {
  // Same reach, newest end decides the refusal. Different selectors/modes/scopes never collapse into each other.
  const before = empty()
  for (let i = 0; i < 40; i++) {
    const given = grant(`g${i}`, `items-${i % 4}`)
    if (i % 3 === 0) given.mode = "live"
    if (i % 5 === 0) given.scope = { level: "thread", account: "local", thread: "other" }
    before.state.grants[given.id] = { grant: given, consented: [], ended: { at: clock - 40 + i, why: i % 2 ? "expired" : "revoked", by: { kind: "mako" } } }
  }
  const compact = structuredClone(before)
  atOnce(compactGrants(compact))
  for (const mode of [undefined, "copy", "live"] as const) for (let i = 0; i < 5; i++) for (const thread of ["thread", "other"])
    assert.deepEqual(chooseGrant(compact.state, { ...need(`items-${i}/file`), mode, for: { ...need().for, thread } }, clock), chooseGrant(before.state, { ...need(`items-${i}/file`), mode, for: { ...need().for, thread } }, clock))

  const orderFolder = join(root, "order")
  await import("node:fs/promises").then(fs => fs.mkdir(orderFolder))
  const ordered = empty()
  ordered.state.grants.z = { grant: grant("z", "items"), consented: [], ended: { at: clock, why: "expired", by: { kind: "mako" } } }
  ordered.state.grants.a = { grant: grant("a", "items/**"), consented: [], ended: { at: clock, why: "revoked", by: { kind: "mako" } } }
  await writeFile(join(orderFolder, "state.json"), JSON.stringify(ordered))
  assert.deepEqual(await broker(orderFolder).borrow(need()), { refusal: { refused: "expired" } }, "reload preserves the protocol's first-wins order for equal end times")

  const folder = join(root, "large")
  await import("node:fs/promises").then(fs => fs.mkdir(folder))
  let legacy: BorrowingState | undefined = empty()
  for (let i = 0; i < 43_000; i++) {
    const given = { ...grant(`old-${i}`, `items-${i % 4}`), label: "historical fixture ".repeat(10) }
    legacy.state.grants[given.id] = { grant: given, consented: [], ended: { at: clock - 43_000 + i, why: "revoked", by: { kind: "mako" } } }
  }
  legacy.state.grants.live = { grant: grant("live", "live-items"), consented: [] }
  await writeFile(join(folder, "state.json"), JSON.stringify(legacy))
  const originalBytes = (await stat(join(folder, "state.json"))).size
  assert.ok(originalBytes > 20 * 1024 * 1024)
  legacy = undefined
  const a = broker(folder)
  assert.equal((await a.grants()).length, 1)
  assert.ok((await stat(join(folder, "state.json"))).size < 16 * 1024, "the legacy snapshot keeps only live, pinned and latest-per-reach grants")
  assert.equal((await readFile(join(folder, "ended-grants.jsonl"), "utf8")).trim().split("\n").length, 43_000, "compact IDs survive payload pruning")
  assert.ok(!(await readdir(folder)).some(name => name.includes("sqlite")), "no format migration or database is created")
  // The original reader dereferences state.account and writes only these three fields. Both stay valid.
  const oldLoad = async () => {
    // SAFETY: this fixture replays the original reader on the snapshot produced by the broker above.
    const saved = JSON.parse(await readFile(join(folder, "state.json"), "utf8")) as BorrowingState
    assert.equal(saved.state.account, "local")
    return { state: saved.state, waiting: saved.waiting ?? [], unanswered: saved.unanswered ?? [] }
  }
  const oldView = await oldLoad()
  assert.equal(Object.keys(oldView.state.grants).length, 5)
  await writeFile(join(folder, "state.json"), JSON.stringify(oldView))
  assert.match((await a.grant(grant("old-0")))!, /ended/)
  assert.deepEqual(await a.borrow(need("items-0/file")), { refusal: { refused: "revoked" } })

  // The cache never exposes mutable state to a view.
  const listing = await a.grants(); listing[0]!.resource.ref = "tampered"
  assert.equal((await a.grants())[0]?.resource.ref, "live-items")
  await a.grants()
  const parse = JSON.parse, stringify = JSON.stringify
  let wholeParses = 0, wholeWrites = 0
  // SAFETY: this observer forwards the intrinsic unchanged after counting a large parse.
  JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
    if (text.includes('"state"')) { wholeParses++; throw new Error("An unchanged borrowing read parsed a snapshot") }
    return parse(text, reviver)
  }) as typeof JSON.parse
  // SAFETY: this intrinsic observer forwards the original argument tuple, including replacer and spacing.
  JSON.stringify = ((...args: Parameters<typeof stringify>) => {
    if (args[0] && Object.hasOwn(args[0], "state") && Object.hasOwn(args[0], "unanswered")) { wholeWrites++ }
    return stringify.apply(JSON, args)
  }) as typeof JSON.stringify
  const longest: number[] = []
  try {
    for (let sample = 0; sample < 5; sample++) {
      let maximum = 0
      const started = new Map<number, number>()
      const hook = createHook({ before(id) { const cpu = process.threadCpuUsage(); started.set(id, cpu.user + cpu.system) }, after(id) { const from = started.get(id); if (from === undefined) return; started.delete(id); const cpu = process.threadCpuUsage(); maximum = Math.max(maximum, (cpu.user + cpu.system - from) / 1000) } })
      hook.enable()
      try {
        for (let i = 0; i < 12; i++) { await a.grants(); await a.leases() }
        const given = grant(`fresh-${sample}`, "fresh")
        await a.grant(given); await a.revoke(given.id, { kind: "person", account: "local" })
      } finally { hook.disable() }
      longest.push(maximum)
    }
  } finally { JSON.parse = parse; JSON.stringify = stringify }
  assert.equal(wholeParses, 0); assert.equal(wholeWrites, 10, "only the two actual mutations per sample encode the compact legacy file")
  const median = [...longest].sort((a, b) => a - b)[2]!
  assert.ok(median < 20, `warm snapshot operations' callback CPU median ${median.toFixed(2)} ms, samples ${longest.map(n => n.toFixed(2))}`)
  console.log(JSON.stringify({ legacyBytes: originalBytes, warmLongestCallbackCpuMs: longest, medianMs: median }))

  const borrowed = await a.borrow(need("live-items/file", "cache-copy"))
  assert.ok("lease" in borrowed)
  borrowed.lease.version = "b".repeat(64)
  assert.equal((await a.lease(borrowed.lease.id))?.lease.version, "a".repeat(64), "mutating an answer cannot change the cached decision")
  const b = broker(folder)
  const gave = grant("foreign", "foreign")
  await a.grant(gave); assert.ok((await b.grants()).some(g => g.id === gave.id))
  await b.revoke(gave.id, { kind: "person", account: "local" })
  await a.grant(grant("another", "elsewhere"))
  assert.deepEqual(await a.borrow(need("foreign/file", "after-revoke")), { refusal: { refused: "revoked" } })
  assert.match((await a.grant(gave))!, /ended/, "another instance cannot undo a revoke")

  // Old writes remain readable; new reads reload and compaction never removes a live decision.
  const oldWritten = await oldLoad()
  oldWritten.state.grants["old-writer"] = { grant: grant("old-writer", "old-writer"), consented: [] }
  const file = join(folder, "state.json")
  await writeFile(file, JSON.stringify(oldWritten))
  assert.ok((await a.grants()).some(g => g.id === "old-writer"))
  await a.revoke("old-writer", { kind: "person", account: "local" })
  assert.ok((await oldLoad()).state.grants["old-writer"]?.ended, "the old binary sees a new revoke")
  // A newer instance must retain compact revocation IDs even after an old writer rewrites the snapshot.
  const reopened = broker(folder)
  await writeFile(file, JSON.stringify(await oldLoad()))
  assert.match((await reopened.grant(grant("old-0")))!, /ended/)

  // A source failure is a typed refusal; a failed atomic save invalidates its cached decision.
  const failed = new LocalBorrowing({ ...options, folder, sources: { tree: async () => { throw new Error("fixture") } } }); brokers.push(failed)
  assert.ok("refusal" in await failed.borrow(need("live-items/file", "source-error")))
  const snapshot = new BorrowingSnapshot(folder, "local")
  const savedText = await readFile(file, "utf8")
  const tentative = structuredClone(await snapshot.read())
  tentative.state.grants.tentative = { grant: grant("tentative"), consented: [] }
  await rm(file); await mkdir(file)
  await assert.rejects(snapshot.write(tentative))
  await rm(file, { recursive: true }); await writeFile(file, savedText)
  assert.equal((await snapshot.read()).state.grants.tentative, undefined)
  // A process dying during a ledger append leaves a partial final line, never a published pruning without IDs.
  await import("node:fs/promises").then(fs => fs.appendFile(join(folder, "ended-grants.jsonl"), '{"account":"local","id":"partial'))
  const recovered = broker(folder)
  assert.match((await recovered.grant(grant("old-0")))!, /ended/)
  await recovered.revoke("live", { kind: "person", account: "local" })
  assert.equal((await oldLoad()).state.grants.live?.ended?.why, "revoked")
  assert.ok((await Array.fromAsync(recovered.events())).some(event => event.event === "granted"))
  const closing = broker(folder)
  await closing.grants()
  let release!: () => void, entered!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const arrived = new Promise<void>(resolve => { entered = resolve })
  const blocking = reopened.locked(async () => { entered(); await held })
  await arrived
  let timer: NodeJS.Timeout | undefined
  try {
    const result = await Promise.race([closing.close().then(() => "closed"), new Promise<string>(resolve => { timer = setTimeout(() => resolve("blocked"), 1000) })])
    assert.equal(result, "closed", "closing a connection never waits for another broker's lock")
    await assert.rejects(closing.grants(), /closed/)
  } finally { clearTimeout(timer); release(); await blocking }
  // A device's pass renews every lease it holds in one change: the state is encoded and written once, and the pass
  // costs well under a second of the host's thread for thousands of leases.
  {
    const many = join(root, "many")
    await mkdir(many)
    const ids = Array.from({ length: 3000 }, (_, index) => `lease-${index}`)
    // A vault grant serves a cloud machine without asking a device, so the fixture is one step.
    const vault: Grant = { ...grant("many", "items"), source: { kind: "vault" } }
    delete vault.within
    const machine = { ...need().for, place: { kind: "machine" as const, machine: "m1" } }
    const given = stepAll(emptyBroker("local"), [
      { type: "grant", grant: vault, at: clock },
      ...ids.map((id, index) => ({ type: "borrow" as const, need: { ...need(`items/f${index}`, `n${index}`), for: machine }, at: clock, lease: id, ask: `ask-${index}`, content: { version: "a".repeat(64), size: 1 } })),
    ])
    assert.ok(given.results.slice(1).every((result) => result.answer && "lease" in result.answer))
    await writeFile(join(many, "state.json"), JSON.stringify({ state: given.state, waiting: [], unanswered: [] }))
    let now = clock + 60 * 60_000
    const renewing = new LocalBorrowing({ ...options, folder: many, now: () => now }); brokers.push(renewing)
    await renewing.leases()
    // The first change over a snapshot another writer left also encodes that one, to tell whether anything changes.
    await renewing.tick()
    const stringify = JSON.stringify
    let wholeWrites = 0
    // SAFETY: this intrinsic observer forwards the original argument tuple after counting a whole-state encode.
    JSON.stringify = ((...args: Parameters<typeof stringify>) => {
      if (args[0] && Object.hasOwn(args[0], "state") && Object.hasOwn(args[0], "unanswered")) wholeWrites++
      return stringify.apply(JSON, args)
    }) as typeof JSON.stringify
    const cpu = process.cpuUsage()
    let renewed: Map<string, BorrowAnswer>
    try { renewed = await renewing.renewAll([...ids, "unknown"]) } finally { JSON.stringify = stringify }
    const used = process.cpuUsage(cpu)
    const cpuMs = (used.user + used.system) / 1000
    assert.equal(wholeWrites, 1, "one change, one write")
    assert.ok(ids.every((id) => { const answer = renewed.get(id); return answer && "lease" in answer }))
    assert.deepEqual(renewed.get("unknown"), { refusal: { refused: "unavailable", reason: "error" } })
    assert.ok(cpuMs < 1500, `renewing ${ids.length} leases took ${cpuMs.toFixed(0)} ms of CPU`)
    console.log(JSON.stringify({ renewAllLeases: ids.length, renewAllCpuMs: Math.round(cpuMs) }))

    // Ended leases and their answers leave the state once they've been ended a week; the log keeps their history.
    await renewing.releaseAll(ids.slice(0, 1000))
    // SAFETY: the broker writes this snapshot whole, by rename, as a `BorrowingState`.
    const held = async () => (JSON.parse(await readFile(join(many, "state.json"), "utf8")) as BorrowingState).state
    assert.equal(Object.keys((await held()).leases).length, 3000, "a released lease is kept a while, so a replayed need gets its answer")
    for (const until = now + RETIRE_MS; now < until;) { now += 12 * 60 * 60_000; await renewing.renewAll(ids.slice(1000)) }
    const after = await held()
    assert.equal(Object.keys(after.leases).length, 2000, "ended leases are let go")
    assert.equal(Object.keys(after.answers).length, 2000, "and the answers naming them")
    assert.ok(ids.slice(1000).every((id) => after.leases[id] && !after.leases[id]!.ended), "the live ones stay")

    // The lease log is bounded: past its limit it's set aside, replacing the one set aside before, and read with it.
    const log = join(many, "events.jsonl"), before = join(many, "events.1.jsonl")
    const lines = (await readFile(log, "utf8")).trim().split("\n").length
    await appendFile(log, "\n".repeat(EVENTS_ROTATE_BYTES))
    await renewing.renew(ids[1500]!)
    assert.ok(!(await stat(log).then(() => true, () => false)), "the full log is set aside")
    assert.ok((await stat(before)).size > EVENTS_ROTATE_BYTES)
    await renewing.renew(ids[1501]!)
    const read = await Array.fromAsync(renewing.events())
    assert.equal(read.length, lines + 2, "a read takes both, oldest first")
    assert.equal(read.at(-1)?.lease, ids[1501])
    // A log grown before there was a limit is let go rather than kept for every read to parse.
    await appendFile(log, "\n".repeat(2 * EVENTS_ROTATE_BYTES))
    await renewing.renew(ids[1502]!)
    assert.ok(!(await stat(log).then(() => true, () => false)))
    assert.ok((await stat(before)).size < 2 * EVENTS_ROTATE_BYTES, "the one set aside before stays")
  }

  // A working Mac says its room every few seconds, over a snapshot of megabytes. Only what a change changed is written, and every broker over the folder reads it.
  {
    const quiet = join(root, "quiet")
    await mkdir(quiet)
    const [one, two] = [broker(quiet), broker(quiet)]
    await one.grant(grant("standing"))
    const lease = await one.borrow(need())
    assert.ok("lease" in lease)
    const inode = async (name: string) => (await stat(join(quiet, name)).catch(() => undefined))?.ino
    const room = (used: number) => ({ used, of: 4 })
    const devicesOf = async () => (await new BorrowingSnapshot(quiet, "local").read()).state.devices["mac"]?.slots
    await one.advertise([], room(0))
    const snapshot = await inode("state.json")
    await one.tick()
    await two.tick()
    assert.equal(await inode("state.json"), snapshot, "a change that changes nothing writes nothing")
    for (const used of [1, 2, 3]) {
      await one.advertise([], room(used))
      const said = await inode("devices.json")
      await two.advertise([], room(used))
      assert.equal(await inode("devices.json"), said, "the same room said by the folder's other broker isn't written again")
      assert.deepEqual(await devicesOf(), room(used), "a host starting now reads the room last said")
    }
    assert.equal(await inode("state.json"), snapshot, "a room said leaves the snapshot alone")
    await two.release(lease.lease.id)
    assert.notEqual(await inode("state.json"), snapshot)
    // SAFETY: the broker writes this snapshot whole, by rename, as a `BorrowingState`.
    const snapshotNow = async () => JSON.parse(await readFile(join(quiet, "state.json"), "utf8")) as BorrowingState
    assert.deepEqual((await snapshotNow()).state.devices["mac"]?.slots, room(3), "a change to the rest writes the snapshot whole, for a host that reads it alone")
    // An older host writes the snapshot and knows nothing of the file beside it, which then says nothing.
    await one.advertise([], room(1))
    const older = await snapshotNow()
    older.state.devices["mac"]!.slots = room(2)
    await writeFile(join(quiet, "state.json"), JSON.stringify(older))
    assert.deepEqual(await devicesOf(), room(2), "the snapshot an older host wrote says the room itself")
    await one.tick()
    // One cut short reads as nothing said over the snapshot.
    await one.advertise([], room(4))
    await writeFile(join(quiet, "devices.json"), "{")
    assert.deepEqual(await devicesOf(), room(2))
  }

  // A lease's answer is kept as its ID alone: whole, the answers were a second copy of every lease, half a working
  // Mac's snapshot. Every build since need keys took their `v2` form reads a lease's answer by that ID and takes the
  // lease from the state's leases (`olderAnswers`, as that build's `clone` does), so it reads the same answers from the
  // slim snapshot as from one an older build wrote whole; a build from before never looks up a `v2` key. What an older
  // build writes back, each answer whole, reads here as ever.
  {
    const slimFolder = join(root, "slim")
    await mkdir(slimFolder)
    const writer = broker(slimFolder)
    await writer.grant(grant("standing"))
    const lent: string[] = []
    for (let index = 0; index < 20; index++) {
      const answer = await writer.borrow(need("items/file", `slim-${index}`))
      assert.ok("lease" in answer)
      lent.push(answer.lease.id)
    }
    // SAFETY: the broker writes this snapshot whole, by rename, as a `BorrowingState`.
    const saved = JSON.parse(await readFile(join(slimFolder, "state.json"), "utf8")) as BorrowingState
    const written = Object.values(saved.state.answers)
    assert.ok(written.length === 20 && written.every((answer) => "lease" in answer && Object.keys(answer.lease).join() === "id"), "each lease's answer is written as its ID")
    const whole = structuredClone(saved)
    for (const [key, answer] of Object.entries(whole.state.answers)) if ("lease" in answer) whole.state.answers[key] = { lease: whole.state.leases[answer.lease.id]!.lease }
    assert.ok((await stat(join(slimFolder, "state.json"))).size < JSON.stringify(whole).length * 0.75, "the slim snapshot is smaller")
    const older = olderAnswers(saved.state)
    assert.equal(Object.keys(older).length, 20, "an older build finds every lease's answer in the slim snapshot")
    assert.deepEqual(older, olderAnswers(whole.state), "the same answers as from one written whole")
    const fresh = broker(slimFolder)
    const again = await fresh.borrow(need("items/file", "slim-3"))
    assert.ok("lease" in again && again.lease.id === lent[3], "a need asked again over the slim snapshot is its lease")
    // An older build's snapshot, each answer whole: read, renewed and asked again here as before, and written slim.
    await writeFile(join(slimFolder, "state.json"), JSON.stringify(whole))
    const reading = broker(slimFolder)
    const renewed = await reading.renewAll(lent)
    assert.ok(lent.every((id) => { const answer = renewed.get(id); return answer && "lease" in answer }), "every lease renews")
    const asked = await reading.borrow(need("items/file", "slim-7"))
    assert.ok("lease" in asked && asked.lease.id === lent[7])
    // A change writes it again, each answer its ID.
    await reading.release(lent[0]!)
    // SAFETY: as above.
    const rewritten = JSON.parse(await readFile(join(slimFolder, "state.json"), "utf8")) as BorrowingState
    assert.equal(Object.keys(rewritten.state.leases).length, 20, "no lease dropped")
    assert.equal(rewritten.state.leases[lent[0]!]?.ended?.why, "released")
    assert.ok(Object.values(rewritten.state.answers).every((answer) => "lease" in answer && Object.keys(answer.lease).join() === "id"))
  }

  console.log("local borrowing: lease answers kept as their IDs and read alike by an older build, compact legacy snapshots, unchanged cache, old-reader/writer compatibility, durable revocation IDs, foreign invalidation, failed save and interrupted append, thousands renewed in one write, ended leases let go, a bounded log, only what changed written")
} finally {
  await Promise.allSettled(brokers.map(b => b.close()))
  await rm(root, { recursive: true, force: true })
}
