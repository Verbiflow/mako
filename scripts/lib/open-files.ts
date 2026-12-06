import { execFileSync } from "node:child_process"
import { readdirSync, readlinkSync } from "node:fs"

/** The paths process `pid` holds open, one for each descriptor: `/proc` on Linux, `lsof` on a Mac. */
export function openFiles(pid: number | string = process.pid): string[] {
  const names: string[] = []
  if (process.platform === "linux") {
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      try { names.push(readlinkSync(`/proc/${pid}/fd/${fd}`)) } catch { /* Closed while listed. */ }
    }
    return names
  }
  const listed = execFileSync("lsof", ["-n", "-P", "-p", String(pid), "-Fn"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  // `-Fn` names each descriptor's file on its `n` line, and the process's text and mapped files too: only numbered ones count.
  let descriptor = false
  for (const line of listed.split("\n")) {
    if (line.startsWith("f")) descriptor = /^f\d+$/.test(line)
    else if (line.startsWith("n") && descriptor) names.push(line.slice(1))
  }
  return names
}

/** Descriptors process `pid` holds on files under `folder` (a Mac names `/tmp` and `/var` paths under `/private`). */
export function openFilesUnder(folder: string, pid: number | string = process.pid): string[] {
  const bare = folder.replace(/^\/private/, "")
  return openFiles(pid).filter((name) => name.replace(/^\/private/, "").startsWith(`${bare}/`))
}
