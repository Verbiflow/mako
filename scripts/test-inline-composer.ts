import assert from "node:assert/strict"
import { favoritesSchema, toggleFavorite, type Favorite } from "../src/lib/model-favorites"
import { inlineOptions } from "../src/components/composer/inline-options"
import type { ModelOption } from "@mako/sessions/settings"

const entries = [
  { harness: "first", model: "shared" },
  { harness: "first", model: "second" },
  { harness: "other", model: "shared" },
]
const favorites = entries.reduce<Favorite[]>(toggleFavorite, [])
assert.deepEqual(favorites, entries)
assert.deepEqual(entries.reduce(toggleFavorite, favorites), [])
assert.deepEqual(favoritesSchema.parse({ a: favorites, b: [] }), { a: entries, b: [] })
assert.equal(favoritesSchema.safeParse({ a: [{ harness: "default" }] }).success, false)

const effort: ModelOption = {
  kind: "select", role: "reasoning", label: "Think", id: "mode",
  values: [{ value: "quick", label: "Low" }, { value: "deep", label: "High" }],
}
const speed: ModelOption = { kind: "boolean", role: "speed", label: "Quick", id: "quick" }
const tier: ModelOption = {
  kind: "select", role: "speed", label: "Service", id: "tier",
  values: [{ value: "base", label: "Normal" }, { value: "priority", label: "Priority" }],
  booleanValues: { on: "priority", off: "base" },
}
const known = (value: string | boolean) => ({ kind: "known" as const, source: "provider" as const, value })
assert.equal(inlineOptions([effort], { mode: known("deep") }).effort?.level, 1)
assert.equal(inlineOptions([effort], { mode: known("missing") }).effort, undefined)
assert.equal(inlineOptions([effort], { mode: { kind: "unknown" } }).effort, undefined)
assert.equal(inlineOptions([speed], { quick: known(false) }).fast?.next, true)
assert.equal(inlineOptions([tier], { tier: known("priority") }).fast?.next, "base")
assert.equal(inlineOptions([{ ...tier, booleanValues: undefined }], { tier: known("base") }).fast, undefined)
assert.equal(inlineOptions([{ ...speed, disabledReason: "Unavailable" }], { quick: known(false) }).fast, undefined)
assert.equal(inlineOptions([], {}).fast, undefined)

const multi = { ...tier, values: [...tier.values, { value: "ultrafast", label: "Ultrafast" }] }
assert.equal(inlineOptions([multi], { tier: known("base") }).fast, undefined)
assert.equal(inlineOptions([multi], { tier: known("ultrafast") }).speedMenu?.level, 2)
assert.equal(inlineOptions([speed], {}).speedMenu?.level, -1)
assert.equal(inlineOptions([effort], {}).effortMenu?.level, -1)
const sparse = {
  id: "family", label: "Family", options: [effort, speed],
  variants: [
    { id: "quick", label: "Quick", values: { mode: "quick", quick: false } },
    { id: "deep", label: "Deep", values: { mode: "deep", quick: false } },
    { id: "priority", label: "Priority", values: { mode: "deep", quick: true } },
  ],
}
assert.equal(inlineOptions(sparse.options, { mode: known("quick"), quick: known(false) }, sparse).fast, undefined)
assert.equal(inlineOptions(sparse.options, { mode: known("deep"), quick: known(true) }, sparse).effort, undefined)
assert.equal(inlineOptions(sparse.options, { mode: known("deep"), quick: known(false) }, sparse).fast?.next, true)
