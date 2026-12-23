import { mkdtemp, rm } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { threadArchiveKey } from "@mako/host/contracts/thread-lifecycle"
import { ThreadArchives } from "@mako/host/threads/archives"

/**
 * What asking whether conversations are archived costs the host's loop: `npm run bench:archive-asks`.
 *
 * A walk of every Fin's questions (`fin-questions`, `fin-rows`) asks the archive about each conversation, again and
 * again in one go: a 10-Fin load run made ~2 million asks, and each read `PRAGMA data_version` and parsed it, 3.9 s of
 * the host's thread. The world here is an archive of `--archived` keys asked `--asks` times in each of `--stretches`
 * stretches of synchronous work, as walks are. It prints one JSON line and exits 1 when that takes over `--budget-ms`
 * at the median.
 */
const { values } = parseArgs({
  options: {
    archived: { type: "string", default: "2000" },
    asks: { type: "string", default: "20000" },
    stretches: { type: "string", default: "50" },
    runs: { type: "string", default: "5" },
    "budget-ms": { type: "string", default: "300" },
  },
})
const root = await mkdtemp(join(tmpdir(), "mako-bench-archive-asks-"))
const archives = new ThreadArchives(join(root, "archives.sqlite"))
try {
  for (let index = 0; index < Number(values.archived); index++) {
    const target = { kind: "live", id: randomUUID() } as const
    archives.set({ id: randomUUID(), target, archived: true }, [threadArchiveKey(target)])
  }
  const times: number[] = []
  for (let run = 0; run < Number(values.runs); run++) {
    const start = performance.now()
    for (let stretch = 0; stretch < Number(values.stretches); stretch++) {
      for (let ask = 0; ask < Number(values.asks); ask++) archives.hidden()
      await new Promise((resolve) => setImmediate(resolve))
    }
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  const median = times[Math.floor(times.length / 2)] ?? 0
  const budget = Number(values["budget-ms"])
  console.log(JSON.stringify({ archived: Number(values.archived), asks: Number(values.asks) * Number(values.stretches), stretches: Number(values.stretches), medianMs: Number(median.toFixed(1)), maxMs: Number((times.at(-1) ?? 0).toFixed(1)), budgetMs: budget }))
  if (median > budget) {
    console.error(`${Number(values.asks) * Number(values.stretches)} archive asks took ${median.toFixed(0)} ms at the median, over the ${budget} ms budget`)
    process.exitCode = 1
  }
} finally {
  archives.close()
  await rm(root, { recursive: true, force: true })
}
