import assert from "node:assert/strict"
import type { SearchResults } from "@mako/host/contracts/git-workspace-search"
import { resultRows, searchKeyStep, selectedIndex, stepIndex, type SearchKey, type SearchKeyPlace } from "../src/lib/search-rows"

/**
 * Search driven from the keyboard alone (`SearchPane`, `search-rows.ts`): the first match selected, never a header;
 * ↑/↓ walking the matches from the field, passing over each file's and conversation's header and stopping at either
 * end; Enter opening the selected file at its line and ⌘Enter in a tab of its own; Escape closing it; keys elsewhere
 * and under the palette or a menu left alone. Then the viewer's side: Enter's file is a preview, ⌘Enter keeps what the
 * pane showed and pins both, and ⌘⇧F while Search is open asks for its field again.
 */

const file = (path: string, lines: number[]) => ({ path, lines: lines.map((line) => ({ line, text: `retryCharge() // ${line}` })), more: 0 })
const results: SearchResults = {
  query: "retryCharge",
  files: [file("src/state/session.ts", [12, 29, 40, 63, 80, 95]), file("src/state/acp.ts", [15, 22])],
  threads: [{ path: "/mock/threads/queue-drain.jsonl", title: "Queue drain", cwd: "/Users/you/mako", modified: "2026-12-01T10:00:00Z", lines: [{ role: "user", text: "retryCharge?" }, { role: "assistant", text: "retryCharge it is" }], more: 0 }],
  total: 10,
  truncated: false,
  elapsed: 4,
}
const rows = resultRows(results)
const keys = rows.map((row) => row.key)
assert.deepEqual(keys.filter((key) => !/:\d+$/.test(key)), ["f:src/state/session.ts", "f:src/state/acp.ts", "t:/mock/threads/queue-drain.jsonl"], "each file's and conversation's header, files first")
assert.deepEqual(resultRows({ ...results, error: "bad regex" }), [], "a query that failed lists nothing")

const field: SearchKeyPlace = { covered: false, here: true, onButton: false }
const key = (name: string, modifiers: Partial<SearchKey> = {}): SearchKey => ({ key: name, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, ...modifiers })
/** Where the selection is after `presses` from the field, as the pane applies each step. */
function walk(presses: string[], from?: string): string | undefined {
  let cursor = from
  for (const press of presses) {
    const step = searchKeyStep(key(press), field, rows, selectedIndex(rows, cursor))
    if (step?.kind === "select") cursor = step.key
  }
  return rows[selectedIndex(rows, cursor)!]?.key
}

// The first match is selected once results come, not its file's header.
assert.equal(rows[selectedIndex(rows, undefined)!]!.key, "f:src/state/session.ts:12")
assert.equal(selectedIndex(rows, "f:src/state/acp.ts"), selectedIndex(rows, undefined), "a header is never the selection")
assert.equal(selectedIndex([], undefined), undefined)
// ↓ walks matches, passing over the next file's header; the walk goes on into the conversations and stops at the end.
assert.equal(walk(["ArrowDown", "ArrowDown", "ArrowDown"]), "f:src/state/session.ts:63", "three ↓ walk three matches down")
assert.equal(walk(Array(6).fill("ArrowDown")), "f:src/state/acp.ts:15", "↓ passes over the next file's header to its first match")
assert.equal(walk(Array(8).fill("ArrowDown")), "t:/mock/threads/queue-drain.jsonl:0", "↓ reaches the conversations' matches")
assert.equal(walk(Array(40).fill("ArrowDown")), "t:/mock/threads/queue-drain.jsonl:1", "↓ at the last match stays there")
assert.equal(walk(Array(60).fill("ArrowUp"), "t:/mock/threads/queue-drain.jsonl:1"), "f:src/state/session.ts:12", "↑ at the first match stays there")
assert.equal(searchKeyStep(key("ArrowDown"), field, rows, rows.length - 1), undefined, "past the end the key is left alone")
assert.equal(stepIndex(rows, undefined, 1), 1)
console.log("PASS: the first match selected; ↑/↓ walk matches past headers and stop at either end")

// Enter opens the selected match, ⌘Enter in a tab of its own; Escape closes.
const at = (row: string) => rows.findIndex((each) => each.key === row)
assert.deepEqual(searchKeyStep(key("Enter"), field, rows, at("f:src/state/session.ts:29")), { kind: "open", row: rows[at("f:src/state/session.ts:29")], newTab: false })
const beside = searchKeyStep(key("Enter", { metaKey: true }), field, rows, at("f:src/state/acp.ts:15"))
assert.ok(beside?.kind === "open" && beside.newTab && beside.row.kind === "file-line" && beside.row.line === 15, "⌘Enter opens the file in a tab of its own")
const conversation = searchKeyStep(key("Enter", { metaKey: true }), field, rows, at("t:/mock/threads/queue-drain.jsonl:1"))
assert.ok(conversation?.kind === "open" && conversation.newTab && conversation.row.kind === "thread-line" && conversation.row.path === "/mock/threads/queue-drain.jsonl", "⌘Enter on a conversation's match opens it in a new tab")
assert.deepEqual(searchKeyStep(key("Escape"), field, rows, 1), { kind: "close" })
assert.deepEqual(searchKeyStep(key("Escape"), { ...field, here: false }, rows, 1), { kind: "close" }, "Escape closes it from anywhere")
console.log("PASS: Enter opens the match at its line, ⌘Enter in a new tab, Escape closes")

// Keys that aren't Search's: the arrows don't touch the query, and chords, other fields and what's over it are left alone.
assert.equal(searchKeyStep(key("x"), field, rows, 1), undefined, "a letter is the field's")
assert.equal(searchKeyStep(key("ArrowDown", { metaKey: true }), field, rows, 1), undefined, "⌘↓ is the field's")
assert.equal(searchKeyStep(key("ArrowDown", { shiftKey: true }), field, rows, 1), undefined)
assert.equal(searchKeyStep(key("Enter", { altKey: true }), field, rows, 1), undefined)
assert.equal(searchKeyStep(key("ArrowDown"), { ...field, here: false }, rows, 1), undefined, "keys typed in another pane's field aren't Search's")
assert.equal(searchKeyStep(key("Enter"), { ...field, onButton: true }, rows, 1), undefined, "Enter on a toggle or Close is that button's")
assert.equal(searchKeyStep(key("Escape"), { ...field, covered: true }, rows, 1), undefined, "the palette, a menu or a dialog over Search keeps its own Escape")
assert.equal(searchKeyStep(key("Enter"), field, [], undefined), undefined, "nothing to open")
console.log("PASS: letters, chords, other fields and what's over Search keep their keys")

// The viewer's side, on a stand-in bridge: Enter's file is a preview the next replaces; ⌘Enter pins what the pane
// showed and the file it opens, each in a tab of its own.
// The bridge reduced to what opening a file and Search ask of it.
Object.assign(globalThis, { window: {
  mako: {
    readFile: async (path: string) => ({ path, content: "", size: 0 }),
    watchFile: async () => undefined,
    unwatchFile: async () => undefined,
  },
} })
const { viewer, viewerStore } = await import("../src/state/viewer")
const { personNow } = await import("../src/state/screen-origin")
const { search, searchStore } = await import("../src/state/search")
const files = () => {
  const state = viewerStore.get()
  const pane = state.panes.find((each) => each.id === state.focusedPaneId)!
  return pane.tabIds.flatMap((id) => {
    const document = state.documents[id]
    return document?.kind === "file" ? [{ path: document.path, pinned: document.pinned }] : []
  })
}
await viewer.open(personNow(), "src/state/session.ts", 29)
assert.deepEqual(files(), [{ path: "src/state/session.ts", pinned: false }], "Enter opens a preview, as a click does")
await viewer.openInNewTab(personNow(), "src/state/acp.ts", 15)
assert.deepEqual(files(), [{ path: "src/state/session.ts", pinned: true }, { path: "src/state/acp.ts", pinned: true }], "both files keep a tab of their own")
search.open()
const asked = searchStore.get().asked
search.open()
assert.equal(searchStore.get().asked, asked + 1, "⌘⇧F while Search is open asks for its field again")
search.close()
assert.equal(searchStore.get().open, false)
console.log("PASS: Enter's file is a preview; ⌘Enter keeps both files in tabs; ⌘⇧F again asks for the field")
