import { matchesGlob } from "node:path"

/**
 * Why an ignored entry of a worktree may go with it: an install or a build makes it again from what's tracked, and
 * nothing else. On 2026-11-30, 83 of one Mac's 103 Thread worktrees held ignored files besides installed packages,
 * nearly all `dist`, `*.tsbuildinfo` and `__pycache__`.
 *
 * The list is explicit, and nothing else is left out: caches that take a long run to fill (`.cache`, `.turbo`,
 * `target`), virtual environments, `.env` files, local databases, notes and recordings stay with the worktree or in
 * its checkpoint, even when the main checkout holds the same bytes today. When unsure, keep it.
 */
export const REBUILDABLE = ["installed packages", "build output", "the recipe's install"] as const
export type Rebuildable = (typeof REBUILDABLE)[number]

/** Package folders an install makes again from a tracked lockfile, at any depth. */
const DEPENDENCY_FOLDERS = new Set(["node_modules"])
/** A build's own output folders, made again by building. */
const BUILD_FOLDERS = new Set(["dist", "dist-electron", "dist-browser-extension", ".next", ".nuxt", ".svelte-kit", "__pycache__", "DerivedData"])
/** Files a build or the system writes: compiled Python, TypeScript's build info, Finder's folder state. */
const BUILD_FILE = /(?:\.tsbuildinfo|\.pyc|\.pyo|^\.DS_Store)$/

/**
 * Why `entry` (as `git ls-files --others --ignored --directory` names it) is made again by an install or a build;
 * undefined when it isn't provably, and it's kept. `outputs`: the recipe's install steps' outputs, as globs.
 */
export function rebuildable(entry: string, outputs: readonly string[] = []): Rebuildable | undefined {
  const path = entry.replace(/\/$/, "")
  const parts = path.split("/")
  const name = parts.at(-1) ?? ""
  if (parts.some((part) => DEPENDENCY_FOLDERS.has(part))) return "installed packages"
  if (entry.endsWith("/") && (BUILD_FOLDERS.has(name) || name.endsWith(".egg-info"))) return "build output"
  if (!entry.endsWith("/") && BUILD_FILE.test(name)) return "build output"
  if (outputs.some((glob) => matchesGlob(path, glob.replace(/\/$/, "")))) return "the recipe's install"
  return undefined
}

/** Whether `entry` is a build's or an install's own output (`rebuildable`). */
export function generatedEntry(entry: string): boolean {
  return rebuildable(entry) !== undefined
}

/** The ignored entries of a worktree that must be kept: every one an install or a build doesn't make again. */
export function keptIgnored(entries: readonly string[], outputs: readonly string[] = []): string[] {
  return entries.filter((entry) => rebuildable(entry, outputs) === undefined)
}
