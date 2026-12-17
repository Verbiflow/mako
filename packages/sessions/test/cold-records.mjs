import assert from "node:assert/strict"
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { decodeChunkPack, decodeRecordPush, encodeChunkPack, planRecordImport } from "@mako/protocol/records"
import { copyFile } from "../dist/reading-copies.js"
import { takeLock } from "../dist/record-locks.js"
import { RecordStore } from "../dist/record-store.js"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { NativeStores } from "../dist/read-only-sqlite.js"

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

test("retirement verifies both destinations and restores by exact identity only on demand", async () => {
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
  const all = [1, 2, 3, 4, 5, 6]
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
    connect(catalog)
    await until(async () => {
      const { day } = (await catalog.syncStatus()).tiers
      return day.whole === all.length && day.readable === all.length
    }, "both destinations")
    const ready = await catalog.evictCold(ask(...all), false)
    assert.ok(ready.every(row => row.state === "ready"), JSON.stringify(ready))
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
    await rm(file(2))
    await catalog.scan({ emitChanges: true })
    const listed = catalog.list().find(ref => ref.path === file(2))
    const went = await catalog.evictCold(ask(1, 2, 6), true)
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
    const beforeRead = performance.now()
    const [page, thread] = await Promise.all([catalog.page(file(2)), catalog.open(file(2))])
    assert.equal(page?.entries.at(-1)?.text, "Fix the login redirect, step 2")
    assert.equal(thread?.entries.length, 2)
    const read = performance.now()
    assert.equal((await catalog.page(file(2)))?.entries.length, 2)
    const warm = performance.now()
    assert.equal(renewals, 1)
    assert.equal(account.calls.filter(call => call === "GET /sessions/pull").length, 2)
    assert.ok(account.calls.includes("POST /chunks/read"))
    assert.ok(account.calls.every(call => call === "GET /sessions/pull" || call === "POST /chunks/read"))
    assert.equal(state(2), "read")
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
