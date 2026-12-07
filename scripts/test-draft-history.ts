import assert from "node:assert/strict"
import { DraftHistory, draftHistory, draftStepKind, historyKey, type DraftStepKind } from "../src/lib/draft-history.ts"

/**
 * The composer's own undo and redo (`draft-history.ts`): typing runs on until a new word or a pause, deleting the
 * same, a paste or a chip is one step, a composition is one step from its start to its commit, the selection comes
 * back with each step, an edit made elsewhere is a step of its own, a sent message never comes back, and the history
 * stays bounded.
 */

/** A field that records each edit as the composer does, with the caret before it. */
class Field {
  text = ""
  caret = 0
  now = 0
  constructor(readonly history = new DraftHistory()) {}
  edit(next: string, kind: DraftStepKind, caret = next.length, selection = { start: this.caret, end: this.caret }) {
    this.history.record(this.text, next, kind, selection, this.now)
    this.text = next
    this.caret = caret
  }
  type(words: string, gap = 50) {
    for (const letter of words) {
      this.now += gap
      this.edit(this.text.slice(0, this.caret) + letter + this.text.slice(this.caret), "typing", this.caret + 1)
    }
  }
  backspace(times: number) {
    for (let i = 0; i < times; i++) {
      this.now += 50
      this.edit(this.text.slice(0, this.caret - 1) + this.text.slice(this.caret), "deleting", this.caret - 1)
    }
  }
  undo() {
    const moved = this.history.undo(this.text)
    if (moved) [this.text, this.caret] = [moved.text, moved.selection.end]
    return moved
  }
  redo() {
    const moved = this.history.redo(this.text)
    if (moved) [this.text, this.caret] = [moved.text, moved.selection.end]
    return moved
  }
}

// Typing: a step a word, the space with the word it ends; the caret back where the word began.
{
  const field = new Field()
  field.type("Fix the bug")
  assert.equal(field.history.steps, 3)
  assert.deepEqual(field.undo(), { text: "Fix the ", selection: { start: 8, end: 8 } })
  assert.deepEqual(field.undo(), { text: "Fix ", selection: { start: 4, end: 4 } })
  assert.deepEqual(field.redo(), { text: "Fix the ", selection: { start: 8, end: 8 } })
  assert.deepEqual(field.redo(), { text: "Fix the bug", selection: { start: 11, end: 11 } })
  assert.equal(field.redo(), undefined, "nothing past the last step")
  // A new edit after an undo drops what could be redone.
  field.undo()
  field.type("cat")
  assert.equal(field.text, "Fix the cat")
  assert.equal(field.redo(), undefined)
}

// A pause in typing starts a step; so does a caret moved away.
{
  const field = new Field()
  field.type("abc")
  field.type("def", 1_500)
  assert.equal(field.history.steps, 4, "each letter after a pause is a step")
  const sealed = new Field()
  sealed.type("abc")
  sealed.history.seal()
  sealed.type("d")
  assert.equal(sealed.history.steps, 2)
  assert.equal(sealed.undo()?.text, "abc")
}

// Deleting runs on, Backspace back from the last deletion; undo brings the words back with the caret after them.
{
  const field = new Field()
  field.type("hello world")
  field.history.seal()
  field.backspace(5)
  assert.equal(field.text, "hello ")
  assert.deepEqual(field.undo(), { text: "hello world", selection: { start: 11, end: 11 } })
  assert.equal(field.undo()?.text, "hello ")
}

// A paste replacing a selection is one step; undo selects what it replaced, redo puts the caret after the paste.
{
  const field = new Field()
  field.type("Compare A and B")
  field.history.seal()
  field.edit("Compare @ctx:1 and B", "whole", 14, { start: 8, end: 9 })
  field.type("!?")
  assert.deepEqual(field.undo(), { text: "Compare @ctx:1 and B", selection: { start: 14, end: 14 } }, "the typing after it first")
  assert.deepEqual(field.undo(), { text: "Compare A and B", selection: { start: 8, end: 9 } })
  assert.deepEqual(field.redo(), { text: "Compare @ctx:1 and B", selection: { start: 14, end: 14 } })
}

// Two chips with the same label swap by their anchors.
{
  const field = new Field()
  field.edit("Look @ctx:aaaa ", "whole")
  field.edit("Look @ctx:bbbb ", "whole", 14, { start: 5, end: 14 })
  assert.equal(field.undo()?.text, "Look @ctx:aaaa ")
  assert.equal(field.redo()?.text, "Look @ctx:bbbb ")
}

// A composition is one step whatever its updates, never one per keystroke, and typing after it is a step of its own.
{
  const field = new Field()
  field.type("abc ")
  field.history.seal()
  field.history.startComposition()
  for (const reading of ["に", "にほ", "にほん", "日本"]) field.edit(`abc ${reading}`, "whole", 4 + reading.length, { start: 4, end: field.caret })
  field.history.endComposition()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(field.history.composing, false)
  field.type("x")
  assert.equal(field.undo()?.text, "abc 日本")
  assert.deepEqual(field.undo(), { text: "abc ", selection: { start: 4, end: 4 } }, "the whole composition at once")
  assert.equal(field.redo()?.text, "abc 日本")
}

// A commit that lands just after the composition's end (Safari) is still part of it.
{
  const field = new Field()
  field.history.startComposition()
  field.edit("ni", "whole")
  field.history.endComposition()
  field.edit("你", "typing", 1, { start: 0, end: 2 })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(field.history.steps, 1)
  assert.equal(field.undo()?.text, "")
}

// An edit made elsewhere (a restored draft, a chip from the transcript) is a step of its own.
{
  const field = new Field()
  field.type("one")
  field.text = "one\n\nrestored"
  field.caret = field.text.length
  field.type(" two")
  assert.equal(field.undo()?.text, "one\n\nrestored ", "the typing")
  assert.equal(field.undo()?.text, "one\n\nrestored")
  assert.equal(field.undo()?.text, "one", "the restore")
  // And one made elsewhere since the last step is undone first.
  const other = new Field()
  other.type("words")
  other.text = "words and more"
  assert.equal(other.undo()?.text, "words")
}

// A draft emptied elsewhere was sent: nothing before it comes back.
{
  const field = new Field()
  field.type("sent message")
  field.text = ""
  field.caret = 0
  assert.equal(field.undo(), undefined)
  field.type("next")
  assert.equal(field.undo()?.text, "")
  assert.equal(field.undo(), undefined)
}

// A step that no longer matches the draft isn't applied.
{
  const field = new Field()
  field.type("abc")
  field.undo()
  field.text = "zzz"
  assert.equal(field.redo(), undefined)
}

// Bounded: at most 200 steps, and the oldest go first; the steps hold what changed, not the draft.
{
  const field = new Field()
  for (let i = 0; i < 300; i++) {
    field.now += 2_000
    field.edit(`${field.text}${i} `, "whole")
  }
  assert.equal(field.history.steps, 200)
  for (let i = 0; i < 200; i++) assert.ok(field.undo())
  assert.equal(field.undo(), undefined)
  assert.ok(field.text.startsWith("0 1 2 "), "the first 100 steps stayed done")
  const big = new Field()
  const chunk = "x".repeat(50_000)
  for (let i = 0; i < 6; i++) big.edit(big.text + chunk, "whole")
  assert.ok(big.history.steps < 6, "past 200,000 characters of steps the oldest go")
}

// One history per draft, the least recently used dropped.
{
  const first = draftHistory("draft:first")
  assert.equal(draftHistory("draft:first"), first)
  for (let i = 0; i < 30; i++) draftHistory(`draft:${i}`)
  assert.notEqual(draftHistory("draft:first"), first)
}

// The kinds and keys.
assert.equal(draftStepKind("insertText", true), "typing")
assert.equal(draftStepKind("insertText", false), "typing")
assert.equal(draftStepKind("deleteContentBackward", true), "deleting")
assert.equal(draftStepKind("deleteContentBackward", false), "whole", "a chip taken out by Backspace is one step")
assert.equal(draftStepKind("insertFromPaste", true), "whole")
assert.equal(draftStepKind(undefined, true), "whole")
const press = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>>) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods })
assert.equal(historyKey(press("z", { metaKey: true }), true), "undo")
assert.equal(historyKey(press("Z", { metaKey: true, shiftKey: true }), true), "redo")
assert.equal(historyKey(press("z", { ctrlKey: true }), true), undefined)
assert.equal(historyKey(press("y", { ctrlKey: true }), true), undefined, "a Mac's Ctrl+Y is yank")
assert.equal(historyKey(press("z", { ctrlKey: true }), false), "undo")
assert.equal(historyKey(press("y", { ctrlKey: true }), false), "redo")
assert.equal(historyKey(press("z", { metaKey: true, altKey: true }), true), undefined)

console.log("draft history: typing, deleting, pastes, chips, compositions, outside edits, sends and bounds")
