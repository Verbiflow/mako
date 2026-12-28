import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TurnWaitInput } from "@mako/host/contracts/thread-tools"
import { AgentsWorld } from "./lib/agents-world.ts"

const root = mkdtempSync(join(tmpdir(), "wait-events-"))
const checks: Array<(words: string) => void> = []
const signals: AbortSignal[] = []
const answers: Array<(words: string) => void> = []
let duringRead = () => {}
let offline = false
let duringAsk = (_signal: AbortSignal) => {}
let now = Date.now()
let reviewed: number | undefined
const world = new AgentsWorld({
  root,
  now: () => now,
  script: async () => "ok",
  watchCheck: async (_, _tier, end, signal) => {
    signals.push(signal)
    checks.push(end)
    return true
  },
  watchDeviceAsk: async (_, _device, _ask, end, signal) => {
    duringAsk(signal)
    if (offline) throw new Error("offline")
    answers.push(end)
    return true
  },
  readPull: async () => {
    duringRead()
    if (offline) throw new Error("offline")
    return { state: "open", url: "https://git.example.com/acme/app/pull/2", author: "bot", checks: [], reviews: reviewed ? [{ login: "reviewer", state: "approved", at: reviewed }] : [] }
  },
})
try {
  const apex = await world.apex("claude", "full")
  const start = (on: NonNullable<TurnWaitInput["on"]>, returnWhen: "any" | "all" = "any") =>
    world.agents.turnWait(apex.caller, { description: "Waiting for work", on, returnWhen })
  const current = () => world.store.armedTurnWaitOf(apex.conversation)
  const check = { check: "quick" } as const
  const ask = { device: "studio", ask: "approval" }
  const pull = { pull: "acme/app#2" }
  duringRead = () => checks.at(-1)!("passed")
  const any = await start([check, pull])
  assert.ok("outcome" in any && any.outcome === "already-done", JSON.stringify(any))
  assert.deepEqual(any.met, ["passed"])
  assert.equal(current(), undefined)

  duringRead = () => answers.at(-1)!("denied")
  await start([check, ask, pull], "all")
  assert.equal(current()?.endsBy, undefined)
  assert.deepEqual(Object.values(current()!.met).map(item => item.words), ["denied"])
  const old = checks.at(-1)!
  const staleAsk = answers.at(-1)!
  await start([ask])
  staleAsk("obsolete")
  assert.deepEqual(current()?.met, {})
  answers.at(-1)!("answered")
  assert.equal(current(), undefined)
  await start([check])
  const replaced = checks.at(-1)!
  await start([check])
  old("stale")
  replaced("stale")
  assert.deepEqual(current()?.met, {})
  const cancelled = checks.at(-1)!
  await world.agents.turnWait(apex.caller, { action: "cancel" })
  await start([check])
  cancelled("late")
  assert.deepEqual(current()?.met, {})
  checks.at(-1)!("done")
  assert.equal(current(), undefined)

  const before = checks.length
  const pair = await start([{ check: "full", target: "desk" }, { check: "full", target: "web" }], "all")
  assert.ok("refused" in pair && pair.refused === "invalid")
  assert.equal(checks.length, before)

  duringRead = () => {}
  offline = true
  const unavailable = await start([check, ask])
  assert.ok("refused" in unavailable && unavailable.refused === "unavailable")
  const refused = checks.at(-1)!
  const retry = await start([check, pull])
  assert.ok("outcome" in retry && retry.outcome === "armed")
  assert.match(retry.next, /15/)
  assert.ok(signals.slice(0, -1).every(signal => signal.aborted))
  refused("stale")
  assert.deepEqual(current()?.met, {})
  offline = false
  duringRead = () => {
    answers.at(-1)!("denied")
    reviewed = ++now
    now++
  }
  const all = await start([check, ask, { ...pull, until: "review" }], "all")
  assert.ok("outcome" in all && all.outcome === "armed")
  duringRead = () => {}
  await world.agents.pulls.tick()
  assert.equal(Object.keys(current()!.met).length, 2, "a review during setup and the answer are both kept")
  checks.at(-1)!("passed")
  checks.at(-1)!("duplicate")
  await world.agents.turnWaits.settled()
  const fired = world.store.turnWait(all.wait)
  assert.equal(fired?.state, "fired")
  assert.match(fired!.fired!.text, /reviewer approved/)
  assert.doesNotMatch(fired!.fired!.text, /duplicate/)
  const failures: string[] = []
  for (const when of ["any", "all"] as const) {
    const count = checks.length
    duringAsk = () => checks[count]?.("finished before device read")
    const result = await start([ask, check], when)
    if (when === "any" && !("outcome" in result && result.outcome === "already-done")) failures.push(when)
    if (when === "all" && !current()?.met["check:quick"]) failures.push(when)
  }
  await world.agents.turnWait(apex.caller, { action: "cancel" })
  const queued = await start([check])
  assert.ok("outcome" in queued && queued.outcome === "armed")
  const count = checks.length
  await world.restart()
  await world.agents.turnWaits.settled()
  if (checks.length !== count || !world.store.turnWait(queued.wait)?.fired?.text.includes("unknown")) failures.push("unbound restore")
  let pending: AbortSignal | undefined
  duringAsk = signal => {
    pending = signal
    world.agents.dispose()
  }
  const stopped = await start([ask])
  if (!pending?.aborted || !("refused" in stopped) || current()) failures.push("shutdown")
  assert.deepEqual(failures, [])
  console.log("Wait setup preserves early events and isolates replaced, cancelled and refused subscriptions")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
