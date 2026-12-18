/** handle.steps(): several inputs in one call, each sent once, each checked
 * against the change it expects before the next one runs. A fake window
 * answers observe and dispatch, so the test replays a change that never
 * appears, an input whose outcome is unknown and a destructive step, and
 * counts exactly what was sent. Run: npm test -w packages/control */
import assert from "node:assert/strict"
import { controlClient, ControlFault, PRESENT } from "../dist/control/index.js"

/** A notes window: New opens a dialog with a Title field, Save does nothing. */
function notesWindow(options = {}) {
  let nodes = [
    { ref: "n1", depth: 0, role: "button", name: "New" },
    { ref: "n2", depth: 0, role: "button", name: "Save" },
    { ref: "n5", depth: 0, role: "button", name: "Delete" },
    { ref: "n6", depth: 0, role: "button", name: "Close" },
  ]
  const sent = []
  let reads = 0
  const target = { kind: "window", pid: 41, window_id: 7 }
  const call = async (action, args) => {
    if (action === "observe") {
      reads += 1
      const request = args
      const inDialog = request.within?.some((scope) => scope.role === "dialog") ?? false
      const shown = nodes.filter((node) =>
        (!request.match || (node.role === request.match.role && (request.match.name === undefined || node.name === request.match.name))) &&
        (!inDialog || node.depth > 0))
      return {
        target,
        observation: `o${reads}`,
        nodes: shown,
        lines: shown.map((node) => `${node.ref} ${node.role} ${JSON.stringify(node.name)}${node.value ? ` value=${JSON.stringify(node.value)}` : ""}`),
        coverage: { complete: true, omitted: null, textComplete: true },
      }
    }
    if (action === "dispatch") {
      const { operation } = args
      const failure = options.fail?.(operation, sent.length)
      sent.push(operation)
      if (failure) throw failure
      const pressed = nodes.find((node) => node.ref === operation.ref)
      if (operation.kind === "activate" && pressed?.name === "New")
        nodes = [...nodes, { ref: "n3", depth: 0, role: "dialog", name: "New note" }, { ref: "n4", depth: 1, role: "textbox", name: "Title", value: "" }]
      if (operation.kind === "set-text" && pressed) pressed.value = operation.text
      return { status: "dispatched", actionId: `a${sent.length}`, route: "accessibility", delivery: "background", verification: "not-requested", guard: { status: "settled" }, ...options.receipt }
    }
    throw new Error(`The fake window has no ${action}`)
  }
  return { window: controlClient(call).window({ pid: 41, window_id: 7 }), sent, reads: () => reads }
}

const faultOf = async (run) => {
  try {
    await run
  } catch (error) {
    assert.ok(error instanceof ControlFault, `a control fault, not ${String(error)}`)
    return error
  }
  return assert.fail("the steps should have stopped")
}

// Every step runs once, in order, and each expected change is matched before the next.
{
  const { window, sent } = notesWindow()
  const report = await window.steps([
    { do: "click", at: { role: "button", name: "New" }, expect: { role: "dialog" } },
    { do: "setValue", at: { role: "textbox", name: "Title", within: [{ role: "dialog" }] }, text: "Q3", expect: { role: "textbox", name: "Title", value: "Q3" } },
    { do: "pressKey", key: "Tab" },
  ])
  assert.equal(report.status, "completed")
  assert.deepEqual(sent.map((operation) => operation.kind), ["activate", "set-text", "press-key"])
  assert.deepEqual(report.steps.map((step) => step.did), ['click button "New"', 'setValue textbox "Title"', "pressKey Tab"])
  assert.match(report.steps[0].saw ?? "", /^matched n3 dialog "New note"$/)
  assert.equal(report.steps[2].saw, undefined, "a step without expect claims nothing")
  const printed = report[PRESENT]()
  assert.match(printed, /^1\. click button "New" · matched n3 dialog "New note"\n2\. setValue textbox "Title" · matched n4 textbox "Title"[^\n]*\n3\. pressKey Tab$/)
}

// The first change that doesn't appear stops the batch, naming its step and what the window showed instead.
{
  const { window, sent } = notesWindow()
  const fault = await faultOf(window.steps([
    { do: "click", at: { role: "button", name: "New" }, expect: { role: "dialog" } },
    { do: "click", at: { role: "button", name: "Save" }, expect: { role: "dialog", absent: true }, timeoutMs: 0 },
    { do: "setValue", at: { role: "textbox", name: "Title" }, text: "never" },
  ]))
  assert.equal(fault.code, "step-unmet")
  assert.deepEqual(fault.recovery, { dispatch: "sent", next: "observe" })
  assert.equal(fault.outcome, "rejected")
  assert.match(fault.message, /^Step 2 of 3 \(click button "Save"\) was sent, but the change it expected, \{"role":"dialog","absent":true\}, didn't appear within 0 ms\./)
  assert.match(fault.message, /The target shows instead:\n(?:.*\n)*n3 dialog "New note"/, "what the window showed, not a dump of the expectation")
  assert.match(fault.message, /\nSteps 1–2 were sent; step 3 wasn't\.$/)
  assert.deepEqual(sent.map((operation) => operation.kind), ["activate", "activate"], "step 3 was never sent")
}

// Even a matching expectation must not consume the fresh observation the person needs after focus moves.
for (const receipt of [
  { focus_change: { previous_pid: 42, current_pid: 42, restoration_attempted: true, input_activity_observed: true } },
  { guard: { status: "unavailable", recovery: "observe-target" } },
]) {
  const { window, sent, reads } = notesWindow({ receipt })
  const fault = await faultOf(window.steps([
    { do: "click", at: { role: "button", name: "New" }, expect: { role: "dialog" } },
    { do: "pressKey", key: "Tab" },
  ]))
  assert.equal(fault.code, "step-interrupted")
  assert.equal(fault.outcome, "unknown")
  assert.deepEqual(fault.recovery, { dispatch: "sent", next: "observe" })
  assert.match(fault.message, /was sent, but .*step 2 wasn't/)
  assert.equal(sent.length, 1)
  assert.equal(reads(), 1, "only the initial locator read")
}

{
  const { window, sent } = notesWindow({ fail: () => new ControlFault("protocol-error", "Refused.", "rejected") })
  const fault = await faultOf(window.steps([{ do: "pressKey", key: "Tab" }]))
  assert.deepEqual(fault.recovery, { dispatch: "unknown", next: "observe" })
  assert.match(fault.message, /was rejected/)
  assert.doesNotMatch(fault.message, /wasn't sent/)
  assert.equal(sent.length, 1)
}

for (const [code, next] of [["person-paused", "stop"], ["person-stopped", "stop"], ["window-changed", "screenshot"],
  ["page-input-required", "use-different-tool"], ["invalid-request", "correct-request"], ["destructive-step", "ask-user"]]) {
  assert.deepEqual(new ControlFault(code, "Refused", "not-dispatched").recovery, { dispatch: "not-sent", next })
}

// A step whose outcome is unknown stops the batch, keeps its fault, and nothing is sent again.
{
  const { window, sent } = notesWindow({
    fail: (_operation, count) => count === 1 ? new ControlFault("native-driver-error", "The driver stopped answering.", "unknown") : undefined,
  })
  const fault = await faultOf(window.steps([
    { do: "click", at: { role: "button", name: "New" }, expect: { role: "dialog" } },
    { do: "setValue", at: { role: "textbox", name: "Title" }, text: "Q3", expect: { role: "textbox", name: "Title", value: "Q3" } },
    { do: "pressKey", key: "Tab" },
  ]))
  assert.equal(fault.code, "native-driver-error")
  assert.equal(fault.outcome, "unknown")
  assert.match(fault.message, /^Step 2 of 3 \(setValue textbox "Title"\) may or may not have happened: The driver stopped answering\. Step 1 was sent; step 3 wasn't\. Nothing was sent again/)
  assert.equal(sent.length, 2, "the unknown step was sent once and never replayed")
}

// An error that isn't a fault may have come after the input left, so it reads as unknown.
{
  const { window, sent } = notesWindow({ fail: () => new Error("socket closed") })
  const fault = await faultOf(window.steps([{ do: "click", at: { role: "button", name: "New" } }, { do: "pressKey", key: "Tab" }]))
  assert.equal(fault.code, "step-failed")
  assert.equal(fault.outcome, "unknown")
  assert.match(fault.message, /^Step 1 of 2 \(click button "New"\) may or may not have happened: socket closed\. No step before it was sent; step 2 wasn't\./)
  assert.equal(sent.length, 1)
}

// A step that wasn't sent says so and keeps its not-dispatched outcome.
{
  const { window, sent } = notesWindow()
  const fault = await faultOf(window.steps([
    { do: "click", at: { role: "button", name: "New" } },
    { do: "click", at: { role: "button", name: "Publish draft" }, destructive: false },
  ]))
  assert.equal(fault.code, "target-not-found")
  assert.equal(fault.outcome, "not-dispatched")
  assert.match(fault.message, /^Step 2 of 2 \(click button "Publish draft"\) wasn't sent: No button is named "Publish draft"\..* Step 1 was sent\.$/s)
  assert.equal(sent.length, 1)
}

// Destructive steps need allowDestructive, checked for every step before the first one runs.
{
  const { window, sent, reads } = notesWindow()
  const fault = await faultOf(window.steps([
    { do: "click", at: { role: "button", name: "New" } },
    { do: "click", at: { role: "button", name: "Delete" } },
    { do: "pressKey", key: "Meta+W" },
  ]))
  assert.equal(fault.code, "destructive-step")
  assert.equal(fault.outcome, "not-dispatched")
  assert.match(fault.message, /^Step 2 \(click button "Delete"\), Step 3 \(pressKey Meta\+W\) can delete, send, buy or close something that can't be taken back, so nothing was sent\. If the person asked for exactly that, pass \{allowDestructive:true\}/)
  assert.equal(sent.length, 0)
  assert.equal(reads(), 0, "refused before even reading the window")

  for (const step of [
    { do: "pressKey", key: "Enter", at: { role: "button", name: "Send now" } },
    { do: "pressKey", key: "Backspace", modifiers: ["cmd"] },
    { do: "click", at: { role: "button", name: { contains: "remove" } } },
    { do: "click", at: { role: "button", name: /^Sign out/ } },
  ]) {
    const refused = await faultOf(notesWindow().window.steps([step]))
    assert.equal(refused.code, "destructive-step", JSON.stringify(step))
  }

  const allowed = notesWindow()
  const report = await allowed.window.steps([{ do: "click", at: { role: "button", name: "Delete" } }], { allowDestructive: true })
  assert.equal(report.steps.length, 1)
  assert.equal(allowed.sent.length, 1)

  // A step that only looks destructive says so; a plain key or a field write is never judged.
  const close = notesWindow()
  await close.window.steps([
    { do: "click", at: { role: "button", name: "Close" }, destructive: false },
    { do: "pressKey", key: "Enter" },
    { do: "pressKey", key: "Backspace" },
  ])
  assert.equal(close.sent.length, 3)
}

// A point says nothing about what it presses: it must say destructive itself, and nothing runs until it does.
{
  const { window, sent } = notesWindow()
  const fault = await faultOf(window.steps([
    { do: "click", at: { role: "button", name: "New" } },
    { do: "click", at: { x: 10, y: 20, view: "v1" } },
  ]))
  assert.equal(fault.code, "invalid-request")
  assert.match(fault.message, /^Step 2 clicks a point, and a point doesn't say what it presses\./)
  assert.equal(sent.length, 0)
}

// Every step and expectation is checked before anything is sent.
{
  const { window, sent } = notesWindow()
  const badExpect = await faultOf(window.steps([
    { do: "click", at: { role: "button", name: "New" } },
    { do: "click", at: { role: "button", name: "Save" }, expect: { text: "Saved" } },
  ]))
  assert.equal(badExpect.code, "invalid-request")
  assert.match(badExpect.message, /^Invalid step 2's expect\./, "a page condition is for tabs only")
  const badStep = await faultOf(window.steps([{ do: "click", at: "n1" }]))
  assert.equal(badStep.code, "invalid-request")
  assert.match(badStep.message, /do is click, setValue, pressKey, scroll or selectOption; at is \{role,name,within\?\}/)
  assert.equal(sent.length, 0)
}

console.log("Control steps: each input sent once; an unmet change or unknown outcome stops the rest; destructive steps need allowDestructive")
