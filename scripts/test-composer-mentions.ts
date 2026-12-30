import { draftView, editDraftView, toDraftOffset, toViewOffset } from "../src/lib/draft-view"
import { mentionCatalog, modelMentions } from "../src/components/composer/model-mentions"
import { mentionAt, replaceMention } from "../src/lib/mentions"
import { writeDraft } from "../src/lib/context/draft"
import type { HarnessProfile } from "../src/lib/types"
import assert from "node:assert/strict"
import { FileIndexCore } from "@mako/host/contracts/file-index"
import { fileSuggestions } from "../src/components/composer/file-suggestions"

const index = new FileIndexCore(Array.from({ length: 100_000 }, (_, i) => `packages/lib${i % 400}/src/components/widget-${i}.tsx`))
const source = {
  folders: async (...args: Parameters<FileIndexCore["folders"]>) => index.folders(...args),
  find(query: string, limit?: number) {
    assert.equal(limit, 36)
    return Promise.resolve(index.find(query, limit))
  },
}
const read = (query: string) => fileSuggestions(source, query)
assert.equal((await read(""))[0]?.path, "packages")
let attempts = 0
const transient = {
  ...source,
  async find(query: string, limit?: number) {
    if (++attempts === 1) throw new Error("offline")
    return source.find(query, limit)
  },
}
await assert.rejects(fileSuggestions(transient, "lib123/"), /offline/)
assert.equal((await fileSuggestions(transient, "lib123/"))[0]?.path, "packages/lib123")
assert.equal((await read("lib123/"))[0]?.path, "packages/lib123")
assert.equal((await read("widget-99999"))[0]?.path, "packages/lib399/src/components/widget-99999.tsx")
assert.equal((await read("wgt")).length, 9)
assert.deepEqual(await read("missing"), [])
index.add("missing.ts")
assert.equal((await read("missing"))[0]?.path, "missing.ts")
index.remove("missing.ts")
assert.deepEqual(await read("missing"), [])

const profiles: HarnessProfile[] = ["first", "second", "offline"].map(id => ({
  id, label: id, available: id !== "offline", transport: "sdk",
  models: [
    { id: "nested/a b@1", label: "Bright Moon", aliases: ["lunar"], options: [] },
    { id: "other", label: "Bright Moon", unavailable: "Unavailable", options: [] },
  ],
}))
const catalog = mentionCatalog(profiles)
assert.deepEqual(modelMentions(catalog, "b"), [])
assert.equal(modelMentions(catalog, "luna").length, 2)
const [pair] = modelMentions(catalog, "second bright")
assert.equal(pair?.value, "model:second/nested%2Fa%20b%401")
const draft = "Compare @second bright"
const trigger = mentionAt(draft, draft.length)
assert.ok(trigger && pair)
const edit = replaceMention(draft, trigger, pair.value)
assert.equal(edit.text, "Compare model:second/nested%2Fa%20b%401 ")
assert.equal(mentionAt(edit.text, edit.caret), null)
assert.deepEqual(writeDraft({ draft: edit.text.trim(), records: [] }), { text: edit.text.trim(), files: [] })

const harness = "harness:second"
assert.deepEqual(modelMentions(catalog, "harness:se").map(row => row.value), [harness])
assert.equal(modelMentions(catalog, "model:").length, 5)
assert.equal(modelMentions(catalog, "offline bright").length, 0)
assert.equal(modelMentions(catalog, "other").length, 0)
const collision = mentionCatalog([...profiles, { id: "lunar", label: "Lunar", available: true, models: [] }])
assert.equal(modelMentions(collision, "lunar")[0]?.value, "harness:lunar")
const middle = "Use @model:here"
assert.equal(replaceMention(middle, mentionAt(middle, 11)!, harness).text, "Use harness:second here")
const raw = pair.value
const sentence = 'Compare (' + raw + '), ' + harness + ' and model:second/missing.'
const view = draftView(sentence, catalog.labels)
assert.equal(view.text, "Compare (@second · Bright Moon · nested/a b@1), @second and model:second/missing.")
assert.equal(view.spans.length, 2)
for (const span of view.spans) {
  assert.equal(toDraftOffset(view, span.viewStart), span.draftStart)
  assert.equal(toViewOffset(view, span.draftEnd), span.viewEnd)
  const after = view.text.slice(0, span.viewEnd - 1) + view.text.slice(span.viewEnd)
  const changed = editDraftView(sentence, view, after, span.viewEnd - 1)
  assert.equal(changed.draft, sentence.slice(0, span.draftStart) + sentence.slice(span.draftEnd))
}
for (const literal of ["\u0060" + raw + "\u0060", "~~~\n" + raw + "\n~~~", "\u0060\u0060\u0060ts\n" + raw + "\n\u0060\u0060\u0060", "https://example.com/" + raw, raw + "/more", raw + "%ZZ", "model:second/lunar", "harness:absent"]) {
  assert.equal(draftView(literal, catalog.labels).text, literal)
}
const pasted = editDraftView("", draftView("", catalog.labels), sentence, sentence.length)
assert.equal(pasted.draft, sentence)
assert.equal(draftView(pasted.draft, new Map()).text, sentence)
assert.deepEqual(draftView(pasted.draft, catalog.labels), view)
assert.deepEqual(writeDraft({ draft: pasted.draft, records: [] }), { text: sentence, files: [] })
