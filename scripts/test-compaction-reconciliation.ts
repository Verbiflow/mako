import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { COMPACTION_CONFIRMATION_MS } from "@mako/host/contracts/recovery"
import { compactionWorld } from "./lib/compaction-world.ts"

async function until(why: string, check: () => boolean) {
  const end = performance.now() + 3_000
  while (!check()) { assert.ok(performance.now() < end, why); await new Promise(resolve => setTimeout(resolve, 5)) }
}
for (const name of ["deadline", "late", "retry-deadline", "automatic", "automatic-loop", "stop", "unreadable", "holder", "late-close", "late-read", "late-replaced", "source-change", "stop-read", "archive-read", "late-start", "close-open-unknown", "said-read"] as const) {
  if (process.argv.some(arg => arg.startsWith("--case=")) && !process.argv.includes(`--case=${name}`)) continue
  const root = mkdtempSync(join(tmpdir(), "mako-compact-reconcile-"))
  const barrier = Promise.withResolvers<void>()
  let entered = false, inspections = 0, reading = false
  const world = compactionWorld(root, { closing: async () => { if (name === "late-close" && !entered) { entered = true; await barrier.promise } },
    inspect: async () => name === "holder" ? { kind: "held", by: "scripted independent executor" }
      : { kind: "available", checkpoint: name === "source-change" ? String(++inspections) : "scripted", strategy: "same-session" },
    automatic: name.startsWith("automatic"), history: async page => {
      if (["late-read", "stop-read", "archive-read", "late-start"].includes(name) && !entered) { entered = true; await barrier.promise }
      // A block the old session said as its record is read waits for its batch: the merge it would land after waits too.
      if (name === "said-read" && reading && !entered) {
        entered = true
        world.owner["records"].get(world.id)!.updates.push({ kind: "text", id: "said", text: "Said as its record was read" })
      }
      return name === "unreadable" ? null : page
    }, starting: async () => {
      if (name === "automatic-loop" && world.launches.length === 2) world.control.failPrompt = true
      if (name === "late-start" && world.launches.length === 2) { entered = true; await barrier.promise }
    } })
  const { owner, id, calls } = world
  try {
    await world.start()
    const originalBinding = owner.snapshot(id)!.control!.activeBindingId
    const queued = randomUUID()
    if (name.startsWith("automatic")) {
      world.control.failPrompt = true
      owner.submit(id, queued, "work accepted before a terminal context failure")
      await until("automatic-only terminal failure creates a successor", () => world.launches.length === 2)
      await until("the discovery turn settles", () => owner.snapshot(id)!.requests.some(request => request.continues?.requestId === queued && request.status === (name === "automatic-loop" ? "failed" : "completed")))
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(world.launches.length, 2, "a failed automatic recovery turn cannot manufacture a fresh-session loop")
      assert.equal(calls.length, 0, "an automatic-only harness never gets a manual compact")
      assert.equal(world.prompts.filter(prompt => prompt.text.includes("work accepted before a terminal context failure")).length, 1)
    } else {
      await owner.act(id, { kind: "compact", id: randomUUID() })
      owner.submit(id, queued, "queued once, in order")
      if (name === "retry-deadline") { world.fail(calls[0]!); await until("one retry", () => calls.length === 2) }
      const call = calls.at(-1)!
      world.result(call, { kind: "uncertain", reason: "Scripted reply lost" })
      await until("uncertainty owns a durable reconciliation episode", () => owner.snapshot(id)!.control!.compactionRecovery?.state.kind === "reconcile")
      const snapshot = owner.snapshot(id)!
      const recovery = snapshot.control!.compactionRecovery!
      assert.equal(world.launches.length, 1, "no replacement before the persisted deadline")
      if (name === "close-open-unknown") {
        await owner.close(id)
        assert.equal(owner.snapshot(id)!.requests.find(request => request.id === queued)?.status, "queued")
        owner.submit(id, randomUUID(), "new words explicitly reopen")
        assert.equal(owner.snapshot(id)!.control!.compactionRecovery?.state.kind, "reconcile", "reopening an unknown compact still requires source reconciliation")
      }
      if (name === "late") {
        world.result(call, { kind: "completed" })
        await until("late native success drains the queue", () => owner.snapshot(id)!.requests.find(request => request.id === queued)?.status === "completed")
        assert.equal(world.launches.length, 1)
      } else if (name === "stop") {
        await owner.cancel(id)
        world.result(call, { kind: "completed" })
        assert.equal(owner.snapshot(id)!.control!.compactionRecovery?.state.kind, "withdrawn")
        assert.equal(owner.snapshot(id)!.requests.find(request => request.id === queued)?.pause, "stop")
      } else {
        mock.timers.enable({ apis: ["Date"], now: recovery.state.kind === "reconcile" ? recovery.state.deadline + 1 : recovery.createdAt + COMPACTION_CONFIRMATION_MS + 1 })
        reading = true
        await owner.wakeDue(Date.now())
        await owner.wakeDue(Date.now())
        if (["late-close", "late-read", "stop-read", "archive-read", "late-start"].includes(name)) {
          await until("reconciliation waits at its source boundary", () => entered)
          if (name === "stop-read") owner.stopHolds(id)
          else if (name === "archive-read") owner.setArchived(id, true)
          else world.result(call, { kind: "completed" })
          barrier.resolve()
          if (name === "stop-read" || name === "archive-read") {
            await new Promise(resolve => setTimeout(resolve, 30))
            assert.equal(world.launches.length, 1)
            assert.equal(world.prompts.length, 0)
          } else {
            await until("exact native success fences an awaited handoff", () => owner.snapshot(id)!.requests.find(request => request.id === queued)?.status === "completed")
            assert.equal(owner.snapshot(id)!.control!.activeBindingId, originalBinding)
            assert.ok(world.launches.slice(name === "late-start" ? 2 : 1).every(launch => launch.resume), "only the proven successful source may be reopened")
            assert.equal(world.prompts.length, 1)
          }
        } else if (["unreadable", "holder", "source-change", "said-read"].includes(name)) {
          if (name === "said-read") await until("the block is said as the record is read", () => entered)
          await new Promise(resolve => setTimeout(resolve, 50))
          assert.equal(world.launches.length, 1, "unverified source or ownership cannot authorize a fresh binding")
          const state = owner.snapshot(id)!.control!.compactionRecovery!.state
          assert.ok(state.kind === "reconcile" && state.at > Date.now(), "failed verification reuses the scheduled wake, without a hot loop")
          assert.equal(world.prompts.length, 0)
        } else {
          await until("the deadline gives verified history a fresh binding", () => owner.snapshot(id)!.requests.find(request => request.id === queued)?.status === "completed")
          assert.notEqual(owner.snapshot(id)!.control!.activeBindingId, originalBinding)
          assert.equal(world.launches[1]!.resume, undefined)
          assert.equal(world.launches[1]!.fork, undefined)
          assert.equal(world.prompts.length, name === "close-open-unknown" ? 2 : 1)
          if (name === "close-open-unknown") assert.equal(world.prompts[1]!.text, "new words explicitly reopen")
          if (name === "late-replaced") {
            const replaced = owner.snapshot(id)!.control!.activeBindingId
            world.result(call, { kind: "completed" })
            assert.equal(owner.snapshot(id)!.control!.activeBindingId, replaced)
            assert.equal(world.prompts.length, 1)
          }
          assert.equal(owner.snapshot(id)!.control!.actions?.find(action => action.input.id === call.action)?.state.kind, "uncertain", "replacement never forges compaction success")
        }
      }
      assert.equal(calls.length, name === "retry-deadline" ? 2 : 1, "unknown outcomes never compact again")
    }
    console.log(`PASS: compaction reconciliation ${name}`)
  } catch (error) { console.error(JSON.stringify({ name, control: owner.snapshot(id)?.control, session: owner.snapshot(id)?.session, requests: owner.snapshot(id)?.requests, logs: world.logs, launches: world.launches.length })); throw error } finally { barrier.resolve(); mock.timers.reset(); await world.close(); rmSync(root, { recursive: true, force: true }) }
}

/**
 * A window opens the conversation while the deadline's read of the old session's record is in flight. A block its
 * record wrote before saying it stands past what the base covers, which the base holds already, so the window's read
 * would cover it (`heldByBase`); that cover changes the conversation under the recovery's read, which then never lands
 * and waits 30 s for the next. The recovery's read covers every block itself, so the window leaves the cover to it, and
 * the fresh binding follows the read with no wait.
 */
if (!process.argv.some(arg => arg.startsWith("--case=")) || process.argv.includes("--case=window-read")) {
  const root = mkdtempSync(join(tmpdir(), "mako-compact-reconcile-"))
  const late = { type: "text" as const, id: "late", text: "Written before it was said" }
  let gained = false, reading = false, opened = false
  const world = compactionWorld(root, { checkpoint: async () => "checkpoint-0", history: async page => {
    // The record holds the late block once it has written it, whether or not the session has said it yet.
    const entries = page.entries.filter(entry => !(entry.type === "text" && entry.text === late.text))
    const recorded = gained ? { ...page, entries: [...entries, late], total: entries.length + 1 } : page
    if (reading && !opened) {
      opened = true
      // A record is read from disk: the window opens once the read is under way.
      await new Promise(resolve => setImmediate(resolve))
      void world.owner.windowSnapshot(world.id)
      await new Promise(resolve => setImmediate(resolve))
    }
    return recorded
  } })
  const { owner, id, calls } = world
  try {
    await world.start()
    const originalBinding = owner.snapshot(id)!.control!.activeBindingId
    owner.submit(id, randomUUID(), "an earlier turn")
    await until("the earlier turn completes", () => owner.snapshot(id)!.requests.every(request => request.status === "completed"))
    gained = true
    await owner.windowSnapshot(id)
    const covered = owner.snapshot(id)!.baseCoveredBlocks ?? 0
    assert.ok(covered > 0 && owner.snapshot(id)!.base!.entries.some(entry => entry.type === "text" && entry.text === late.text), "the base holds the block the record wrote first")
    await owner.act(id, { kind: "compact", id: randomUUID() })
    const queued = randomUUID()
    owner.submit(id, queued, "queued once, in order")
    const call = calls.at(-1)!
    world.result(call, { kind: "uncertain", reason: "Scripted reply lost" })
    await until("uncertainty owns a durable reconciliation episode", () => owner.snapshot(id)!.control!.compactionRecovery?.state.kind === "reconcile")
    // Said once the base holds it: past what the base covers.
    const blocks = owner.snapshot(id)!.blocks.length
    world.events.get(call.binding)!({ type: "live-update", id: call.binding, update: { kind: "text", id: late.id, text: late.text } })
    await until("the late block is flushed past the count", () => owner.snapshot(id)!.blocks.length === blocks + 1)
    assert.equal(owner.snapshot(id)!.baseCoveredBlocks, covered)
    const recovery = owner.snapshot(id)!.control!.compactionRecovery!
    assert.ok(recovery.state.kind === "reconcile")
    mock.timers.enable({ apis: ["Date"], now: recovery.state.deadline + 1 })
    reading = true
    await owner.wakeDue(Date.now())
    await owner.wakeDue(Date.now())
    await until("a window opened during the recovery's read", () => opened)
    await until("the deadline's read gives verified history a fresh binding, with no wait for the next", () => owner.snapshot(id)!.requests.find(request => request.id === queued)?.status === "completed")
    assert.notEqual(owner.snapshot(id)!.control!.activeBindingId, originalBinding)
    assert.equal(world.launches.length, 2)
    assert.equal(world.prompts.filter(prompt => prompt.text.includes("queued once, in order")).length, 1)
    assert.equal(calls.length, 1, "unknown outcomes never compact again")
    console.log("PASS: compaction reconciliation window-read")
  } catch (error) { console.error(JSON.stringify({ name: "window-read", control: owner.snapshot(id)?.control, session: owner.snapshot(id)?.session, blocks: owner.snapshot(id)?.blocks, covered: owner.snapshot(id)?.baseCoveredBlocks, logs: world.logs })); throw error } finally { mock.timers.reset(); await world.close(); rmSync(root, { recursive: true, force: true }) }
}
