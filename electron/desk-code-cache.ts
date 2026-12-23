import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { z } from "zod"

/**
 * The compiled code of builds the desk no longer loads, let go of when the build changes.
 *
 * Bundled desk windows keep V8 bytecode for every script they run (`Code Cache/js`, `docs/renderer-loading.md`). A
 * build names its scripts by their hash, so each update's scripts are new entries and the old ones are never read
 * again, and Chromium bounds the folder only by its own size limit: one Mac's held 115 MiB in 4,803 entries over two
 * weeks of builds, where one build's whole cache is about 4.25 MB.
 *
 * Chromium can't let go of one script's code: `clearCodeCaches({ urls })` drops the small entry naming it and leaves
 * its bytecode on disk under a key no address matches. So the whole cache goes, once, when a build first starts: its
 * own scripts are new and compile on this launch anyway, and they are written after it. A build is told by its
 * `index.html`, which names the hash of the desk's entry script and so changes with any script it loads.
 */

const MARKER = "desk-code-build.json"
const MarkerSchema = z.lazy(() => z.object({ build: z.string() }))

/** Lets go of every compiled script when the build at `dist` isn't the one `folder` last saw. `clear` is the session's `clearCodeCaches({})`. */
export async function retireOldDeskCode(dist: string, folder: string, clear: () => Promise<void>): Promise<"unchanged" | "cleared"> {
  const build = createHash("sha256").update(await readFile(join(dist, "index.html"))).digest("hex")
  const file = join(folder, MARKER)
  if (await seenBuild(file) === build) return "unchanged"
  await clear()
  await writeFileAtomically(file, JSON.stringify({ build }), { mode: 0o644 })
  return "cleared"
}

/** The build `file` records, or nothing when it's missing or unreadable: either way the cache counts as another build's. */
async function seenBuild(file: string): Promise<string | undefined> {
  try {
    return MarkerSchema.safeParse(JSON.parse(await readFile(file, "utf8"))).data?.build
  } catch {
    return undefined
  }
}
