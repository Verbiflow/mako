import assert from "node:assert/strict"
import { test } from "node:test"
import { NotebookChangeSchema } from "../dist/automation-notebooks.js"

test("notebooks bound UTF-8 bytes and reject malformed text and blind writes", () => {
  const write = { action: "write", base: 0, op: crypto.randomUUID(), generation: crypto.randomUUID(), text: "😀".repeat(16384) }
  assert.deepEqual(NotebookChangeSchema.parse(write), write)
  for (const bad of [{ text: write.text + "x" }, { text: "\ud800" }, { base: undefined }, { account: "other" }]) {
    assert.equal(NotebookChangeSchema.safeParse({ ...write, ...bad }).success, false)
  }
})
