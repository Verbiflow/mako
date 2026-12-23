import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { DatabaseSync } from "node:sqlite"
import { WorktreeThreadState } from "@mako/host/conversations/worktree-thread-state"
import { SessionMemory } from "@mako/host/threads/session-memory"
import { ThreadStore } from "@mako/host/threads/store"
import type { ThreadId } from "@mako/host/contracts/thread-identity"

/**
 * What one look at every Thread's quiet costs the host's loop: `npm run bench:thread-quiet`.
 *
 * The passes that retire Thread scratch and take cold Threads' records and worktrees to the account ask each Thread
 * when it went quiet (`WorktreeThreadState.quietSince`), which looks for each of its conversations' journals under
 * every host's data root the session ledger lists. The ledger keeps a row for every host that ever started on the
 * machine: a person's Mac listed 651 data roots, 648 of them deleted test and fixture hosts, beside 965 journals, and
 * that look was on the stack for a third of the host's profiled holds. The world here is that: `--threads` Threads of
 * `--per-thread` conversations each, their journals under this host's data root, and `--dead-hosts` hosts in the
 * ledger whose data roots are gone. It prints one JSON line and exits 1 when a pass over every Thread is over
 * `--budget-ms`.
 */
const { values } = parseArgs({
  options: {
    threads: { type: "string", default: "650" },
    "per-thread": { type: "string", default: "2" },
    "dead-hosts": { type: "string", default: "650" },
    runs: { type: "string", default: "5" },
    "budget-ms": { type: "string", default: "100" },
  },
})
const threadCount = Number(values.threads)
const perThread = Number(values["per-thread"])
const deadHosts = Number(values["dead-hosts"])

const root = mkdtempSync(join(tmpdir(), "mako-thread-quiet-"))
try {
  const dataRoot = join(root, "data")
  const journals = join(dataRoot, "conversations")
  mkdirSync(journals, { recursive: true })
  const launch = (data: string) => ({ dataRoot: data, executable: process.execPath, args: [], cwd: root, profile: "default" })
  const memory = new SessionMemory(join(root, "session-memory.sqlite"), { pid: process.pid, startedAt: Date.now(), socket: join(root, "host.sock"), launch: launch(dataRoot), label: "this host" })
  // Hosts that started once and whose data roots were deleted since, as test and fixture hosts' are.
  const ledger = new DatabaseSync(memory.path)
  const insert = ledger.prepare("INSERT INTO runtime_hosts (socket, launch) VALUES (?, ?)")
  for (let at = 0; at < deadHosts; at++) insert.run(join(root, `gone-${at}.sock`), JSON.stringify(launch(join(root, "gone", String(at)))))
  ledger.close()

  // Each Thread's conversations, each in its own Session, registered as the host registers a journal it finds.
  const store = new ThreadStore(join(root, "threads.sqlite"))
  const actor = { kind: "service", name: "catalog" } as const
  const threads: ThreadId[] = []
  for (let thread = 0; thread < threadCount; thread++) {
    const facts = (at: number) => {
      const conversationId = `conversation-${thread}-${at}`
      writeFileSync(join(journals, `${conversationId}.sqlite`), "")
      return { conversationId, createdAt: 1, harness: "codex", bindings: [] }
    }
    const placed = store.registerJournal(facts(0), actor)
    for (let at = 1; at < perThread; at++) {
      const { session } = store.createSession({ operationId: randomUUID(), thread: placed.thread, actor })
      store.registerJournal({ ...facts(at), session }, actor)
    }
    threads.push(placed.thread)
  }
  const state = new WorktreeThreadState({ store, dataRoot, memory, journal: () => ({ finished: true, at: 1 }) })
  const pass = () => {
    let quiet = 0
    for (const thread of threads) if (state.quietSince(thread) !== undefined) quiet++
    return quiet
  }
  pass()
  const times: number[] = []
  let quiet = 0
  for (let at = 0; at < Number(values.runs); at++) {
    const started = performance.now()
    quiet = pass()
    times.push(performance.now() - started)
  }
  memory.close()
  store.close()
  times.sort((left, right) => left - right)
  const median = times[Math.floor(times.length / 2)]!
  const budget = Number(values["budget-ms"])
  console.log(JSON.stringify({ threads: threadCount, journals: threadCount * perThread, deadHosts, quiet, medianMs: Number(median.toFixed(1)), maxMs: Number(times.at(-1)!.toFixed(1)), budgetMs: budget }))
  if (quiet !== threadCount) throw new Error(`${quiet} of ${threadCount} Threads read as quiet; every one should`)
  if (median > budget) {
    console.error(`a pass over every Thread took ${median.toFixed(0)} ms at the median, over its ${budget} ms budget`)
    process.exitCode = 1
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
