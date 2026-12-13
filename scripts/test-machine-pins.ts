import assert from "node:assert/strict"
import { test } from "node:test"
import { MachineAccounts } from "@mako/host/harnesses/machine-accounts"

const harness = "fixture"
const defaults = { harness, label: null, expiresAt: null, payload: {} }
const work = { ...defaults, account: "work" }

test("a missing pin cannot leave a previous login usable or fall back to a default during installation", async () => {
  const machine = new MachineAccounts()
  let asks = 0
  machine.connect(() => { asks++ })
  const first = machine.pinned(harness, "work", "Fixture")
  const second = machine.pinned(harness, "work", "Fixture")
  assert.equal(asks, 1)
  machine.given([defaults], [work])
  machine.installed([{ harness, status: "installed" }])
  await Promise.all([first, second])
  assert.throws(() => machine.confirm(harness, null, "Fixture"), /sign-in changed/)
  const pending = machine.given([defaults], [{ harness, account: "work", missing: true, away: true }])
  assert.equal(pending.length, 0)
  assert.throws(() => machine.confirm(harness, "work", "Fixture"), /sign-in changed/)
  await assert.rejects(machine.pinned(harness, "work", "Fixture", 0), /reachable/)
  machine.installed([])
  await assert.rejects(machine.pinned(harness, "work", "Fixture", 0), /reachable/)
  machine.given([], [work])
  machine.installed([{ harness, status: "failed" }])
  await assert.rejects(machine.pinned(harness, "work", "Fixture", 0), /sign-in/)
})

test("a stale install cannot satisfy a different pin when the same machine is reused", async () => {
  const machine = new MachineAccounts()
  await assert.rejects(machine.pinned(harness, "work", "Fixture", 0))
  machine.given([], [work])
  await assert.rejects(machine.pinned(harness, "personal", "Fixture", 0))
  machine.installed([{ harness, status: "installed" }])
  await assert.rejects(machine.pinned(harness, "personal", "Fixture", 0))
  machine.given([], [{ ...work, account: "personal" }])
  machine.installed([{ harness, status: "installed" }])
  await machine.pinned(harness, "personal", "Fixture", 0)
})

test("an expired sign-in cannot become the next launch's account", async () => {
  const machine = new MachineAccounts()
  const expiresAt = new Date(0).toISOString()
  assert.equal(machine.given([{ ...defaults, expiresAt }]).length, 0)
  await assert.rejects(machine.pinned(harness, "work", "Fixture", 0))
  assert.equal(machine.given([defaults], [{ ...work, expiresAt }]).length, 0)
})
