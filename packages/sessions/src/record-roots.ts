import { createHash } from "node:crypto"
import { lstat } from "node:fs/promises"
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path"
import { carriedIndexPath, isCarriedRoot, privateCarriedRoot } from "./record-carried.js"
import { STREAMS_ROOT, makoRecords, streamsRoot } from "./record-streams.js"
import { makoUserRoot } from "./mako-root.js"
import { sessionPathBelow } from "./linked-paths.js"
import type { RecordRoot } from "./harness-records.js"

/**
 * The record store names a path by the root it lies under and the path
 * below that root (`codex:sessions/2026/10/01/rollout-….jsonl`), never by
 * the machine's home or the root's own location. So a session kept under
 * `XDG_DATA_HOME` or `GROK_HOME` elsewhere, or on a machine with another
 * home or another operating system, has the same units.
 */

const ROOT_NAME = /^[a-z][a-z0-9-]*(?:@[0-9a-f]{8})?$/

/** A root for a folder beyond a harness's usual one, told apart by its path. */
export function extraRoot(name: string, path: string): RecordRoot {
  return { name: `${name}@${createHash("sha256").update(path).digest("hex").slice(0, 8)}`, path }
}

/** Refuses roots a key couldn't be made from: an unnamed or relative one, or two under one name. */
export function checkRoots(roots: readonly RecordRoot[]): void {
  const names = new Set<string>()
  for (const root of roots) {
    if (!ROOT_NAME.test(root.name)) throw new Error(`The record root name ${JSON.stringify(root.name)} isn't a lowercase name`)
    if (!isAbsolute(root.path)) throw new Error(`The record root ${root.name} is at ${root.path}, which isn't absolute`)
    if (names.has(root.name)) throw new Error(`Two record roots are named ${root.name}`)
    names.add(root.name)
  }
}

/** `path` as the store names it, under the deepest root holding it. */
export function qualify(roots: readonly RecordRoot[], path: string): string {
  let best: { root: RecordRoot; below: string } | undefined
  for (const root of roots) {
    const below = relative(root.path, path)
    if (!below || below === ".." || below.startsWith(`..${sep}`) || isAbsolute(below)) continue
    if (!best || root.path.length > best.root.path.length) best = { root, below }
  }
  if (!best) throw new Error(`${path} lies outside every folder the harness keeps records in (${roots.map((root) => root.path).join(", ") || "none"})`)
  return `${best.root.name}:${best.below.split(sep).join("/")}`
}

/** A qualified path's root name and the path below it, which must stay inside the root. */
export function splitQualified(qualified: string) {
  const colon = qualified.indexOf(":")
  const root = qualified.slice(0, colon)
  const below = qualified.slice(colon + 1)
  const parts = below.split("/")
  if (colon < 1 || !ROOT_NAME.test(root) || !below || isAbsolute(below) || (sep === "\\" && below.includes("\\")) || parts.some((part) => part === ".." || part === "." || part === ""))
    throw new Error(`${qualified} isn't a path inside a record root`)
  return { root, below }
}

/** The absolute path of `qualified` where each root is at `folders`. */
export function placeIn(folders: ReadonlyMap<string, string>, qualified: string): string {
  const { root, below } = splitQualified(qualified)
  const folder = folders.get(root)
  if (folder === undefined) throw new Error(`No folder is known for the record root ${root}`)
  return join(folder, ...below.split("/"))
}

export function rootFolders(roots: readonly RecordRoot[]): Map<string, string> {
  return new Map(roots.map((root) => [root.name, root.path]))
}

/** Read the source with its own path rules, including when a Windows
 * layout reaches a Unix store. A relative root must never resolve via cwd. */
function belowHome(home: string, path: string): string | undefined {
  const origin = home.startsWith("/") ? posix : win32
  if (home.startsWith("/") !== path.startsWith("/") || !origin.isAbsolute(home) || !origin.isAbsolute(path)) return
  const relativePath = origin.relative(home, path)
  const below = relativePath.split(origin.sep).join("/")
  if (below === ".." || below.startsWith("../") || origin.isAbsolute(relativePath) || below.includes("\\")) return
  return below
}

/** Keep an additional root relative to the home in the receiving layout.
 * An external folder stays external, even if its old absolute path happens
 * to fall inside the next machine's home. */
export function rebaseRoot(from: string, path: string, home: string): string {
  if (from === home) return path
  const below = belowHome(from, path)
  if (below !== undefined) return (home.startsWith("/") ? posix : win32).join(home, below)
  if (belowHome(home, path) !== undefined) throw new Error("An external record root would fall inside another home")
  return path
}

/**
 * Where a session's roots go in a destination: as the destination names
 * them, else at the same place under the destination's home when the source
 * kept the root under its own home. A root kept elsewhere, which the
 * destination doesn't name, requires an explicit placement unless it is
 * one of Mako's own streams or carried transcripts.
 *
 * A path a session's records name may have been written in another home than
 * the one its layout says: a session that went to a cloud machine and back has
 * rows the machine wrote, naming its home (`/home/node/.codex/…`), under the
 * device's layout, which the cloud keeps from the session's first arrival. A
 * root under its home is known in any home by its place there (`.codex`), so a
 * path naming it in another home goes to the destination's root too.
 */
export class RootPlaces {
  readonly folders = new Map<string, string>()
  readonly privateCarried = new Set<string>()
  /** Roots that have no place in the destination, with why. */
  readonly missing: { root: string; reason: string }[] = []
  private readonly moves: { from: string; to: string }[] = []
  /** Each root kept under its home, by its place there (`.codex`), and where it goes: found in any home. */
  private readonly homed: { below: string; to: string }[] = []

  private readonly records: string
  private readonly recordsBoundary: string
  private readonly boundaries = new Map<string, string>()

  constructor(source: { home: string; roots: ReadonlyMap<string, string> }, destination: { home: string; roots?: readonly RecordRoot[]; recordsPath?: string }) {
    checkRoots(destination.roots ?? [])
    const standard = makoRecords(makoUserRoot(destination.home))
    this.records = destination.recordsPath ?? standard
    if (!isAbsolute(destination.home) || !isAbsolute(this.records)) throw new Error("A restore needs absolute destination folders")
    this.recordsBoundary = this.records === standard ? destination.home : this.records
    const named = rootFolders(destination.roots ?? [])
    // A recapture under another home can give the same relative context
    // folder a second hash. Never put two profiles' units in one folder.
    const contexts = new Map<string, number>()
    for (const [name, from] of source.roots) {
      if (!isCarriedRoot(name)) continue
      const below = belowHome(source.home, from)
      if (below) contexts.set(below, (contexts.get(below) ?? 0) + 1)
    }
    // Layouts can arrive from another OS. Interpret the source before joining on this machine.
    const origin = source.home.startsWith("/") ? posix : win32
    for (const [name, from] of source.roots) {
      const below = belowHome(source.home, from)
      const context = isCarriedRoot(name)
      const underHome = below !== undefined && name !== STREAMS_ROOT &&
        (!context || (this.records === standard && contexts.get(below) === 1 && /(^|\/)conversations\/context$/.test(below)))
      const to = named.get(name) ?? (underHome ? join(destination.home, below) : this.ownFolder(name))
      if (context && underHome) this.boundaries.set(name, destination.home)
      if (to === undefined) {
        this.missing.push({ root: name, reason: `The session's ${name} records were kept at ${from}, outside its home ${source.home}, and the restore names no folder for them` })
        continue
      }
      this.folders.set(name, to)
      if (to !== from) this.moves.push({ from: from.split(origin.sep).join("/"), to })
      if (below !== undefined && below !== "") this.homed.push({ below, to })
    }
    // A root the destination names has its place there, whether or not the session's layout kept it.
    for (const [name, path] of named) {
      this.folders.set(name, path)
      this.boundaries.set(name, belowHome(destination.home, path) !== undefined ? destination.home : path)
    }
    this.moves.sort((left, right) => right.from.length - left.from.length)
    this.homed.sort((left, right) => right.below.length - left.below.length)
  }

  /** Old layouts can predate the first launch stream or transcript. Only
   * Mako's own files have a destination independent of the source layout.
   * Keep different profiles apart even when the bundle names the same file. */
  private ownFolder(root: string): string | undefined {
    if (root === STREAMS_ROOT) return streamsRoot(this.records)
    if (isCarriedRoot(root)) return privateCarriedRoot(this.records, root)
    return undefined
  }

  async prepareCarriedIndex(harness: string, nativeId: string): Promise<void> {
    await this.checkLinks(carriedIndexPath(this.records, harness, nativeId), this.recordsBoundary)
  }

  async prepareMakoFile(qualified: string): Promise<void> {
    const { root, below } = splitQualified(qualified)
    if (!this.folders.has(root)) {
      const own = this.ownFolder(root)
      if (own) this.folders.set(root, own)
    }
    const target = this.place(qualified)
    if (isCarriedRoot(root)) {
      const privateRoot = privateCarriedRoot(this.records, root)
      if (this.folders.get(root) === privateRoot) this.privateCarried.add(join(privateRoot, below.split("/")[0]!))
    }
    await this.checkLinks(target, this.boundaries.get(root) ?? this.recordsBoundary)
  }

  private async checkLinks(target: string, folder: string): Promise<void> {
    // A lexical child can still reach another profile through a symlink.
    // Check both encodings before comparison, including dangling links.
    const boundary = resolve(folder)
    let path = dirname(target)
    const paths = [target, target + ".zst"]
    while (path !== boundary) {
      if (path === dirname(path)) throw new Error("A restored file would be outside its record folder")
      paths.push(path)
      path = dirname(path)
    }
    paths.push(boundary)
    for (const candidate of paths.reverse()) {
      const info = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
        return null
      })
      if (!info && candidate !== target && candidate !== target + ".zst") return
      if (info?.isSymbolicLink() || (info?.isFile() && info.nlink > 1))
        throw new Error("A link would redirect the record file")
    }
  }

  place(qualified: string): string {
    return placeIn(this.folders, qualified)
  }

  /** A path into the source's own records, as it is in the destination; any other value is left as it is. */
  moved(value: string): string {
    const path = value.startsWith("/") ? value : win32.isAbsolute(value) ? value.replaceAll("\\", "/") : undefined
    if (!path || (sep === "\\" && path.includes("\\"))) return value
    for (const { from, to } of this.moves) {
      if (path === from) return to
      const suffix = sessionPathBelow(from, path, "/")
      if (suffix) return join(to, suffix)
    }
    // Written in another home: the root's place under it, after an absolute home.
    for (const { below, to } of this.homed) {
      const at = path.indexOf("/" + below)
      if (at <= 0) continue
      const root = path.slice(0, at + 1 + below.length)
      if (path === root) return to
      const suffix = sessionPathBelow(root, path, "/")
      if (suffix) return join(to, suffix)
    }
    return value
  }

  /** Whether a value naming a path may read otherwise in the destination: always, while any root has a place under its home. */
  get moving(): boolean {
    return this.moves.length > 0 || this.homed.length > 0
  }
}
