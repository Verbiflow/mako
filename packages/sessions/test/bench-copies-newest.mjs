import { randomBytes } from "node:crypto"
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { parseArgs } from "node:util"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"
import { RecordSync } from "../dist/record-sync.js"
import { MemoryRemote } from "./memory-remote.mjs"

/**
 * A large reading copy rewritten `--writes` times, as `ReadingCopies` writes one: about `--mb` MB, its header's time
 * changing each write and a turn of about `--grow` bytes added. Kept every version (as before `newestOnly`) and newest
 * only, each pushed after every write (online) and once after all of them (offline): what the store holds after, its
 * versions, and what went to the account (chunk bytes, and the bundles' chunk lists).
 *
 *   npm run bench:copies-newest -- [--mb 35] [--writes 40] [--grow 1300]
 */
const { values } = parseArgs({ options: { mb: { type: "string", default: "35" }, writes: { type: "string", default: "40" }, grow: { type: "string", default: "1300" } } })
const MB = Number(values.mb)
const WRITES = Number(values.writes)
const GROW = Number(values.grow)

const VOCABULARY = "the a schema column table export row read write port new old type null default index key value field check test pass fail drop keep move rename cast date time string number billing invoice account ledger amount currency total tax line item customer plan period refund credit debit batch job queue retry".split(" ")
/** `length` characters of words picked at random: text that compresses as a transcript's does, and never repeats. */
function prose(length) {
  const picks = randomBytes(length)
  let text = ""
  for (let at = 0; text.length < length; at++) text += `${VOCABULARY[picks[at] % VOCABULARY.length]}${picks[at] % 5 === 0 ? `_${picks[at + 1] ?? 0}` : ""} `
  return text.slice(0, length)
}

async function folderBytes(folder) {
  let total = 0
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) if (entry.isFile()) total += (await stat(join(entry.parentPath, entry.name))).size
  return total
}

async function run(newestOnly, online) {
  const folder = await mkdtemp(join(tmpdir(), "mako-bench-copies-"))
  const storeFolder = join(folder, "store")
  const store = new RecordStore(storeFolder, new NativeStores(true, join(folder, "restored")), newestOnly ? { newestOnly: true } : {})
  const remote = new MemoryRemote("gateway/d-1")
  let listed = 0
  for (const name of ["push", "pushWith"]) {
    const send = remote[name].bind(remote)
    remote[name] = (bundle, ...rest) => {
      listed += bundle.units.reduce((total, unit) => total + unit.versions.reduce((sum, version) => sum + version.chunks.length / 2, 0), 0)
      return send(bundle, ...rest)
    }
  }
  const sync = new RecordSync(store, remote, { soleWriter: true })
  const root = join(folder, "files")
  const file = join(root, "claude", "a.copy")
  await mkdir(join(root, "claude"), { recursive: true })
  const entries = []
  for (let size = 0; size < MB * 1024 * 1024; size += 4096) entries.push(JSON.stringify({ type: "text", text: prose(4000) }))
  const write = async (at) => {
    await writeFile(file, `${JSON.stringify({ copy: 1, at: 1_764_000_000_000 + at })}\n${entries.join("\n")}\n`)
    await store.capture({ harness: "claude", nativeId: "big", home: root, records: { roots: [{ name: "copy", path: root }], files: [file], databases: [] } })
  }
  await write(0)
  await sync.push("claude", "big")
  const firstBytes = remote.bytes
  const firstListed = listed
  const before = await folderBytes(storeFolder)
  let pushed = 0
  const started = performance.now()
  for (let at = 1; at <= WRITES; at++) {
    entries.push(JSON.stringify({ type: "text", text: prose(GROW) }))
    await write(at)
    if (online) pushed += (await sync.push("claude", "big")).versions
  }
  if (!online) pushed += (await sync.push("claude", "big")).versions
  const ms = performance.now() - started
  await store.close()
  // What a repack gives back, for the newest-only store, whose superseded versions left their chunks as candidates.
  const after = await folderBytes(storeFolder)
  const reopened = new RecordStore(storeFolder, new NativeStores(true, join(folder, "restored")), newestOnly ? { newestOnly: true } : {})
  const repack = await reopened.repack({ group: false })
  const stats = reopened.stats()
  await reopened.close()
  const db = new DatabaseSync(join(storeFolder, "records.sqlite"), { readOnly: true })
  const lists = db.prepare("SELECT coalesce(sum(length(chunks)), 0) AS n FROM versions").get().n
  db.close()
  await rm(folder, { recursive: true, force: true })
  return {
    mode: `${newestOnly ? "newest only" : "every version"}, ${online ? "online" : "offline"}`,
    "store grew (MB)": ((after - before) / 1e6).toFixed(2),
    "versions kept": stats.versions,
    "chunk lists kept (KB)": (lists / 1e3).toFixed(1),
    "chunks kept": stats.chunks,
    "repack dropped": repack.dropped,
    "versions pushed": pushed,
    "chunk bytes pushed (MB)": ((remote.bytes - firstBytes) / 1e6).toFixed(2),
    "chunk lists pushed (KB)": ((listed - firstListed) / 1e3).toFixed(1),
    "account versions": remote.versions.length,
    "ms a write": (ms / WRITES).toFixed(0),
  }
}

const rows = []
for (const online of [true, false]) for (const newestOnly of [false, true]) rows.push(await run(newestOnly, online))
console.log(`A ${MB} MB copy written ${WRITES} times, ${GROW} bytes added each`)
console.table(rows)
