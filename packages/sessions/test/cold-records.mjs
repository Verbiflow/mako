import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { decodeChunkPack, decodeRecordPush, encodeChunkPack, planRecordImport } from "@mako/protocol/records"
import { copyFile } from "../dist/reading-copies.js"
import { takeLock } from "../dist/record-locks.js"
import { RecordStore } from "../dist/record-store.js"
import { inSlices } from "../dist/slices.js"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { ColdOutcomeSchema, HeldQuerySchema } from "../dist/scoped-uploads.js"
import { z } from "zod"

/** Both destinations run through the normal pushes. The fixture never seeds upload or capture marks. */
const base = "https://gw.test/v1/devices/d-1/originals"
const link = { id: base, base, authorization: "Bearer t" }
const copies = base.replace("/originals", "/records")
const copyLink = { ...link, id: copies, base: copies }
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
    const route = `${init.method ?? "GET"} ${at.pathname.replace(/^.*\/(records|originals)/, "")}`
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
    if (route === "GET /sessions/head") {
      const held = this.sessions.get(nativeId)
      return json({ head: held ? { through: 1, units: [...held.units.values()] } : null })
    }
    if (route === "GET /sessions/pull") {
      if (this.expired) {
        this.expired = false
        return json({ title: "Expired" }, 401)
      }
      if (this.failPulls) return json({ title: "The account is restarting" }, 400)
      const held = this.sessions.get(nativeId)
      if (!held) return json({ title: "No such session" }, 404)
      const units = [...held.units.values()]
      const through = units.reduce((total, unit) => total + unit.versions.length, 0)
      const after = Number(at.searchParams.get("after") ?? 0)
      if (this.page && after < units.length) {
        const take = units.slice(after, after + this.page)
        return json({ bundle: { harness: held.harness, nativeId, layout: held.layout, marks: held.marks, units: take },
          through: after + take.length, more: after + take.length < units.length })
      }
      if (this.partial && after) return json({ title: "Unavailable" }, 404)
      const take = this.partial ? units.map(unit => ({ ...unit, versions: unit.versions.slice(0, 1) })) : units
      return json({ bundle: { harness: held.harness, nativeId, layout: held.layout, marks: held.marks, units: after >= through ? [] : take }, through: this.partial ? 1 : through, more: !!this.partial })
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

test("retirement verifies both destinations and restores by exact identity only on demand", async t => {
  const root = await mkdtemp(join(tmpdir(), "mako-cold-records-"))
  const realFetch = globalThis.fetch
  const account = new Account()
  const readings = new Account()
  globalThis.fetch = (url, init) => String(url).startsWith(copies) ? readings.fetch(url, init) : account.fetch(url, init)
  const folder = join(root, ".claude", "projects", "-repo")
  const records = join(root, "records")
  const file = n => join(folder, `${id(n)}.jsonl`)
  const query = (sql, ...args) => {
    const db = new DatabaseSync(join(records, "records.sqlite"))
    try {
      return db.prepare(sql).get(...args)
    } finally {
      db.close()
    }
  }
  const units = n => query("SELECT count(*) AS n FROM session_units su JOIN sessions s ON s.id = su.session WHERE s.native_id = ?", id(n)).n
  const state = n => query("SELECT state FROM retired WHERE native_id = ?", id(n))?.state
  const damage = new Map([
    [7, () => "{"],
    [8, row => JSON.stringify({ ...row, nativeId: id(5) })],
    [9, row => JSON.stringify({ ...row, harness: "other" })],
  ])
  const damagedListings = [...damage.keys()]
  const all = [1, 2, 3, 4, 5, 6, ...damagedListings]
  const ask = (...ns) => ns.map(n => ({ harness: "claude", nativeId: id(n), beforeMs: Date.now(), installed: "1.0" }))
  const scope = (enrollment = "first") => ({
    sessions: all.map(n => ({ harness: "claude", nativeId: id(n), path: file(n), thread: `t-${n}`, busy: false, tier: "day" })),
    paused: false,
    inventory: { enrollment, copies, originals: base, history: "on", keys: all.map(n => `claude\n${id(n)}`) },
  })
  const start = async (provider = new ClaudeProvider(root)) => {
    const catalog = new SessionCatalog([provider], {
      recordsPath: records, recordsHome: root, backfill: true, log: () => {},
      readBack: { readers: [(_stores, place) => new ClaudeProvider(place?.home ?? root)], stores: new NativeStores(false) },
    })
    await catalog.scan()
    return catalog
  }
  const connect = catalog => {
    catalog.scopeSync(scope())
    catalog.syncCopies(copyLink)
    catalog.syncOriginals(link)
  }
  let catalog
  try {
    await mkdir(folder, { recursive: true })
    for (const n of all) await writeFile(file(n), line(id(n), 1))
    const provider = new ClaudeProvider(root)
    catalog = await start(provider)
    for (const n of all) {
      assert.equal(await catalog.hold(file(n)), true)
      await appendFile(file(n), line(id(n), 2))
    }
    await catalog.scan()
    for (const n of all) assert.equal(await catalog.hold(file(n)), true)
    assert.equal((await catalog.evictCold(ask(1), true))[0].state, "kept")
    // Kept for a lasting reason (no backup owner yet): its stamp, sent back, is answered unchanged while it holds.
    const [unowned] = await catalog.evictCold(ask(1), false)
    assert.equal(unowned.state, "kept")
    assert.ok(unowned.stamp, JSON.stringify(unowned))
    assert.equal((await catalog.evictCold([{ ...ask(1)[0], known: unowned.stamp }], false))[0].unchanged, true)
    connect(catalog)
    await until(async () => {
      const { day } = (await catalog.syncStatus()).tiers
      return day.whole === all.length && day.readable === all.length
    }, "both destinations")
    const ready = await catalog.evictCold(ask(...all), false)
    assert.ok(ready.every(row => row.state === "ready"), JSON.stringify(ready))
    const [owned] = await catalog.evictCold([{ ...ask(1)[0], known: unowned.stamp }], false)
    assert.equal(owned.state, "ready", "a Session whose backup owner came since is looked at again")
    // A second catalog can share a store even when its daemon socket is different.
    const beforeBusy = account.calls.length
    const lock = await takeLock(join(records, "cleanup.lock"))
    assert.ok(lock)
    try {
      assert.equal((await catalog.evictCold(ask(1), true))[0].state, "kept")
      assert.equal((await catalog.evictCold(ask(1), false))[0].state, "ready")
    } finally {
      await lock.release()
    }
    const automatic = [{ ...ask(1)[0], background: true }]
    const paused = scope()
    paused.inventory.history = "paused"
    catalog.scopeSync(paused)
    assert.equal((await catalog.evictCold(automatic, true))[0].state, "kept")
    catalog.scopeSync(scope())
    catalog.uploadBudget.shed(true)
    try {
      assert.equal((await catalog.evictCold(automatic, true))[0].state, "kept")
      assert.equal(account.calls.length, beforeBusy)
    } finally {
      catalog.uploadBudget.shed(false)
    }
    const held = account.sessions.get(id(1))
    const unit = [...held.units.values()][0]
    assert.equal(unit.versions.length, 2)
    const first = unit.versions[0]
    const hash = hashesOf(first.chunks)[0]
    const body = account.chunks.get(hash)
    const refuse = async (n = 1) => {
      const [answer] = await catalog.evictCold(ask(n), true)
      assert.equal(answer.state, "kept", JSON.stringify(answer))
      assert.ok(units(n))
    }
    account.chunks.delete(hash)
    await refuse()
    account.chunks.set(hash, { ...body, body: new Uint8Array(body.body.length) })
    await refuse()
    account.chunks.set(hash, body)
    first.size++
    await refuse()
    first.size--
    const reading = readings.sessions.get(id(1))
    readings.sessions.delete(id(1))
    await refuse()
    readings.sessions.set(id(1), reading)
    assert.equal((await catalog.evictCold([{ ...ask(1)[0], beforeMs: 1 }], true))[0].state, "kept")

    // A pruned native session and one whose provider keeps its files can both give up Mako's copies.
    for (const n of [2, ...damagedListings]) await rm(file(n))
    await catalog.scan({ emitChanges: true })
    const listed = catalog.list().find(ref => ref.path === file(2))
    const went = await catalog.evictCold(ask(1, 2, 6, ...damagedListings), true)
    assert.ok(went.every(row => row.state === "evicted"), JSON.stringify(went))
    assert.deepEqual([units(1), units(2)], [0, 0])
    assert.equal((await catalog.open(file(1))).entries.at(-1).text, "Fix the login redirect, step 2")
    await assert.rejects(stat(copyFile(join(records, "copies"), "claude", id(2))), { code: "ENOENT" })

    // This isolated provider is the only code that removes its own file. No callback is retried after an unknown result.
    provider.warmCold = async () => false
    provider.retireCold = async proof => {
      assert.ok(proof.current())
      const changed = scope()
      changed.sessions[2].busy = true
      catalog.scopeSync(changed)
      assert.equal(proof.current(), false)
      return false
    }
    await refuse(3)
    catalog.scopeSync(scope())
    let calls = 0
    provider.retireCold = async proof => {
      calls++
      assert.ok(proof.current())
      assert.equal(proof.installed, "1.0")
      assert.ok(proof.beforeMs > 1)
      assert.ok(proof.store.captured(proof.harness, proof.nativeId))
      if (proof.nativeId === id(4)) throw new Error("Interrupted during retirement")
      if (proof.nativeId === id(5)) {
        query("DELETE FROM retired WHERE native_id = ?", id(5))
        assert.equal(proof.current(), false)
        return false
      }
      await rm(file(3))
      return true
    }
    await refuse(4)
    await refuse(4)
    assert.equal(calls, 1)
    await refuse(5)
    assert.equal(state(5), undefined)
    const [retired] = await catalog.evictCold(ask(3), true)
    assert.equal(retired.state, "evicted", JSON.stringify(retired))
    assert.ok(catalog.list().some(row => row.path === file(3) && row.archived && row.cold && !row.copyOnly))
    await catalog.stop()
    // Remove orphan chunks too. A successful pull must read their bytes from the account.
    for (const path of [records, join(records, "copies", "store")]) {
      const store = new RecordStore(path, new NativeStores(false))
      try {
        const report = await store.repack({ group: false })
        assert.ok(report.dropped > 0)
        if (path === records) assert.equal(await store.readChunk(hash), null)
      } finally {
        await store.close()
      }
    }
    query("DELETE FROM cold")
    // Convert a proven retirement to the previous on-disk format.
    query(`INSERT INTO cold SELECT harness, native_id, json_extract(mark, '$.capture'), json_extract(mark, '$.fingerprint'),
      json_extract(mark, '$.paths'), json_extract(mark, '$.children'), json_extract(mark, '$.bytes'), json_extract(mark, '$.at')
      FROM retired WHERE native_id = ?`, id(6))
    query("DELETE FROM retired_paths WHERE native_id = ?", id(6))
    query("DELETE FROM retired WHERE native_id = ?", id(6))
    await rm(file(6))
    account.calls.length = 0
    readings.calls.length = 0
    const began = performance.now()
    const restartedProvider = new ClaudeProvider(root)
    catalog = await start(restartedProvider)
    connect(catalog)
    await catalog.backfillNow()
    assert.deepEqual(catalog.list().find(ref => ref.path === file(2)), { ...listed, cold: true })
    assert.equal(state(4), "pending")
    assert.ok(catalog.list().some(row => row.path === file(4) && row.archived && row.cold && !row.copyOnly))
    assert.equal((await catalog.restoreKept(file(4), "1.0")).kind, "refused")
    assert.equal(units(1), 0)
    assert.ok(!account.calls.includes("GET /sessions/pull"))
    await assert.rejects(stat(copyFile(join(records, "copies"), "claude", id(1))), { code: "ENOENT" })
    const restarted = performance.now()
    catalog.scopeSync(scope("another enrollment"))
    assert.equal(await catalog.open(file(2)), null)
    assert.equal((await catalog.restoreKept(file(2))).kind, "refused")
    assert.ok(!account.calls.includes("GET /sessions/pull"))
    catalog.scopeSync(scope())
    account.failPulls = true
    assert.equal((await catalog.restoreKept(file(2))).kind, "refused")
    account.failPulls = false
    account.partial = true
    assert.equal(await catalog.open(file(2)), null)
    assert.equal(units(2), 0)
    account.partial = false
    const damaged = [...account.sessions.get(id(2)).units.values()][0].versions
    const last = damaged.pop()
    assert.equal(await catalog.open(file(2)), null)
    assert.equal(units(2), 0)
    assert.equal(state(2), "cold")
    damaged.push(last)
    account.calls.length = 0
    account.expired = true
    let renewals = 0
    catalog.onEvent(event => {
      if (event.type !== "link-due" || event.form !== "originals") return
      renewals++
      catalog.syncOriginals({ ...link, authorization: "renewed fixture" })
    })
    const listings = t.mock.method(RecordStore.prototype, "listings")
    const added = []
    catalog.onEvent(event => {
      if (event.type === "added") added.push(event.ref)
    })
    const beforeRead = performance.now()
    const [page, thread] = await Promise.all([catalog.page(file(2)), catalog.open(file(2))])
    assert.equal(page?.entries.at(-1)?.text, "Fix the login redirect, step 2")
    assert.equal(thread?.entries.length, 2)
    const read = performance.now()
    assert.deepEqual(added, [{ ...listed, cold: true }])
    assert.deepEqual(catalog.list().find(ref => ref.path === file(2)), added[0])
    assert.equal(listings.mock.callCount(), 0, "opening one indexed Session leaves unrelated listings alone")
    assert.equal((await catalog.page(file(2)))?.entries.length, 2)
    const warm = performance.now()
    assert.equal(renewals, 1)
    assert.equal(account.calls.filter(call => call === "GET /sessions/pull").length, 2)
    assert.ok(account.calls.includes("POST /chunks/read"))
    assert.ok(account.calls.every(call => call === "GET /sessions/pull" || call === "POST /chunks/read"))
    assert.equal(state(2), "read")
    // The rail already has these rows. Damage only the persisted listing, leaving the verified records intact.
    for (const [n, corrupt] of damage) {
      const cached = catalog.list().find(ref => ref.path === file(n))
      assert.equal(cached?.nativeId, id(n))
      query("UPDATE retired SET mark = json_set(mark, '$.stub.listing', ?) WHERE native_id = ?", corrupt(cached), id(n))
      const opened = await catalog.open(file(n))
      assert.equal(state(n), "read")
      assert.equal(opened?.entries.length, 2, "bad listing metadata must not turn a committed recovery into a failed open")
      assert.deepEqual(catalog.list().find(ref => ref.path === file(n)), cached)
      assert.equal(added.length, 1, "a damaged listing cannot announce a different Session")
      assert.equal(listings.mock.callCount(), 0)
    }
    listings.mock.restore()
    const pulls = account.calls.length
    const [recent] = await catalog.evictCold([{ ...ask(2)[0], beforeMs: Date.now() - 60_000 }], true)
    assert.equal(recent.state, "kept")
    assert.equal(recent.why, "This session was recently restored.")
    assert.equal(account.calls.length, pulls)
    catalog.scopeSync(scope("another enrollment"))
    assert.equal((await catalog.restoreKept(file(2))).kind, "refused")
    catalog.scopeSync(scope())
    const restored = await catalog.restoreKept(file(2))
    assert.equal(restored.kind, "restored", JSON.stringify(restored))
    assert.ok((await stat(file(2))).size)
    const legacy = await catalog.restoreKept(file(6))
    assert.equal(legacy.kind, "restored", JSON.stringify(legacy))
    assert.ok((await stat(file(6))).size)
    assert.equal(query("SELECT 1 FROM cold WHERE native_id = ?", id(6)), undefined)
    let warms = 0
    restartedProvider.warmCold = async proof => {
      assert.equal(proof.installed, "1.0")
      assert.ok(proof.current())
      assert.deepEqual(proof.store.pathsOf(proof.harness, proof.nativeId), [proof.path])
      assert.equal(proof.store.sessionAt(proof.path)?.nativeId, proof.nativeId)
      warms++
      if (warms === 1) return false
      throw new Error("Unconfirmed warm")
    }
    assert.equal((await catalog.restoreKept(file(3), "1.0")).kind, "refused")
    await assert.rejects(catalog.restoreKept(file(3), "1.0"), /Unconfirmed warm/)
    assert.equal((await catalog.restoreKept(file(3), "1.0")).kind, "refused")
    assert.equal(warms, 2)
    assert.ok(units(3))
    console.info("Cold fixture ms", { restart: restarted - began, read: read - beforeRead, warm: warm - read, rss: process.memoryUsage().rss })
    await appendFile(file(1), line(id(1), 3))
    await catalog.scan({ emitChanges: true })
    await catalog.backfillNow()
    await until(() => units(1) > 0 && !state(1), "fresh capture")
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

test("large retirement commits once and reclaims detached rows in restartable batches", async () => {
  const root = await mkdtemp(join(tmpdir(), "retired-"))
  const records = join(root, "records")
  const original = join(root, ".claude")
  const folder = join(original, "projects", "-repo")
  const transcript = join(folder, `${id(1)}.jsonl`)
  const source = join(original, "events.db")
  const account = new Account()
  account.page = 128
  const readings = new Account()
  const realFetch = globalThis.fetch
  globalThis.fetch = (url, init) => String(url).startsWith(copies) ? readings.fetch(url, init) : account.fetch(url, init)
  const session = { harness: "claude", nativeId: id(1) }
  const key = `claude\n${id(1)}`
  const beforeMs = Date.now() - 7 * 86_400_000
  const start = async provider => {
    const catalog = new SessionCatalog([provider], {
      recordsPath: records, recordsHome: root, backfill: true, log: () => {},
      readBack: { readers: [(_stores, place) => new ClaudeProvider(place?.home ?? root)], stores: new NativeStores(true, root) },
    })
    await catalog.scan()
    return catalog
  }
  const connect = catalog => {
    catalog.scopeSync({
      sessions: [{ ...session, path: transcript, thread: "fixture", busy: false, tier: "day" }], paused: false,
      inventory: { enrollment: "fixture", copies, originals: base, history: "on", keys: [key] },
    })
    catalog.syncCopies(copyLink)
    catalog.syncOriginals(link)
  }
  const snapshot = path => {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      const hash = createHash("sha256")
      for (const row of db.prepare("SELECT * FROM events ORDER BY seq").iterate()) hash.update(String(row.seq)).update(row.body)
      return hash.digest("hex")
    } finally {
      db.close()
    }
  }
  const n = 4352
  let catalog, inspection, store
  try {
    await mkdir(folder, { recursive: true })
    await writeFile(transcript, line(id(1), 1))
    const db = new DatabaseSync(source)
    try {
      db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, body BLOB NOT NULL); BEGIN")
      const insert = db.prepare("INSERT INTO events VALUES (?, ?)")
      for (let i = 1; i <= n; i++) insert.run(i, Buffer.alloc(4096, i))
      db.exec("COMMIT")
    } finally {
      db.close()
    }
    const digest = snapshot(source)
    const provider = new ClaudeProvider(root)
    const own = provider.records.bind(provider)
    provider.records = async path => {
      const found = await own(path)
      if (found) found.databases.push({ path: source, tables: [{ table: "events" }] })
      return found
    }
    catalog = await start(provider)
    assert.ok(await catalog.hold(transcript))
    connect(catalog)
    await until(async () => {
      const { day } = (await catalog.syncStatus()).tiers
      return day.whole === 1 && day.readable === 1
    }, "large record and copy")
    inspection = new DatabaseSync(join(records, "records.sqlite"))
    const query = sql => inspection.prepare(sql).get()
    const initial = query("SELECT id FROM sessions").id
    const count = () => query(`SELECT count(*) AS n FROM session_units WHERE session = ${initial}`).n
    const size = count()
    assert.ok(size > 4096 && account.chunks.size > 2048)
    const retire = async () => (await catalog.evictCold([{ ...session, beforeMs }], true))[0]
    // A missing chunk on the last page leaves even the first page untouched.
    const [hash, chunk] = [...account.chunks].at(-1)
    account.chunks.delete(hash)
    assert.equal((await retire()).state, "kept")
    assert.equal(count(), size)
    account.chunks.set(hash, chunk)
    let staged = false
    provider.warmCold = async () => false
    provider.retireCold = async proof => {
      assert.ok(proof.current())
      const home = join(root, "staged")
      const restored = await proof.store.restore({ ...session, home, stores: new NativeStores(true, home), held: () => !proof.current() })
      assert.equal(restored.written, true)
      assert.equal(snapshot(join(home, ".claude", "events.db")), digest)
      assert.ok(proof.current())
      // A peer changed a version outside the head counters while the provider staged it.
      inspection.exec("UPDATE versions SET at = at + 1 WHERE unit = (SELECT max(id) FROM units)")
      assert.equal(proof.current(), false)
      staged = true
      return false
    }
    assert.equal((await retire()).state, "kept")
    assert.equal(count(), size)
    assert.ok(staged)
    assert.equal(query("SELECT 1 FROM retired_cleanup"), undefined)
    inspection.exec("UPDATE versions SET at = at - 1 WHERE unit = (SELECT max(id) FROM units)")
    delete provider.retireCold
    delete provider.warmCold
    const began = performance.now()
    const result = await retire()
    assert.equal(result.state, "evicted", JSON.stringify(result))
    const retired = performance.now()
    assert.equal(query("SELECT 1 FROM sessions"), undefined)
    assert.equal(query("SELECT id FROM retired_cleanup").id, initial)
    // A stale writer whose session number was resolved before the handoff cannot
    // even reassert an existing membership while cleanup still owns that number.
    assert.throws(() => inspection.exec("INSERT OR IGNORE INTO session_units SELECT * FROM session_units LIMIT 1"), /session was retired/)
    assert.equal(count(), size)
    assert.equal(snapshot(source), digest)
    await catalog.stop()
    catalog = undefined

    const open = () => new RecordStore(records, new NativeStores(false))
    store = open()
    // A lost lookup must keep the detached rows, even at the next maintenance pass.
    inspection.prepare("UPDATE retired_paths SET path = ? WHERE path = ?").run(transcript + ".lost", transcript)
    await store.repack({ group: false })
    assert.equal(count(), size)
    inspection.prepare("UPDATE retired_paths SET path = ? WHERE path = ?").run(transcript, transcript + ".lost")
    // A peer holds the writer first. Once admitted, the collector loses a transaction
    // after at least one batch committed. A new process must resume from that boundary.
    inspection.exec(`CREATE TRIGGER interrupt_cleanup BEFORE DELETE ON session_units
      WHEN OLD.session = ${initial} AND (SELECT count(*) FROM session_units WHERE session = ${initial}) = ${size - 160}
      BEGIN SELECT RAISE(ABORT, 'interrupted cleanup'); END`)
    inspection.exec("BEGIN IMMEDIATE")
    const interrupted = assert.rejects(store.repack({ group: false }), /interrupted cleanup/)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(count(), size)
    inspection.exec("COMMIT")
    await interrupted
    inspection.exec("DROP TRIGGER interrupt_cleanup")
    const remaining = count()
    assert.ok(remaining < size && remaining > 0)
    await store.close()
    store = open()
    // Claim one of the remaining units from an independent capture. Its session must
    // not inherit the old identity, and the shared row must survive reclamation.
    const sibling = { harness: session.harness, nativeId: id(2) }
    await store.capture({ ...sibling, home: root, records: {
      files: [], roots: [{ name: "claude", path: original }],
      databases: [{ path: source, tables: [{ table: "events", where: "seq = ?", params: [n] }] }],
    } })
    assert.notEqual(query("SELECT id FROM sessions").id, initial)
    const remainingShared = query("SELECT count(*) AS n FROM session_units a JOIN session_units b ON a.unit = b.unit AND a.session < b.session").n
    assert.ok(remainingShared)
    await rm(source)
    await rm(transcript)
    let turns = 0
    const timer = setInterval(() => turns++, 1)
    const reclaimAt = performance.now()
    try {
      assert.ok((await store.repack({ group: false })).dropped > 0)
    } finally {
      clearInterval(timer)
    }
    const cleaned = performance.now()
    assert.ok(turns > 1)
    assert.equal(count(), 0)
    assert.equal(query("SELECT 1 FROM retired_cleanup"), undefined)
    assert.equal(query("SELECT count(*) AS n FROM units").n, 2)
    assert.equal((await store.restore({ ...sibling, home: join(root, "sibling") })).written, true)
    // A staged database cannot publish over a file created during its write.
    const racingHome = join(root, "racing")
    const target = join(racingHome, ".claude", "events.db")
    const racing = new NativeStores(true, racingHome)
    const write = racing.openForWriting.bind(racing)
    racing.openForWriting = path => {
      assert.notEqual(path, target)
      writeFileSync(target, "another writer", { flag: "wx" })
      return write(path)
    }
    await assert.rejects(store.restore({ ...sibling, home: racingHome, stores: racing }), { code: "EEXIST" })
    assert.equal(await readFile(target, "utf8"), "another writer")
    await store.close()
    store = undefined
    account.calls.length = 0
    catalog = await start(new ClaudeProvider(root))
    connect(catalog)
    assert.ok(catalog.list().some(row => row.cold && row.path === transcript))
    assert.equal(account.calls.includes("GET /sessions/pull"), false)
    const read = performance.now()
    const restored = await catalog.restoreKept(transcript)
    assert.equal(restored.kind, "restored", JSON.stringify(restored))
    const done = performance.now()
    assert.equal(snapshot(source), digest)
    assert.equal((await catalog.open(transcript)).entries.at(-1).text, "Fix the login redirect, step 1")
    console.info("Large fixture", { n, size, remaining, retireMs: retired - began, reclaimMs: cleaned - reclaimAt, turns, restoreMs: done - read })
  } finally {
    inspection?.close()
    await store?.close()
    await catalog?.stop()
    globalThis.fetch = realFetch
    await rm(root, { recursive: true, force: true })
  }
})

test("one indivisible unit over the write budget stays local without limiting recovery", async () => {
  const home = await mkdtemp(join(tmpdir(), "oversized-unit-"))
  const store = new RecordStore(join(home, "records"), new NativeStores(false))
  const path = join(home, "large")
  try {
    // A sparse file just beyond 2,048 maximum-size chunks. Its hashes can repeat.
    await writeFile(path, "")
    await truncate(path, 2048 * 65536 + 1)
    const session = { harness: "test", nativeId: "large" }
    await store.capture({ ...session, home, path, records: { roots: [{ name: "test", path: home }], files: [path], databases: [] } })
    await assert.rejects(inSlices(store.coldDigest(session.harness, session.nativeId, true)), /single unit is too large/)
    assert.ok(store.captured(session.harness, session.nativeId))
    assert.equal((await inSlices(store.coldDigest(session.harness, session.nativeId))).length, 64)
    assert.equal(store.coldMark(session.harness, session.nativeId), null)
  } finally {
    await store.close()
    await rm(home, { recursive: true, force: true })
  }
})

test("the cold check's stamp crosses builds either way: each side reads what the other sends and drops what it doesn't know", () => {
  // A host from before stamps asks a daemon from after: no `known`, a full look.
  assert.equal(HeldQuerySchema.parse({ harness: "codex", nativeId: "n-1", beforeMs: 1 }).known, undefined)
  // A daemon from before answers a host from after: no `stamp`, so the host never sends one back.
  assert.equal(ColdOutcomeSchema.parse({ harness: "codex", nativeId: "n-1", state: "kept", bytes: 0, why: "Waiting." }).stamp, undefined)
  // Each side's schema from before reads the new frames, dropping the fields it doesn't know.
  const before = {
    query: z.object({ harness: z.string().min(1), nativeId: z.string().min(1), beforeMs: z.number().int().positive().optional() }),
    outcome: z.object({ harness: z.string(), nativeId: z.string(), state: z.enum(["ready", "evicted", "cold", "kept"]), bytes: z.number().nonnegative(), why: z.string().optional() }),
  }
  assert.deepEqual(before.query.parse({ harness: "codex", nativeId: "n-1", beforeMs: 1, known: "a".repeat(32) }), { harness: "codex", nativeId: "n-1", beforeMs: 1 })
  assert.deepEqual(before.outcome.parse({ harness: "codex", nativeId: "n-1", state: "kept", bytes: 0, stamp: "a".repeat(32), unchanged: true }), { harness: "codex", nativeId: "n-1", state: "kept", bytes: 0 })
})
