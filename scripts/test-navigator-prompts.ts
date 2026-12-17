import assert from "node:assert/strict"
import { automationTaskHeader } from "@mako/host/contracts/automation-task-words"
import { FROM_AGENTS, passedOn, PASSED_ON_NOTE } from "@mako/host/contracts/children"
import { foldedSeparator, type LiveRequest } from "@mako/host/contracts/live-conversations"
import { goalStartPrompt } from "@mako/host/contracts/live-goals"
import { PrincipalIdSchema, SessionIdSchema } from "@mako/host/contracts/thread-identity"
import { continueTurnPrompt } from "@mako/host/contracts/turn-continuation"
import type { Entry } from "@mako/sessions/entries"
import { navigatorPrompts } from "../src/components/transcript/navigator-prompts"
import { entriesToMessages } from "../src/lib/entry-messages"
import { PROMPT_LABEL_CHARS, toExchanges, type Exchange } from "../src/lib/exchanges"
import { promptAuthors } from "../src/state/person-prompts"
import { historyTurns, releasedExchanges, releaseEntries } from "../src/state/transcript-residency"

const wait = 'Mako: the wait "Windows checks" is over.'
const report = FROM_AGENTS + "\nThe checks passed."
const mixed = "Check the paths." + foldedSeparator("mako", 10) + wait + foldedSeparator("fins", 20) + report
const attachment = { type: "attachment", name: "paths.png", mimeType: "image/png", source: { kind: "unavailable", reason: "offline" } } as const
const user = (requestId: string, text: string): Entry => ({ type: "user", requestId, text })
const project = (entries: Entry[]) => toExchanges(entriesToMessages(entries, { kind: "live", running: false, provider: "claude" }).messages)
const entries: Entry[] = [
  { type: "text", text: "A partial answer." },
  user("first", "Inspect Windows paths."),
  user("report", report),
  user("wait", wait),
  user("joined", mixed),
  user("only-news", wait + foldedSeparator("fins", 20) + report),
  user("goal", goalStartPrompt("Check the paths. ".repeat(100))),
  user("mail", '[mako · Apex "Build" asks you]\n[mako · Thread abc]\n\nPlease check.'),
  user("task", automationTaskHeader({ automation: "Checks", task: "build", via: "named" }) + "\n\nBuild."),
  user("pull", "Mako: PR #42 merged."),
  user("agent", "No header here"),
  user("workspace", "Moved."),
  user("empty", "   "),
  user("review", "/review"),
  user("digest", "News"),
  user("pasted", report),
  user("edit", goalStartPrompt("test") + " with edits"),
  user("passed", passedOn("the lead") + "\nUse the log.\n\n" + PASSED_ON_NOTE + "\nAgent context."),
  { type: "user", requestId: "image", text: "", attachments: [attachment] },
  { type: "user", requestId: "image-news", text: foldedSeparator("mako", 10) + wait, attachments: [attachment] },
  user("last", "Try again."),
  user("continue", continueTurnPrompt("host-quit", "person")),
]
const uuid = "11111111-1111-4111-8111-111111111111"
const person = { kind: "person", principal: PrincipalIdSchema.parse(uuid) } as const
const agent = { kind: "agent", session: SessionIdSchema.parse(uuid) } as const
const request = (id: string, fields: Partial<LiveRequest>): LiveRequest => ({ id, text: "", attachments: [], status: "completed", ...fields })
const authors = promptAuthors([
  request("agent", { actor: agent }), request("passed", { actor: agent }),
  request("workspace", { actor: { kind: "service", name: "workspace" } }),
  request("review", { actor: person, review: { kind: "changes" } }),
  request("digest", { digest: { notices: [] } }),
  request("pasted", { actor: person }),
  request("image-news", { actor: person, joined: [{ id: "note", at: 10 }] }),
])

const turns = project(entries)
const nav = navigatorPrompts(turns, authors)
const id = (request: string) => "acp-request-" + request
assert.deepEqual(nav.prompts.map(prompt => prompt.id), ["first", "joined", "pasted", "edit", "passed", "image", "image-news", "last"].map(id))
assert.equal(nav.prompts[1]!.label, "Check the paths.")
assert.equal(nav.prompts[2]!.label, report.replace("\n", " "))
assert.equal(nav.prompts[3]!.label.length, PROMPT_LABEL_CHARS)
assert.equal(nav.prompts[4]!.label, "Use the log.")
assert.deepEqual(nav.prompts.slice(5, 7).map(prompt => prompt.label), ["paths.png", "paths.png"])
assert.equal(nav.active("lead"), null)
assert.equal(nav.adjacent("lead", 1), id("first"))
assert.equal(nav.active(id("wait")), id("first"))
assert.equal(nav.adjacent(id("wait"), -1), id("first"))
assert.equal(nav.adjacent(id("wait"), 1), id("joined"))
assert.equal(nav.adjacent(id("joined"), -1), id("first"))
assert.equal(nav.adjacent(id("last"), 1), undefined)
assert.equal(navigatorPrompts(turns).prompts.some(prompt => prompt.id === id("pasted")), false, "actor evidence changes classification on the same message")

// After release, the goal no longer fits in the stub and the joined prompt's separators have lost their newlines.
const released = historyTurns(turns, entries, 0, [], 0, authors)
const stubs = releasedExchanges(project(releaseEntries(entries, 0, released, "blocks")), released)
assert.ok(stubs.find(turn => turn.id === id("goal"))?.unloaded)
assert.deepEqual(navigatorPrompts(stubs).prompts, nav.prompts)
assert.equal(navigatorPrompts(stubs).adjacent(id("first"), 1), id("joined"))
assert.deepEqual(navigatorPrompts(project(entries), authors).prompts, nav.prompts)
const earlier = project([user("earlier", "Before the page."), user("wake", wait)])
const paged = navigatorPrompts([...earlier, ...stubs.slice(1)])
assert.equal(paged.adjacent(id("first"), -1), id("earlier"))
assert.equal(paged.active(id("joined")), id("joined"))
const opener: Exchange = { id: "background", opener: { role: "system", id: "bg", blocks: [{ type: "text", text: "Job finished" }] }, system: [], response: [] }
assert.equal(navigatorPrompts([opener, ...turns.slice(2, 4)]).prompts.length, 0)
console.log("Prompt authors, folded words, jumps, paging and released turns passed.")
