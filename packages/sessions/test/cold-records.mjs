import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { decodeChunkPack, decodeRecordPush, encodeChunkPack, planRecordImport } from "@mako/protocol/records"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { NativeStores } from "../dist/read-only-sqlite.js"

/**
 * Cold records: on the cloud plan, Mako's own copy of a quiet Session's records goes from the Mac once the account
 * holds it whole, verified by hash, while its harness's own files are still here and the catalog reads it from them,
 * so nothing the person sees changes. Its harness pruning those files later brings the records back from the account,
 * listed and restored as before. On 2026-12-01 one Mac's record store held 1,829 Sessions in 23 GB of packs, most of
 * them Sessions their harness still keeps.
 */

const base = "https://gw.test/v1/devices/d-1/originals"
const link = { id: base, base, authorization: "Bearer t" }
const hashesOf = (chunks) => chunks.match(/.{64}/g) ?? []
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

/** The account's originals in memory, behind `fetch`: chunks by hash, each session's units, and its last bundle's layout and marks. */
class Account {
  constructor() {
    Object.assign(this, { chunks: new Map(), sessions: new Map(), calls: [], failPulls: false })
  }
  #session(nativeId) {
    let held = this.sessions.get(nativeId)
    if (!held) this.sessions.set(nativeId, (held = { harness: "", layout: null, marks: {}, units: new Map() }))
    return held
  }
  #take(bundle) {
    const held = this.#session(bundle.nativeId)
    Object.assign(held, { harness: bundle.harness, layout: bundle.layout, marks: { ...held.marks, ...bundle.marks } })
    const plan = planRecordImport(bundle, (key) => {
      const unit = held.units.get(key)
      return unit && { head: unit.versions.length - 1, version: (seq) => unit.versions[seq] }
    })
    for (const { unit, version } of plan.taking) {
      const kept = held.units.get(unit.key) ?? { key: unit.key, role: unit.role, path: unit.path, places: unit.places, versions: [] }
      kept.versions.push(version)
      held.units.set(unit.key, kept)
    }
    return { ok: true, versions: plan.taking.length, held: plan.held, through: 0 }
  }
  async fetch(url, init = {}) {
    const at = new URL(String(url))
    const route = `${init.method ?? "GET"} ${at.pathname.slice(new URL(base).pathname.length)}`
    this.calls.push(route)
    const body = init.body instanceof Uint8Array ? init.body : init.body ? new TextEncoder().encode(init.body) : new Uint8Array()
    const text = () => JSON.parse(new TextDecoder().decode(body))
    const nativeId = at.searchParams.get("nativeId")
    if (route === "POST /chunks/missing") return json({ missing: text().hashes.filter((hash) => !this.chunks.has(hash)) })
    if (route === "PUT /chunks") {
      for (const chunk of decodeChunkPack(body)) this.chunks.set(chunk.hash, { ...chunk, body: Uint8Array.from(chunk.body) })
      return json({ taken: 1 })
    }
    if (route === "POST /chunks/read") return new Response(encodeChunkPack(text().hashes.flatMap((hash) => this.chunks.get(hash) ?? [])), { status: 200 })
    if (route === "POST /sessions/with-chunks") {
      const { bundle, pack } = decodeRecordPush(body)
      for (const chunk of decodeChunkPack(pack)) this.chunks.set(chunk.hash, { ...chunk, body: Uint8Array.from(chunk.body) })
      const missing = bundle.units.flatMap((unit) => unit.versions.flatMap((version) => hashesOf(version.chunks))).filter((hash) => !this.chunks.has(hash))
      return missing.length ? json({ missing }, 409) : json(this.#take(bundle))
    }
    if (route === "POST /sessions") return json(this.#take(text()))
    if (route === "GET /sessions") return json({ sessions: [...this.sessions].map(([id, held]) => ({ harness: held.harness, nativeId: id, units: held.units.size, versions: [...held.units.values()].reduce((total, unit) => total + unit.versions.length, 0), through: 0 })) })
    if (route === "GET /sessions/holdings") return json({ holdings: Object.fromEntries([...(this.sessions.get(nativeId)?.units.values() ?? [])].map((unit) => [unit.key, unit.versions.length - 1])), next: null })
    if (route === "GET /sessions/head") return json({ title: "No such route" }, 404)
    if (route === "GET /sessions/pull") {
      if (this.failPulls) return json({ title: "The account is restarting" }, 400)
      const held = this.sessions.get(nativeId)
      if (!held) return json({ title: "No such session" }, 404)
      const units = [...held.units.values()]
      const through = units.reduce((total, unit) => total + unit.versions.length, 0)
      const after = Number(at.searchParams.get("after") ?? 0)
      return json({ bundle: { harness: held.harness, nativeId, layout: held.layout, marks: held.marks, units: after >= through ? [] : units }, through, more: false })
    }
    return json({ title: `No ${route}` }, 404)
  }
}

const id = (n) => `62362b25-2460-43e5-9cff-390f9712d5${String(n).padStart(2, "0")}`
const line = (sessionId, n) => `${JSON.stringify({ type: "user", sessionId, uuid: `u${n}`, timestamp: "2026-09-28T09:19:16Z", cwd: "/repo", message: { role: "user", content: `Fix the login redirect, step ${n}` } })}\n`
const until = async (done, what) => {
  for (let waited = 0; waited < 1_200; waited++) {
    if (await done()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail(`waited for ${what}`)
}

test("a quiet Session's records go once the account holds them whole, and come back when its harness prunes it", async () => {
  const root = await mkdtemp(join(tmpdir(), "mako-cold-records-"))
  const realFetch = globalThis.fetch
  const account = new Account()
  globalThis.fetch = (url, init) => account.fetch(url, init)
  const folder = join(root, ".claude", "projects", "-repo")
  const records = join(root, "records")
  const file = (n) => join(folder, `${id(n)}.jsonl`)
  const db = () => new DatabaseSync(join(records, "records.sqlite"), { readOnly: true })
  const units = (n) => {
    const read = db()
    try {
      return read.prepare("SELECT count(*) AS n FROM session_units su JOIN sessions s ON s.id = su.session WHERE s.native_id = ?").get(id(n)).n
    } finally {
      read.close()
    }
  }
  const cold = (n) => {
    const read = db()
    try {
      return read.prepare("SELECT fingerprint FROM cold WHERE native_id = ?").get(id(n)) ?? null
    } finally {
      read.close()
    }
  }
  let catalog
  try {
    await mkdir(folder, { recursive: true })
    for (const n of [1, 2, 3]) await writeFile(file(n), line(id(n), 1) + line(id(n), 2))
    catalog = new SessionCatalog([new ClaudeProvider(root)], {
      recordsPath: records, recordsHome: root, backfill: true, log: () => {},
      readBack: { readers: [(_stores, place) => new ClaudeProvider(place?.home ?? root)], stores: new NativeStores(false) },
    })
    await catalog.scan()
    for (const n of [1, 2, 3]) assert.equal(await catalog.hold(file(n)), true)
    const ask = (...ns) => ns.map((n) => ({ harness: "claude", nativeId: id(n) }))

    // Without the cloud: nothing goes, and nothing is asked of the account.
    assert.deepEqual((await catalog.evictCold(ask(1), true)).map((each) => each.state), ["kept"])
    assert.equal(units(1) > 0, true)

    catalog.syncOriginals(link)
    catalog.scopeSync({ sessions: [1, 2, 3].map((n) => ({ harness: "claude", nativeId: id(n), path: file(n), thread: `t-${n}`, busy: false, tier: "day" })), paused: false })
    await until(() => [1, 2, 3].every((n) => account.sessions.has(id(n))), "the pushes")
    await until(async () => (await catalog.syncStatus()).tiers.day.whole === 3, "the account to hold all three")
    assert.deepEqual((await catalog.evictCold(ask(1, 2, 3), false)).map((each) => each.state), ["ready", "ready", "ready"], "a dry run evicts nothing")
    assert.ok([1, 2, 3].every((n) => units(n) > 0))

    // The account lost chunks since the pushes: verified again by hash at eviction, nothing goes.
    const archive = new Map(account.chunks)
    account.chunks.clear()
    const refused = await catalog.evictCold(ask(1, 2, 3), true)
    assert.ok(refused.every((each) => each.state === "kept"), JSON.stringify(refused))
    assert.match(refused[0].why, /doesn't hold it whole/)
    assert.ok([1, 2, 3].every((n) => units(n) > 0), "nothing evicted unless held was re-verified")
    for (const [hash, chunk] of archive) account.chunks.set(hash, chunk)

    // Its harness's files gone, a Session kept only by its records never goes.
    await rm(file(2))
    await catalog.scan({ emitChanges: true })
    const recordsOnly = await catalog.evictCold(ask(2), true)
    assert.deepEqual(recordsOnly.map((each) => each.state), ["kept"])
    assert.ok(units(2) > 0)

    // Held, and its files here: the records go, the mark kept, the Session read from its harness's files as ever.
    const went = await catalog.evictCold(ask(1, 3), true)
    assert.deepEqual(went.map((each) => each.state), ["evicted", "evicted"], JSON.stringify(went))
    assert.ok(went[0].bytes > 0)
    assert.deepEqual([units(1), units(3)], [0, 0])
    assert.ok(cold(1) && cold(3))
    assert.deepEqual((await catalog.evictCold(ask(1), false)).map((each) => each.state), ["cold"])
    const listed = catalog.list().find((ref) => ref.path === file(1))
    assert.equal(listed?.archived, undefined, "listed from its harness's files")
    assert.ok((await catalog.open(file(1)))?.entries.some((entry) => entry.text === "Fix the login redirect, step 2"))

    // The backfill passes a cold Session whose files haven't moved.
    await catalog.backfillNow()
    assert.deepEqual([units(1), units(3)], [0, 0], "not captured again")

    // Worked in again: its files moved, the next pass captures it whole and it's local again.
    await appendFile(file(1), line(id(1), 3))
    await catalog.scan({ emitChanges: true })
    await catalog.backfillNow()
    await until(() => units(1) > 0 && cold(1) === null, "the capture of the changed Session")

    // Its harness prunes a cold Session: the account lacks nothing, but a pull that fails keeps the mark and changes nothing.
    account.failPulls = true
    await rm(file(3))
    await catalog.scan({ emitChanges: true })
    await until(() => account.calls.includes("GET /sessions/pull"), "the pull")
    // Asked to restore it meanwhile: it waits on the pull under way (or tries again), and the account refuses it still.
    const offline = await catalog.restoreKept(file(3))
    assert.equal(offline.kind, "refused")
    assert.ok(cold(3), "the mark stays")
    assert.equal(units(3), 0, "nothing half-pulled stays")
    assert.equal(catalog.list().some((ref) => ref.path === file(3)), false)

    // The account answers again: back from it, listed from its records, and restored to resume as before.
    account.failPulls = false
    const restored = await catalog.restoreKept(file(3))
    assert.equal(cold(3), null)
    assert.equal(restored.kind, "restored", JSON.stringify(restored))
    assert.ok((await stat(file(3))).size > 0, "its harness's file is back")
    assert.ok((await catalog.open(file(3)))?.entries.some((entry) => entry.text === "Fix the login redirect, step 2"))

    // Pruned while cold, with the account answering: it comes back on its own and lists as kept, read from its records.
    // Just restored, it's a capture of its own: it goes again only once the account holds that whole.
    await until(async () => {
      await catalog.backfillNow()
      const [outcome] = await catalog.evictCold(ask(3), true)
      return outcome.state === "evicted" || outcome.state === "cold"
    }, "the account to take it again, and its eviction")
    await rm(file(3))
    await catalog.scan({ emitChanges: true })
    await until(() => cold(3) === null && units(3) > 0, "the pull back")
    await until(() => catalog.list().some((ref) => ref.path === file(3) && ref.archived), "its kept row")
    assert.ok((await catalog.open(file(3)))?.entries.some((entry) => entry.text === "Fix the login redirect, step 2"), "read from its records")
  } finally {
    await catalog?.stop()
    globalThis.fetch = realFetch
    await rm(root, { recursive: true, force: true })
  }
})

test("asked of thousands of Sessions, the cold pass turns the loop, and waits for its captures' index on a large store", async () => {
  const root = await mkdtemp(join(tmpdir(), "mako-cold-records-loop-"))
  const realFetch = globalThis.fetch
  globalThis.fetch = (url, init) => new Account().fetch(url, init)
  const folder = join(root, ".claude", "projects", "-repo")
  const records = join(root, "records")
  let catalog
  try {
    await mkdir(folder, { recursive: true })
    const file = join(folder, `${id(1)}.jsonl`)
    await writeFile(file, line(id(1), 1) + line(id(1), 2))
    catalog = new SessionCatalog([new ClaudeProvider(root)], {
      recordsPath: records, recordsHome: root, backfill: true, log: () => {},
      readBack: { readers: [(_stores, place) => new ClaudeProvider(place?.home ?? root)], stores: new NativeStores(false) },
    })
    await catalog.scan()
    assert.equal(await catalog.hold(file), true)
    catalog.syncOriginals(link)

    // Sessions no harness lists any more are answered from memory alone, each within the turn it began in: 20,000 of
    // them went by without the loop turning once.
    const asked = Array.from({ length: 20_000 }, (_, n) => ({ harness: "claude", nativeId: `gone-${n}` }))
    let turns = 0
    let longest = 0
    let last = performance.now()
    const timer = setInterval(() => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
      turns += 1
    }, 1)
    const outcomes = await catalog.evictCold(asked, false)
    clearInterval(timer)
    assert.equal(outcomes.length, asked.length)
    assert.ok(outcomes.every((outcome) => outcome.state === "kept"))
    assert.ok(turns > 0 && longest < 200, `the loop turned ${turns} times, at most ${Math.round(longest)} ms apart`)

    // A store of many captures not yet indexed by session: none is looked for, and the pass asks again later.
    const db = new DatabaseSync(join(records, "records.sqlite"))
    const session = db.prepare("SELECT id FROM sessions").get().id
    const insert = db.prepare("INSERT INTO captures (session, at, versions, new_bytes, stored_bytes, ms, waited_ms, reads, longest_read_ms, rows_read, rows_matched) VALUES (?, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)")
    db.exec("BEGIN")
    for (let n = 0; n < 25_000; n++) insert.run(session + 1_000)
    db.exec("COMMIT")
    db.exec("DROP INDEX IF EXISTS captures_by_session")
    const [waiting] = await catalog.evictCold([{ harness: "claude", nativeId: id(1) }], false)
    assert.equal(waiting.state, "kept")
    assert.match(waiting.why, /still indexing/)
    db.exec("CREATE INDEX captures_by_session ON captures (session, id)")
    db.close()
    const [looked] = await catalog.evictCold([{ harness: "claude", nativeId: id(1) }], false)
    assert.doesNotMatch(looked.why ?? "", /still indexing/, "indexed, it's looked at")
  } finally {
    await catalog?.stop()
    globalThis.fetch = realFetch
    await rm(root, { recursive: true, force: true })
  }
})
