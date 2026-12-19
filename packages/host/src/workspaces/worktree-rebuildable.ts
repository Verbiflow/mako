import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat, readdir } from "node:fs/promises"
import { join } from "node:path"

/**
 * Ignored folders and files every build or tool makes again: what goes with a retired worktree costs a build, never
 * work. On 2026-11-30, 83 of one Mac's 103 Thread worktrees held ignored files besides installed packages, nearly all
 * `dist`, `*.tsbuildinfo` and `__pycache__`, so retirement kept every one of them as if it held private files.
 */
const GENERATED_FOLDERS = new Set([
  "dist", "dist-electron", "dist-browser-extension", ".vite", ".vite-temp", ".next", ".nuxt", ".svelte-kit", ".turbo",
  ".parcel-cache", ".cache", "coverage", ".nyc_output", "target", "__pycache__", ".pytest_cache", ".mypy_cache",
  ".ruff_cache", ".tox", ".gradle", "DerivedData", ".build", ".swiftpm", ".venv", "venv",
])
const GENERATED_FILE = /(?:\.tsbuildinfo|\.pyc|\.pyo|^\.DS_Store)$/
/** Past this many files an ignored folder's copies aren't compared, and it keeps its worktree. */
const COMPARED_FILES = 2_000
const COMPARED_BYTES = 64 * 1024 ** 2

/** Whether `entry` (as `git ls-files --others --ignored --directory` names it) is a build's or tool's own output. */
export function generatedEntry(entry: string): boolean {
  const parts = entry.replace(/\/$/, "").split("/")
  const name = parts.at(-1) ?? ""
  if (parts.includes("node_modules")) return true
  if (entry.endsWith("/") && (GENERATED_FOLDERS.has(name) || name.endsWith(".egg-info"))) return true
  return !entry.endsWith("/") && GENERATED_FILE.test(name)
}

/**
 * Which of `files` (absolute) the repository already holds, byte for byte, as Git objects: a file once tracked and
 * ignored since (docs made private, say) is in the repository's history, wherever its worktree goes.
 */
export type HeldByRepository = (files: readonly string[]) => Promise<ReadonlySet<string>>

/**
 * The ignored entries of a worktree that only it holds: not a build's output, not a copy of the same bytes in the
 * main checkout it was made from (a `.env` the recipe carried in comes from there again), and not files the repository
 * already holds as objects (`held`). A folder is compared file by file, within bounds; past them, or unreadable, it is held.
 */
export async function privateIgnored(worktree: string, main: string, entries: readonly string[], held?: HeldByRepository): Promise<string[]> {
  const own: string[] = []
  const budget = { files: COMPARED_FILES, bytes: COMPARED_BYTES }
  for (const entry of entries) {
    if (generatedEntry(entry)) continue
    if (await sameInMain(join(worktree, entry), join(main, entry), budget).catch(() => false)) continue
    if (held && (await inRepository(join(worktree, entry), held).catch(() => false))) continue
    own.push(entry)
  }
  return own
}

/** Whether every file under `path` is one the repository holds; a link, or too many files, says no. */
async function inRepository(path: string, held: HeldByRepository): Promise<boolean> {
  const files: string[] = []
  const walk = async (at: string): Promise<boolean> => {
    const info = await lstat(at)
    if (info.isSymbolicLink()) return false
    if (info.isFile()) {
      files.push(at)
      return files.length <= COMPARED_FILES
    }
    if (!info.isDirectory()) return false
    for (const name of await readdir(at)) if (!(await walk(join(at, name)))) return false
    return true
  }
  if (!(await walk(path))) return false
  const found = await held(files)
  return files.every((file) => found.has(file))
}

async function sameInMain(copy: string, original: string, budget: { files: number; bytes: number }): Promise<boolean> {
  const [mine, theirs] = await Promise.all([lstat(copy), lstat(original).catch(() => null)])
  if (!theirs) return false
  if (mine.isSymbolicLink() || theirs.isSymbolicLink()) return false
  if (mine.isDirectory()) {
    if (!theirs.isDirectory()) return false
    for (const name of await readdir(copy)) {
      if (generatedEntry(`${name}/`) && (await lstat(join(copy, name))).isDirectory()) continue
      if (!(await sameInMain(join(copy, name), join(original, name), budget))) return false
    }
    return true
  }
  if (!mine.isFile() || !theirs.isFile() || mine.size !== theirs.size) return false
  budget.files -= 1
  budget.bytes -= mine.size
  if (budget.files < 0 || budget.bytes < 0) return false
  const [left, right] = await Promise.all([digest(copy), digest(original)])
  return left === right
}

function digest(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256")
    createReadStream(file).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")))
  })
}
