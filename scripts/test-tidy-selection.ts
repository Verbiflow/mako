import assert from "node:assert/strict"
import { test } from "node:test"
import { reviewSelection, toggleAvailable, toggleReview } from "../src/lib/tidy-selection"

const rows = ["one", "two", "three", "four"].map((id) => ({ id, thread: id, activity: 5 }))
const selected = new Set(rows.map(row => row.id))

test("a review never approves or rejects new, changed or withdrawn suggestions", () => {
  const [one, two, three] = rows
  const current = [one!, { ...two!, activity: 6 }, { ...three!, id: "again" }]
  const selection = reviewSelection(rows, current, selected)
  assert.deepEqual(selection.checked, [one])
  assert.deepEqual(selection.unchecked, [])
  assert.equal(selection.stale.size, 3)
  assert.equal(selection.added, 2)
})

test("shift applies the clicked checkbox to the range in either direction", () => {
  const fewer = toggleReview(rows, selected, "four", "two")
  assert.deepEqual([...fewer], ["one"])
  assert.deepEqual(toggleReview(rows, fewer, "two", "four"), selected)
  const selection = reviewSelection(rows, rows.slice(0, 3), fewer)
  assert.deepEqual(selection.checked, rows.slice(0, 1))
  assert.deepEqual(selection.unchecked, rows.slice(1, 3))
  assert.equal(selected.size, 4)
})

test("offline rows never become unintentional dismissals or approvals on reconnect", () => {
  const away = rows.map(row => ({ ...row, blocked: "Device offline" }))
  const disconnected = reviewSelection(rows, away, selected)
  assert.equal(disconnected.blocked.size, rows.length)
  assert.deepEqual([...disconnected.checked, ...disconnected.unchecked], [])
  const reconnected = reviewSelection(rows.map(row => ({ ...row, blocked: "Device offline" })), rows, new Set())
  assert.equal(reconnected.stale.size, rows.length)
  assert.deepEqual([...reconnected.checked, ...reconnected.unchecked], [])
})

test("refresh keeps choices by suggestion ID while the owner list changes order", () => {
  const checked = toggleReview(rows, selected, "two")
  const changed = rows.map(row => row.id === "four" ? { ...row, blocked: "Device offline" } : row).reverse()
  const review = reviewSelection(rows, changed, checked)
  assert.deepEqual(review.checked.map(row => row.id), ["one", "three"])
  assert.deepEqual(review.unchecked.map(row => row.id), ["two"])
  assert.equal(review.blocked.get("four"), "Device offline")
})

test("a changed owner requires a new review, while an unchanged remote suggestion remains reviewable", () => {
  const remote = rows.map(row => ({ ...row, ownerElsewhere: true, device: "Studio" }))
  const moved = remote.map(row => row.id === "one" ? { ...row, ownerElsewhere: false, device: "This device" } : row)
  const review = reviewSelection(remote, moved, selected)
  assert.deepEqual(review.checked, remote.slice(1))
  assert.deepEqual([...review.stale], ["one"])
  assert.deepEqual(review.unchecked, [])
})

test("select all available leaves offline and stale choices alone", () => {
  const current = [rows[0]!, rows[1]!, { ...rows[2]!, blocked: "Offline" }]
  const picked = new Set(["one", "four"])
  const review = reviewSelection(rows, current, picked)
  assert.deepEqual(review.available.map(row => row.id), ["one", "two"])
  assert.equal(review.blocked.size + review.stale.size, 2)
  const all = toggleAvailable(review.available, picked, true)
  assert.deepEqual(all, new Set(["one", "two", "four"]))
  assert.deepEqual(toggleAvailable(review.available, all, false), new Set(["four"]))
})
