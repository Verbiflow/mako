import assert from "node:assert/strict"
import {
  readAttachmentDrafts,
  writeAttachmentDrafts,
  readDraftStorage,
  writeDraftStorage,
  assertDraftsSaved,
} from "../src/lib/draft-persistence.ts"
const saved = new Map<string, string>()
/** Every write, by key, since the last `writes.clear()`. */
const writes: string[] = []
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(key)
      saved.set(key, value)
    },
    removeItem: (key: string) => saved.delete(key),
  },
})
// A page to hide: the drafts write what they hold as it goes out of sight.
const page = Object.assign(new EventTarget(), { visibilityState: "visible" })
Object.assign(globalThis, { window: new EventTarget(), document: page })
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
/** Whether `text` is in what storage holds for the drafts, once what's held back is written. */
const stored = (text: string) => {
  assertDraftsSaved()
  return [...saved].some(([key, value]) => (key === "mako.session-drafts.v2" || key.startsWith("mako.session-draft.v2:")) && value.includes(text))
}

// Drafts kept the old way, every draft in one value, move to a key each the first time they're read, and the old
// value goes.
saved.set("mako.session-drafts.v1", JSON.stringify({
  drafts: [{ key: "old-a", text: "a paragraph from before", updatedAt: 1 }, { key: "old-b", text: "another one", updatedAt: 2 }],
  rejected: [],
  queueEdits: [{ key: "old-a", target: { kind: "live", id: "c1" }, requestId: "r1", expectedText: "queued words" }],
}))
const { rememberDraft, draftText, retainRejectedDraft, draftsStore, draftsWriter } =
  await import("../src/state/drafts.ts")
// The writer loads after the first paint; the drafts are read before it.
assert.equal(draftText("old-a"), "a paragraph from before")
await draftsWriter
assert.equal(draftText("old-a"), "a paragraph from before")
assert.equal(draftText("old-b"), "another one")
assert.equal(saved.has("mako.session-drafts.v1"), false, "the old value is gone once moved")
assert.ok(saved.get("mako.session-draft.v2:old-a")?.includes("a paragraph from before"))
assert.deepEqual(JSON.parse(saved.get("mako.session-drafts.v2")!).keys, ["old-a", "old-b"])
assert.equal(JSON.parse(saved.get("mako.session-drafts.v2")!).queueEdits[0].requestId, "r1")
console.log("Drafts kept in one value move to a key each, once, with their queued edits")

for (let index = 0; index < 100; index++)
  rememberDraft(`session-${index}`, `paragraph ${index}`)
assert.equal(
  draftText("session-0"),
  "paragraph 0",
  "opening many sessions must not delete drafts"
)
assert.ok(stored("paragraph 0"))

// A key writes the one draft it changed, a moment after the last key: never every draft, and once for a run of keys.
writes.length = 0
for (const text of ["p", "pa", "par", "para"]) rememberDraft("session-7", text)
assert.deepEqual(writes, [], "nothing is written while keys come")
await wait(400)
assert.deepEqual(writes, ["mako.session-draft.v2:session-7"], `one write, of the draft that changed: ${JSON.stringify(writes)}`)
assert.equal(JSON.parse(saved.get("mako.session-draft.v2:session-7")!).text, "para")
// Keys that never pause still write within two seconds.
writes.length = 0
const started = Date.now()
while (Date.now() - started < 2_400) {
  rememberDraft("session-7", `typing ${Date.now()}`)
  await wait(100)
}
assert.ok(writes.length >= 1 && writes.length <= 2, `written within two seconds of steady typing: ${writes.length}`)
await wait(300)
// The page hidden writes what's held at once; so does quitting.
writes.length = 0
rememberDraft("session-8", "hidden mid-sentence")
page.visibilityState = "hidden"
page.dispatchEvent(new Event("visibilitychange"))
page.visibilityState = "visible"
assert.deepEqual(writes, ["mako.session-draft.v2:session-8"], "hiding the page writes the draft held")
rememberDraft("session-9", "quit mid-sentence")
assertDraftsSaved()
assert.equal(JSON.parse(saved.get("mako.session-draft.v2:session-9")!).text, "quit mid-sentence", "quitting writes the draft held")
// A draft emptied is removed, and the index stops naming it.
rememberDraft("session-9", "")
assertDraftsSaved()
assert.equal(saved.has("mako.session-draft.v2:session-9"), false)
assert.ok(!JSON.parse(saved.get("mako.session-drafts.v2")!).keys.includes("session-9"))
assert.ok(draftsStore.get().drafts.length > 100)
console.log("A key writes only the draft it changed, after a pause or within two seconds, and at once on hide or quit")

const attachment = {
  id: "file",
  index: 3,
  name: "plot.png",
  mimeType: "image/png",
  size: 100,
  kind: "image" as const,
  stagedPath: "/retained/plot.png",
  preview: "blob:expired-on-reload",
  data: "unnecessary-large-base64",
}
writeAttachmentDrafts({
  session: [attachment],
  pending: [{ ...attachment, stagedPath: undefined, pending: true }],
})
const restored = readAttachmentDrafts()
assert.equal(restored.session?.[0]?.stagedPath, attachment.stagedPath)
assert.equal(restored.session?.[0]?.preview, undefined)
assert.equal(restored.session?.[0]?.data, undefined)
assert.match(restored.pending?.[0]?.error ?? "", /not fully staged/)
retainRejectedDraft("session-1", "rejected paragraph", [attachment])
assert.ok(stored("rejected paragraph"))
assert.ok(!saved.get("mako.session-drafts.v2")?.includes("blob:"))
console.log(
  "Draft text, rejected sends, staged attachments, and incomplete staging persist without the old 64-session loss limit"
)

writeAttachmentDrafts({
  "task-a": [
    {
      ...attachment,
      name: "Appshot A.png",
      contextPath: "/retained/a.context.txt",
    },
  ],
  "task-b": [
    {
      ...attachment,
      id: "file-b",
      name: "Appshot B.png",
      stagedPath: "/retained/b.png",
      contextPath: "/retained/b.context.txt",
    },
  ],
})
const appshots = readAttachmentDrafts()
assert.equal(appshots["task-a"]?.[0]?.contextPath, "/retained/a.context.txt")
assert.equal(appshots["task-b"]?.[0]?.stagedPath, "/retained/b.png")
assert.equal(appshots["task-a"]?.length, 1)
assert.equal(appshots["task-b"]?.length, 1)
console.log(
  "Appshot image and context paths restore as one attachment independently for each task"
)

const { clearSubmittedDraft } = await import("../src/state/drafts.ts")
rememberDraft("queue:one:edit", "original task")
rememberDraft("queue:two:edit", "other conversation")
rememberDraft("queue:one:edit", "new task typed before acceptance")
clearSubmittedDraft("queue:one:edit", "original task")
assert.equal(draftText("queue:one:edit"), "new task typed before acceptance")
assert.equal(draftText("queue:two:edit"), "other conversation")
clearSubmittedDraft("queue:one:edit", "new task typed before acceptance")
assert.equal(draftText("queue:one:edit"), "")
assert.equal(draftText("queue:two:edit"), "other conversation")
assert.ok(stored("other conversation"))
console.log(
  "Edit drafts persist per key; late acceptance preserves newer text"
)
writeDraftStorage("preview-proof", "main draft")
Object.assign(globalThis, { location: { search: "?preview=one" } })
assert.equal(readDraftStorage("preview-proof"), null)
writeDraftStorage("preview-proof", "preview draft")
Object.assign(globalThis, { location: { search: "?preview=two" } })
assert.equal(readDraftStorage("preview-proof"), null)
Object.assign(globalThis, { location: { search: "?preview=one" } })
assert.equal(readDraftStorage("preview-proof"), "preview draft")
Object.assign(globalThis, { location: { search: "" } })
assert.equal(readDraftStorage("preview-proof"), "main draft")
console.log("Side-by-side preview drafts persist independently and cannot overwrite the working interface's draft")
const save = globalThis.localStorage.setItem
Object.assign(globalThis.localStorage, { setItem: () => { throw new Error("Storage full") } })
Object.assign(globalThis, { location: { search: "?preview=unsaved" } })
assert.equal(writeDraftStorage("quit-proof", "Do not lose this paragraph"), false)
assert.throws(assertDraftsSaved, /Mako stayed open/)
Object.assign(globalThis, { location: { search: "" } })
Object.assign(globalThis.localStorage, { setItem: save })
assertDraftsSaved()
assert.equal(readDraftStorage("quit-proof"), null)
assert.equal(saved.get("mako.preview.unsaved.quit-proof"), "Do not lose this paragraph")
console.log("Quit and update refuse unsaved drafts; retry preserves the original window's storage namespace")
writeAttachmentDrafts({ restored: [
  { ...attachment, id: "native-path-only", size: undefined },
  { ...attachment, id: "known-empty", size: 0 },
] })
assert.equal(readAttachmentDrafts().restored?.[0]?.size, undefined)
assert.equal(readAttachmentDrafts().restored?.[1]?.size, 0)
console.log("Restored native drafts preserve unknown size separately from known empty files")

// Reopen from disk without any host tab IDs. The local checkout, a shared folder and an owner-only
// project each have two same-text drafts. A plan and an attachment may also stand alone.
{
  const { bindProjectDraft, markProjectFiles, rememberDraftPlan } = await import("../src/state/drafts")
  const { newDraftKey } = await import("../src/state/project-draft")
  const folder = "/example/app"
  const owner = { folder, offline: false, name: "Desktop", source: {
    account: "one", device: "desktop", generation: 2, thread: "thread", conversation: "live", session: "session",
  } }
  const routes = [{ local: folder }, { local: folder, owner, device: owner.source.device }, { owner, device: owner.source.device }]
    .flatMap(choice => [1, 2].map(() => ({ ...choice, folder, key: newDraftKey(), account: "one", cloud: false })))
  for (const route of routes) {
    bindProjectDraft(route)
    rememberDraft(route.key, "Same text")
  }
  const files = { ...routes[0]!, key: newDraftKey() }
  bindProjectDraft(files)
  writeAttachmentDrafts({ [files.key]: [attachment] })
  markProjectFiles(files.key, true)
  const plan = { ...routes[5]!, key: newDraftKey() }
  bindProjectDraft(plan)
  rememberDraftPlan(plan.key, { type: "proposed-plan", id: "p", text: "Saved plan", status: "proposed" })
  bindProjectDraft()
  assertDraftsSaved()
  // Each import starts a fresh reader with only the previous renderer's storage.
  for (const pass of ["reload", "restart"]) {
    const desk: typeof import("../src/state/drafts") = await import(`../src/state/drafts.ts?${pass}`)
    assert.notEqual(desk.draftsStore, draftsStore)
    await desk.draftsWriter
    const entries = new Map(desk.draftsStore.get().drafts.map(entry => [entry.key, entry]))
    for (const route of routes) {
      assert.deepEqual(entries.get(route.key)?.project, route)
      assert.equal(desk.draftText(route.key), "Same text")
    }
    assert.equal(entries.get(files.key)?.files, true)
    assert.equal(readAttachmentDrafts()[files.key]?.[0]?.stagedPath, attachment.stagedPath)
    assert.equal(entries.get(plan.key)?.plans?.[0]?.text, "Saved plan")
    assert.deepEqual(entries.get(plan.key)?.project, plan)
  }
}
console.log("Project drafts, files and plans reopen independently of the original tabs")
