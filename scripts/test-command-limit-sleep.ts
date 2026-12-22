import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { AWAKE_LIMIT_FROM_MS, hostCommand } from "@mako/host/base/host-command"
import { SleepingMachine } from "./lib/sleeping-machine.ts"

/**
 * A command's long limit counts time awake: an hour's sleep inside a ten-minute install doesn't stop it, and it's
 * stopped once it has run its ten minutes awake. Both kinds of machine: clocks that stop in a sleep, and a Mac's,
 * which run on through it and fire a due timer as it wakes.
 */
for (const clocks of ["stops", "runs-on"] as const) {
  const machine = new SleepingMachine(clocks)
  const limitMs = 10 * 60_000
  const running = hostCommand("/bin/sleep", ["30"], { timeout: limitMs, awake: { now: machine.now, every: machine.every } })
  let ended: { killed: boolean } | undefined
  running.then(() => { ended = { killed: false } }, (error: { killed?: boolean }) => { ended = { killed: error.killed === true } })
  // The limit's clock loads with its first use.
  await delay(100)
  machine.awake(4 * 60_000)
  machine.sleep(60 * 60_000)
  machine.awake(5 * 60_000)
  await delay(200)
  assert.equal(ended, undefined, `${clocks}: nine minutes awake around an hour asleep is within ten`)
  machine.awake(70_000)
  for (let waited = 0; !ended && waited < 5_000; waited += 50) await delay(50)
  assert.deepEqual(ended, { killed: true }, `${clocks}: past ten minutes awake it's stopped`)
}

// A short limit is a plain timer, as before.
{
  const started = Date.now()
  await assert.rejects(hostCommand("/bin/sleep", ["30"], { timeout: 100 }), (error: { killed?: boolean }) => error.killed === true)
  assert.ok(Date.now() - started < AWAKE_LIMIT_FROM_MS, "a short limit stops the command on time")
}
console.log("Command limits: a long one counts time awake across a sleep, on clocks that stop in one and on a Mac's; a short one is a plain timer")
