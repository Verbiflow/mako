import assert from "node:assert/strict"
import { test } from "node:test"
import { ProjectSlotSchema, plainProtocolValue } from "../dist/handoff-project.js"
const slot = () => ({ slot: "primary", kind: "primary", url: "https://github.com/Owner/Primary", repositoryId: "R1", path: "/Users/fixture/project/primary", checkpoint: "a".repeat(64) })
test("a slot's repository reads in GitHub's case", () => assert.equal(ProjectSlotSchema.parse(slot()).url, "https://github.com/owner/primary"))
for (const url of ["https://github.com:443/O/R", "https://github.com/O/R?x", "https://github.com/O/%52", "https://other.invalid/O/R", "https://github.com/O/R.git"]) test("repository aliases/redirect targets refused: " + url, () => assert.equal(ProjectSlotSchema.safeParse({ ...slot(), url }).success, false))
test("data copier refuses hostile nested getter before execution", () => { let invoked = 0; const nested = Object.defineProperty({}, "secret", { enumerable: true, get() { invoked++; return "SYNTHETIC_CANARY" } }); assert.throws(() => plainProtocolValue({ nested }), /bad-input/); assert.equal(invoked, 0) })
test("data copier bounds cyclic/oversized/nondata inputs", () => { const cyclic = {}; cyclic.self = cyclic; for (const value of [cyclic, { huge: "x".repeat(32769) }, { callback() {} }, Object.assign(new Date(), { value: "x" })]) assert.throws(() => plainProtocolValue(value), /bad-input/) })
test("60KB aggregate refuses before any JSON serialization", () => {
  const original = JSON.stringify; let calls = 0
  try { JSON.stringify = (...args) => { calls++; return original(...args) }; assert.throws(() => plainProtocolValue({ a: "x".repeat(20000), b: "x".repeat(20000), c: "x".repeat(20000) }), /bad-input/) }
  finally { JSON.stringify = original }
  assert.equal(calls, 0)
})
test("many-key budget stops descriptor reads incrementally", () => {
  const source = Object.fromEntries(Array.from({ length: 500 }, (_, index) => ["key" + index, "x".repeat(100)])); let descriptors = 0
  const value = new Proxy(source, { getOwnPropertyDescriptor(target, key) { descriptors++; return Reflect.getOwnPropertyDescriptor(target, key) } })
  assert.throws(() => plainProtocolValue(value), /bad-input/); assert.ok(descriptors > 1 && descriptors < 500)
})
for (const [name, value, fits] of [["UTF8", "€", 10922], ["astral", "😀", 8191], ["short escape", "\n", 16383], ["long escape", "\u0000", 5461], ["lone surrogate", "\ud800", 5461]]) test("incremental JSON byte accounting " + name, () => {
  assert.equal(plainProtocolValue(value.repeat(fits)), value.repeat(fits)); assert.throws(() => plainProtocolValue(value.repeat(fits + 1)), /bad-input/)
})
test("large key charged before descriptor lookup, no arbitrary value coercion", () => {
  let reads = 0; const key = "k".repeat(32769)
  const value = new Proxy({}, { ownKeys: () => [key], getOwnPropertyDescriptor: () => { reads++; return { value: "x", enumerable: true, configurable: true } } })
  assert.throws(() => plainProtocolValue(value), /bad-input/); assert.equal(reads, 0)
})
test("incremental copier still rejects nonenumerable/index accessors without running them", () => {
  let invoked = 0; const object = Object.defineProperty({}, "hidden", { get() { invoked++; return "x" } }); const array = []
  Object.defineProperty(array, "0", { enumerable: true, get() { invoked++; return "x" } })
  assert.throws(() => plainProtocolValue(object), /bad-input/); assert.throws(() => plainProtocolValue(array), /bad-input/); assert.equal(invoked, 0)
})
test("proxy ownKeys failure propagates; parser does not promise synchronous preemption", () => {
  const error = new Error("synthetic-ownKeys-failure"), proxy = new Proxy({}, { ownKeys() { throw error } })
  assert.throws(() => plainProtocolValue(proxy), (value) => value === error)
})

test("node and depth caps remain separate from the byte cap", () => {
  assert.equal(plainProtocolValue(Array(4095).fill(null)).length, 4095)
  assert.throws(() => plainProtocolValue(Array(4096).fill(null)), /bad-input/)
  const nested = count => { let value = null; for (let i = 0; i < count; i++) value = { child: value }; return value }
  assert.ok(plainProtocolValue(nested(16)))
  assert.throws(() => plainProtocolValue(nested(17)), /bad-input/)
})
test("bounded copier rejects a type-tag accessor without using object formatting", () => {
  let reads = 0
  const value = Object.defineProperty({}, Symbol.toStringTag, { get() { reads++; return "Object" } })
  assert.throws(() => plainProtocolValue(value), /bad-input/)
  assert.equal(reads, 0)
  // Existing toString-based classifiers cannot replace these checks at this hostile boundary.
  assert.equal(Object.prototype.toString.call(value), "[object Object]")
  assert.equal(reads, 1)
})
