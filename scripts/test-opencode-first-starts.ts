// OpenCode migrates its database as a server starts, without a lock, so starts against a database this host hasn't
// started a server on yet wait for the first (`OpenCodeFirstStarts`). Checked here without OpenCode: each start is a
// promise the test settles, and the order they began in is what's asserted.
import assert from "node:assert/strict"
import { OpenCodeFirstStarts } from "@mako/host/harnesses/opencode/servers"

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

/** Starts that record when they began, each finishing when the test says. */
function starts() {
  const began: string[] = []
  const pending = new Map<string, ReturnType<typeof deferred>>()
  return {
    began,
    start: (name: string) => () => {
      began.push(name)
      const each = deferred()
      pending.set(name, each)
      return each.promise.then(() => name)
    },
    finish: (name: string) => pending.get(name)!.resolve(),
    fail: (name: string) => pending.get(name)!.reject(new Error(`${name} exited with code 1`)),
  }
}

{
  const gate = new OpenCodeFirstStarts()
  const run = starts()
  const all = ["a", "b", "c"].map((name) => gate.run("home", run.start(name)))
  await tick()
  assert.deepEqual(run.began, ["a"], "only the first start against a new database begins")
  run.finish("a")
  await tick()
  assert.deepEqual(run.began, ["a", "b", "c"], "once it's ready, the rest begin together")
  run.finish("b")
  run.finish("c")
  assert.deepEqual(await Promise.all(all), ["a", "b", "c"])
  const later = gate.run("home", run.start("d"))
  await tick()
  assert.deepEqual(run.began.at(-1), "d", "a database a server started on is never waited on again")
  run.finish("d")
  await later
  console.log("PASS: starts against a new database wait for the first; after it, they start together")
}

{
  const gate = new OpenCodeFirstStarts()
  const run = starts()
  const first = gate.run("home", run.start("a"))
  const second = gate.run("home", run.start("b"))
  const third = gate.run("home", run.start("c"))
  await tick()
  run.fail("a")
  await assert.rejects(first, /exited with code 1/)
  await tick()
  assert.deepEqual(run.began, ["a", "b"], "a failed first start hands the first place to the next, still alone")
  run.finish("b")
  await tick()
  assert.deepEqual(run.began, ["a", "b", "c"])
  run.finish("c")
  await Promise.all([second, third])
  console.log("PASS: a failed first start leaves the next one first, alone")
}

{
  const gate = new OpenCodeFirstStarts()
  const run = starts()
  const work = gate.run("work", run.start("work"))
  const other = gate.run("other", run.start("other"))
  const memory = gate.run(undefined, run.start("memory"))
  await tick()
  assert.deepEqual(run.began, ["work", "other", "memory"], "other databases, and one kept in memory, don't wait")
  for (const name of run.began) run.finish(name)
  await Promise.all([work, other, memory])

  const waiting = gate.run("fresh", run.start("first"))
  const stop = new AbortController()
  const stopped = gate.run("fresh", run.start("stopped"), stop.signal)
  await tick()
  stop.abort(new Error("the start was cancelled"))
  run.finish("first")
  await assert.rejects(stopped, /cancelled/)
  await waiting
  assert.ok(!run.began.includes("stopped"), "a start cancelled while it waited never begins")
  console.log("PASS: other databases start at once; a start cancelled while waiting never begins")
}
