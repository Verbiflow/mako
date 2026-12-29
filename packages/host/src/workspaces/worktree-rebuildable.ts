import { matchesGlob } from "node:path"

/** Legacy checkpoint exclusions. Names help identify omissions but cannot prove the bytes can be recreated. */
export const REBUILDABLE = ["installed packages", "build output", "the recipe's install"] as const
export type Rebuildable = (typeof REBUILDABLE)[number]

/** Package folders an install makes again from a tracked lockfile, at any depth. */
const DEPENDENCY_FOLDERS = new Set(["node_modules"])
/** A build's own output folders, made again by building. */
const BUILD_FOLDERS = new Set(["dist", "dist-electron", "dist-browser-extension", ".next", ".nuxt", ".svelte-kit", "__pycache__", "DerivedData"])
/** Files a build or the system writes: compiled Python, TypeScript's build info, Finder's folder state. */
const BUILD_FILE = /(?:\.tsbuildinfo|\.pyc|\.pyo|^\.DS_Store)$/

/** Whether an older checkpoint would omit this ignored entry. Any match now keeps the checkout. */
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
