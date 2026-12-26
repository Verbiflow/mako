/**
 * Every open file's path from one `lsof -nP -F0n` read: the paths retention, the cold pass, scratch, app data and Done
 * build output keep a folder for while anything has a file open in it. Throws when the answer can't be read whole.
 *
 * The host's own handles on Electron archives (`.asar`) are left out. Under Electron's Node, `node:fs` opens any archive
 * a read meets and keeps it open for the life of the process, so one look into a checkout's `node_modules/electron`
 * once held that checkout in use by Mako itself, for good (2026-12-26: 71 GB of Done Threads' build output). Walks read
 * through `base/physical-files.ts` so they open none; this catches any read that still does. Only archives: anything
 * else the host has open, a file it writes in a Thread's data, still keeps its folder.
 */
export function openFilePaths(stdout: string, host: number = process.pid): string[] {
  const paths: string[] = []
  let processKnown = false, own = false
  for (const raw of stdout.split("\0")) {
    const field = raw.replace(/^\n/, "")
    if (/^p[1-9]\d*$/.test(field)) {
      processKnown = true
      own = Number(field.slice(1)) === host
    } else if (field.startsWith("n") && processKnown) {
      if (!field.startsWith("n/")) continue
      const path = field.slice(1).replace(/ \(deleted\)$/, "")
      if (own && path.toLowerCase().endsWith(".asar")) continue
      paths.push(path)
    } else if (field.startsWith("f") && field !== "fNOFD") continue
    else if (field.trim()) throw new Error("Open-file inspection was incomplete.")
  }
  return paths
}
