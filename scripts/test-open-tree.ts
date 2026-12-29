import assert from "node:assert/strict"
import { previewFiles, windowsTreeFiles } from "@mako/host/workspaces/open-files"

for (const reply of [undefined, [], [""], ["clear"], ["done"], ["clear", "done", "extra"], ["held", "clear"], ["unknown", "done"]]) {
  await assert.rejects(windowsTreeFiles("tree", async () => reply), /incomplete/)
}

const seen: string[] = []
const inspect = previewFiles(Object.assign((root: string) => windowsTreeFiles(root, async args => {
  assert.deepEqual(args, ["tree-use", root])
  seen.push(root)
  return [seen.length === 1 ? "clear" : "held", "done"]
}), { scoped: true }))
assert.deepEqual(await inspect("first"), [])
assert.deepEqual(await inspect("second"), ["second"])
assert.deepEqual(await inspect("first"), ["first"])
assert.deepEqual(seen, ["first", "second", "first"])
let reads = 0
const snapshot = previewFiles(async () => { reads++; return ["second"] })
await snapshot("first")
assert.deepEqual(await snapshot("second"), ["second"])
assert.equal(reads, 1)
