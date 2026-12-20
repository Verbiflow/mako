import assert from "node:assert/strict"
import { test } from "node:test"
import { postTask, whenIdle } from "../src/lib/idle"

// WebKit (Safari, a WKWebView shell) has neither `requestIdleCallback` nor `scheduler.postTask`; called bare, the
// desk threw on its first frame and showed "Something in the interface broke". Node has neither either.
// Node has none of the three, so each test starts and ends without them.
const names = ["requestIdleCallback", "cancelIdleCallback", "scheduler"] as const
const restore = () => { for (const name of names) Reflect.deleteProperty(globalThis, name) }
const tick = (ms = 10) => new Promise((done) => setTimeout(done, ms))

test("without an idle callback, the work runs as the next task, with no deadline", async () => {
  restore()
  try {
    const seen: unknown[] = []
    whenIdle((deadline) => seen.push(deadline), { timeout: 5_000 })
    assert.deepEqual(seen, [], "never in the caller's own task")
    await tick()
    assert.deepEqual(seen, [undefined])
  } finally {
    restore()
  }
})

test("without an idle callback, a cancel before it runs keeps it from running", async () => {
  restore()
  try {
    let ran = false
    whenIdle(() => { ran = true })()
    await tick()
    assert.equal(ran, false)
  } finally {
    restore()
  }
})

test("with an idle callback, the engine's is used, with the timeout, and cancelled through it", () => {
  const asked: { timeout?: number }[] = []
  const cancelled: number[] = []
  let work: IdleRequestCallback | undefined
  Object.assign(globalThis, {
    requestIdleCallback: (callback: IdleRequestCallback, options?: IdleRequestOptions) => { work = callback; asked.push({ ...options }); return 7 },
    cancelIdleCallback: (handle: number) => cancelled.push(handle),
  })
  try {
    const seen: unknown[] = []
    const cancel = whenIdle((deadline) => seen.push(deadline?.timeRemaining()), { timeout: 1_000 })
    assert.deepEqual(asked, [{ timeout: 1_000 }])
    work!({ didTimeout: false, timeRemaining: () => 12 })
    assert.deepEqual(seen, [12], "the deadline reaches the work")
    cancel()
    assert.deepEqual(cancelled, [7])
  } finally {
    restore()
  }
})

test("postTask uses the scheduler where there is one, and a plain task where there isn't", async () => {
  const posted: (() => void)[] = []
  Object.assign(globalThis, { scheduler: { postTask: (task: () => void) => { posted.push(task); return Promise.resolve() } } })
  try {
    let ran = 0
    postTask(() => { ran += 1 })
    assert.equal(posted.length, 1)
    posted[0]!()
    assert.equal(ran, 1)
    restore()
    postTask(() => { ran += 1 })
    assert.equal(ran, 1, "never in the caller's own task")
    await tick()
    assert.equal(ran, 2)
  } finally {
    restore()
  }
})
