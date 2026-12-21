/**
 * What bringing a rewind store under its budget costs the host's thread: a store shaped like a heavy user's
 * (`makeRewindWorld`), its real budget, catalog and settlement reader, and real removals. Nothing outside its scratch
 * folder is read.
 *
 *   npm run bench:rewind-eviction -- --records 8000 --journals 800 --passes 6 [--above]
 *
 * `--above` adds conversations in the folders above every worktree: one running in the home folder, some with a question
 * open in the project's top folder.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { Git } from "@mako/git"
import { SnapshotSettlementReader } from "@mako/host/conversations/live-journal"
import { WorkspaceSnapshots } from "@mako/host/workspaces/snapshots"
import { makeRewindWorld } from "./lib/rewind-world"

const { values } = parseArgs({ options: { records: { type: "string", default: "8000" }, journals: { type: "string", default: "800" }, passes: { type: "string", default: "6" }, above: { type: "boolean", default: false } } })
const root = realpathSync(mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR || tmpdir(), "mako-bench-rewind-")))
const git = new Git()
let store: WorkspaceSnapshots | undefined
try {
  makeRewindWorld(root, { records: Number(values.records), journals: Number(values.journals), bytes: 1_370_000, deadGroups: 7_500, above: values.above, newest: Date.now() - 60 * 60_000 })
  store = new WorkspaceSnapshots(git, join(root, "workspace-snapshots"))
  const reader = new SnapshotSettlementReader(join(root, "conversations"))
  store.followSettlement(() => reader.read())
  for (let pass = 1; pass <= Number(values.passes); pass++) {
    const cpu = process.cpuUsage(), started = performance.now()
    let last = started, held = 0
    const timer = setInterval(() => {
      const now = performance.now()
      held = Math.max(held, now - last - 2)
      last = now
    }, 2)
    const report = await store.budget.run()
    clearInterval(timer)
    held = Math.max(held, performance.now() - last - 2)
    const used = process.cpuUsage(cpu), gone = report.entries.filter((row) => row.removed)
    console.log(`pass ${pass}: ${Math.round(performance.now() - started)} ms wall, ${Math.round((used.user + used.system) / 1000)} ms CPU, thread held ${Math.round(held)} ms at most; ${gone.length} removed, ${(gone.reduce((sum, row) => sum + row.bytes, 0) / 1e6).toFixed(0)} MB, ${(report.remainingBytes / 1e9).toFixed(2)} GB left of ${(report.settings.maxBytes / 1e9).toFixed(2)}`)
  }
} finally {
  store?.close()
  git.close()
  rmSync(root, { recursive: true, force: true })
}
