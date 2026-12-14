import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, readdir, stat, statfs, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { decodeChunkPack, encodeChunkPack, RecordBundleSchema, RECORD_PACK_BYTES, type PackedChunk, type RecordRemote } from "@mako/protocol/records"
import type { RecordsLink } from "./record-sync.js"

/** The catalog runs in another process. A local link names only a private directory under its own record root. */
export const MOVE_RECORD_BASE = "mako-move://local"
export const MOVE_TEMP_BYTES = 512 * 1024 ** 2
export const MOVE_TEMP_FILES = 32_768
export const MOVE_LIMIT_MESSAGE = `A move can stage up to ${MOVE_TEMP_BYTES / 1024 ** 2} MiB across ${MOVE_TEMP_FILES} files. Push large commits first or keep this Thread here.`
export const moveFolder = (root: string, id: string) => {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid move scope.")
  return join(root, "moving", id)
}

const sessionKey = (harness: string, native: string) => createHash("sha256").update(JSON.stringify([harness, native])).digest("hex")

/**
 * A single sender appends RecordSync's immutable pages. The host transfers the directory with the checkout
 * before asking the receiving catalog to pull. Neither daemon opens a socket or accepts a caller's file path.
 */
export function moveRecords(root: string, link: RecordsLink): RecordRemote {
  const folder = join(moveFolder(root, link.id), "required")
  const chunk = (hash: string) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid record hash.")
    return join(folder, hash + ".pack")
  }
  const page = (key: string, index: number) => join(folder, key + "." + index)
  const pages = new Map<string, number>()
  let bytes = 0
  let count = 0
  const opening = async () => {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    for (const file of await readdir(folder)) {
      count++
      bytes += (await stat(join(folder, file))).size
      const [key, number] = file.split(".")
      if (key && number && /^\d+$/.test(number)) pages.set(key, Math.max(pages.get(key) ?? 0, Number(number)))
    }
  }
  let ready: Promise<void> | undefined
  const save = async (file: string, data: Uint8Array) => {
    await (ready ??= opening())
    bytes += data.length
    if (++count > MOVE_TEMP_FILES || bytes > MOVE_TEMP_BYTES) throw new Error(MOVE_LIMIT_MESSAGE)
    const { bavail, bsize } = await statfs(folder)
    if (bavail * bsize < data.length + 64 * 1024 ** 2) throw new Error("Free space on the sending device before moving this Thread.")
    await writeFile(file, data, { flag: "wx", mode: 0o600 })
  }
  const missing = async (hashes: string[]) => hashes.filter(hash => !existsSync(chunk(hash)))
  const putChunks = async (chunks: PackedChunk[]) => {
    let taken = 0
    for (const entry of chunks) {
      const file = chunk(entry.hash)
      if (existsSync(file)) continue
      await save(file, encodeChunkPack([entry]))
      taken++
    }
    return { taken }
  }
  const push: RecordRemote["push"] = async bundle => {
    await (ready ??= opening())
    const key = sessionKey(bundle.harness, bundle.nativeId)
    const through = (pages.get(key) ?? 0) + 1
    await save(page(key, through), Buffer.from(JSON.stringify(bundle)))
    pages.set(key, through)
    return { ok: true, versions: bundle.units.reduce((sum, unit) => sum + unit.versions.length, 0), held: 0, through }
  }
  return {
    id: link.id, missing, putChunks, push,
    async pushWith(bundle, chunks) {
      await putChunks(chunks)
      return push(bundle)
    },
    async pull(harness, nativeId, after) {
      const key = sessionKey(harness, nativeId)
      const through = after + 1
      const file = page(key, through)
      if (!existsSync(file)) return null
      if ((await stat(file)).size > RECORD_PACK_BYTES) throw new Error("Oversized move record page.")
      const bundle = RecordBundleSchema.parse(JSON.parse(await readFile(file, "utf8")))
      if (bundle.harness !== harness || bundle.nativeId !== nativeId) throw new Error("Move records name another Session.")
      return { bundle, through, more: existsSync(page(key, through + 1)) }
    },
    async readChunks(hashes) {
      const chunks: PackedChunk[] = []
      let size = 0
      for (const hash of hashes) {
        const file = chunk(hash)
        if ((await stat(file)).size > 128 * 1024) throw new Error("Oversized move record chunk.")
        const pack = decodeChunkPack(await readFile(file))
        const entry = pack[0]
        if (pack.length !== 1 || entry?.hash !== hash) throw new Error("Damaged move record chunk.")
        chunks.push(entry)
        size += entry.body.length
        if (size >= 1024 ** 2) break
      }
      return chunks
    },
    async holdings() { throw new Error("A temporary move has only one writer.") },
    async sessions() { throw new Error("A temporary move names its Sessions explicitly.") },
  }
}
