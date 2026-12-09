import assert from "node:assert/strict"
import { heard, keptOver, newerThan, openText, settled, typed, writing } from "@/lib/synced-text"

// A field over words kept elsewhere (`useSyncedText`): Settings › Models' rule fields, Settings › Rules & skills's editor, the
// phone's rule fields. Each step is what the field holds once the kept words read `saved`.
const at = (field: ReturnType<typeof openText>, saved: string) => {
  const next = heard(field, saved)
  return { field: next, newer: newerThan(next, saved) }
}

// Untouched, a field takes newer words as they come, and leaving it has nothing to save.
{
  const { field, newer } = at(openText("Run the tests."), "Run the tests and lint.")
  assert.equal(field.text, "Run the tests and lint.", "an untouched field takes the newer words")
  assert.equal(field.edited, false, "and has nothing of the person's to save")
  assert.equal(newer, undefined)
}

// Being edited, it keeps the person's words, and the newer ones wait for them to choose.
{
  const editing = typed(openText("Run the tests."), "Run the tests. Never push to main.")
  const { field, newer } = at(editing, "Run the tests and lint.")
  assert.equal(field.text, "Run the tests. Never push to main.", "the person's words stay")
  assert.equal(newer, "Run the tests and lint.", "the newer words are offered")
  // Use the newer: the field reads them, and nothing of theirs is left to save.
  const taken = at(openText("Run the tests and lint."), "Run the tests and lint.")
  assert.deepEqual([taken.field.text, taken.field.edited, taken.newer], ["Run the tests and lint.", false, undefined])
  // Keep yours: settled over the newer words, the field saves its own, and their coming back isn't newer again.
  const kept = writing(keptOver(field, "Run the tests and lint."), "Run the tests. Never push to main.")
  assert.equal(at(kept, "Run the tests and lint.").newer, undefined, "kept over the newer words, the line goes")
  const shown = at(kept, "Run the tests. Never push to main.")
  assert.deepEqual([shown.field.text, shown.newer], ["Run the tests. Never push to main.", undefined], "its own save shown at once isn't newer")
}

// The field's own save, shown at once and put back when the host refuses it, is never a change from elsewhere: the
// typed words stay, unsaved, to try again; once a save goes through, newer words are taken again.
{
  let field = writing(typed(openText("Ask me first."), "Ask me first. Or five."), "Ask me first. Or five.")
  field = at(field, "Ask me first. Or five.").field
  const refused = at(field, "Ask me first.")
  assert.deepEqual([refused.field.text, refused.field.edited, refused.newer], ["Ask me first. Or five.", true, undefined], "a refused save keeps the words, still to save")
  const done = at(settled(at(refused.field, "Ask me first. Or five.").field), "Ask me first. Or five.")
  assert.equal(done.field.edited, false)
  assert.equal(at(done.field, "From the phone.").field.text, "From the phone.", "saved, the field takes newer words again")
}

// Words that come to the same as the person's, give or take the spaces a save trims, aren't a choice to make.
{
  const { newer } = at(typed(openText(""), "Keep plans short. "), "Keep plans short.")
  assert.equal(newer, undefined)
}

// Nothing changed: the same field back, so a render doesn't set it again.
{
  const field = openText("Same.")
  assert.equal(heard(field, "Same."), field)
}

console.log("synced text: ok")
