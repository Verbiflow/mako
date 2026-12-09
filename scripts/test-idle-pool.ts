import assert from "node:assert/strict"
import { idlePool, type IdleTimers } from "../src/lib/idle-pool.ts"

/**
 * The highlight pool's lifetime (`idlePool`, which `highlight-pool.tsx` keeps its workers in), on a clock of its own:
 * a render that read the pool and never committed leaves an idle wait that ends it; a committed view holds it through
 * every wait; the last view leaving starts the wait again, and a read after it ended makes a new one.
 */
const pending = new Map<number, () => void>()
let next = 1
const timers: IdleTimers<number> = {
  set: (run, ms) => {
    assert.equal(ms, 30_000)
    const id = next++
    pending.set(id, run)
    return id
  },
  clear: (id) => {
    pending.delete(id)
  },
}
const elapse = () => {
  const due = [...pending.values()]
  pending.clear()
  for (const run of due) run()
}
let made = 0
const ended: number[] = []
const pool = idlePool(() => ++made, (value) => ended.push(value), 30_000, timers)
const changed = () => undefined

// A render reads the pool and never commits (it suspends, or its root goes).
assert.equal(pool.current(), 1, "the first read makes it")
assert.equal(pool.current(), 1, "and a second read shares it")
assert.equal(pending.size, 1, "a read with no hold leaves an idle wait")
elapse()
assert.deepEqual(ended, [1], "which ends what the read made")

// A committed view holds a new one through every wait.
const leave = pool.hold(changed)
assert.equal(made, 2, "a read after it ended makes a new one")
assert.equal(pending.size, 0, "none is pending while a view holds it")
elapse()
assert.deepEqual(ended, [1], "so nothing ends")
const second = pool.hold(changed)
second()
assert.equal(pending.size, 0, "one of two views leaving starts no wait")
leave()
assert.equal(pending.size, 1, "the last view leaving starts the wait")
const again = pool.hold(changed)
assert.equal(pending.size, 0, "a view holding it before the wait ends stops it")
assert.equal(made, 2, "and keeps the same one")
again()
elapse()
assert.deepEqual(ended, [1, 2], "the wait ends it once no view holds it")
assert.equal(pool.current(), 3, "and the next read starts afresh")

console.log("Idle pool: an abandoned read's pool ends, a held view keeps its own, and the last view's leaving ends it")
