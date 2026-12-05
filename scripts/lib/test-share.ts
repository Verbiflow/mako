import { test as nodeTest, type TestFn, type TestOptions } from "node:test"

/**
 * `test` from node:test, running one share of a file's tests when `MAKO_TEST_SHARE` is `k/n`: the k-th of every n, in
 * the file's order, the rest reported skipped. Unset, every test runs. CI spreads one long file over shards so
 * (`ci-gate.mjs`); each test of such a file stands on its own.
 */
const share = process.env.MAKO_TEST_SHARE
const [part, of] = share ? share.split("/").map(Number) : [1, 1]
if (!Number.isInteger(part) || !Number.isInteger(of) || part < 1 || part > of) throw new Error(`MAKO_TEST_SHARE is k/n, 1 ≤ k ≤ n: ${share}`)
let index = 0

export function test(name: string, fn: TestFn): Promise<void>
export function test(name: string, options: TestOptions, fn: TestFn): Promise<void>
export function test(name: string, optionsOrFn: TestOptions | TestFn, maybeFn?: TestFn): Promise<void> {
  const [options, fn] = typeof optionsOrFn === "function" ? [{}, optionsOrFn] : [optionsOrFn, maybeFn!]
  const mine = index++ % of === part - 1
  return nodeTest(name, mine ? options : { ...options, skip: `MAKO_TEST_SHARE=${share} runs another share` }, fn)
}
