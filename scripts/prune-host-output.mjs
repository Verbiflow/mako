import { readdir, access, rm } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { bundledOutputs } from "./build-preload.mjs"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

/**
 * TypeScript retains outputs of deleted sources, so this removes a compiled `.js` or `.d.ts` whose `.ts` is gone. It
 * prunes only what the compiler owns. A file another build step writes into the same folders (the overlay and live
 * video pages esbuild bundles into `dist-electron`, `bundledOutputs` in `build-preload.mjs`) has no source of its own
 * there, and a partial build such as `npm run build:control-runtime` must never take it away from the step that made it.
 */
export async function pruneCompilerOutput({ root: base = root, keep = bundledOutputs(base) } = {}) {
  const kept = new Set(keep.map((path) => relative(base, resolve(base, path))))
  const removed = []
  async function prune(sourceRoot, outputRoot, folder = "") {
    const output = join(base, outputRoot, folder)
    const entries = await readdir(output, { withFileTypes: true }).catch(error => {
      if (error.code === "ENOENT") return []
      throw error
    })
    for (const entry of entries) {
      const path = join(folder, entry.name)
      // The packaged main process's bundle is scripts/bundle-main.mjs's, not the compiler's.
      if (outputRoot === "dist-electron" && path === "main") continue
      if (kept.has(join(outputRoot, path))) continue
      if (entry.isDirectory()) await prune(sourceRoot, outputRoot, path)
      else if (entry.isFile() && /(?:\.js|\.d\.ts)(?:\.map)?$/.test(entry.name)) {
        const source = join(base, sourceRoot, path.replace(/(?:\.js|\.d\.ts)(?:\.map)?$/, ".ts"))
        try { await access(source) }
        catch (error) {
          if (error.code !== "ENOENT") throw error
          await rm(join(base, outputRoot, path))
          removed.push(`${outputRoot}/${path}`)
        }
      }
    }
    // A folder whose sources all moved away is left empty; it goes with them.
    if (folder && !(await readdir(output).catch(() => [""])).length) await rm(output, { recursive: true })
  }
  await prune("electron", "dist-electron")
  for (const name of ["lazy", "control", "control-runtime", "host"])
    await prune(`packages/${name}/src`, `packages/${name}/dist`)
  return removed
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  for (const path of await pruneCompilerOutput()) console.log(`Removed obsolete compiler output: ${path}`)
