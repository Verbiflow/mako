import assert from "node:assert/strict"
import type { Attachment } from "../src/lib/attachments.ts"
import type { ContextInput } from "../src/lib/context-detail.ts"
import { CommentDetailSchema } from "../src/lib/context-detail.ts"

// Chips belong to the draft. Only its receipt can retire the saved notes.
const target = new EventTarget()
Object.assign(globalThis, { window: target })
const added: ContextInput[] = []
// The composer on screen, as the desk's takes a chip: one about another conversation isn't its to take.
const { AddContextEvent } = await import("../src/state/composer-context.ts")
const ON_SCREEN = "conversation-on-screen"
target.addEventListener("mako:add-context", (event) => {
  if (!(event instanceof AddContextEvent) || (event.conversation !== undefined && event.conversation !== ON_SCREEN)) return
  added.push(event.detail)
  event.preventDefault()
})

const { acceptReviewNotes, addReviewToMessage, loadComments, noteToSend, review, reviewContext, reviewStore } = await import("../src/state/review.ts")

const start = (path: string, line: number, side: "additions" | "deletions", body: string, base?: string, workspace = "/work/mako") => {
  const draft = review.start({ owner: { folder: workspace }, workspace, path, line, side, code: `code ${line}`, ...base !== undefined && { base } }, workspace, "fixture")
  draft.field.set({ text: body })
  review.save(draft)
}

start("src/b.ts", 12, "additions", "second file", "HEAD")
start("src/a.ts", 40, "additions", "later line", "HEAD")
start("src/a.ts", 3, "deletions", "  removed one  ", "HEAD")
start("src/a.ts", 3, "additions", "added one", "HEAD")
start("src/elsewhere.ts", 1, "additions", "another repository", undefined, "/other")
start("src/blank.ts", 1, "additions", "   ")

const comments = reviewStore.get().comments
assert.equal(comments.length, 5, "an empty note is not kept")
assert.equal(comments[0]?.base, "HEAD", "a note keeps what its diff compared against")

const chips = reviewContext(comments.filter((comment) => comment.workspace === "/work/mako"), "/work/mako")
assert.deepEqual(chips.map((chip) => chip.label), ["b.ts:12", "a.ts:3", "a.ts:3", "a.ts:40"], "grouped by file, then by line, the old side first")
for (const chip of chips) CommentDetailSchema.parse(chip.detail)
const removed = comments.find(comment => comment.body === "removed one")!
assert.deepEqual(chips[1], {
  feedback: { kind: "diff", owner: removed.owner, id: removed.id, editId: undefined },
  label: "a.ts:3",
  detail: { kind: "comment", path: "src/a.ts", startLine: 3, endLine: 3, side: "old", source: "diff", base: "HEAD", code: "code 3", comment: "removed one" },
})
assert.equal(chips[2]?.detail.kind === "comment" ? chips[2].detail.side : undefined, "new")
{
  const [chip] = reviewContext(comments.filter((comment) => comment.workspace === "/other"), "/work/mako")
  assert.equal(chip?.detail.kind === "comment" ? chip.detail.path : undefined, "/other/src/elsewhere.ts", "a repository outside the workspace keeps its whole path")
}
{
  const [chip] = reviewContext([{ id: "x", owner: { folder: "/work/mako" }, workspace: "/work/mako", path: "x.ts", line: 2, side: "additions", body: "no code", by: { kind: "person" }, at: 0 }], "/work/mako")
  assert.deepEqual(chip?.detail, { kind: "comment", path: "x.ts", startLine: 2, endLine: 2, side: "new", source: "diff", code: "", comment: "no code" }, "a note without its line or base still makes a chip")
}

const records = (chips: ContextInput[]): Attachment[] => chips.map(({ feedback, label, detail }, index) => ({
  id: crypto.randomUUID(), index: index + 1, name: label, mimeType: "text/plain", kind: "text", feedback, detail,
}))

// A staged chip leaves the original available to edit.
const one = comments.find((comment) => comment.path === "src/b.ts")
assert.ok(one)
addReviewToMessage([one], "/work/mako")
assert.deepEqual(added.map((chip) => chip.label), ["b.ts:12"])
assert.ok(reviewStore.get().comments.includes(one))
const typing = review.edit(one, "view", "fixture")
typing.field.set({ text: "Still typing", start: 5, end: 5 })
await acceptReviewNotes(records(added))
const continuation = reviewStore.get().drafts.find(draft => draft.field === typing.field)
assert.ok(continuation && !continuation.edit)
assert.equal(continuation.field.get().start, 5)
review.save(continuation)
const continued = reviewStore.get().comments.find(note => note.body === "Still typing")
assert.ok(continued)
review.remove(continued)
assert.equal(reviewStore.get().comments.some((comment) => comment.id === one.id), false)

// Every note of a workspace: one chip each, in order, and none left behind.
addReviewToMessage(reviewStore.get().comments.filter((comment) => comment.workspace === "/work/mako"), "/work/mako")
assert.deepEqual(added.map((chip) => chip.label), ["b.ts:12", "a.ts:3", "a.ts:3", "a.ts:40"], "chips accumulate; nothing is replaced")
const batch = records(added.slice(1))
assert.equal(new Set(batch.map(item => item.feedback?.id)).size, 3)
const original = reviewStore.get().comments.find(comment => comment.id === batch[1]?.feedback?.id)!
const concurrent = review.edit(original, "view", "fixture")
concurrent.field.set({ text: "New words while sending" })
review.save(concurrent)
await acceptReviewNotes(batch)
assert.deepEqual(reviewStore.get().comments.map(comment => comment.body), ["New words while sending", "another repository"])
await acceptReviewNotes(batch)
assert.equal(reviewStore.get().comments.length, 2)
review.remove(original)

// Editing keeps the base.
const other = reviewStore.get().comments[0]
assert.ok(other)
const otherDraft = review.edit(other, "view", "fixture")
otherDraft.field.set({ text: "edited" })
review.save(otherDraft)
assert.equal(reviewStore.get().comments[0]?.body, "edited")
start("src/c.ts", 5, "additions", "with base", "main")
const withBase = reviewStore.get().comments.find((comment) => comment.path === "src/c.ts")
assert.ok(withBase)
const withBaseDraft = review.edit(withBase, "view", "fixture")
withBaseDraft.field.set({ text: "with base, edited" })
review.save(withBaseDraft)
assert.equal(reviewStore.get().comments.find((comment) => comment.path === "src/c.ts")?.base, "main")

console.log("Review notes: each note becomes a chip with its side, base and line, ordered by file and line, and leaves the diff only on its own receipt")

// A review of one Session's turn names that Session: its notes go only into that Session's composer, and a note no
// composer took stays on the diff.
{
  start("src/c.ts", 5, "additions", "for the open Session", "the start of that turn")
  const note = reviewStore.get().comments.find((comment) => comment.path === "src/c.ts")
  assert.ok(note)
  const before = added.length
  addReviewToMessage([note], "/work/mako", "another-conversation")
  assert.equal(added.length, before, "another conversation's composer isn't on screen")
  assert.equal(reviewStore.get().comments.some((comment) => comment.id === note.id), true, "kept, to add once it is")
  addReviewToMessage([note], "/work/mako", ON_SCREEN)
  assert.equal(added.at(-1)?.label, "c.ts:5")
  assert.ok(reviewStore.get().comments.includes(note))
  await acceptReviewNotes(records(added.slice(before)))
  assert.equal(reviewStore.get().comments.some((comment) => comment.id === note.id), false)
}

// The review bar counts, and Add to message takes, only the person's notes still open: an agent's comment and a note
// an agent resolved stay on the diff for the person to read.
{
  const anchor = { owner: { conversation: "c" }, workspace: "/work/mako", path: "src/d.ts", line: 1, side: "additions" as const, code: "x", at: 1 }
  assert.equal(noteToSend({ ...anchor, id: "open", body: "Why?", by: { kind: "person" } }), true, "the person's open note")
  assert.equal(noteToSend({ ...anchor, id: "agent", body: "This re-renders the rail.", by: { kind: "agent", harness: "codex" } }), false, "an agent's comment")
  assert.equal(noteToSend({ ...anchor, id: "done", body: "Pruned?", by: { kind: "person" }, resolved: { at: 2, by: { kind: "agent", harness: "claude" } } }), false, "a note an agent resolved")
}

// An old field must never submit the next field's text. Changing the review only hides the old draft.
{
  const { draftView, matchingDrafts } = await import("../src/state/review-drafts.ts")
  const folder = { folder: "/fixture/a" }
  assert.notEqual(draftView(folder, folder.folder, "head", "uncommitted", false, "thread:a"), draftView(folder, folder.folder, "head", "uncommitted", false, "thread:b"))
  const owner = { conversation: "left" }
  const workspace = "/fixture/a"
  const view = draftView(owner, workspace, "head", "turn:left:one")
  const anchor = { owner, workspace, path: "src/row.ts", line: 7, side: "deletions" as const, code: "before", base: "HEAD" }
  const draft = review.start(anchor, view, "before")
  const text = "Keep this note"
  draft.field.set({ text, start: 2, end: 8, direction: "backward" })
  assert.equal(review.start(anchor, view, "before"), draft)
  const second = review.start({ ...anchor, path: "src/next.ts" }, view, "before")
  assert.equal(second.field.get().text, "")
  for (const elsewhere of [
    draftView({ conversation: "right" }, workspace, "head", "turn:left:one"),
    draftView(owner, "/fixture/b", "head", "turn:left:one"),
    draftView(owner, workspace, "later", "turn:left:one"),
    draftView(owner, workspace, "head", "turn:left:two"),
    draftView(owner, workspace, "head", "turn:left:one", true),
  ]) assert.deepEqual(matchingDrafts(reviewStore.get().drafts, elsewhere, anchor.path, "before"), [])
  assert.deepEqual(matchingDrafts(reviewStore.get().drafts, view, anchor.path, "after"), [])
  assert.deepEqual(matchingDrafts(reviewStore.get().drafts, view, anchor.path, "before"), [draft])
  assert.equal(draft.field.get().direction, "backward")
  review.cancel(second)
  const replacement = review.start({ ...anchor, path: "src/next.ts" }, view, "before")
  second.field.set({ text: "Late save" })
  review.save(second)
  assert.ok(reviewStore.get().drafts.includes(replacement))
  review.cancel(replacement)
  review.save(draft)
  review.save(draft)
  const saved = reviewStore.get().comments.filter((comment) => comment.workspace === workspace)
  assert.deepEqual(saved.map((note) => note.body), [text])
  const note = saved[0]
  assert.ok(note)
  assert.ok(!("field" in note || "view" in note || "revision" in note))
  const edit = review.edit(note, view, "before")
  edit.field.set({ text: "Unsent edit" })
  const changed = { ...note, body: "Changed elsewhere" }
  reviewStore.set({ comments: [changed] })
  review.save(edit)
  assert.equal(reviewStore.get().comments[0]?.body, changed.body)
  assert.ok(reviewStore.get().drafts.includes(edit))
  review.cancel(edit)
  assert.equal(reviewStore.get().drafts.length, 0)
}

console.log("Review drafts: exact owner, checkout, revision, file, turn and filter, stale edits, cancel and one submit")

// A failed write that did not arrive can recover. A lost reply after delivery must never re-open or repeat it.
{
  const owner = { folder: "/recovery" }
  const anchor = { owner, workspace: owner.folder, path: "file.ts", line: 4, side: "additions" as const }
  let online = false
  let delivered = false
  let writes = 0
  let record: { id: string; body: string } | undefined
  Object.assign(target, {
    mako: {
      onEvent() {},
      async diffCommentWrite(_owner: typeof owner, change: { id: string; body: string }) {
        writes++
        if (delivered) record = change
        throw new Error("Unavailable")
      },
      async diffComments() {
        if (!online) throw new Error("Offline")
        return record ? [{ ...anchor, id: record.id, body: record.body, by: { kind: "person" }, at: 1 }] : []
      },
    },
  })
  const draft = review.start(anchor, "recovery", "v1")
  draft.field.set({ text: "Please keep" })
  review.save(draft)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(writes, 1)
  assert.equal(reviewStore.get().drafts.length, 0, "the outcome is unknown until a successful read")
  online = true
  await loadComments(owner)
  assert.equal(reviewStore.get().drafts[0]?.field.get().text, "Please keep")
  delivered = true
  review.save(draft)
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(reviewStore.get().drafts.length, 0)
  assert.equal(writes, 2)
  console.log("Lost replies: recovery only for an absent note, no automatic replay")
}
