import { execFileSync } from "node:child_process"
import { makeIndexFixture } from "@mako/host/workspaces/index-fixture"
import { copyFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { copyGitIndex } from "@mako/host/workspaces/index-copy"
import { diskWriteReader, megabytes } from "./lib/process-disk-writes.ts"

/**
 * What a checkpoint's copy of a Git index writes: an index of `--mb` copied `--times` times into folders of their own,
 * as each turn's checkpoint copies it, by a plain copy and by `copyGitIndex`. It says the bytes the system counted this
 * process writing for each (Linux's `write_bytes`, macOS's dirtied file-backed memory, Windows's write transfer count).
 * On macOS the copy is a clone, which writes none of the index's data: it fails past `BUDGET` of the plain copy's bytes.
 *
 *   tsx scripts/bench-git-index-copy.ts [--mb 1.3] [--times 20] [--root <folder>]
 */
const BUDGET = 0.05
const { values } = parseArgs({ options: { mb: { type: "string", default: "1.3" }, times: { type: "string", default: "20" }, root: { type: "string" } } })
const parent = values.root ?? process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir()
const sampler = await mkdtemp(join(parent, "mako-index-sampler-"))

/** Bytes this process has written, by the system's count; undefined where it doesn't say. */
function writtenReader(): (() => number) | undefined {
  if (process.platform === "win32")
    return () => Number(execFileSync("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${process.pid}').WriteTransferCount`], { encoding: "utf8" }).trim())
  const read = diskWriteReader(sampler)
  return read && (() => read([process.pid]).get(process.pid) ?? 0)
}

const { path: root, index } = await makeIndexFixture(parent, Math.round(Number(values.mb) * 1024 * 1024),
  values.root || !process.env.MAKO_THREAD_SCRATCH_DIR ? undefined : process.env.MAKO_THREAD_ID)
try {
  const written = writtenReader()
  const times = Number(values.times)
  const measure = async (name: string, copy: (from: string, to: string) => Promise<void>) => {
    const before = written?.()
    const started = performance.now()
    for (let at = 0; at < times; at++) await copy(index, join(root, `${name}-${at}`))
    const ms = (performance.now() - started) / times
    return { msEach: Math.round(ms * 100) / 100, mbEach: written && before !== undefined ? megabytes((written() - before) / times) : null }
  }
  const plain = await measure("plain", copyFile)
  const kept = await measure("kept", copyGitIndex)
  const fails = process.platform === "darwin" && plain.mbEach !== null && kept.mbEach !== null && kept.mbEach > plain.mbEach * BUDGET
  console.log(JSON.stringify({ platform: process.platform, indexMb: Number(values.mb), times, plain, copyGitIndex: kept, budget: process.platform === "darwin" ? `${BUDGET * 100}% of a plain copy` : "none (no clone here)" }))
  if (fails) {
    console.error(`FAIL: a Git index copy wrote ${kept.mbEach} MB of a ${values.mb} MB index, past ${BUDGET * 100}% of a plain copy's ${plain.mbEach} MB`)
    process.exitCode = 1
  }
} finally {
  await rm(sampler, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
}
