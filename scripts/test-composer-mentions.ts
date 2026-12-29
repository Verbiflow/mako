import { modelMentions } from "../src/components/composer/model-mentions"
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
assert.deepEqual(modelMentions(profiles, "b"), [])
assert.equal(modelMentions(profiles, "luna").length, 2)
const [pair] = modelMentions(profiles, "second bright")
assert.equal(pair?.value, "model:second/nested%2Fa%20b%401")
const draft = "Compare @second bright"
const trigger = mentionAt(draft, draft.length)
assert.ok(trigger && pair)
const edit = replaceMention(draft, trigger, pair.value)
assert.equal(edit.text, "Compare model:second/nested%2Fa%20b%401 ")
assert.equal(mentionAt(edit.text, edit.caret), null)
assert.deepEqual(writeDraft({ draft: edit.text.trim(), records: [] }), { text: edit.text.trim(), files: [] })
