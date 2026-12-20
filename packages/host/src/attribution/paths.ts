import { quietFolder } from "../base/quiet-folders.js"
import { within } from "../base/path-style.js"

/*
 * What the tracker never journals inside a tracked root: dependencies, build
 * output and copies of it kept beside it (`dist-old`), and tools' caches
 * (unless Git tracks the file, as an Electron app's `build/` icons), whether
 * or not `.gitignore` names them, and Git's own folder. What a turn's
 * footprint leaves out outside the roots is `footprint.ts`'s.
 */

/** Folders that are never a project's content, wherever they are. */
const NEVER = new Set(["node_modules", ".git", ".DS_Store", ".Trash"])
/** Tools' own caches inside a project. */
const CACHES = new Set([".cache", ".parcel-cache", ".svelte-kit", ".nuxt", ".vite", ".wrangler", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".gradle"])

/** Whether `path` (relative to its root, `/`-separated) is never tracked; `tracked` says Git tracks it. */
export function untrackable(path: string, tracked: boolean): boolean {
  const parts = path.split("/")
  if (parts.some((part) => NEVER.has(part))) return true
  return !tracked && parts.some((part) => quietFolder(part) || CACHES.has(part))
}

export { within }
