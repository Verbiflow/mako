import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { createHash } from "node:crypto"
import { mkdir, readFile, readdir, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { CopyManifestSchema, type CopyManifest, type CopyStore } from "./copy-reader.js"

/**
 * What a Mac keeps of the copies it read (`CopyStore`), in a folder: each Session's manifest a JSON file by its key's
 * hash, each chunk's plain bytes a file by its hash. Written to a temporary name and renamed, so a read never meets
 * half a file; one that fails to read is a chunk to fetch again.
 */
export class FolderCopyStore implements CopyStore {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = folder
  }

  async manifest(key: string): Promise<CopyManifest | undefined> {
    return (await this.#readManifest(this.#manifestFile(key)))?.manifest
  }

  async keepManifest(key: string, manifest: CopyManifest): Promise<void> {
    await this.#write(this.#manifestFile(key), Buffer.from(JSON.stringify({ key, manifest })))
  }

  async manifests(): Promise<Array<[string, CopyManifest]>> {
    const folder = join(this.#folder, "manifests")
    const names = await readdir(folder).catch(() => [])
    const read = await Promise.all(names.filter((name) => name.endsWith(".json")).map((name) => this.#readManifest(join(folder, name))))
    return read.flatMap((each): Array<[string, CopyManifest]> => (each ? [[each.key, each.manifest]] : []))
  }

  async chunks(hashes: readonly string[]): Promise<Map<string, Uint8Array>> {
    const found = new Map<string, Uint8Array>()
    await Promise.all(
      [...new Set(hashes)].map(async (hash) => {
        const bytes = await readFile(this.#chunkFile(hash)).catch(() => null)
        if (bytes) found.set(hash, bytes)
      })
    )
    return found
  }

  async keepChunks(chunks: ReadonlyMap<string, Uint8Array>): Promise<void> {
    await Promise.all([...chunks].map(([hash, bytes]) => this.#write(this.#chunkFile(hash), bytes)))
  }

  async forget(keys: readonly string[], chunks: readonly string[]): Promise<void> {
    await Promise.all(keys.map(key => rm(this.#manifestFile(key), { force: true })))
    // A replacement can retire thousands of chunks. Leave room for foreground reads.
    for (let start = 0; start < chunks.length; start += 64) {
      await Promise.all(chunks.slice(start, start + 64).map(hash => rm(this.#chunkFile(hash), { force: true })))
    }
  }

  #manifestFile(key: string): string {
    return join(this.#folder, "manifests", `${createHash("sha1").update(key).digest("hex")}.json`)
  }

  #chunkFile(hash: string): string {
    return join(this.#folder, "chunks", hash.slice(0, 2), hash)
  }

  async #readManifest(file: string): Promise<{ key: string; manifest: CopyManifest } | undefined> {
    const text = await readFile(file, "utf8").catch(() => null)
    if (!text) return undefined
    try {
      return KeptManifestSchema.parse(JSON.parse(text))
    } catch {
      return undefined
    }
  }

  async #write(file: string, bytes: Uint8Array): Promise<void> {
    await mkdir(dirname(file), { recursive: true })
    await writeFileAtomically(file, bytes)
  }
}

const KeptManifestSchema = z.lazy(() => z.object({ key: z.string(), manifest: CopyManifestSchema }))
