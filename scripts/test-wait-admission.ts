import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TurnWaitInput } from "@mako/host/contracts/thread-tools"
import { WaitRuns } from "@mako/host/workspaces/wait-runs"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = mkdtempSync(join(tmpdir(), "wait-admission-"))
let reads = 0
let starts = 0
class StubRuns extends WaitRuns {
  override async start() { return { job: `job-${++starts}` } }
  override async syntax() { return undefined }
  override async commandOf() { return undefined }
  override async ended() { return { code: 0, log: "log", ms: 1, output: "ok" } }
  override async stop() {}
}
const runs = new StubRuns({ root, environment: async () => undefined })
const world = new AgentsWorld({
  root, saysMode: true, script: async () => "ok", waitRuns: () => runs,
  readPull: async () => { reads++; return null },
})
try {
  const { caller, conversation } = await world.apex("claude", "full")
  await world.settle()
  const wait = (input: TurnWaitInput) => world.agents.turnWait(caller, input)
  const pull = { pull: "owner/repo#2", until: "checks" } as const
  const run = { run: "marker" }
  const invalid: TurnWaitInput[] = [
    { on: [pull, { pull: "https://example.com/Owner/Repo/pull/2", until: "merge" }, run] },
    { on: Array.from({ length: 17 }, (_, i) => ({ pull: `#${i + 1}` })) },
    { on: [pull, run, { job: "gone" }] },
    { on: [pull, run, { passes: " " }] },
    { on: [pull, run, run] },
    { on: [pull, run], seconds: 0 },
    { on: [pull, run], at: "invalid" },
  ]
  for (const input of invalid) {
    const answer = await wait({ description: "Proof", ...input })
    assert.ok("refused" in answer)
    assert.deepEqual({ reads, starts }, { reads: 0, starts: 0 })
  }
  await wait({ description: "Keep this", seconds: 3600 })
  assert.ok("refused" in await wait({ action: "cancel", on: [run], seconds: 2 }))
  assert.ok(world.store.armedTurnWaitOf(conversation))
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
