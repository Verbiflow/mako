import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { zstdDecompressSync } from "node:zlib"
import { SessionCatalog } from "../dist/catalog.js"
import { ClaudeProvider } from "../dist/providers/claude.js"
import { carriedFiles, carriedFolders, noteCarried, withCarried } from "../dist/record-carried.js"
import { withStreams } from "../dist/record-streams.js"
import { encodeChunkPack, RecordConflictError, planRecordImport } from "@mako/protocol/records"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { GatewayHttpError } from "@mako/protocol/gateway-http"
import { ScopedUploads, countTiers, pacedRemote } from "../dist/scoped-uploads.js"
import { RECORDS_LINK_REFUSED, RecordPushes, RecordSync, RecordSyncConflictError, RecordsLinkRefusedError, describeSync, linkRefused, splitBundle, withFreshLink } from "../dist/record-sync.js"

/**
 * A record store kept in step with a remote one, as a machine's and a laptop's are with the gateway's: pushes send
 * only what's new and only the chunks the remote lacks, pulls ask only past their cursor, a remote that lost what it
 * was known to hold is caught up from its own holdings, records that went on in two places are refused both ways,
 * and a push cut short sends again what it didn't finish.
 */

/** The gateway's records routes, in memory, by the same rules: chunks checked against their hashes, versions numbered. */
class MemoryRemote {
  constructor(id, { pageVersions = 1_000, readChunks = 1_000 } = {}) {
    Object.assign(this, { id, pageVersions, perRead: readChunks, chunks: new Map(), units: new Map(), versions: [], failPuts: 0, calls: { put: 0, push: 0, read: 0, pull: 0 } })
  }
  async missing(hashes) {
    return hashes.filter((hash) => !this.chunks.has(hash))
  }
  async putChunks(pack) {
    this.calls.put += 1
    if (this.failPuts > 0) {
      this.failPuts -= 1
      throw new Error("the connection dropped")
    }
    for (const chunk of pack) {
      const plain = chunk.codec === 1 ? zstdDecompressSync(chunk.body) : Buffer.from(chunk.body)
      assert.equal(createHash("sha256").update(plain).digest("hex"), chunk.hash, "only checked chunks are taken")
      this.chunks.set(chunk.hash, { ...chunk, body: Uint8Array.from(chunk.body) })
    }
    return { taken: pack.length }
  }
  async readChunks(hashes) {
    this.calls.read += 1
    return hashes.filter((hash) => this.chunks.has(hash)).slice(0, this.perRead).map((hash) => this.chunks.get(hash))
  }
  async pushWith(bundle, pack) {
    this.calls.pushWith = (this.calls.pushWith ?? 0) + 1
    const named = new Set(bundle.units.flatMap((unit) => unit.versions).flatMap((version) => version.chunks.match(/.{64}/g) ?? []))
    const carried = pack.filter((chunk) => named.has(chunk.hash) && !this.chunks.has(chunk.hash))
    if (carried.length) await this.putChunks(carried)
    const missing = [...named].filter((hash) => !this.chunks.has(hash))
    if (missing.length) return { missing }
    return this.push(bundle)
  }
  #key(bundle, key) {
    return `${bundle.harness}\n${bundle.nativeId}\n${key}`
  }
  async push(bundle) {
    this.calls.push += 1
    for (const version of bundle.units.flatMap((unit) => unit.versions))
      for (let at = 0; at < version.chunks.length; at += 64) assert.ok(this.chunks.has(version.chunks.slice(at, at + 64)), "every chunk a push names came first")
    let plan
    try {
      plan = planRecordImport(bundle, (key) => {
        const unit = this.units.get(this.#key(bundle, key))
        return unit && { head: unit.versions.length - 1, version: (seq) => unit.versions[seq] }
      })
    } catch (error) {
      if (!(error instanceof RecordConflictError)) throw error
      return { ok: false, conflict: error.conflict, key: error.key, seq: error.seq, head: error.head, message: error.message }
    }
    this.layout ??= bundle.layout
    this.marks = { ...bundle.marks, ...this.marks }
    for (const { unit, version } of plan.taking) {
      const key = this.#key(bundle, unit.key)
      if (!this.units.has(key)) this.units.set(key, { unit: { ...unit, versions: [] }, versions: [] })
      this.units.get(key).versions.push(version)
      this.versions.push({ n: this.versions.length + 1, harness: bundle.harness, nativeId: bundle.nativeId, key: unit.key, version })
    }
    return { ok: true, versions: plan.taking.length, held: plan.held, through: this.versions.length }
  }
  async holdings(harness, nativeId) {
    const holdings = {}
    for (const [key, unit] of this.units) if (key.startsWith(`${harness}\n${nativeId}\n`)) holdings[key.split("\n")[2]] = unit.versions.length - 1
    return { holdings, next: null }
  }
  async pull(harness, nativeId, after) {
    this.calls.pull += 1
    const mine = this.versions.filter((entry) => entry.harness === harness && entry.nativeId === nativeId)
    if (!mine.length) return null
    const page = mine.filter((entry) => entry.n > after).slice(0, this.pageVersions)
    const units = new Map()
    for (const entry of page) {
      const unit = this.units.get(this.#key({ harness, nativeId }, entry.key)).unit
      if (!units.has(entry.key)) units.set(entry.key, { ...unit, versions: [] })
      units.get(entry.key).versions.push(entry.version)
    }
    const through = page.at(-1)?.n ?? after
    return { bundle: { harness, nativeId, layout: this.layout, marks: this.marks, units: [...units.values()] }, through, more: mine.some((entry) => entry.n > through) }
  }
  /** Each session it holds, with its versions: what a device's uploads set against what they believe it holds. */
  async sessions() {
    const sessions = new Map()
    for (const [key, unit] of this.units) {
      const [harness, nativeId] = key.split("\n")
      const session = sessions.get(`${harness}\n${nativeId}`) ?? { harness, nativeId, units: 0, versions: 0, through: 0 }
      session.units += 1
      session.versions += unit.versions.length
      sessions.set(`${harness}\n${nativeId}`, session)
    }
    return [...sessions.values()]
  }
}

const stores = new NativeStores(false)
const root = await mkdtemp(join(tmpdir(), "mako-record-sync-"))
try {
  // A remote that kept only its first layout can still hold newer stream
  // and transcript units. The receiver has its own private records folder.
  {
    const home = join(root, "source")
    const path = join(home, ".claude", "projects", "-repo")
    const session = { harness: "claude", nativeId: "87654321-1234-4321-8abc-123456789012" }
    const file = join(path, session.nativeId + ".jsonl")
    const message = "Read the previous turn"
    await mkdir(path, { recursive: true })
    await writeFile(file, JSON.stringify({ type: "user", sessionId: session.nativeId, uuid: "u1", timestamp: "2026-10-04T10:00:00Z", cwd: "/repo", message: { role: "user", content: message } }) + "\n")
    const own = await new ClaudeProvider(home).records(file)
    const source = new RecordStore(join(root, "origin"), stores)
    const legacy = new MemoryRemote("initial-layout", { pageVersions: 1 })
    const sender = new RecordSync(source, legacy)
    const target = join(root, "recipient")
    const area = join(root, "isolated", "records")
    const open = () => new SessionCatalog([new ClaudeProvider(target)], { recordsHome: target, recordsPath: area, readBack: { stores, readers: [] } })
    const originalFetch = globalThis.fetch
    let catalog = open()
    try {
      await source.capture({ ...session, home, records: own })
      await sender.push(session.harness, session.nativeId)
      const outside = join(root, "separate-profile")
      const streams = join(outside, "records", "streams")
      const launch = join(streams, "claude", session.nativeId + "@one.jsonl")
      await mkdir(dirname(launch), { recursive: true })
      await writeFile(launch, '{"ended":true}\n')
      const contexts = [home, outside].map(base => join(base, "conversations", "context"))
      for (const [n, context] of contexts.entries()) {
        const folder = join(context, "abcd")
        await mkdir(join(folder, "payloads"), { recursive: true })
        await writeFile(join(folder, "transcript.md"), "Transcript " + n)
        await writeFile(join(folder, "payloads", "call.txt"), "Payload " + n)
        await noteCarried(source.folder, session.harness, session.nativeId, folder)
      }
      const captured = withCarried(withStreams(own, streams, [launch]), await carriedFiles(source.folder, session.harness, session.nativeId))
      await source.capture({ ...session, home, records: captured })
      await sender.push(session.harness, session.nativeId)
      assert.deepEqual(Object.keys(legacy.layout.roots), ["claude"])
      const names = captured.roots.map(r => r.name).filter(name => name.startsWith("mako-carried@"))
      assert.equal(new Set(names).size, 2)
      await rm(outside, { recursive: true })
      await rm(home, { recursive: true })
      let remote = legacy
      globalThis.fetch = async (url, init) => {
        const at = new URL(url)
        if (at.pathname.endsWith("/sessions/pull"))
          return Response.json(await remote.pull(session.harness, session.nativeId, Number(at.searchParams.get("after"))))
        assert.ok(at.pathname.endsWith("/chunks/read"))
        const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body)
        return new Response(encodeChunkPack(await remote.readChunks(JSON.parse(body).hashes)))
      }
      const [received] = await catalog.receiveRecords({ id: legacy.id, base: "https://gateway.test/records", authorization: "fixture" }, [session])
      assert.equal(received.restored.kind, "restored", JSON.stringify(received.restored))
      const here = received.restored.path
      assert.equal((await catalog.open(here)).entries.at(-1).text, message)
      await catalog.stop()
      catalog = open()
      await catalog.scan()
      assert.equal((await catalog.open(here)).entries.at(-1).text, message)
      assert.equal(await readFile(join(area, "streams", "claude", session.nativeId + "@one.jsonl"), "utf8"), '{"ended":true}\n')
      const folders = await carriedFolders(area, session.harness, session.nativeId)
      assert.equal(folders.length, names.length)
      for (const [n, name] of names.entries()) {
        const folder = folders.find(path => dirname(path) === join(area, "carried-files", name))
        assert.equal(folder, join(area, "carried-files", name, "abcd"))
        assert.equal(await readFile(join(folder, "transcript.md"), "utf8"), "Transcript " + n)
        assert.equal(await readFile(join(folder, "payloads", "call.txt"), "utf8"), "Payload " + n)
      }
      assert.equal(existsSync(join(target, ".mako")), false)
      assert.equal(existsSync(outside), false)
      assert.equal(existsSync(home), false)
      // An unrelated file next to a restored transcript is not a new unit.
      await writeFile(join(folders[0], "unrelated"), "not part of this session")
      assert.ok(await catalog.hold(here))
      await catalog.stop()
      catalog = undefined
      const reopened = new RecordStore(area, stores)
      try {
        const back = reopened.exportSession(session.harness, session.nativeId)
        assert.equal(back.units.length, 6)
        assert.ok(back.units.every(unit => unit.versions.at(-1).kind !== "delete"))
        for (const name of names) assert.equal(back.layout.roots[name], join(area, "carried-files", name))
        assert.deepEqual(await reopened.verify(), [])
        remote = new MemoryRemote("resaved", { pageVersions: 1 })
        await new RecordSync(reopened, remote).push(session.harness, session.nativeId)
        assert.deepEqual(await remote.holdings(session.harness, session.nativeId), await legacy.holdings(session.harness, session.nativeId))
      } finally {
        await reopened.close()
      }

      // Only the re-export is left. The next home has a different
      // private records area. Nothing may reopen the old process folders.
      await rm(area, { recursive: true })
      await rm(target, { recursive: true })
      const next = join(root, "another-home")
      const privateArea = join(root, "another-process", "records")
      catalog = new SessionCatalog([new ClaudeProvider(next)], { recordsHome: next, recordsPath: privateArea, readBack: { stores, readers: [] } })
      const [relayed] = await catalog.receiveRecords({ id: remote.id, base: "https://gateway.test/records", authorization: "fixture" }, [session])
      assert.equal(relayed.restored.kind, "restored")
      assert.equal((await catalog.open(relayed.restored.path)).entries.at(-1).text, message)
      const restoredFolders = await carriedFolders(privateArea, session.harness, session.nativeId)
      assert.equal(restoredFolders.length, 2)
      for (const [n, name] of names.entries()) {
        const folder = join(privateArea, "carried-files", name, "abcd")
        assert.ok(restoredFolders.includes(folder))
        assert.equal(await readFile(join(folder, "transcript.md"), "utf8"), "Transcript " + n)
        assert.equal(await readFile(join(folder, "payloads", "call.txt"), "utf8"), "Payload " + n)
        assert.equal(existsSync(join(folder, "unrelated")), false)
      }
      assert.equal(existsSync(area), false)
      assert.equal(existsSync(target), false)
      await catalog.stop()
      remote = legacy

      // Returning to the origin, an exact local note still identifies
      // its folder even though the remote layout lost that placement.
      const returned = join(root, "returned")
      await noteCarried(returned, session.harness, session.nativeId, join(contexts[0], "abcd"))
      await noteCarried(returned, session.harness, session.nativeId, join(contexts[1], "abcd"))
      catalog = new SessionCatalog([new ClaudeProvider(home)], { recordsHome: home, recordsPath: returned, readBack: { stores, readers: [] } })
      const [again] = await catalog.receiveRecords({ id: legacy.id, base: "https://gateway.test/records", authorization: "fixture" }, [session])
      assert.equal(again.restored.kind, "restored")
      assert.equal(await readFile(join(contexts[0], "abcd", "transcript.md"), "utf8"), "Transcript 0")
      assert.equal(await readFile(join(returned, "carried-files", names[1], "abcd", "transcript.md"), "utf8"), "Transcript 1")
      assert.equal(existsSync(outside), false)
      assert.ok(await catalog.hold(again.restored.path))
    } finally {
      globalThis.fetch = originalFetch
      await catalog?.stop()
      await source.close()
    }
  }

  const machine = join(root, "machine")
  const transcript = join(machine, "sessions", "s1.jsonl")
  await mkdir(join(machine, "sessions"), { recursive: true })
  const line = (n, size) => `${JSON.stringify({ n, text: createHash("sha256").update(String(n)).digest("hex").repeat(size) })}\n`
  await writeFile(transcript, Array.from({ length: 40 }, (_, n) => line(n, 60)).join(""))
  const records = { roots: [{ name: "synthetic", path: machine }], files: [transcript], databases: [] }
  const a = new RecordStore(join(root, "a"), stores)
  await a.capture({ harness: "synthetic", nativeId: "s1", home: machine, records })

  // Up: everything once, then nothing, then only what's new.
  const remote = new MemoryRemote("gateway/t-1", { pageVersions: 1, readChunks: 2 })
  const up = new RecordSync(a, remote)
  const first = await up.push("synthetic", "s1")
  assert.ok(first.versions >= 1 && first.chunks >= 2, JSON.stringify(first))
  const { ms: _ms, ...idle } = await up.push("synthetic", "s1")
  assert.deepEqual(idle, { versions: 0, held: 0, chunks: 0, bytes: 0, requests: 0 }, "nothing new, nothing asked")
  await appendFile(transcript, line(100, 2))
  await a.capture({ harness: "synthetic", nativeId: "s1", home: machine, records })
  const second = await up.push("synthetic", "s1")
  assert.equal(second.versions, 1)
  assert.ok(second.chunks >= 1 && second.chunks < first.chunks, `only the new chunks: ${second.chunks} of ${first.chunks}`)
  assert.equal(second.requests, 1, "a turn's worth goes in one request, its chunks with it")

  // A call the network layer sent twice is one call in the report, with its two tries, what ended the first, and the
  // correlation ID the gateway logged both under: never one slow call that hides a repeat.
  class RepeatingRemote extends MemoryRemote {
    async pushWith(bundle, pack, trace) {
      Object.assign(trace, { correlationId: "corr-1", tries: 2, failures: ["TimeoutError after 120003 ms"] })
      return super.pushWith(bundle, pack)
    }
  }
  const repeated = await new RecordSync(a, new RepeatingRemote("gateway/t-2")).push("synthetic", "s1")
  assert.equal(repeated.calls.push.count, 1)
  assert.equal(repeated.calls.push.tries, 2)
  assert.deepEqual(repeated.calls.push.failures, ["TimeoutError after 120003 ms"])
  assert.equal(repeated.calls.push.slowest.correlationId, "corr-1")
  assert.match(describeSync(repeated), /push 1× \d+ ms \(2 tries: TimeoutError after 120003 ms\)/)
  assert.equal(first.calls.push.tries, undefined, "a call that went once says nothing of tries")
  assert.equal(
    describeSync({ versions: 0, held: 193, chunks: 193, bytes: 51636, requests: 1, ms: 115800, calls: { push: { count: 1, ms: 115790, tries: 2, failures: ["503 after 115412 ms"], slowest: { ms: 115790, correlationId: "5f0c" } } } }),
    "0 versions, 51636 bytes in 115800 ms: push 1× 115790 ms (2 tries: 503 after 115412 ms; slowest 115790 ms, correlation 5f0c)",
    "a slow call names where the gateway logged it"
  )

  // Down, to a laptop, a page at a time and in several asks for chunks, then restored natively.
  const laptopStore = new RecordStore(join(root, "laptop-store"), stores)
  const down = new RecordSync(laptopStore, remote)
  const pulled = await down.pull("synthetic", "s1")
  assert.equal(pulled.versions, first.versions + second.versions)
  assert.ok(remote.calls.pull >= 2 && remote.calls.read >= 2, JSON.stringify(remote.calls))
  // Taken from the remote, never this store's own capture: a receiver asks what it holds against what was sent, as a
  // move's machine does (`SessionCatalog.receiveRecords`), never whether it captured the session. Asking that once
  // refused every move on its first live run.
  assert.equal(laptopStore.captured("synthetic", "s1"), false, "an imported session isn't a capture here")
  assert.deepEqual(laptopStore.holdings("synthetic", "s1"), a.holdings("synthetic", "s1"), "it holds every unit at the sender's head")
  const laptop = join(root, "laptop")
  assert.equal((await laptopStore.restore({ harness: "synthetic", nativeId: "s1", home: laptop })).written, true)
  assert.equal(await readFile(join(laptop, "sessions", "s1.jsonl"), "utf8"), await readFile(transcript, "utf8"), "byte for byte")
  assert.equal((await down.pull("synthetic", "s1")).versions, 0, "past its cursor, nothing")
  assert.equal((await down.push("synthetic", "s1")).versions, 0, "what came from the remote never goes back to it")

  // The remote lost what it held: the next push is refused for a gap, caught up from its holdings, and sent whole.
  const reset = new MemoryRemote("gateway/t-1")
  const again = new RecordSync(a, reset)
  await appendFile(transcript, line(101, 2))
  await a.capture({ harness: "synthetic", nativeId: "s1", home: machine, records })
  const recovered = await again.push("synthetic", "s1")
  assert.equal(recovered.versions, first.versions + second.versions + 1, "everything, after its holdings said it had nothing")
  assert.equal(reset.versions.length, recovered.versions)

  // A push cut short in its chunks sends again what it didn't finish; nothing counts as held until it's taken.
  const flaky = new MemoryRemote("gateway/t-2")
  flaky.failPuts = 1
  const cut = new RecordSync(a, flaky)
  await assert.rejects(cut.push("synthetic", "s1"), /connection dropped/)
  assert.equal(flaky.versions.length, 0)
  assert.ok((await cut.push("synthetic", "s1")).versions > 0, "sent whole the next time")

  // A push whose link's credential lapsed (a short-lived token, a long push) goes on under a fresh link: nothing is sent
  // twice, and nothing else is retried.
  {
    const lapsing = new MemoryRemote("gateway/t-lapse", { pageVersions: 1 })
    let refusals = 1
    const links = []
    const remoteFor = (link) => ({
      ...Object.fromEntries(["missing", "putChunks", "readChunks", "push", "holdings", "pull", "sessions"].map((name) => [name, (...args) => lapsing[name](...args)])),
      id: lapsing.id,
      pushWith: async (...args) => {
        if (link.authorization === "Bearer first" && refusals-- > 0) throw new RecordsLinkRefusedError("The connection token has expired")
        return lapsing.pushWith(...args)
      },
    })
    const sent = await withFreshLink(() => {
      const link = { id: lapsing.id, base: "https://gateway.test/v1/threads/t-lapse/records", authorization: links.length ? "Bearer fresh" : "Bearer first" }
      links.push(link.authorization)
      return link
    }, (link) => new RecordSync(a, remoteFor(link)).push("synthetic", "s1"))
    assert.deepEqual(links, ["Bearer first", "Bearer fresh"], "one fresh link, after the refusal")
    assert.ok(sent.versions > 0)
    assert.deepEqual(lapsing.versions.map((entry) => `${entry.key}@${entry.version.seq}`), [...new Set(lapsing.versions.map((entry) => `${entry.key}@${entry.version.seq}`))], "nothing sent twice")
    assert.equal(lapsing.versions.length, a.exportSession("synthetic", "s1").units.flatMap((unit) => unit.versions).length, "every version, once")
    await assert.rejects(withFreshLink(() => ({ id: "x", base: "https://gateway.test", authorization: "Bearer x" }), async () => { throw new Error("the connection dropped") }), /connection dropped/, "only a refused credential is tried again")
    assert.ok(linkRefused(new Error(`${RECORDS_LINK_REFUSED}: across a catalog's process`)), "read by its message, as it crosses a process")
  }

  // Records that went on in two places: the laptop's own line is refused going up, and the machine's coming down.
  await appendFile(join(laptop, "sessions", "s1.jsonl"), line(200, 2))
  await laptopStore.capture({ harness: "synthetic", nativeId: "s1", home: laptop, records: { roots: [{ name: "synthetic", path: laptop }], files: [join(laptop, "sessions", "s1.jsonl")], databases: [] } })
  await appendFile(transcript, line(102, 2))
  await a.capture({ harness: "synthetic", nativeId: "s1", home: machine, records })
  await up.push("synthetic", "s1")
  await assert.rejects(down.push("synthetic", "s1"), (error) => error instanceof RecordSyncConflictError && /went on in two places/.test(error.message))
  await assert.rejects(down.pull("synthetic", "s1"), (error) => error instanceof RecordSyncConflictError && error.harness === "synthetic")
  // Unless the remote owns the session past what the laptop sent it, as a Thread the cloud ran comes back: the laptop's
  // own line is set aside, its file laid whole as one version, and the remote's is taken and restored over it.
  const laptopLine = await readFile(join(laptop, "sessions", "s1.jsonl"), "utf8")
  const owned = await down.pull("synthetic", "s1", { remoteOwns: true })
  assert.equal(owned.aside, 2, "the laptop's content whole, then the remote's as it held it")
  assert.equal((await laptopStore.restore({ harness: "synthetic", nativeId: "s1", home: laptop })).written, true)
  assert.equal(await readFile(join(laptop, "sessions", "s1.jsonl"), "utf8"), await readFile(transcript, "utf8"), "the remote's, byte for byte")
  const [unit] = laptopStore.units("synthetic", "s1")
  const kept = laptopStore.versions("synthetic", unit.key).filter((version) => version.kind === "replace" && version.size === Buffer.byteLength(laptopLine))
  assert.equal(kept.length, 1, "the laptop's line reads back whole")
  let keptLine = ""
  for await (const bytes of laptopStore.content("synthetic", unit.key, kept[0].seq)) keptLine += bytes
  assert.equal(keptLine, laptopLine)
  assert.equal((await down.pull("synthetic", "s1", { remoteOwns: true })).versions, 0, "in step after")

  // Captures pushed as they land: one push at a time, a capture meanwhile pushed after; a failure tried again later.
  {
    const lines = []
    const live = new MemoryRemote("gateway/t-3")
    const pushes = new RecordPushes(a, live, (level, message, fields) => lines.push({ level, message, ...fields }))
    await pushes.catchUp([{ harness: "synthetic", nativeId: "s1" }])
    assert.equal(pushes.status().versions, live.versions.length)
    assert.ok(live.versions.length > 0, "what was captured before the remote was given")
    live.failPuts = 1
    await appendFile(transcript, line(300, 2))
    await a.capture({ harness: "synthetic", nativeId: "s1", home: machine, records })
    pushes.captured("synthetic", "s1")
    pushes.captured("synthetic", "s1")
    await pushes.settled()
    assert.equal(pushes.status().failures, 1)
    assert.ok(lines.some((entry) => entry.message === "records push failed" && entry.error === "the connection dropped"), JSON.stringify(lines))
    // The next capture tries at once, without waiting out the retry.
    await appendFile(transcript, line(301, 2))
    await a.capture({ harness: "synthetic", nativeId: "s1", home: machine, records })
    pushes.captured("synthetic", "s1")
    await pushes.settled()
    assert.deepEqual(live.versions.map((entry) => entry.version.seq).slice(-2), [live.versions.length - 2, live.versions.length - 1], "both new versions, in order")
    assert.equal(pushes.status().waiting, 0)
    pushes.stop()
  }

  // A long session's export is pushed in parts, each unit's versions in order.
  const parts = splitBundle({ harness: "x", nativeId: "y", layout: { home: "/", roots: {}, paths: {} }, marks: {}, units: [{ key: "k", role: "file", path: null, places: null, versions: Array.from({ length: 25_000 }, (_, seq) => ({ seq, kind: "append", at: 0, size: 1, digest: null, tail: null, chunks: "", detail: null, writer: null, writerSource: null })) }] })
  assert.deepEqual(parts.map((part) => part.units[0].versions.map((version) => version.seq).filter((_, at, all) => at === 0 || at === all.length - 1)), [[0, 9999], [10000, 19999], [20000, 24999]])

  // A device keeps its scope in step, the most wanted first (`ScopedUploads`): catching up waits on a low battery,
  // while a Session at work still goes up as it's captured, and one out of scope never does. What the account holds is
  // the store's own mark, so another instance (a restart) knows it without pushing, and a capture made by another
  // process goes up once it's read from the store.
  {
    const home = join(root, "scoped")
    const own = (name) => join(home, "sessions", `${name}.jsonl`)
    await mkdir(join(home, "sessions"), { recursive: true })
    for (const name of ["s3", "s4", "s5"]) await writeFile(own(name), line(Number(name.slice(1)), 4))
    const store = new RecordStore(join(root, "scoped-store"), stores)
    const recordsOf = (name) => ({ roots: [{ name: "synthetic", path: home }], files: [own(name)], databases: [] })
    for (const name of ["s3", "s4", "s5"]) await store.capture({ harness: "synthetic", nativeId: name, home, records: recordsOf(name) })
    const scoped = new MemoryRemote("gateway/d-1")
    const order = []
    const pushWith = scoped.pushWith.bind(scoped)
    // Each bundle the account takes, carried with its chunks (`pushWith` ends in `push`) or alone after asking what it
    // lacks, as a push after one that went unanswered does.
    const push = scoped.push.bind(scoped)
    scoped.push = async (bundle) => (order.push(bundle.nativeId), push(bundle))
    const session = (nativeId, tier, busy = false) => ({ harness: "synthetic", nativeId, path: own(nativeId), thread: `t-${nativeId}`, busy, tier })
    const inCloud = (uploads, ...names) => names.map((name) => uploads.inCloud("synthetic", name))
    const uploads = new ScopedUploads(store, scoped, () => {})
    uploads.scope({ sessions: [session("s4", "week"), session("s3", "week")], paused: true })
    await uploads.settled()
    assert.deepEqual(order, [], "waiting: nothing caught up")
    assert.deepEqual([inCloud(uploads, "s3", "s4"), uploads.held("synthetic", "s3"), uploads.status().paused], [[false, false], true, true])
    await appendFile(own("s3"), line(3, 1))
    await store.capture({ harness: "synthetic", nativeId: "s3", home, records: recordsOf("s3") })
    uploads.scope({ sessions: [session("s3", "now", true), session("s4", "week")], paused: true })
    await uploads.settled()
    assert.deepEqual(order, ["s3"], "a Session at work goes up all the same")
    assert.deepEqual(inCloud(uploads, "s3", "s4"), [true, false])
    uploads.scope({ sessions: [session("s3", "now", true), session("s4", "week")], paused: false })
    await uploads.settled()
    assert.deepEqual(order, ["s3", "s4"], "caught up once it may, the most wanted first")
    assert.ok(uploads.status().lastSuccessAt > 0)
    // A capture by another process: read from the store, so it goes up at the next look.
    const other = new RecordStore(join(root, "scoped-store"), stores)
    await appendFile(own("s4"), line(4, 1))
    await other.capture({ harness: "synthetic", nativeId: "s4", home, records: recordsOf("s4") })
    other.close()
    await appendFile(own("s5"), line(5, 1))
    await store.capture({ harness: "synthetic", nativeId: "s5", home, records: recordsOf("s5") })
    uploads.look()
    await uploads.settled()
    assert.deepEqual(order, ["s3", "s4", "s4"], "another process's capture goes up; one out of scope never does")
    uploads.stop()
    // A restart: the store says what the account holds, so nothing is sent again.
    const again = new ScopedUploads(store, scoped, () => {})
    again.scope({ sessions: [session("s3", "day"), session("s4", "week")], paused: false })
    await again.settled()
    assert.deepEqual(order, ["s3", "s4", "s4"], "nothing pushed again after a restart")
    assert.deepEqual(inCloud(again, "s3", "s4"), [true, true])
    // Counted by tier and Thread from what each form says, in one place.
    const scope = { sessions: [session("s3", "day"), { ...session("s4", "day"), thread: "t-s3" }, session("s5", "week")], paused: false }
    const tiers = countTiers(scope, { readable: () => true, held: (each) => each.nativeId !== "s5", whole: (each) => again.inCloud(each.harness, each.nativeId) })
    assert.deepEqual([tiers.day, tiers.week], [
      { sessions: 2, threads: 1, readable: 2, held: 2, whole: 2, inCloud: 2, threadsInCloud: 1 },
      { sessions: 1, threads: 1, readable: 1, held: 0, whole: 0, inCloud: 0, threadsInCloud: 0 },
    ])
    // A failure is retrying, not said until it lasts (sync-not-synced.mjs), and the next capture tries again at once.
    scoped.pushWith = async () => {
      throw new GatewayHttpError(503, "The archive's storage couldn't be read; try again", { method: "POST", path: "/sessions/with-chunks", tries: 4, correlationId: "c-123" })
    }
    await appendFile(own("s3"), line(3, 1))
    await store.capture({ harness: "synthetic", nativeId: "s3", home, records: recordsOf("s3") })
    again.look()
    await again.settled()
    assert.deepEqual([again.status().failures.length, again.status().retrying, ...inCloud(again, "s3")], [0, 1, false])
    scoped.pushWith = pushWith
    await appendFile(own("s3"), line(3, 1))
    await store.capture({ harness: "synthetic", nativeId: "s3", home, records: recordsOf("s3") })
    again.look()
    await again.settled()
    assert.deepEqual([order.at(-1), again.status().retrying, ...inCloud(again, "s3")], ["s3", undefined, true], "pushed on its next capture; nothing retrying")
    again.stop()
    store.close()
  }

  // A push the account refuses (a pack it won't take) waits twice as long after each try, up to an hour, whatever is
  // captured meanwhile, and is logged once. A Session at work captures every few seconds, and each capture once sent
  // the refused push again: 720 tries an hour. A push that failed for want of an answer goes again on the next capture
  // once, and after a second failure in a row waits too.
  {
    const home = join(root, "refused")
    const own = (name) => join(home, "sessions", `${name}.jsonl`)
    await mkdir(join(home, "sessions"), { recursive: true })
    const store = new RecordStore(join(root, "refused-store"), stores)
    const capture = async (name, n) => {
      await appendFile(own(name), line(n, 1))
      await store.capture({ harness: "synthetic", nativeId: name, home, records: { roots: [{ name: "synthetic", path: home }], files: [own(name)], databases: [] } })
    }
    // Lines of their own: a chunk the account refuses is refused in whichever Session names it.
    for (const [name, n] of [["s6", 0], ["s7", 1_000]]) await capture(name, n)
    const remote = new MemoryRemote("gateway/d-refusing")
    const tries = { s6: 0, s7: 0 }
    let refusedBytes = 0
    let unanswered = 0
    // s6's first chunk is one the account refuses wherever it's carried, as the gateway refused a chunk of exactly
    // 40,960 bytes: with its bundle, in a pack, and alone. Each try sends it alone first, which counts the try.
    const poisoned = new Set()
    // A try of s7's: its bundle carried with its chunks, or, after a try that went unanswered, sent alone once the
    // account said what it lacks. Either goes unanswered while `unanswered` lasts.
    let carrying = false
    const tryS7 = async (send) => {
      tries.s7 += 1
      if (unanswered-- > 0) throw new GatewayHttpError(503, "Something went wrong", { method: "POST", path: "/sessions/with-chunks", tries: 4, correlationId: `c-${tries.s7}` })
      return send()
    }
    remote.push = async (bundle) => bundle.nativeId === "s7" && !carrying ? tryS7(() => MemoryRemote.prototype.push.call(remote, bundle)) : MemoryRemote.prototype.push.call(remote, bundle)
    remote.pushWith = async (bundle, pack) => {
      if (bundle.nativeId === "s7") return tryS7(async () => {
        carrying = true
        try {
          return await MemoryRemote.prototype.pushWith.call(remote, bundle, pack)
        } finally {
          carrying = false
        }
      })
      if (!poisoned.size) for (const chunk of pack) poisoned.add(chunk.hash)
      refusedBytes += pack.reduce((total, chunk) => total + chunk.body.length, 0)
      throw new GatewayHttpError(400, "The pack was refused", { method: "POST", path: "/sessions/with-chunks", tries: 1, correlationId: `c-${tries.s6}` })
    }
    remote.putChunks = async (pack) => {
      if (!pack.some((chunk) => poisoned.has(chunk.hash))) return MemoryRemote.prototype.putChunks.call(remote, pack)
      if (pack.length === 1) tries.s6 += 1
      refusedBytes += pack.reduce((total, chunk) => total + chunk.body.length, 0)
      throw new GatewayHttpError(400, "The pack was refused", { method: "PUT", path: "/chunks", tries: 1, correlationId: `c-${tries.s6}` })
    }
    let now = 1_800_000_000_000
    const lines = []
    const uploads = new ScopedUploads(store, remote, (level, message, fields) => lines.push({ level, message, ...fields }), { now: () => now })
    const atWork = (name) => ({ harness: "synthetic", nativeId: name, path: own(name), thread: `t-${name}`, busy: true, tier: "now" })
    uploads.scope({ sessions: [atWork("s6")], paused: false })
    await uploads.settled()
    // An hour of a Session at work: a capture every 5 s, each looked at as the catalog looks.
    const hour = async () => {
      for (let second = 5; second <= 3_600; second += 5) {
        now += 5_000
        await capture("s6", second)
        uploads.look()
        await uploads.settled()
      }
    }
    await hour()
    assert.ok(tries.s6 <= 12, `a refused push tried ${tries.s6} times in its first hour, sending ${refusedBytes} bytes`)
    const first = tries.s6
    await hour()
    assert.ok(tries.s6 - first <= 1, `then about hourly: ${tries.s6 - first} tries in the next hour`)
    const failed = lines.filter((entry) => entry.message === "push failed" && entry.nativeId === "s6")
    assert.equal(failed.length, 1, `logged once, not at each of its ${tries.s6} tries`)
    assert.equal(failed[0].retryMostMs, 60 * 60_000)
    const [kept, ...others] = uploads.status().failures
    assert.deepEqual([kept.nativeId, kept.since, others.length], ["s6", 1_800_000_000_000, 0], "one failure kept for the Session, saying when it began")
    assert.ok(kept.at > kept.since && kept.correlationId === `c-${tries.s6}`, "its newest try, with the correlation the gateway logged it under")
    assert.match(kept.message, /correlation c-\d+/)

    // Unanswered twice in a row: the first capture after the first failure goes at once, the next waits out its 4 s.
    unanswered = 2
    uploads.scope({ sessions: [atWork("s6"), atWork("s7")], paused: false })
    await uploads.settled()
    assert.equal(tries.s7, 1)
    await capture("s7", 1)
    uploads.look()
    await uploads.settled()
    assert.equal(tries.s7, 2, "after one failure, the next capture goes at once")
    now += 1_000
    await capture("s7", 2)
    uploads.look()
    await uploads.settled()
    assert.equal(tries.s7, 2, "after two in a row, a capture waits out the 4 s")
    now += 4_000
    uploads.look()
    await uploads.settled()
    assert.deepEqual([tries.s7, uploads.inCloud("synthetic", "s7")], [3, true], "then it goes")
    assert.deepEqual(lines.filter((entry) => entry.nativeId === "s7").map((entry) => [entry.message, entry.failures]), [["push failed", 1], ["pushed after failing", 2]])
    uploads.stop()
    store.close()
  }

  // Catching up is paced: each upload waits until the bytes before it would have gone at the rate. That's an average,
  // so an upload a busy event loop sent late leaves the next one less to wait.
  {
    const sent = []
    const raw = { id: "paced", putChunks: async () => (sent.push(Date.now()), { taken: 1 }) }
    const paced = pacedRemote(raw, 100_000)
    const pack = [{ hash: "h", codec: 0, size: 10_000, body: new Uint8Array(10_000) }]
    for (let index = 0; index < 3; index++) await paced.putChunks(pack)
    const after = sent.map((at) => at - sent[0])
    assert.ok(after.every((at, index) => at >= index * 90), `uploads paced at 100 kB/s: ${after} ms after the first`)
  }

  for (const store of [a, laptopStore]) store.close()
  // A unit two sessions share (OpenCode's project row, a database's schema), pushed with each: the remote keeps units
  // per session, so the second session's push carries the shared unit too, rather than counting on the first's.
  {
    const home = join(root, "sharing")
    const shared = join(home, "sessions", "project.json")
    const own = (name) => join(home, "sessions", `${name}.jsonl`)
    await mkdir(join(home, "sessions"), { recursive: true })
    await writeFile(shared, "{\"project\":1}\n")
    for (const name of ["s1", "s2"]) await writeFile(own(name), line(name === "s1" ? 1 : 2, 4))
    const store = new RecordStore(join(root, "sharing-store"), stores)
    const recordsOf = (name) => ({ roots: [{ name: "synthetic", path: home }], files: [own(name), shared], databases: [] })
    for (const name of ["s1", "s2"]) await store.capture({ harness: "synthetic", nativeId: name, home, records: recordsOf(name) })
    const perSession = new MemoryRemote("gateway/t-shared")
    const sync = new RecordSync(store, perSession)
    for (const name of ["s1", "s2"]) await sync.push("synthetic", name)
    for (const name of ["s1", "s2"])
      assert.deepEqual((await perSession.holdings("synthetic", name)).holdings, store.holdings("synthetic", name), `${name}: the remote holds every unit of it, the shared one too`)


    // Two sessions pulled at once: each reads its chunks before it takes the store's turn, so neither waits on the
    // other's network. With the reads inside the turn, the second never asked until the first's read came back, and a
    // way back pulled its sessions one after another (three in 1.4 s on production, 2026-10-23).
    let release
    const gate = new Promise((resolve) => { release = resolve })
    let bothReading
    const reading = new Promise((resolve) => { bothReading = resolve })
    const asked = new Set()
    const read = perSession.readChunks.bind(perSession)
    perSession.readChunks = async (hashes) => {
      asked.add(hashes.join(""))
      if (asked.size >= 2) bothReading()
      await gate
      return read(hashes)
    }
    const fresh = new RecordStore(join(root, "fresh-store"), stores)
    const pulls = Promise.all(["s1", "s2"].map((name) => new RecordSync(fresh, perSession).pull("synthetic", name)))
    let timer
    await Promise.race([reading, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("the second pull waited for the first's turn of the store to read")), 5_000) })])
    clearTimeout(timer)
    release()
    const reports = await pulls
    for (const [at, name] of ["s1", "s2"].entries()) {
      assert.deepEqual(fresh.holdings("synthetic", name), store.holdings("synthetic", name), `${name}: pulled whole`)
      assert.ok(reports[at].calls?.read?.count >= 1 && reports[at].calls?.pull?.count >= 1, `${name}: its calls are timed: ${JSON.stringify(reports[at].calls)}`)
    }
    fresh.close()
  }
  console.log("PASS: a store keeps in step with a remote: only what's new each way, a lost remote caught up, a cut push sent again, two lines of one session refused both ways, a unit two sessions share sent with each")
} finally {
  await rm(root, { recursive: true, force: true })
}
