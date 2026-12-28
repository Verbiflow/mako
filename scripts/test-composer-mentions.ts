import assert from "node:assert/strict"
import { FileIndexCore } from "@mako/host/contracts/file-index"
import { fileSuggestions } from "../src/components/composer/file-suggestions"

const index = new FileIndexCore(Array.from({ length: 100_000 }, (_, i) => `packages/lib${i % 400}/src/components/widget-${i}.tsx`))
const source = {
  folders: async (...args: Parameters<FileIndexCore["folders"]>) => index.folders(...args),
  find(query: string, limit?: number) {
    assert.equal(limit, 36)
    return Promise.resolve(index.find(query, limit))
  },
}
const read = (query: string) => fileSuggestions(source, query)
assert.equal((await read(""))[0]?.path, "packages")
assert.equal((await read("lib123/"))[0]?.path, "packages/lib123")
assert.equal((await read("widget-99999"))[0]?.path, "packages/lib399/src/components/widget-99999.tsx")
assert.equal((await read("wgt")).length, 9)
assert.deepEqual(await read("missing"), [])
index.add("missing.ts")
assert.equal((await read("missing"))[0]?.path, "missing.ts")
index.remove("missing.ts")
assert.deepEqual(await read("missing"), [])
