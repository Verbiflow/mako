import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { encodeChunkPack } from "@mako/protocol/records"
import { SessionCatalog } from "../dist/catalog.js"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync, RecordSyncConflictError } from "../dist/record-sync.js"
import { harnessFixtures, sessionIn } from "./harness-fixtures.mjs"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A Thread the cloud took over while this Mac's turn still wrote: the Mac went off the network mid-turn, its OpenCode
 * wrote on until the turn was stopped, and the cloud went on from the records the Mac had sent. Brought back, the Mac
 * takes the cloud's history (`SessionCatalog.receiveRecords`, as a return does): what its own store wrote past what it
 * sent is set aside, kept readable as the units' history, and OpenCode's store here holds the cloud's session. The
 * numbers stay in step both ways after: the Mac's next turn goes up, and a later return comes down again.
 */
const stores = new NativeStores(false)
const root = await mkdtemp(join(tmpdir(), "mako-receive-taken-elsewhere-"))
const opencode = harnessFixtures(stores).find((fixture) => fixture.name === "opencode")
const harness = "opencode"
const nativeId = "ses_crossing"
const macHome = join(root, "mac-home")
const machineHome = join(root, "machine-home")
const macRecords = join(root, "mac-records")
await mkdir(join(macHome, "project"), { recursive: true })
await opencode.emit(macHome, join(macHome, "project"))
const database = (home) => join(home, ".local", "share", "opencode", "opencode.db")
const write = (home, sql, ...params) => {
  const db = new DatabaseSync(database(home))
  try {
    db.prepare(sql).run(...params)
  } finally {
    db.close()
  }
}
const read = (home, sql, ...params) => {
  const db = new DatabaseSync(database(home), { readOnly: true })
  try {
    return db.prepare(sql).all(...params)
  } finally {
    db.close()
  }
}
const partText = (home, id) => {
  const [row] = read(home, "SELECT data FROM part WHERE id = ?", id)
  return row && JSON.parse(row.data).text
}
const capture = async (store, home) => {
  const provider = opencode.provider(home)
  const found = await sessionIn(provider, nativeId)
  await store.capture({ harness, nativeId, home, records: await provider.records(found.file.path) })
}

// The account's records routes for the Thread, served from memory, as a return reads them.
const base = "http://127.0.0.1/v1/threads/t-1/records"
const remote = new MemoryRemote(base)
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://cloud")
  if (url.pathname.endsWith("/sessions/pull")) {
    const pulled = await remote.pull(url.searchParams.get("harness"), url.searchParams.get("nativeId"), Number(url.searchParams.get("after") ?? 0))
    if (!pulled) return void response.writeHead(404, { "content-type": "application/json" }).end("{}")
    return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(pulled))
  }
  if (url.pathname.endsWith("/chunks/read")) {
    let body = ""
    for await (const part of request) body += part
    const pack = await remote.readChunks(JSON.parse(body).hashes)
    return void response.writeHead(200, { "content-type": "application/octet-stream" }).end(Buffer.from(encodeChunkPack(pack)))
  }
  response.writeHead(404, { "content-type": "application/json" }).end("{}")
})
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
const link = { id: base, base: `http://127.0.0.1:${server.address().port}/v1/threads/t-1/records`, authorization: "Bearer test" }

const machine = new RecordStore(join(root, "machine-records"), stores)
let mac
try {
  // The Mac's turn, sent to the account before the network went.
  let store = new RecordStore(macRecords, stores)
  await capture(store, macHome)
  assert.ok((await new RecordSync(store, remote).push(harness, nativeId)).versions > 0)

  // The cloud continues from what the account holds: the turn goes on there, and a turn after it.
  const first = await new RecordSync(machine, remote).pull(harness, nativeId)
  const arrived = await machine.restore({ harness, nativeId, home: machineHome, installed: null })
  assert.equal(arrived.written, true, JSON.stringify({ first, arrived }))
  write(machineHome, "UPDATE part SET data = ? WHERE id = 'prt_3'", JSON.stringify({ type: "text", text: "The cloud finished the turn." }))
  write(machineHome, "UPDATE session SET title = 'Crossing, in the cloud', time_updated = 9000 WHERE id = ?", nativeId)
  write(machineHome, "INSERT INTO message VALUES ('msg_4', ?, 9000, 9000, ?)", nativeId, JSON.stringify({ role: "user", time: { created: 9000 }, agent: "build", model: { modelID: "big-pickle", providerID: "opencode" } }))
  write(machineHome, "INSERT INTO part VALUES ('prt_4', 'msg_4', ?, 9000, 9000, ?)", nativeId, JSON.stringify({ type: "text", text: "The message left waiting, run in the cloud." }))
  await capture(machine, machineHome)
  assert.ok((await new RecordSync(machine, remote).push(harness, nativeId)).versions > 0)

  // Meanwhile the Mac, offline, wrote on until its turn was stopped: the same rows otherwise, and one of its own.
  write(macHome, "UPDATE part SET data = ? WHERE id = 'prt_3'", JSON.stringify({ type: "text", text: "The Mac's last words, cut off." }))
  write(macHome, "UPDATE session SET time_updated = 5000 WHERE id = ?", nativeId)
  write(macHome, "INSERT INTO part VALUES ('prt_local', 'msg_3', ?, 5000, 5000, ?)", nativeId, JSON.stringify({ type: "text", text: "A part only the Mac wrote." }))
  await capture(store, macHome)
  // Taken as before, the cloud's line is refused as going on in two places: what a return met.
  await assert.rejects(new RecordSync(store, remote).pull(harness, nativeId), (error) => error instanceof RecordSyncConflictError && /went on in two places/.test(error.message))
  await store.close()

  // Brought back: staged ahead, then received, as a return does. Nothing refused; OpenCode here holds the cloud's.
  mac = new SessionCatalog([opencode.provider(macHome)], { recordsPath: macRecords, recordsHome: macHome, readBack: { readers: [(_stores, place) => opencode.provider(place?.home ?? macHome)], stores } })
  const [staged] = await mac.stageRecords(link, [{ harness, nativeId }])
  assert.ok(staged.aside >= 3, `what the Mac wrote past what it sent is set aside: ${JSON.stringify(staged)}`)
  const [received] = await mac.receiveRecords(link, [{ harness, nativeId }], {}, { keepOutdated: true })
  assert.equal(received.restored.kind, "restored", JSON.stringify(received))
  assert.equal(partText(macHome, "prt_3"), "The cloud finished the turn.", "the turn as the cloud finished it")
  assert.equal(partText(macHome, "prt_4"), "The message left waiting, run in the cloud.", "the cloud's turn after it")
  assert.equal(partText(macHome, "prt_local"), undefined, "the part only the Mac wrote isn't the session's")
  assert.deepEqual(read(macHome, "SELECT title, time_updated FROM session WHERE id = ?", nativeId).map((row) => ({ ...row })), [{ title: "Crossing, in the cloud", time_updated: 9000 }])
  await mac.stop()
  mac = undefined

  // Set aside, not lost: the Mac's writes read back as the units' history.
  store = new RecordStore(macRecords, stores)
  const unit = (id) => store.units(harness, nativeId).find((each) => each.key.includes(`"${id}"`)).key
  const history = async (id) => Promise.all(store.versions(harness, unit(id)).map(async (version) => ({ kind: version.kind, row: version.kind === "delete" ? null : await store.decoded(harness, unit(id), version.seq) })))
  const texts = (versions) => versions.map(({ row }) => row && JSON.parse(row.data).text)
  assert.ok(texts(await history("prt_3")).includes("The Mac's last words, cut off."), "the Mac's own turn's end is kept")
  assert.equal(texts(await history("prt_3")).at(-1), "The cloud finished the turn.")
  assert.deepEqual((await history("prt_local")).map(({ kind }) => kind), ["replace", "delete"], "the part only the Mac wrote is kept, and gone from the session")
  assert.deepEqual(texts(await history("prt_local"))[0], "A part only the Mac wrote.")

  // The Mac runs its next turn: it goes up, in the numbers the account keeps, with nothing in two places.
  write(macHome, "UPDATE part SET data = ? WHERE id = 'prt_3'", JSON.stringify({ type: "text", text: "Back on the Mac." }))
  await capture(store, macHome)
  const up = await new RecordSync(store, remote).push(harness, nativeId)
  assert.ok(up.versions >= 1, JSON.stringify(up))
  await new RecordSync(machine, remote).pull(harness, nativeId)
  assert.equal(JSON.parse((await machine.decoded(harness, unit("prt_3"))).data).text, "Back on the Mac.", "the account's line goes on from the cloud's, with the Mac's turn")

  // And a later return comes down again, past the Mac's own turn, as the account numbers it.
  assert.equal((await machine.restore({ harness, nativeId, home: machineHome, installed: null })).written, true)
  write(machineHome, "UPDATE part SET data = ? WHERE id = 'prt_3'", JSON.stringify({ type: "text", text: "The cloud again." }))
  await capture(machine, machineHome)
  await new RecordSync(machine, remote).push(harness, nativeId)
  const again = await new RecordSync(store, remote).pull(harness, nativeId, { remoteOwns: true })
  assert.equal(again.aside, undefined, "nothing of the Mac's to set aside")
  assert.equal(JSON.parse((await store.decoded(harness, unit("prt_3"))).data).text, "The cloud again.")
  await store.close()
  console.log("PASS: a Thread the cloud took over mid-turn comes back as the cloud ran it, the Mac's last writes set aside and kept, and the lines stay in step both ways")
} finally {
  await mac?.stop()
  await machine.close()
  server.close()
  await rm(root, { recursive: true, force: true })
}
