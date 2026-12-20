import assert from "node:assert/strict"
import { test } from "node:test"
import { ColdRetries } from "../dist/cold-recovery.js"

const MIN = 60_000
const DAY = 24 * 60 * MIN

test("a cold mark whose recovery keeps failing waits twice as long each time, up to a day", () => {
  const retries = new ColdRetries(10 * MIN, DAY)
  const key = "claude\nsession-a"
  assert.ok(retries.due(key, 0), "a mark never tried is due")
  const waits = []
  let now = 0
  for (let tries = 0; tries < 10; tries++) {
    const wait = retries.failed(key, now)
    waits.push(wait / MIN)
    assert.ok(!retries.due(key, now + wait - 1), "not before its wait ends")
    now += wait
    assert.ok(retries.due(key, now), "due once its wait ends")
  }
  assert.deepEqual(waits, [10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440])
})

test("one failing mark leaves the others due, and a recovery forgets its failures", () => {
  const retries = new ColdRetries(10 * MIN, DAY)
  retries.failed("claude\nstuck", 0)
  assert.ok(!retries.due("claude\nstuck", MIN))
  assert.ok(retries.due("codex\nother", MIN), "another mark is due at once")
  retries.recovered("claude\nstuck")
  assert.ok(retries.due("claude\nstuck", MIN))
  assert.equal(retries.failed("claude\nstuck", MIN), 10 * MIN, "after a recovery the next failure waits one sweep again")
})
