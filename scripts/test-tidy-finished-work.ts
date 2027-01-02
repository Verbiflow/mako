import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { reviewFinishedWork, quietHours, type ReviewInput } from "@mako/host/workspaces/tidy-finished-work"

const root = await mkdtemp(join(tmpdir(), "tidy-evaluation-"))
try {
  const hour = 3_600_000
  assert.deepEqual([0, 1, 3, 7, 60].map(quietHours), [6, 8, 24, 56, 72])
  const now = Date.UTC(2026, 11, 29)
  const row = (thread: string, age: number) => ({ thread, stamp: thread + "-1", activity: now - age * hour })
  const rows = [row("new", 1), row("confirmed", 26), row("incomplete", 27), row("ambiguous", 28)]
  let reads = 0
  let calls = 0
  const pending = new Set<string>()
  const suggestions: string[] = []
  const input: ReviewInput<typeof rows[number]> = {
    file: join(root, "review.json"), now, days: 3, idle: () => true,
    candidates: () => rows.filter(row => !pending.has(row.stamp)),
    evidence: async candidate => {
      reads++
      if (candidate.thread === "confirmed") return { objective: "Fix the build", latest: "That fixed it.", reply: "Great." }
      if (candidate.thread === "incomplete") return null
      return { objective: "Explain the build failure", latest: "Why did it fail?", reply: "The import pointed at the wrong file." }
    },
    suggest: (candidate, reason) => { pending.add(candidate.stamp); suggestions.push(candidate.thread + "/" + reason); return true },
    model: async () => ({
      id: "openai/gpt-5-mini",
      complete: async request => {
        calls++
        assert.match(request.prompt, /Explain the build failure/)
        assert.doesNotMatch(request.prompt, /Fix the build|ambiguous/)
        return JSON.stringify({ verdicts: ["answer"] })
      },
    }),
  }
  const order: string[] = []
  await reviewFinishedWork({
    ...input, file: join(root, "ranked.json"), sizes: new Map([["incomplete", 50], ["new", 100]]),
    evidence: async candidate => { order.push(candidate.thread); return null },
  })
  assert.equal(order[0], "incomplete")
  assert.ok(!order.includes("new"), "size never waives quiet time")
  assert.equal(suggestions.length, 0, "size never supplies completion evidence")
  assert.equal(await reviewFinishedWork({ ...input, idle: () => false }), undefined)
  assert.equal(reads, 0)
  assert.equal((await reviewFinishedWork(input))?.proposals, 2)
  assert.deepEqual(suggestions, ["confirmed/2", "ambiguous/0"])
  assert.equal(await reviewFinishedWork({ ...input, now: now + hour }), undefined)
  assert.deepEqual([calls, reads], [1, 3])
  assert.doesNotMatch(await readFile(input.file, "utf8"), /build|import/)
  rows[3]!.stamp = "updated"
  const costly = { ...input, model: async () => ({ id: "unknown", complete: async () => { throw Error("unpriced call") } }) }
  assert.equal(await reviewFinishedWork(costly), undefined)
  const unpricedReads = reads
  assert.equal(await reviewFinishedWork(costly), undefined)
  assert.equal(reads, unpricedReads)
  const malicious = { ...input, model: async () => ({ id: "openai/gpt-5-mini", complete: async () => '{"verdicts":["delete"]}' }) }
  assert.equal((await reviewFinishedWork(malicious))?.proposals, 0)
  assert.equal(await reviewFinishedWork(input), undefined)
  assert.equal(suggestions.length, 2)
  pending.delete("confirmed-1")
  assert.equal((await reviewFinishedWork(input))?.proposals, 1)
  assert.equal(calls, 1, "a snoozed suggestion reuses the previous result")
  console.log("Previous review reused. Changed activity reevaluated. No model call while busy, unchanged or unpriced.")

  const backlog = Array.from({ length: 80 }, (_, i) => row("work-" + i, 24 + i))
  const read: string[] = []
  let attempts = 0
  const bounded: typeof input = {
    ...input,
    file: join(root, "backlog.json"),
    candidates: () => backlog.filter(row => !pending.has(row.stamp)),
    evidence: async target => {
      read.push(target.thread)
      return { objective: "Fix the bug", latest: "Verify it", reply: "Regression passed on the patched build." }
    },
    model: async onUsage => ({
      id: "openai/gpt-5-mini",
      complete: async request => {
        attempts++
        assert.equal(request.maxOutputTokens, 256)
        assert.ok(Buffer.byteLength(request.prompt) <= 8000)
        onUsage({ input: 250, output: 20, cacheRead: 0, cacheWrite: 0 })
        return JSON.stringify({ verdicts: ["verified", "keep", "keep", "verified"] })
      },
    }),
  }
  for (let i = 0; i < 4; i++) {
    const result = await reviewFinishedWork(bounded)
    assert.equal(result?.proposals, 2)
    assert.equal(result?.usage?.tokens, 270)
    assert.ok(result?.usage?.usd && result.usage.usd < 0.01)
  }
  assert.deepEqual(read.slice(0, 4), ["work-0", "work-79", "work-1", "work-78"])
  const reasons: string[] = []
  assert.equal(await reviewFinishedWork({ ...bounded, deferred: reason => reasons.push(reason) }), undefined)
  assert.match(reasons[0] ?? "", /four model reviews/)
  assert.equal(attempts, 4)
  assert.equal((await reviewFinishedWork({ ...bounded, now: now + 24 * hour }))?.proposals, 2)
  assert.equal(attempts, 5)
  console.log("80 quiet Threads. One four-item batch per call, 16 reviews in 24 hours, oldest and newest first.")
  const uncertain = { ...bounded, file: join(root, "uncertain.json"), candidates: () => backlog.slice(0, 2),
    model: async () => ({ id: "openai/gpt-5-mini", complete: async () => { throw Error("connection lost") } }) }
  await assert.rejects(reviewFinishedWork(uncertain), /connection lost/)
  assert.equal(await reviewFinishedWork(uncertain), undefined)
  console.log("A call with an unknown outcome was not repeated after restart.")
} finally {
  await rm(root, { recursive: true, force: true })
}
