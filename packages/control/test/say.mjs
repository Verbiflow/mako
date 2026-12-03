import assert from "node:assert/strict"
import { controlClient } from "../dist/control/index.js"
import { SAY_CHARS, StepLog } from "../dist/program/steps.js"

// An action's caption rides its call beside its arguments, never inside them, and is checked by the SDK.
const calls = []
const client = controlClient(async (action, args) => {
  calls.push({ action, args })
  if (action === "dispatch")
    return { status: "dispatched", actionId: "one", route: "accessibility", delivery: "background", verification: "not-requested", guard: { status: "settled" } }
  return null
})
const window = client.window({ pid: 42, window_id: 7 })
await window.click("s00000001:1", { say: "Open the billing page" })
await window.click("s00000001:1", { button: "right", say: "Open its menu" })
await window.pressKey("Enter", { ref: "s00000001:1", say: "Submit the form" })
await window.scroll({ deltaY: 400, say: "Scroll to the invoices" })
await window.setValue("s00000001:1", "Ada")
const dispatched = calls.filter((call) => call.action === "dispatch")
assert.deepEqual(dispatched.map((call) => call.args.say), ["Open the billing page", "Open its menu", "Submit the form", "Scroll to the invoices", undefined])
assert.ok(dispatched.every((call) => !("say" in call.args.operation)), "the caption never reaches the operation")
assert.equal(dispatched[1].args.operation.button, "right")
await assert.rejects(window.click("s00000001:1", { say: "x".repeat(SAY_CHARS + 1) }), /at most 120 characters/)
await assert.rejects(window.click("s00000001:1", { say: "  " }), /say/)

// A step carries its caption; the same call again with another caption is a step of its own.
const log = new StepLog()
log.start(1, "click e1", "Open the billing page")
log.settle(1, true)
log.start(2, "click e1", "Open the billing page")
log.settle(2, true)
log.start(3, "click e1", "Close it again")
log.settle(3, true)
log.start(4, "observe")
assert.deepEqual(log.snapshot().steps, [
  { call: "click e1", say: "Open the billing page", phase: "done", times: 2 },
  { call: "click e1", say: "Close it again", phase: "done" },
  { call: "observe", phase: "running" },
])
console.log("Say: a caption rides each action's call and its step, checked by the SDK and never in the operation")
