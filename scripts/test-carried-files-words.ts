import assert from "node:assert/strict"
import type { CarriedFilesView } from "@mako/host/contracts/cloud-carried-files"
import { carriedFilesToAsk, carriedFileState, carriedOffWords, carriedQuestionWords, listed } from "../src/lib/carried-files-words.ts"
import { minutesAgo as agoWords } from "../src/lib/format.ts"

/**
 * A project's carried files in Mako Cloud, as Settings › Projects & Git and a Thread's first move say them
 * (`carried-files-words.ts`): before the person's word, what would go and what copying means; once copied, where each
 * file stands; and the move's question, asked once per project, naming the files, either answer moving the Thread.
 */
const NOW = Date.parse("2026-12-08T12:00:00.000Z")
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
const project = (decision: CarriedFilesView["decision"], files: CarriedFilesView["files"] = []): CarriedFilesView => ({
  project: "/Users/you/mako",
  repository: "https://github.com/acme/mako",
  decision,
  files,
  staying: [{ path: "fixtures/recordings", why: "linked to the main folder, not copied" }],
})
const file = (path: string, cloud: { savedAt: string; current: boolean } | null, kept = false) => ({ path, bytes: 312, credentials: path.startsWith(".env"), cloud, kept })
const two = [file(".env.local", null), file("config/dev.local.json", null)]

// 1. Not asked yet: nothing has left the Mac, and the part says plainly what would go and what copying means.
const unasked = carriedOffWords(project("unasked", two))
assert.equal(unasked.title, "Not copied yet")
for (const expected of ["Git leaves out .env.local and config/dev.local.json", "encrypted copy in your account", "Agents never see the values"])
  assert.ok(unasked.detail.includes(expected), `the part says ${expected}: ${unasked.detail}`)
assert.match(carriedOffWords(project("unasked", [two[0]!])).detail, /starts without it\. .* give it to each cloud Thread/, "one file is it")
assert.equal(carriedOffWords(project("declined", two)).title, "Kept on this Mac", "the person's no")
assert.equal(carriedOffWords(project("unasked")).detail, "The main folder has none of the files the recipe carries yet.")

// 2. Copied: each file where it stands.
assert.equal(carriedFileState(file(".env.local", { savedAt: minutesAgo(0), current: true }), NOW), "In the cloud · just now")
assert.equal(carriedFileState(file(".env.local", { savedAt: minutesAgo(60 * 26), current: true }), NOW), "In the cloud · 1 day ago")
assert.equal(carriedFileState(file(".env.local", null, true), NOW), "Kept on this Mac", "one removed from the cloud is kept here")
// 3. Changed here since it went up: said, and the next move sends it.
assert.equal(carriedFileState(file(".env.local", { savedAt: minutesAgo(60 * 26), current: false }), NOW), "Changed here · goes with the next move")
assert.equal(carriedFileState(file(".env.local", null), NOW), "Goes with the next move")
assert.deepEqual([agoWords(NOW - 5 * 60_000, NOW), agoWords(NOW - 3 * 3_600_000, NOW), agoWords(NOW - 2 * 86_400_000, NOW)], ["5 min ago", "3 hours ago", "2 days ago"])
assert.equal(listed(["a", "b", "c"], "or"), "a, b or c")

// 4. A Thread's first move asks once, with the files named; a project already answered isn't asked again.
const asked = carriedFilesToAsk(project("unasked", two))
assert.ok(asked, "not asked yet: the move asks")
const question = carriedQuestionWords(asked.files.map((each) => each.path))
assert.equal(question.title, "Copy these files to the cloud too?")
for (const expected of ["Git leaves out .env.local and config/dev.local.json", "Agents never see the values", "Asked once"])
  assert.ok(question.detail.includes(expected), `the question says ${expected}: ${question.detail}`)
assert.deepEqual([question.decline, question.accept], ["Move without them", "Copy and move"], "either answer moves it")
assert.deepEqual(carriedQuestionWords([".env"]), {
  title: "Copy this file to the cloud too?",
  detail: "Git leaves out .env, so it doesn’t go with the worktree. Mako can keep an encrypted copy in your account and give it to this project’s cloud Threads. Agents never see the values. Asked once; change it in Settings › Projects & Git.",
  decline: "Move without it",
  accept: "Copy and move",
})
assert.match(carriedQuestionWords(["a", "b", "c", "d", "e"]).detail, /^Git leaves out a, b, c and 2 more,/)
assert.equal(carriedFilesToAsk(project("declined", two)), undefined, "asked once: the project's next move doesn't ask again")
assert.equal(carriedFilesToAsk(project("allowed", two)), undefined)
assert.equal(carriedFilesToAsk(project("unasked")), undefined, "nothing to carry, nothing to ask")
assert.equal(carriedFilesToAsk({ ...project("unasked", two), repository: null }), undefined, "a project the cloud can't run isn't asked")
assert.equal(carriedFilesToAsk(undefined), undefined)

console.log("Carried files: not copied yet says what goes, each copied file where it stands, and a move asks once")
