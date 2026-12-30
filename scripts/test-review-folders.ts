import assert from "node:assert/strict"
import { reviewFolders } from "../src/lib/review-folders"

const folders = reviewFolders([
  "index.ts", "src/index.ts", "one/src/index.ts", "two/src/index.ts", "lib/index.ts", "lib/other.ts",
].map((path) => ({ path })))
assert.deepEqual(Object.fromEntries(folders), {
  "index.ts": ".",
  "src/index.ts": "./src",
  "one/src/index.ts": "one/src",
  "two/src/index.ts": "two/src",
  "lib/index.ts": "lib",
})

const files = Array.from({ length: 5000 }, (_, index) => ({ path: `packages/${index}/src/index.ts` }))
const repeated = reviewFolders(files)
assert.equal(repeated.size, files.length)
assert.equal(repeated.get("packages/4999/src/index.ts"), "4999/src")
