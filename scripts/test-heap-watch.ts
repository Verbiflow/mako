import assert from "node:assert/strict"
import { test } from "node:test"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { z } from "zod"
import { HEAP_PRESSURE, HEAP_SAID_EVERY_MS, HeapWatch, afterCollections, afterFullCollections, heapLevel, readHeap, type HeapChange, type HeapLevel, type HeapReading } from "@mako/host/base/heap-watch"

/**
 * The host's heap watch: it says once when the heap crosses a pressure line,
 * once more at the next, and once when it has eased, never on every tick.
 */

const LIMIT = 4_000
const reading = (share: number): HeapReading => ({ used: Math.round(share * LIMIT), limit: LIMIT })

test("a level is the share of the limit the heap is at", () => {
  assert.equal(heapLevel(reading(0.1)), 0)
  assert.equal(heapLevel(reading(HEAP_PRESSURE[0])), 1)
  assert.equal(heapLevel(reading(0.7)), 1)
  assert.equal(heapLevel(reading(HEAP_PRESSURE[1])), 2)
  assert.equal(heapLevel({ used: 10, limit: 0 }), 0, "a limit V8 doesn't report is no pressure")
})

test("each crossing is said once, rising and easing, with room to spare before a line is said again", () => {
  let share = 0.2
  const said: Array<[HeapChange, HeapLevel, number]> = []
  const watch = new HeapWatch(() => reading(share), (change, level, read) => said.push([change, level, read.used]))
  assert.equal(watch.tick(), 0)
  assert.equal(watch.tick(), 0)
  share = 0.65
  assert.equal(watch.tick(), 1)
  assert.equal(watch.tick(), 1, "hovering past the line isn't said again")
  share = 0.85
  assert.equal(watch.tick(), 2)
  share = 0.75
  assert.equal(watch.tick(), 2, "dipping just under the second line isn't easing yet")
  share = 0.69
  assert.equal(watch.tick(), 1, "a tenth below it is")
  share = 0.55
  assert.equal(watch.tick(), 1, "and the first line needs the same room")
  share = 0.45
  assert.equal(watch.tick(), 0)
  assert.deepEqual(said, [["rising", 1, 2_600], ["rising", 2, 3_400], ["easing", 1, 2_760], ["easing", 0, 1_800]])
})

test("the heap is said every few minutes at any level, and no more often", () => {
  let now = 0
  const steady: number[] = []
  const watch = new HeapWatch(() => reading(0.2), () => assert.fail("no line is crossed"), (read) => steady.push(read.used), () => now)
  for (; now <= 3 * HEAP_SAID_EVERY_MS; now += 10_000) watch.tick()
  assert.equal(steady.length, 4, "at the first tick, then once each period")
  assert.ok(steady.every((used) => used === 800), "below every line, it's still said")
})

test("this process's heap reads as a share under one", () => {
  const read = readHeap()
  assert.ok(read.used > 0 && read.limit > read.used, `used ${read.used} of ${read.limit}`)
  assert.ok((read.rss ?? 0) > 0)
})

test("the heap is read after collections, at most once a window, never on a timer", async () => {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  let reads = 0
  const stop = afterCollections(60_000, () => reads++)
  try {
    let kept: unknown[] = []
    for (let round = 0; round < 200 && reads === 0; round += 1) {
      kept = Array.from({ length: 20_000 }, (_, index) => ({ index, text: `garbage ${index}` }))
      await pause(1)
    }
    assert.ok(kept.length > 0)
    assert.equal(reads, 1, "allocating enough to collect reads the heap")
    for (let round = 0; round < 50; round += 1) kept = Array.from({ length: 20_000 }, (_, index) => ({ index }))
    await pause(20)
    assert.equal(reads, 1, "and again only once the window has passed")
  } finally {
    stop()
  }
})

test("a full collection says what is live after it, and only a full one", async () => {
  setFlagsFromString("--expose-gc")
  const collect = z.function({ input: [], output: z.void() }).implement(runInNewContext("gc"))
  const seen: number[] = []
  const stop = afterFullCollections((used) => seen.push(used))
  try {
    collect()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(seen.length, 1, "each full collection is said once")
    assert.ok(seen[0]! > 1024 * 1024 && seen[0]! <= readHeap().limit, "what it says is the heap's live size")
  } finally {
    stop()
  }
})
