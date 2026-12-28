import assert from "node:assert/strict"
import { favoritesSchema, toggleFavorite, type Favorite } from "../src/lib/model-favorites"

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
