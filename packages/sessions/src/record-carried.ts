import { createHash } from "node:crypto"
import { mkdir, readFile, readdir, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"
import type { SessionRecords } from "./harness-records.js"

/**
 * The transcripts each session was given. A session another harness's
 * history continued in reads that history from a transcript folder (the
 * transcript and its payload files) its first turn names. Those files are
 * the session's own, as its records are: they are captured with it into the
 * record store, held whatever happens to the folder, and written back where
 * the turn names them when the session is restored. Before, 83% of the
 * bundles native sessions pointed to were gone.
 *
 * The host notes a folder once the session it opened has its native id
 * (`noteCarried`); capture adds the folder's files to the session's records
 * (`withCarried`) under a root of their own, named for where the folder's
 * parent lies, so two profiles' transcript folders never share a key.
 */
const CARRIED = "carried"
const IndexSchema = z.lazy(() => z.object({ folders: z.array(z.string()) }))

/** Where the record store keeps which transcript folders a session was given. */
export function carriedIndexPath(records: string, harness: string, nativeId: string): string {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(harness)) throw new Error("Invalid harness for a carried folder index")
  return join(records, CARRIED, harness, `${createHash("sha256").update(nativeId).digest("hex").slice(0, 32)}.json`)
}

/** The transcript folders a session was given, in the order it was given them. */
export async function carriedFolders(records: string, harness: string, nativeId: string): Promise<string[]> {
  const text = await readFile(carriedIndexPath(records, harness, nativeId), "utf8").catch(() => null)
  return text === null ? [] : IndexSchema.catch({ folders: [] }).parse(JSON.parse(text)).folders
}

/** Notes that a session was given the transcript folder `folder`; idempotent, and written whole by a rename. */
export async function noteCarried(records: string, harness: string, nativeId: string, folder: string): Promise<void> {
  await noteCarriedFolders(records, harness, nativeId, [folder])
}

/** A restore can return more than one transcript. Record all the folders in
 * one publication, preserving notes for transcripts given on this host. */
export async function noteCarriedFolders(records: string, harness: string, nativeId: string, added: Iterable<string>): Promise<void> {
  const path = carriedIndexPath(records, harness, nativeId)
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return null
  })
  const folders = new Set(text === null ? [] : IndexSchema.parse(JSON.parse(text)).folders)
  const previous = folders.size
  for (const folder of added) folders.add(folder)
  if (folders.size === previous) return
  await mkdir(dirname(path), { recursive: true })
  await writeFileAtomically(path, JSON.stringify({ folders: [...folders] }))
}

/** What capture takes from a noted folder. A private restore supplies its placement alone. */
export interface CarriedFolder {
  /** The folder's parent: the root its files are keyed under. */
  root: string
  /** A private restore retains the original unit names across homes. */
  restoredRoot?: string
  folder: string
  files: { path: string; bytes: number; mtimeMs: number }[]
}

export async function carriedFiles(records: string, harness: string, nativeId: string): Promise<CarriedFolder[]> {
  const found: CarriedFolder[] = []
  for (const folder of await carriedFolders(records, harness, nativeId)) {
    const root = dirname(folder)
    const name = basename(root)
    if (isCarriedRoot(name) && root === privateCarriedRoot(records, name)) {
      // The store already holds these units. Do not scan a recovered
      // folder for new files or capture a second copy of its payloads.
      found.push({ root, restoredRoot: name, folder, files: [] })
      continue
    }
    const files = await listed(folder)
    // A folder already gone keeps what the store took of it; nothing new to take.
    if (files.length) found.push({ root, folder, files })
  }
  return found
}

/** The session's records with the transcripts it was given, each folder's parent a root named for its place. */
export function withCarried(records: SessionRecords, carried: readonly CarriedFolder[]): SessionRecords {
  if (!carried.length) return records
  // If an original returns, its own placement supersedes the private copy.
  const roots = new Map(carried.filter(folder => !folder.restoredRoot).map(({ root }) => [root, carriedRoot(root)]))
  const originals = new Set(roots.values())
  for (const { root, restoredRoot } of carried) if (restoredRoot && !originals.has(restoredRoot)) roots.set(root, restoredRoot)
  return {
    ...records,
    roots: [...records.roots, ...[...roots].map(([path, name]) => ({ name, path }))],
    files: [...records.files, ...carried.flatMap(({ files }) => files.map(({ path }) => path))],
  }
}

/** What a session's carried files add to its stamp: each file's name, size and time, so a new or grown transcript is taken again. */
export function carriedStamp(carried: readonly CarriedFolder[]): string {
  return carried.flatMap(({ files }) => files.map(({ path, bytes, mtimeMs }) => `${path}\0${bytes}\0${mtimeMs}`)).join("\n")
}

/** Only roots made by withCarried have this spelling. The hash identifies
 * the original folder, and cannot tell a different host where it was. */
export function isCarriedRoot(name: string): boolean {
  return /^mako-carried@[0-9a-f]{8}$/.test(name)
}

export function privateCarriedRoot(records: string, name: string): string {
  if (!isCarriedRoot(name)) throw new Error("Invalid carried record root")
  return join(records, "carried-files", name)
}

export function carriedRoot(path: string): string {
  return `mako-carried@${createHash("sha256").update(path).digest("hex").slice(0, 8)}`
}

async function listed(folder: string): Promise<CarriedFolder["files"]> {
  const out: CarriedFolder["files"] = []
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
      const path = join(at, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) {
        const info = await stat(path).catch(() => null)
        if (info) out.push({ path, bytes: info.size, mtimeMs: info.mtimeMs })
      }
    }
  }
  await walk(folder)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}
