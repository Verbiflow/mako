import { windowsHelperLines } from "../base/windows-helper.js"

/**
 * Every open file's path from one `lsof -nP -F0n` read: the paths retention, the cold pass, scratch, app data and Done
 * build output keep a folder for while anything has a file open in it. Throws when the answer can't be read whole.
 *
 * The host's own handles count like any other's. Under Electron's Node, `node:fs` opens any `.asar` a read meets and
 * keeps it open for the life of the process, so one look into a checkout's `node_modules/electron` once held that
 * checkout in use by Mako itself, for good (2026-12-26: 71 GB of Done Threads' build output). That is fixed where the
 * reads are (`base/physical-files.ts`), not here: lsof can't tell such a handle from a read the host is making that
 * moment (a transfer of scratch, an artifact it uploads), and leaving it out would let a pass remove a folder in use.
 */
export function openFilePaths(stdout: string): string[] {
  const paths: string[] = []
  let processKnown = false
  for (const raw of stdout.split("\0")) {
    const field = raw.replace(/^\n/, "")
    if (/^p[1-9]\d*$/.test(field)) processKnown = true
    else if (field.startsWith("n") && processKnown) {
      if (field.startsWith("n/")) paths.push(field.slice(1).replace(/ \(deleted\)$/, ""))
    } else if (field.startsWith("f") && field !== "fNOFD") continue
    else if (field.trim()) throw new Error("Open-file inspection was incomplete.")
  }
  return paths
}

/** A scoped answer only covers the requested tree. A global answer can serve a whole preview. */
export type OpenFiles = ((root: string) => Promise<string[]>) & { scoped?: boolean }

export function previewFiles(read: OpenFiles, filter?: (files: string[]) => Promise<string[]>): OpenFiles {
  if (read.scoped) return read
  let snapshot: Promise<string[]> | undefined
  return root => snapshot ??= read(root).then(filter)
}

export async function windowsTreeFiles(root: string, run = windowsHelperLines): Promise<string[]> {
  const reply = await run(["tree-use", root])
  if (reply?.length === 2 && reply[1] === "done") {
    if (reply[0] === "held") return [root]
    if (reply[0] === "clear") return []
  }
  throw new Error("Open-file inspection was incomplete.")
}
