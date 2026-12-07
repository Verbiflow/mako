import assert from "node:assert/strict"
import { mock, test } from "node:test"

/**
 * The web client's probe wakes the page only while it has something to do (`src/web-client/probe.ts`): its batch goes
 * 30 s after a reading waits and never while nothing does, and its late-timer stand-in for Safari's long tasks runs only
 * while the page shows. Hidden, what waits is sent at once. Both were intervals that ran for as long as the page lived.
 */
test("the probe's timers run only while the page shows and something waits", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"], now: 0 })
  const intervals = new Set<unknown>()
  const timeouts = new Set<unknown>()
  const setInterval = globalThis.setInterval
  const clearInterval = globalThis.clearInterval
  const setTimeout = globalThis.setTimeout
  const clearTimeout = globalThis.clearTimeout
  Object.assign(globalThis, {
    setInterval: (run: () => void, ms: number) => {
      const id = setInterval(run, ms)
      intervals.add(id)
      return id
    },
    clearInterval: (id: ReturnType<typeof setInterval> | undefined) => {
      intervals.delete(id)
      clearInterval(id)
    },
    setTimeout: (run: () => void, ms: number) => {
      const id: ReturnType<typeof setTimeout> = setTimeout(() => {
        timeouts.delete(id)
        run()
      }, ms)
      timeouts.add(id)
      return id
    },
    clearTimeout: (id: ReturnType<typeof setTimeout> | undefined) => {
      timeouts.delete(id)
      clearTimeout(id)
    },
  })
  // The page, as far as the probe reads it.
  const page = new EventTarget()
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible", documentElement: { scrollWidth: 390 }, scrollingElement: null, querySelector: () => null })
  const stored = new Map<string, string>()
  let sent = 0
  Object.assign(globalThis, {
    window: globalThis,
    document: doc,
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page),
    dispatchEvent: page.dispatchEvent.bind(page),
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) },
    fetch: async () => {
      sent += 1
      return new Response("{}", { status: 200 })
    },
  })
  const { note, startProbe } = await import("../src/web-client/probe")
  const { setWindowShown } = await import("../src/lib/window-shown")
  const settle = async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve()
  }

  startProbe({ origin: "https://app.example.test", token: () => undefined })
  assert.equal(intervals.size, 1, "shown, the late-timer stand-in runs (this runtime measures no long tasks)")
  // Started, it noted the page; the batch goes 30 s later, and then nothing waits.
  mock.timers.tick(29_999)
  await settle()
  assert.equal(sent, 0, "not before its 30 s")
  mock.timers.tick(1)
  await settle()
  assert.equal(sent, 1, "the waiting reading went")
  assert.equal(timeouts.size, 0, "nothing waiting, nothing wakes for the next batch")
  mock.timers.tick(120_000)
  await settle()
  assert.equal(sent, 1, "and nothing more went")

  note("web.long-task", { ms: 300, during: "idle", source: "timer" })
  assert.equal(timeouts.size, 1, "a reading waits: its batch is due")
  setWindowShown(false)
  await settle()
  assert.equal(sent, 2, "hidden, what waits goes at once")
  assert.equal(intervals.size, 0, "hidden, the late-timer stand-in stops")
  assert.equal(timeouts.size, 0, "and no batch is due while hidden")
  note("web.long-task", { ms: 300, during: "idle", source: "timer" })
  assert.equal(timeouts.size, 0, "a reading while hidden waits for the page to show")
  setWindowShown(true)
  assert.equal(intervals.size, 1, "shown again, the stand-in runs again")
  assert.equal(timeouts.size, 1, "and the waiting reading's batch is due")
  mock.timers.tick(30_000)
  await settle()
  assert.equal(sent, 3)
  mock.timers.reset()
})
