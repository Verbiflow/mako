import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import type { Entry } from "@mako/sessions"
import { ViewCache } from "../packages/sessions/src/view-cache.ts"
import { diskWriteReader, megabytes } from "./lib/process-disk-writes.ts"

/**
 * What continuing a growing session's view costs: a large view, then one entry added at a time, each continued from
 * ten entries back, as a live turn is. It says the view's size, the time each continuation took and the bytes the
 * system counted this process writing for it (Linux's `write_bytes`, macOS's dirtied file-backed memory, Windows's
 * write transfer count), and the files the views folder holds after.
 *
 *   node --import tsx scripts/bench-view-continuation.ts [--mb 96] [--times 30] [--root <folder>]
 */
const { values } = parseArgs({ options: { mb: { type: "string", default: "96" }, times: { type: "string", default: "30" }, root: { type: "string" } } })
const root = mkdtempSync(join(values.root ?? process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-view-continuation-"))

/** Bytes this process has written, by the system's count; undefined where it doesn't say. */
function writtenReader(): (() => number) | undefined {
  if (process.platform === "win32") {
    return () => Number(execFileSync("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${process.pid}').WriteTransferCount`], { encoding: "utf8" }).trim())
  }
  const read = diskWriteReader(join(root, "sampler"))
  return read && (() => read([process.pid]).get(process.pid) ?? 0)
}

const percentile = (values: number[], at: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))] ?? 0

try {
  const written = writtenReader()
  const folder = join(root, "views")
  const path = join(root, "session.jsonl")
  const views = new ViewCache(folder, () => "build")
  const ref = { harness: "fixture", nativeId: "one", path, bytes: 1, mtimeMs: 1 }
  const entry = (id: number): Entry => ({ type: "user", id: `e${id}`, text: randomBytes(2_250).toString("base64") })
  const entries = Array.from({ length: Math.round((Number(values.mb) * 1024 * 1024) / 3_100) }, (_, index) => entry(index))
  const resume = (at: number) => ({ byte: 0, entry: at, seal: { identity: "", from: 0, to: 0, sha256: "" } })
  await views.write(path, { bytes: 1, mtimeMs: 1 }, { ref, entries, resume: resume(entries.length - 10) }, 50)
  const size = () => readdirSync(folder).filter((name) => !name.startsWith("unread")).reduce((sum, name) => sum + statSync(join(folder, name)).size, 0)
  const viewBytes = size()
  const ms: number[] = []
  const bytes: number[] = []
  for (let grown = 2; grown < 2 + Number(values.times); grown++) {
    entries.push(entry(entries.length))
    const at = entries.length - 10
    const before = written?.()
    const started = performance.now()
    const view = await views.continued(path, { bytes: grown, mtimeMs: 1 }, async (from) => ({ ref, checkpoint: grown, entries: entries.slice(from.entry), resume: resume(at) }))
    ms.push(performance.now() - started)
    if (written && before !== undefined) bytes.push(written() - before)
    if (view?.total !== entries.length) throw new Error("a continuation didn't hold what a whole decode would")
  }
  views.close()
  const report = {
    platform: process.platform,
    viewMb: megabytes(viewBytes),
    continuations: ms.length,
    msMedian: Math.round(percentile(ms, 0.5) * 10) / 10,
    msP90: Math.round(percentile(ms, 0.9) * 10) / 10,
    writtenMbMedian: bytes.length ? megabytes(percentile(bytes, 0.5)) : null,
    writtenMbTotal: bytes.length ? megabytes(bytes.reduce((sum, value) => sum + value, 0)) : null,
    folderMbAfter: megabytes(size()),
    filesAfter: readdirSync(folder).length,
  }
  console.log(JSON.stringify(report))
} finally {
  rmSync(root, { recursive: true, force: true })
}
