import { createHash, randomUUID } from "node:crypto"
import type { BigIntStats } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { diskFiles } from "../base/physical-files.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"

const { lstat, mkdir, writeFile } = diskFiles
export const INDEX_PREFIX = "mako-index-copy-"
export const INDEX_NOTE = "index.owner.json"
export const IndexOwner = z.lazy(() => z.object({
  version: z.literal(1), thread: ThreadIdSchema, generation: z.uuidv4(), pid: z.number().int().positive().max(2147483647),
  root: z.string(), folder: z.string(), bytes: z.number().int().positive().max(16 * 1024 * 1024),
}).strict())

export function fixtureIdentity(info: BigIntStats): string {
  return [info.dev, info.ino, info.birthtimeNs].join("/")
}

// A receipt alone cannot establish that a file is disposable. Reproduce the benchmark's
// incompressible sample independently, including when the producer died between copies.
export function indexSample(generation: string, bytes: number): Buffer {
  return createHash("shake256", { outputLength: bytes }).update(generation).digest()
}

export async function makeIndexFixture(parent: string, bytes: number, thread?: string) {
  const generation = randomUUID(), path = join(parent, INDEX_PREFIX + generation)
  const sample = indexSample(generation, bytes)
  await mkdir(path, { mode: 0o700 })
  if (thread) {
    const root = fixtureIdentity(await lstat(parent, { bigint: true }))
    const folder = fixtureIdentity(await lstat(path, { bigint: true }))
    const owner = { version: 1, thread, generation, pid: process.pid, root, folder, bytes }
    await writeFile(join(path, INDEX_NOTE), JSON.stringify(owner), { flag: "wx", mode: 0o600 })
  }
  await writeFile(join(path, "index"), sample, { flag: "wx", mode: 0o600 })
  return { path, index: join(path, "index") }
}
