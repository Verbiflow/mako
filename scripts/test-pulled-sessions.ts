import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { fieldScan } from "../packages/sessions/src/record-writers.ts"
import { RecordStore } from "../packages/sessions/src/record-store.ts"
import type { SessionRecords } from "../packages/sessions/src/harness-records.ts"
import type { SavedHistoryReader } from "../packages/sessions/src/readers.ts"
import { RecordReads } from "../packages/sessions/src/record-reads.ts"
import { SessionCatalog, type CatalogEvent } from "../packages/sessions/src/catalog.ts"
import { STREAMS_ROOT } from "../packages/sessions/src/record-streams.ts"

/**
 * Two things a session pulled from another host's records needs before a move that arrives where its build may not read
 * it can go on from Mako's transcript (the moves proof, OpenCode's session row rewritten to 9.0.0, 2026-12-06).
 *
 * A session's writers, where a store takes its records from another, are every build its versions name, not the mark the
 * first bundle it took said. A store sets a mark it lacks and never replaces one, so the session pulled ahead as a
 * machine got ready and pulled again as it arrived kept the writers of its start: the restore weighed the build that began
 * the session, wrote records a newer build had written into the older one's store, and resumed them there natively
 * instead of going on from Mako's transcript.
 *
 * Its row is kept where its harness here would keep it, not at the sender's row's path, which the records bring with them:
 * kept there, the arrival opened its conversation where nothing reads it ("The saved history could not be loaded").
 *
 * And it reads back from its records here (`RecordReads`), what its conversation is opened from, though the host that
 * captured it kept Mako's streams of it outside its home: a restore writes nothing for a root outside the home it isn't
 * given a folder for, so the read back found nothing ("The saved history could not be loaded"). And the catalog says the
 * row it keeps of it, which a host's list of the catalog only had at the next full listing: the arrival's first message
 * found no kept row to resume through and resumed the native session its harness here doesn't hold. And a resume
 * through that row weighs the records pulled as the finished copy they are, where it refused them as no copy at all.
 */

const root = mkdtempSync(join(tmpdir(), "mako-imported-writers-"))
const home = join(root, "home")
const folder = join(home, "fixture")
mkdirSync(folder, { recursive: true })
const file = join(folder, "session.jsonl")
const records: SessionRecords = {
  roots: [{ name: "fixture", path: folder }],
  files: [file],
  databases: [],
  writer: { file: () => fieldScan('"version":"', /"version":"([^"]{1,64})"/, { before: 0, after: 72 })() },
}
// The device's Mako keeps its user root, and so its streams, outside its home, as a scratch host does.
const streams = join(root, "device-mako", "records", "streams")
const stream = join(streams, "fixture", "s-1.jsonl")
mkdirSync(join(streams, "fixture"), { recursive: true })
records.roots.push({ name: STREAMS_ROOT, path: streams })
records.files.push(stream)
writeFileSync(stream, '{"at":"2026-12-06T00:00:00.000Z","event":"started"}\n')
const device = new RecordStore(join(root, "device"), new NativeStores(false), { held: null })
const machine = new RecordStore(join(root, "machine"), new NativeStores(false), { held: null })
const fetch = (hashes: string[]) => (async function* () {
  for (const hash of hashes) {
    const chunk = await device.readChunk(hash)
    assert.ok(chunk, `the device holds chunk ${hash}`)
    yield { hash, chunk }
  }
})()

try {
  writeFileSync(file, '{"version":"1.0.0","text":"Remember KESTREL"}\n')
  // The device's row of the session names where its harness keeps it there.
  const row = JSON.stringify({ harness: "fixture", nativeId: "s-1", path: file, cwd: folder, title: "Moved conversation" })
  await device.capture({ harness: "fixture", nativeId: "s-1", home, records, listing: () => row })
  assert.equal(device.listing("fixture", "s-1"), row)
  assert.deepEqual(device.writers("fixture", "s-1")?.record, ["1.0.0"])
  // Pulled ahead, as a machine gets ready.
  await machine.importSession(device.exportSession("fixture", "s-1")!, fetch)
  assert.deepEqual(machine.writers("fixture", "s-1")?.record, ["1.0.0"])

  // A newer build goes on writing the session, and the arrival pulls what's new.
  writeFileSync(file, '{"version":"1.0.0","text":"Remember KESTREL"}\n{"version":"9.0.0","text":"Keep the parser recursive"}\n')
  await device.capture({ harness: "fixture", nativeId: "s-1", home, records })
  assert.deepEqual(device.writers("fixture", "s-1")?.record, ["1.0.0", "9.0.0"])
  await machine.importSession(device.exportSession("fixture", "s-1")!, fetch)
  assert.deepEqual(machine.writers("fixture", "s-1")?.record, ["1.0.0", "9.0.0"], "the machine knows the newest build that wrote the session")

  // So its restore into a build older than that one writes nothing, and says which build wrote it.
  const dry = await machine.restore({ harness: "fixture", nativeId: "s-1", home: join(root, "elsewhere"), dryRun: true, installed: { version: "2.0.0" } })
  assert.deepEqual(dry.outdated, { wrote: { version: "9.0.0", source: "record" }, installed: "2.0.0" })

  // A bundle whose own mark is stale, as one taken before the session's newest capture: its versions still say.
  const fresh = new RecordStore(join(root, "fresh"), new NativeStores(false), { held: null })
  const bundle = device.exportSession("fixture", "s-1")!
  await fresh.importSession({ ...bundle, marks: { ...bundle.marks, writers: JSON.stringify({ record: ["1.0.0"], observed: [] }) } }, fetch)
  assert.deepEqual(fresh.writers("fixture", "s-1")?.record, ["1.0.0", "9.0.0"])

  // Read back on the machine, whose home is elsewhere, by a reader of the harness's own files.
  const machineHome = join(root, "machine-home")
  const reader: SavedHistoryReader = (_stores, place) => {
    const at = join(place?.home ?? machineHome, "fixture")
    const ref = (path: string) => ({ harness: "fixture", nativeId: "s-1", path, cwd: at, title: readFileSync(path, "utf8").split("\n")[0] ?? "" })
    return {
      harness: "fixture",
      displayName: "Fixture",
      roots: () => [at],
      discover: async () => (statSync(at, { throwIfNoEntry: false }) ? readdirSync(at) : []).filter((name) => name.endsWith(".jsonl")).map((name) => ({ path: join(at, name), bytes: statSync(join(at, name)).size, mtimeMs: statSync(join(at, name)).mtimeMs })),
      peek: async (file) => ref(file.path),
      read: async (path) => ({ ref: ref(path), entries: readFileSync(path, "utf8").split("\n").filter(Boolean).map((line, index) => ({ type: "user" as const, id: `u-${index}`, text: line })) }),
      records: async () => null,
    }
  }
  const reads = new RecordReads(machine, join(root, "machine-restored"), [reader], new NativeStores(false), machineHome)
  const found = await reads.find("fixture", "s-1")
  assert.ok(found, "the session reads back from its records here")
  assert.match(readFileSync(found.path, "utf8"), /Keep the parser recursive/)
  assert.equal(reads.original(found.path, found.home), join(machineHome, "fixture", "session.jsonl"), "kept where its harness here would keep it")

  // As an arrival keeps it: the catalog reads it back, keeps its row at that path, and says so, so a host's own list of
  // the catalog has the row a resume of the session finds its records through before the first message comes.
  const catalogHome = join(root, "catalog-home")
  const stores = new NativeStores(false)
  const catalog = new SessionCatalog([reader(stores, { home: catalogHome, userRoot: join(catalogHome, ".mako"), kept: join(root, "kept") })], {
    recordsPath: join(root, "catalog-records"), recordsHome: catalogHome, readBack: { readers: [reader], stores },
  })
  await catalog.scan()
  const said: CatalogEvent[] = []
  catalog.onEvent((event) => void said.push(event))
  // Taken into the catalog's record store as a pull does, then kept as `receiveRecords` keeps a session the build here
  // may not read; both private to the catalog, reached here by name.
  const held = catalog["recordStore"]
  assert.ok(held, "the catalog keeps a record store")
  await held.importSession(device.exportSession("fixture", "s-1")!, fetch, { remote: "https://gateway.test/v1/threads/t-1/records", through: 1 })
  const kept = await catalog["keepPulled"]("fixture", "s-1")
  assert.equal(kept, join(catalogHome, "fixture", "session.jsonl"), "kept where its harness here would keep it, not where the device did")
  assert.deepEqual(said.map((event) => event.type === "added" ? [event.type, event.ref.path, event.ref.archived] : [event.type]), [["added", kept, true]], "the kept row is said as it's kept")
  const page = await catalog.page(kept)
  assert.match(page?.entries.map((entry) => entry.type === "user" ? entry.text : "").join("\n") ?? "", /Keep the parser recursive/, "its conversation reads its history there")
  // A resume of it restores it from the records pulled, a finished copy as a capture is, and the build here, older than
  // the newest that wrote it, gets nothing written: it goes on from Mako's transcript, the line naming what wrote it.
  assert.deepEqual(await catalog.restoreKept(kept, { version: "2.0.0" }), { kind: "outdated", wrote: { version: "9.0.0", source: "record" }, installed: "2.0.0" })
  await catalog.stop()
  await Promise.all([device.close(), machine.close(), fresh.close()])
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log("PASS: a pulled session's writers are every build its versions name: pulled again after a newer build wrote it, or from a bundle whose mark is stale, its restore into an older build is refused by name; it's kept where its harness here would keep it, not where the sender's row says; it reads back from its records here though the host that captured it kept Mako's streams of it outside its home; and the catalog says the row it keeps of it, whose resume weighs the records pulled")
