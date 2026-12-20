import { createHash } from "node:crypto"
import { setImmediate as nextTurn } from "node:timers/promises"
import { DatabaseSync } from "node:sqlite"
import { isDeepStrictEqual } from "node:util"
import { zstdDecompressSync } from "node:zlib"
import { RECORD_ASK_HASHES, RecordPulledSchema, currentVersions, recordChunks, versionChunks, type RecordBundle, type RecordRemote, type RecordUnit, type RecordVersion } from "@mako/protocol/records"
import { z } from "zod"
import { CopyHeaderSchema } from "./copy-reader.js"
import { checkStoredChunk } from "./record-chunks.js"
import type { ColdMark, RecordStore } from "./record-store.js"
import { RecordSync } from "./record-sync.js"
import { inSlices, SLICE_MS, type Steps } from "./slices.js"

type Session = { harness: string; nativeId: string }
type Check = () => boolean
const PageBodySchema = z.lazy(() => z.object({ body: z.string().nullable() }))

function requireCurrent(current: Check): void {
  if (!current()) throw new Error("The session or its backup owner changed.")
}

/**
 * A pull can split a unit between pages and can order units differently from the local store.
 * Keep just the digests in a temporary SQLite index. The sorted digest covers every version,
 * including overwritten and deleted bytes, without keeping a large session's keys in the heap.
 */
export class ColdManifest {
  readonly #db = new DatabaseSync("")
  readonly #insert: ReturnType<DatabaseSync["prepare"]>
  #count = 0

  constructor() {
    this.#db.exec("CREATE TABLE hashes (digest BLOB PRIMARY KEY) WITHOUT ROWID; BEGIN")
    this.#insert = this.#db.prepare("INSERT INTO hashes VALUES (?)")
  }

  add(unit: Pick<RecordUnit, "key" | "role" | "path" | "places">, version: RecordVersion): void {
    const hash = createHash("sha256").update(JSON.stringify([unit.key, unit.role, unit.path, unit.places,
      version.seq, version.kind, version.at, version.size, version.digest, version.tail, version.chunks,
      version.detail, version.writer, version.writerSource])).digest()
    this.#insert.run(hash)
    this.#count++
  }

  *digest(head: Pick<RecordBundle, "harness" | "nativeId" | "layout">): Steps<string> {
    if (!this.#count) throw new Error("There are no versions to recover.")
    const hash = createHash("sha256").update(JSON.stringify([head.harness, head.nativeId, head.layout]))
    let index = 0
    for (const row of this.#db.prepare("SELECT digest FROM hashes ORDER BY digest").iterate()) {
      if (!(row.digest instanceof Uint8Array)) throw new Error("Invalid version digest.")
      hash.update(row.digest)
      if (++index % 256 === 0) yield
    }
    return hash.digest("hex")
  }

  close(): void { this.#db.close() }
}

/** Read the bodies, including chunks this disk already holds. Existence in the remote index alone is insufficient. */
async function checkChunks(remote: RecordRemote, hashes: string[], current: Check, consume?: (bytes: Uint8Array) => void): Promise<void> {
  let until = performance.now() + SLICE_MS
  for (let at = 0; at < hashes.length;) {
    requireCurrent(current)
    const pack = await remote.readChunks(hashes.slice(at, at + Math.min(128, RECORD_ASK_HASHES)))
    if (!pack.length) throw new Error("The account lacks a chunk.")
    requireCurrent(current)
    for (const chunk of pack) {
      if (performance.now() >= until) {
        await nextTurn()
        requireCurrent(current)
        until = performance.now() + SLICE_MS
      }
      if (chunk.hash !== hashes[at++]) throw new Error("The account returned a different chunk.")
      const body = Buffer.from(chunk.body.buffer, chunk.body.byteOffset, chunk.body.byteLength)
      checkStoredChunk(Buffer.from(chunk.hash, "hex"), { ...chunk, body })
      consume?.(chunk.codec ? zstdDecompressSync(body) : body)
    }
  }
}

/** A copy needs a valid header for this exact session and capture and every chunk of its current version. */
export async function checkReading(remote: RecordRemote, { harness, nativeId }: Session, stamp: string, current: Check): Promise<void> {
  requireCurrent(current)
  const head = await remote.head?.(harness, nativeId)
  const unit = head?.units[0]
  const versions = unit && currentVersions(unit.versions)
  if (head?.units.length !== 1 || unit?.role !== "file" || !versions?.length || versions[0]?.kind !== "replace")
    throw new Error("The account has no current reading copy.")
  let header = ""
  let lines = 0
  let size = 0
  const decoder = new TextDecoder()
  for (const version of versions) {
    await checkChunks(remote, versionChunks(version), current, bytes => {
      size += bytes.length
      if (!lines) {
        const end = bytes.indexOf(10)
        header += decoder.decode(end < 0 ? bytes : bytes.subarray(0, end), { stream: end < 0 })
        if (header.length > 64 * 1024) throw new Error("The reading copy has no header.")
      }
      for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) lines++
    })
  }
  const copy = CopyHeaderSchema.parse(JSON.parse(header))
  const translator = "\n" + copy.translator
  const native = copy.stamp.slice(0, -translator.length)
  const recorded = stamp.split("\u001d").some(part => part === native || part.startsWith(native + "|") || part.startsWith(native + "\n"))
  if (!native || !copy.stamp.endsWith(translator) || !recorded || size !== versions.at(-1)?.size ||
      copy.harness !== harness || copy.nativeId !== nativeId || copy.total + 1 !== lines)
    throw new Error("The reading copy does not match the capture.")
}

function *addPage(manifest: ColdManifest, { units, marks }: RecordBundle): Steps<void> {
  let n = 0
  for (const unit of units) {
    if (!unit.versions.length || ((unit.role === "row" || unit.role === "schema") && !marks[unit.key.split("\t")[0]!]))
      throw new Error("The account lacks a complete capture.")
    for (const version of unit.versions) {
      manifest.add(unit, version)
      if (++n % 128 === 0) yield
    }
  }
}

/**
 * No remote writes. On recovery retain the checked pages only for this call. A truncated
 * or wrong-account answer must fail before any of its units enter the shared store.
 */
async function checkOriginals(remote: RecordRemote, { harness, nativeId }: Session, current: Check, pages?: DatabaseSync): Promise<string> {
  const manifest = new ColdManifest()
  try {
    let layout: RecordBundle["layout"] | undefined
    for (let after = 0; ;) {
      requireCurrent(current)
      const page = await remote.pull(harness, nativeId, after)
      if (!page || page.through <= after || !page.bundle.units.length || page.bundle.harness !== harness ||
          page.bundle.nativeId !== nativeId || (layout && !isDeepStrictEqual(layout, page.bundle.layout)))
        throw new Error("The account did not return the complete session.")
      layout = page.bundle.layout
      await inSlices(addPage(manifest, page.bundle), SLICE_MS, () => !current())
      if (pages) pages.prepare("INSERT INTO pages VALUES (?, ?)").run(after, JSON.stringify(page))
      else await checkChunks(remote, recordChunks(page.bundle.units.flatMap(unit => unit.versions)), current)
      if (!page.more) {
        pages?.prepare("INSERT INTO pages VALUES (?, NULL)").run(page.through)
        return await inSlices(manifest.digest(page.bundle), SLICE_MS, () => !current())
      }
      after = page.through
      await nextTurn()
    }
  } finally {
    manifest.close()
  }
}

export async function verifyCold(store: RecordStore, remote: RecordRemote, session: Session, current: Check): Promise<string> {
  const local = await inSlices(store.coldDigest(session.harness, session.nativeId, true), SLICE_MS, () => !current())
  if (local !== await checkOriginals(remote, session, current)) throw new Error("The account doesn't hold every version of these records.")
  return local
}

export async function recoverCold(store: RecordStore, remote: RecordRemote, mark: ColdMark, current: Check): Promise<void> {
  const { harness, nativeId } = mark
  const pages = new DatabaseSync("")
  try {
    pages.exec("CREATE TABLE pages (cursor INTEGER PRIMARY KEY, body TEXT)")
    const digest = await checkOriginals(remote, mark, current, pages)
    if (mark.stub && mark.stub.digest !== digest) throw new Error("The account's records differ from the verified copy.")
    const checked: RecordRemote = {
      ...remote,
      async pull(_harness, _nativeId, cursor) {
        requireCurrent(current)
        const { body } = PageBodySchema.parse(pages.prepare("SELECT body FROM pages WHERE cursor = ?").get(cursor))
        // A crash after the last page committed but before the capture did.
        if (body === null) return null
        return RecordPulledSchema.parse(JSON.parse(body))
      },
      async readChunks(hashes) {
        requireCurrent(current)
        const pack = await remote.readChunks(hashes)
        requireCurrent(current)
        if (pack.some((chunk, index) => chunk.hash !== hashes[index])) throw new Error("Unexpected recovery chunk.")
        return pack
      },
    }
    await new RecordSync(store, checked, { stream: true, describesStore: () => false }).pull(harness, nativeId)
    requireCurrent(current)
    // Older marks have no digest. Require the complete independent holdings list too.
    if (!mark.stub) {
      const held = new Map(Object.entries(store.holdings(harness, nativeId)))
      let after = ""
      for (;;) {
        requireCurrent(current)
        const page = await remote.holdings(harness, nativeId, after)
        for (const [key, head] of Object.entries(page.holdings)) {
          if (held.get(key) !== head) throw new Error("Incomplete session.")
          held.delete(key)
        }
        if (page.next === null) break
        if (!page.next || page.next === after || !Object.keys(page.holdings).length) throw new Error("Incomplete session.")
        after = page.next
      }
      if (held.size) throw new Error("Incomplete session.")
    }
    if (await inSlices(store.coldDigest(harness, nativeId), SLICE_MS, () => !current()) !== digest) throw new Error("The recovered session differs from the account.")
  } finally {
    pages.close()
  }
}

/**
 * When the background sweep may try each legacy cold mark again (`SessionCatalog.sweepCold`). A mark whose recovery
 * failed waits twice as long after each failure, from one sweep up to a day: the account that lacks a session today
 * mostly lacks it tomorrow, and retrying it every sweep only repeats the same reads and the same warning. A foreground
 * open never waits on this; a restart forgets it, so one try per mark follows each start.
 */
export class ColdRetries {
  readonly #failed = new Map<string, { failures: number; at: number }>()

  constructor(readonly firstMs: number, readonly longestMs: number) {}

  /** Whether the sweep may try this mark at `now`. */
  due(key: string, now: number): boolean {
    const failed = this.#failed.get(key)
    return !failed || now >= failed.at + this.waitMs(failed.failures)
  }

  /** Notes a failed try at `now`; how long the sweep now leaves the mark. */
  failed(key: string, now: number): number {
    const failures = (this.#failed.get(key)?.failures ?? 0) + 1
    this.#failed.set(key, { failures, at: now })
    return this.waitMs(failures)
  }

  recovered(key: string): void {
    this.#failed.delete(key)
  }

  private waitMs(failures: number): number {
    return Math.min(this.longestMs, this.firstMs * 2 ** Math.max(0, failures - 1))
  }
}
