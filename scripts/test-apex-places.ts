import assert from "node:assert/strict"
import { addApexFolder, apexTiles, arrangeApexes, deleteApexFolder, fittedApexPlaces, folderThreadsToPromote, foldApexFolder, freshFolderName, moveApexFolder, NO_APEX_PLACES, placeApex, promoteFolder, readApexPlaces, renameApexFolder, sortApexes, type ApexPlaces } from "@mako/host/contracts/apex-places"
import { readPreference } from "@mako/host/contracts/preferences"

/**
 * The rail's Apex folders and their order (`rail.apexes`): how a kept value is read, how each list orders under each
 * sort, where a dragged Apex lands, what folder edits do, and which Apexes stand pinned as tiles above them.
 */

const row = (thread: string, at: string, created: number) => ({ thread, at, created })
// a worked last, d made last.
const rows = [row("a", "2026-12-01T10:00:00Z", 1), row("b", "2026-12-01T09:00:00Z", 3), row("c", "2026-12-01T08:00:00Z", 2), row("d", "2026-12-01T07:00:00Z", 4)]
const threads = (list: readonly { thread: string }[]) => list.map((each) => each.thread)

// Read leniently: a damaged field is its default, a damaged folder dropped, an Apex named twice kept where it was first.
assert.deepEqual(readApexPlaces(undefined), NO_APEX_PLACES)
assert.deepEqual(readApexPlaces({ sort: "sideways", folders: "no", loose: [1] }), NO_APEX_PLACES)
assert.deepEqual(readApexPlaces({ sort: "manual", folders: [{ id: "f", name: "Design", apexes: ["a", "b"] }, { id: "", name: "x", apexes: [] }], loose: ["b", "c"] }), { sort: "manual", folders: [{ id: "f", name: "Design", apexes: ["a", "b"] }], loose: ["c"] })
assert.equal(readPreference("rail.apexes", { sort: "manual", folders: [], loose: [] })?.sort, "manual", "the account reads it by its schema")
assert.equal(readPreference("rail.apexes", { sort: "manual" }), undefined, "and a value it can't read is none")

// Updated, the default: the one worked last first. Created: the newest first. Manual: the unplaced (new) first, newest
// first, then as placed.
assert.deepEqual(threads(arrangeApexes(rows, NO_APEX_PLACES).loose), ["a", "b", "c", "d"])
assert.deepEqual(threads(arrangeApexes(rows, { ...NO_APEX_PLACES, sort: "created" }).loose), ["d", "b", "c", "a"])
assert.deepEqual(threads(arrangeApexes(rows, { sort: "manual", folders: [], loose: ["c", "a"] }).loose), ["d", "b", "c", "a"])

const tied = ["c", "a", "b"].map((id) => row(id, "", Number.NaN))
for (const sort of ["manual", "created", "updated"] as const) {
  const places = { ...NO_APEX_PLACES, sort }
  assert.deepEqual(threads(arrangeApexes(tied, places).loose), threads(arrangeApexes(tied.toReversed(), places).loose), "equal dates cannot expose the device’s input order")
}
const partial = placeApex({ ...NO_APEX_PLACES, sort: "manual", loose: ["a", "b", "c"] }, "c", { folder: null, before: "a" }, { "": ["a", "c"] })
assert.deepEqual(partial.loose, ["c", "a", "b"], "a hidden Apex stays after its neighbor")
assert.deepEqual(placeApex({ ...NO_APEX_PLACES, sort: "manual", loose: ["a", "b", "c"] }, "d", { folder: null, before: "c" }, { "": ["a", "c"] }).loose, ["a", "b", "d", "c"], "a partial view preserves other Apexes’ relative order")

// A folder holds its Apexes, ordered by the same sort; the rest stand at the top level.
const folder: ApexPlaces = { sort: "updated", folders: [{ id: "f", name: "Design", apexes: ["c", "b"] }], loose: [] }
const arranged = arrangeApexes(rows, folder)
assert.deepEqual(threads(arranged.folders[0]!.rows), ["b", "c"])
assert.deepEqual(threads(arranged.loose), ["a", "d"])
assert.deepEqual(threads(arrangeApexes(rows, { ...folder, sort: "manual" }).folders[0]!.rows), ["c", "b"])

// Dragged under Manual, the list it lands in stays as drawn, with it at its place.
const manual: ApexPlaces = { sort: "manual", folders: [{ id: "f", name: "Design", apexes: [] }], loose: [] }
const shown = { "": ["a", "b", "c", "d"] }
let placed = placeApex(manual, "d", { folder: null, before: "b" }, shown)
assert.deepEqual(placed.loose, ["a", "d", "b", "c"])
placed = placeApex(placed, "b", { folder: "f", before: null }, { "": ["a", "d", "b", "c"], f: [] })
assert.deepEqual(placed.folders[0]!.apexes, ["b"])
assert.deepEqual(placed.loose, ["a", "d", "c"], "into a folder, it leaves the top level")
placed = placeApex(placed, "a", { folder: "f", before: "b" }, { "": ["a", "d", "c"], f: ["b"] })
assert.deepEqual(placed.folders[0]!.apexes, ["a", "b"])
placed = placeApex(placed, "b", { folder: null, before: null }, { "": ["d", "c"], f: ["a", "b"] })
assert.deepEqual([placed.folders[0]!.apexes, placed.loose], [["a"], ["d", "c", "b"]], "out of a folder, to the end of the top level")
// Under Updated only the folder changes: it goes in first, and leaves the top level's places alone.
const updated = placeApex({ ...placed, sort: "updated" }, "c", { folder: "f", before: null }, {})
assert.deepEqual([updated.folders[0]!.apexes, updated.loose], [["c", "a"], ["d", "b"]])

// Manual the first time keeps the top level as drawn; back to it later, as the person left it.
assert.deepEqual(sortApexes(NO_APEX_PLACES, "manual", { "": ["c", "a"] }).loose, ["c", "a"])
assert.deepEqual(sortApexes({ sort: "updated", folders: [], loose: ["d", "a"] }, "manual", { "": ["a", "d"] }).loose, ["d", "a"])
assert.equal(sortApexes(manual, "created", {}).sort, "created")

// Folders: named afresh, renamed, folded, moved, and deleted with their Apexes back at the top level, first.
assert.equal(freshFolderName(manual), "New folder")
let edited = addApexFolder(manual, "g", freshFolderName({ ...manual, folders: [{ id: "x", name: "New folder", apexes: [] }] }))
assert.deepEqual(edited.folders.map((each) => each.name), ["New folder 2", "Design"], "a new folder is first")
edited = renameApexFolder(edited, "g", "  Ops  ")
assert.equal(edited.folders[0]!.name, "Ops")
assert.equal(renameApexFolder(edited, "g", "   "), edited, "an empty name changes nothing")
edited = foldApexFolder(edited, "g", true)
assert.equal(edited.folders[0]!.folded, true)
edited = moveApexFolder(edited, "g", 1)
assert.deepEqual(edited.folders.map((each) => each.id), ["f", "g"])
assert.equal(moveApexFolder(edited, "g", 1), edited, "the last can't move down")
const deleted = deleteApexFolder({ sort: "manual", folders: [{ id: "f", name: "Design", apexes: ["b", "a"] }], loose: ["c"] }, "f")
assert.deepEqual([deleted.folders, deleted.loose], [[], ["b", "a", "c"]])

// However many, it fits the account's 16 KiB.
const many = Array.from({ length: 400 }, (_, index) => `1ead1ead-9000-4000-8000-${String(index).padStart(12, "0")}`)
const fitted = fittedApexPlaces({ sort: "manual", folders: [{ id: "f", name: "Design", apexes: many.slice(0, 200) }], loose: many })
assert.ok(new TextEncoder().encode(JSON.stringify(fitted)).byteLength <= 16 * 1024)
assert.ok(readPreference("rail.apexes", fitted), "and the account reads it")
assert.equal(fitted.folders[0]!.apexes.length, 200, "a folder keeps its Apexes before the top level does")
assert.ok(fitted.loose.length < 200 && fitted.loose.every((each) => !fitted.folders[0]!.apexes.includes(each)), "the top level gives way, and names none a folder holds")

// Promote folder to Apex: the folder goes, its Threads are the new Apex's Fins, and the Apex stands first at the top.
const promoted = promoteFolder({ sort: "manual", folders: [{ id: "f", name: "Release", apexes: ["t1", "t2"] }, { id: "g", name: "Web", apexes: ["w"] }], loose: ["c"] }, "f", "new")
assert.deepEqual(promoted, { sort: "manual", folders: [{ id: "g", name: "Web", apexes: ["w"] }], loose: ["new", "c"] })
assert.equal(promoteFolder(promoted, "gone", "x"), promoted, "a folder already gone changes nothing")

// Pinned: an Apex the person made stands as a tile above the folders, in pin order (the last pinned first), and leaves
// its list; unpinned, it's back in its list, in its folder. A Thread filed in a folder, or a row with nothing to draw, stays.
const slot = (thread: string, made = true) => ({ ...row(thread, "2026-12-01T10:00:00Z", 1), key: `/s/${thread}.jsonl`, made, tileRef: made ? { path: `/s/${thread}.jsonl` } : undefined })
const slots = [slot("a"), slot("b"), slot("c"), slot("t", false)]
assert.deepEqual(threads(apexTiles([slot("a", true, false)], ["/s/a.jsonl"]).tiles), ["a"], "a live-only Apex stands at the top too")
const pinned = apexTiles(slots, ["/s/b.jsonl", "/s/a.jsonl", "/s/t.jsonl"])
assert.deepEqual(threads(pinned.tiles), ["b", "a"], "in pin order, newest first")
assert.deepEqual(threads(pinned.listed), ["c", "t"], "a pinned Apex leaves the list; a Thread that isn't one is never a tile")
assert.deepEqual(threads(apexTiles(slots, ["/s/a.jsonl"]).listed), ["b", "c", "t"], "unpinned, it's back")
assert.deepEqual(threads(arrangeApexes(apexTiles(slots, ["/s/c.jsonl"]).listed, folder).folders[0]!.rows), ["b"], "the folders list the rest")

// Promote folder to Apex is offered for a folder holding a Thread that isn't an Apex, which becomes the new Apex's Fin.
assert.deepEqual(folderThreadsToPromote(["a", "b"], { a: {}, b: {} }), [], "a folder of Apexes alone: nothing to promote")
assert.deepEqual(folderThreadsToPromote(["a", "t", ""], { a: {} }), ["t"])

console.log("Apex places: ok")
