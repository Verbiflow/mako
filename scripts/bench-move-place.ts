import assert from "node:assert/strict"
import fs, { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { performance } from "node:perf_hooks"
import { setImmediate as nextTurn } from "node:timers/promises"
import type { Actor } from "@mako/host/contracts/thread-identity"
import { ThreadStore } from "@mako/host/threads/store"

/**
 * How long a move's place check (`ThreadStore.assertMovePlace`) takes on a device with as many worktree rows as the
 * person's (about 300 on 2026-12-20), most of whose folders are gone, as retired Fins' are, and how many times it asks
 * the file system to resolve a path. Readiness asks it for every Thread at work every 30 s, so each call is a hold.
 * `--check` fails unless the median call is under `--budget-ms` and a call resolves only the paths it was asked about.
 *
 *   npx tsx scripts/bench-move-place.ts [-- --rows 300] [--gone 200] [--rounds 50] [--check] [--budget-ms 1]
 */
const { values } = parseArgs({
  options: {
    rows: { type: "string", default: "300" },
    gone: { type: "string", default: "200" },
    rounds: { type: "string", default: "50" },
    check: { type: "boolean", default: false },
    "budget-ms": { type: "string", default: "1" },
  },
})
const rows = Number(values.rows)
const gone = Number(values.gone)
const rounds = Number(values.rounds)
const budgetMs = Number(values["budget-ms"])

// A scratch folder under the system's temporary folder: on macOS that's a symlink, so every path resolves as a real one does.
const root = mkdtempSync(join(tmpdir(), "mako-move-place-"))
const migration: Actor = { kind: "service", name: "migration" }
const native = fs.realpathSync.native
let resolved = 0
// SAFETY: the wrapper takes and returns what `realpathSync.native` does, and only counts the call before passing it on.
fs.realpathSync.native = ((path: fs.PathLike, options?: fs.EncodingOption) => {
  resolved += 1
  return native(path, options)
}) as typeof fs.realpathSync.native
try {
  // Opened as the host opens it: another process's commits are looked for once a turn of the loop.
  const store = new ThreadStore(join(root, "threads.sqlite"), { versionPerTurn: true })
  const threads: string[] = []
  for (let at = 0; at < rows; at += 1) {
    const placed = store.registerJournal({ conversationId: randomUUID(), createdAt: Date.now(), bindings: [], harness: "codex" }, migration)
    // A gone worktree sits deep below folders that are gone too, so resolving it walks up through each.
    const path = at < gone ? join(root, "retired", `fin-${at}`, "repo", "worktree") : join(root, "worktrees", `fin-${at}`)
    if (at >= gone) mkdirSync(path, { recursive: true })
    store.attachWorktree({ path, thread: placed.thread, repoRoot: join(root, "repo"), project: join(root, "repo"), branch: `fin-${at}`, base: "main" })
    threads.push(placed.thread)
  }
  const asked = threads.at(-1)!
  const own = store.worktrees().find(row => row.thread === asked)!.path
  // One call warms what a store keeps between calls, as the host's first readiness round does.
  store.assertMovePlace(asked, [own])
  const times: number[] = []
  let calls = 0
  resolved = 0
  for (let round = 0; round < rounds; round += 1) {
    // Each readiness round runs in a turn of its own.
    await nextTurn()
    const began = performance.now()
    store.assertMovePlace(asked, [own])
    times.push(performance.now() - began)
    calls += 1
  }
  const perCall = resolved / calls
  times.sort((a, b) => a - b)
  const p50 = times[Math.floor(times.length / 2)]!
  const p90 = times[Math.floor(times.length * 0.9)]!
  const max = times.at(-1)!
  const ms = (value: number) => Number(value.toFixed(3))
  console.log(JSON.stringify({ rows, gone, rounds, p50Ms: ms(p50), p90Ms: ms(p90), maxMs: ms(max), realpathPerCall: perCall }))
  if (values.check) {
    assert.ok(p50 < budgetMs, `a move's place check takes ${p50.toFixed(3)} ms with ${rows} worktree rows, over ${budgetMs} ms`)
    assert.ok(perCall <= 1, `a move's place check resolved ${perCall} paths a call: only the one it was asked about may be`)
  }
  store.close()
} finally {
  fs.realpathSync.native = native
  rmSync(root, { recursive: true, force: true })
}
