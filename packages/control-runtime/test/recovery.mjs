import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { ControlFault, operationLabel } from "@mako/control/control"
import { ControlProgramRuntime } from "@mako/control/program"
import { controlAgent, JS_REPORT_META } from "@mako/control-runtime/mcp"
import { serveControlSession } from "../dist/control-session-server.js"

// Use the same worker and synthetic target on both transports. Never drive a real window.
const root = await mkdtemp(join(tmpdir(), "r"))
const artifacts = join(root, "artifacts")
const sent = []
let loseReply = false
let stopped = false
const worker = new ControlProgramRuntime({
  namespace: "control",
  actions: [],
  artifacts,
  call: async ({ action, operation, target }) => {
    sent.push(action)
    if (action === "observe" && stopped) throw new ControlFault("person-stopped", "Stopped.", "not-dispatched")
    if (action === "observe") return {
      target, observation: "o1", nodes: [], lines: [],
      coverage: { complete: true, omitted: null, textComplete: true },
    }
    assert.equal(action, "dispatch")
    assert.equal(operation.kind, "activate")
    if (loseReply) throw new ControlFault("timed-out", "Lost reply." + "x".repeat(35000), "unknown")
    return { status: "dispatched", actionId: "1", route: "accessibility", delivery: "background", verification: "not-requested", guard: { status: "settled" } }
  },
  effect: ({ action, operation }) => action === "dispatch" ? operationLabel(operation) : undefined,
  image: () => [{ type: "image", mimeType: "image/png", data: "AA==" }],
  fault: ({ code, message, outcome }) => new ControlFault(code, message, outcome),
})
const session = {
  execute: ({ source }, signal, options) => worker.run(source, signal, options),
  status: async () => ({ artifacts }),
  close: () => worker.close(),
}
const agent = controlAgent(session)
const js = code => agent({ method: "js", code }, new AbortController().signal)
const bridge = await serveControlSession(session, { directory: join(root, "s") })
const cli = async source => {
  // Merge the streams as a shell does. A clipped preview must start with the failure.
  const combined = join(root, "combined")
  const file = await open(combined, "w")
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.resolve("@mako/control-runtime/cli")),
      "exec", "--session-file", bridge.file, "--source-file", "-"], { stdio: ["pipe", file.fd, file.fd] })
    child.stdin.end(source)
    const exit = await new Promise((resolve, reject) => child.once("error", reject).once("close", resolve))
    const [err, out, end] = (await readFile(combined, "utf8")).split("\n")
    assert.equal(end, "")
    return { exit, err, fault: JSON.parse(err), output: JSON.parse(out) }
  } finally {
    await file.close()
  }
}
const click = 'const win=control.window({pid:41,window_id:7}); await win.click("n1");'
const large = 'console.log("x".repeat(35000)); '
const expect = 'await win.expect({role:"dialog"},{timeoutMs:0})'
try {
  for (const lost of [false, true]) {
    loseReply = lost
    const source = large + click + expect
    const effects = loseReply ? "0 completed, 1 unknown" : "1 completed, 0 unknown"
    const dispatched = loseReply ? ["dispatch"] : ["dispatch", "observe"]
    const answer = await js(source)
    assert.equal(answer.isError, true)
    const head = answer.content[0].text
    assert.ok(head.length < 256 && head.includes(effects))
    assert.match(head, /Do not rerun.*Check the exact target/)
    assert.deepEqual(answer._meta[JS_REPORT_META].effects, [{ call: "click n1", outcome: loseReply ? "unknown" : "completed" }])
    assert.deepEqual(sent.splice(0), dispatched)
    const { exit, err, fault, output } = await cli(source)
    assert.equal(exit, loseReply ? 4 : 5)
    assert.equal(fault.code, loseReply ? "timed-out" : "assertion-failed")
    assert.equal(fault.recovery.dispatch, loseReply ? "unknown" : "not-sent")
    const preview = err.slice(0, 256)
    assert.ok(preview.includes(effects), preview)
    assert.match(preview, /Do not rerun.*Observe/)
    assert.match(fault.message, /click n1/)
    assert.equal(output[0].value, "x".repeat(35000))
    assert.deepEqual(sent.splice(0), dispatched)
  }
  loseReply = false
  const invalid = await js(large + click + 'await win.click("n2",{count:-1})')
  assert.match(invalid.content[0].text, /not sent.*1 completed.*Check the exact target/)
  assert.deepEqual(sent.splice(0), ["dispatch"])

  stopped = true
  const stop = await cli(large + click + expect)
  assert.match(stop.err.slice(0, 256), /1 completed.*Stop here. Do not rerun/)
  assert.doesNotMatch(stop.fault.message, /Observe/)
  assert.deepEqual(sent.splice(0), ["dispatch", "observe"])
  stopped = false

  // An oversized log whose artifact cannot be saved must not erase a successful action.
  await writeFile(artifacts, "not a directory")
  for (const tail of ['"x".repeat(50000)', 'console.log("x".repeat(50000)); throw Error("later")']) {
    const failure = await js(click + tail)
    assert.equal(failure.isError, true)
    assert.deepEqual(failure._meta[JS_REPORT_META].effects, [{ call: "click n1", outcome: "completed" }])
    assert.match(failure.content.map(block => block.text).join(" "), /click n1.*do not rerun/)
    if (tail.includes("later")) assert.equal(failure._meta[JS_REPORT_META].error.message, "later")
    assert.deepEqual(sent.splice(0), ["dispatch"])
  }
  const image = await cli(click + "emitImage({})")
  assert.equal(image.fault.code, "result-unavailable")
  assert.match(image.err.slice(0, 256), /1 completed.*Do not rerun.*Observe/)
  assert.equal(image.output[0].value.image, "unsaved")
  assert.deepEqual(sent.splice(0), ["dispatch"])
  console.log("Synthetic clicks survive failed assertions, lost replies, truncated diagnostics and unsaved output in the control worker")
} finally {
  await bridge.close()
  await rm(root, { recursive: true, force: true })
}
