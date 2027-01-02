import assert from "node:assert/strict"
import test from "node:test"
import {
  applicationGuidance,
  guidanceVersion,
} from "../../../dist/computer/applications/catalog.js"
import { macGuidance } from "../../../dist/computer/applications/mac.js"

const expected = new Map([
  ["com.tinyspeck.slackmacgap", "Slack"],
  ["com.microsoft.VSCode", "VS Code"],
  ["com.microsoft.Excel", "Excel"],
  ["com.microsoft.Word", "Word"],
])

test("every registered identity has one short, printable, distinct hint", () => {
  assert.equal(guidanceVersion, "1")
  assert.deepEqual(Object.keys(macGuidance).sort(), [...expected.keys()].sort())
  assert.equal(new Set(Object.values(macGuidance)).size, expected.size)
  for (const [id, label] of expected) {
    const hint = applicationGuidance("darwin", id)
    assert.equal(hint, macGuidance[id])
    assert.match(hint, /^[ -~]+$/)
    assert.equal(hint.trim(), hint)
    assert.ok(hint.includes(label))
    assert.ok(Buffer.byteLength(hint) <= 512)
  }
})

test("only exact Mac bundle identifiers select advice", () => {
  for (const [id, label] of expected) {
    for (const platform of [
      "win32",
      "linux",
      "Darwin",
      "macOS",
      "",
      undefined,
      null,
    ]) {
      assert.equal(applicationGuidance(platform, id), undefined)
    }
    for (const other of [
      label,
      id.toUpperCase(),
      " " + id,
      id + "\n",
      id + ".helper",
      id + "Insiders",
      [id],
      { bundle_id: id },
      "",
      null,
      undefined,
      "__proto__",
      "constructor",
      "toString",
    ]) {
      assert.equal(applicationGuidance("darwin", other), undefined)
    }
  }
})
