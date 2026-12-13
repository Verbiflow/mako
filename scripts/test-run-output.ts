import assert from "node:assert/strict"
import { runExcerpt } from "@mako/host/base/diagnostic-output"
import { HostStopping } from "@mako/host/base/host-stopping"
import { OUTPUT_BUDGET, cleanOutput, presentOutput } from "@mako/host/workspaces/run-output"

// Colour codes, in-place redraws and back-to-back repeats go; every other line stays, in order.
assert.equal(
  cleanOutput("\u001b[32m✓ ok\u001b[39m\r\n 10%\r 55%\r100%\nwarn: x\nwarn: x\nwarn: x\n\n\n\nsrc/a.ts:3:1 error TS2322\u0007   \n"),
  "✓ ok\n100%\nwarn: x  [repeated 3 times]\n\nsrc/a.ts:3:1 error TS2322",
)
assert.equal(presentOutput("", "/tmp/run.log"), "(no output)")

// Output that fits is returned whole.
const short = Array.from({ length: 300 }, (_, index) => `line ${index}`).join("\n")
assert.equal(presentOutput(short, "/tmp/run.log"), short)

// Longer output keeps every error with its surroundings and the run's end, marks each gap, and names the whole log.
const long = Array.from({ length: 10_000 }, (_, index) =>
  index === 1_234 ? "src/app.ts:12:5 - error TS2345: wrong type" : index === 5_000 ? "FAIL test/b.test.ts" : `passed case ${index}`,
).join("\n")
const shown = presentOutput(long, "/tmp/run.log")
const lines = shown.split("\n")
assert.match(lines[0]!, /^10000 lines, \d+ characters; shown are the start, matching diagnostics .* All of it is in \/tmp\/run\.log: read the part you need from there\.$/)
assert.ok(shown.includes("passed case 1232\npassed case 1233\nsrc/app.ts:12:5 - error TS2345: wrong type\npassed case 1235\npassed case 1236"))
assert.ok(shown.includes("FAIL test/b.test.ts"))
assert.ok(shown.includes("[…]"))
assert.ok(shown.endsWith("passed case 9999"))
assert.ok(lines.length < 120)

// More errors than a reply holds: keep both ends and respect the budget.
const errors = Array.from({ length: 50_000 }, (_, index) => `src/f${index}.ts:1:1 error TS1005`).join("\n")
const capped = presentOutput(errors, "/tmp/run.log")
assert.ok(capped.includes("src/f0.ts") && capped.endsWith("src/f49999.ts:1:1 error TS1005"))
assert.ok(capped.split("\n").length <= OUTPUT_BUDGET.lines + 1)
assert.ok(capped.length <= OUTPUT_BUDGET.chars + 400)

// A smaller budget, as when failed steps share one reply, holds to its share and still ends with the run's end.
const share = { lines: Math.floor(OUTPUT_BUDGET.lines / 3), chars: Math.floor(OUTPUT_BUDGET.chars / 3) }
const shared = presentOutput(long, "/tmp/step.log", share)
assert.ok(shared.split("\n").length <= share.lines + 2 && shared.length <= share.chars + 400, `${shared.split("\n").length} lines, ${shared.length} characters`)
assert.ok(shared.includes("src/app.ts:12:5 - error TS2345: wrong type") && shared.endsWith("passed case 9999"))

// A decisive cause can follow hundreds of locations, or be overwritten by the next terminal redraw.
const stack = Array.from({ length: 900 }, (_, i) => "src/file.ts:" + i).join("\n")
const dense = presentOutput(stack + "\ncontext\nFATAL stopped\rprogress\n" + stack, "/tmp/log")
assert.ok(dense.includes("context\nFATAL stopped\nprogress"))
assert.ok(dense.endsWith("src/file.ts:899"))
const giant = "🧪".repeat(10_000) + " Error cause " + "x".repeat(20_000) + "done"
const one = presentOutput(giant, "/tmp/log")
assert.ok(one.includes("Error cause") && one.endsWith("done") && one.isWellFormed())
assert.ok(one.length <= OUTPUT_BUDGET.chars + 400)
assert.equal(cleanOutput("API_TOKEN=" + "x".repeat(32_000) + "\nError"), "API_TOKEN=…\nError")

// Even an edge row can have a cause beyond its visible slice, before or after a long record.
for (const raw of [giant + "\nsummary", "start\n" + giant]) {
  for (const reply of [presentOutput(raw, "/tmp/log"), runExcerpt(raw.split("\n"), { chars: 32_000 }).text]) {
    assert.ok(reply.includes("Error cause") && reply.isWellFormed())
    assert.ok(reply.includes(raw.slice(0, 10)) && reply.endsWith(raw.slice(-10)))
  }
}
for (const raw of [giant + "\n" + long, long + "\n" + giant, long + "\n" + giant + "\nend", "start\n" + giant + "\n" + long]) {
  const reply = presentOutput(raw, "/tmp/log", share)
  assert.ok(reply.includes("Error cause") && reply.isWellFormed())
  assert.ok(reply.length <= share.chars + 400 && reply.split("\n").length <= share.lines + 1)
}
for (const prefix of ["TOKEN=Bearer ", "API_TOKEN: Basic ", "Authorization: Bearer ", "Authorization=Basic "]) {
  assert.equal(cleanOutput(prefix + "x".repeat(512)).includes("xxx"), false)
}
for (const label of ["unexpected token=", "unexpected auth_token: ", "expected token: ", "unexpected token: "]) {
  assert.ok(!cleanOutput(label + '"value"').includes("value"))
}
assert.equal(cleanOutput("unexpected token='}' expected token: ','"), "unexpected token=… expected token: …")

// A cause straddling either cut must not be split, duplicated or dropped.
for (const at of [2_995, 7_995, 33_995, 37_995]) {
  const row = "x".repeat(at) + " SyntaxError: Unexpected token: '}' at 27:1 " + "y".repeat(40_000 - at)
  for (const raw of [row, row + "\nsummary", "start\n" + row]) {
    for (const reply of [presentOutput(raw, "/tmp/log"), runExcerpt(raw.split("\n"), { chars: 32_000 }).text]) {
      assert.equal(reply.split("SyntaxError: Unexpected token: '}' at 27:1").length, 2)
    }
  }
}

const host = new HostStopping()
host.masked = (text) => text.replaceAll("private fixture", "…")
assert.equal(host.run(() => cleanOutput("Error: private fixture\n" + JSON.stringify({ token: "x".repeat(512) }))), 'Error: …\n{"token":…}')
const different = errors.replace("src/f30000.ts:1:1 error TS1005", "npm ERR! EACCES")
assert.ok(presentOutput(different, "/tmp/run.log").includes("npm ERR! EACCES"))

console.log("Run output: noise removed, whole output when it fits, errors and the end kept when it doesn't, with the log named, within a smaller share too")
