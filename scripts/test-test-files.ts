import assert from "node:assert/strict"
import { foldTestFiles, foldedTestWords, isTestFile } from "../src/lib/test-files.ts"

// What Changes folds when test files are kept folded: one rule for the Files list and the Review stream.

const tests = [
  "src/net/retry.test.ts",
  "src/net/retry.spec.tsx",
  "web/checkout.e2e.ts",
  "src/__tests__/retry.ts",
  "src/__mocks__/fetch.ts",
  "src/__snapshots__/retry.test.ts.snap",
  "tests/retry.rs",
  "test/helpers.js",
  "spec/models/user_spec.rb",
  "app/models/user_spec.rb",
  "pkg/retry/retry_test.go",
  "lib/retry_test.py",
  "lib/test_retry.py",
  "scripts/test-retry.ts",
  "Sources/RetryTests.swift",
  "app/src/RetryTest.kt",
  "core/RetrySpec.scala",
  "e2e/login.ts",
  "fixtures/payload.json",
  "internal/testdata/body.txt",
  "Tests/Unit/retry.swift",
]
for (const path of tests) assert.equal(isTestFile(path), true, `${path} is a test file`)

const sources = [
  "src/net/retry.ts",
  "src/testing/harness.ts",
  "src/contest/entries.ts",
  "src/latest.ts",
  "src/attest.ts",
  "src/Contest.java",
  "docs/testing.md",
  "src/test-results-view.css",
  "README.md",
  "package.json",
  "src/specification.ts",
  "lib/protest.py",
]
for (const path of sources) assert.equal(isTestFile(path), false, `${path} isn't a test file`)

const files = [{ path: "src/a.ts" }, { path: "src/a.test.ts" }, { path: "tests/b.rs" }, { path: "src/b.ts" }]
assert.deepEqual(foldTestFiles(files, false), { shown: files, folded: 0 }, "nothing folds while test files are listed")
assert.deepEqual(foldTestFiles(files, true), { shown: [files[0], files[3]], folded: 2 }, "folded, the tests leave the list and are counted")
const plain = [{ path: "src/a.ts" }]
assert.equal(foldTestFiles(plain, true).shown, plain, "a list without tests is the same list, so nothing downstream redraws")
assert.deepEqual(foldTestFiles([{ path: "a.test.ts" }], true), { shown: [], folded: 1 }, "a change that is all tests folds to nothing")

assert.equal(foldedTestWords(1), "1 test file folded")
assert.equal(foldedTestWords(4), "4 test files folded")

console.log("test files: ok")
