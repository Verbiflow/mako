import assert from "node:assert/strict"
import { automationTaskHeader } from "@mako/host/contracts/automation-task-words"
import { FROM_AGENTS, passedOn, PASSED_ON_NOTE } from "@mako/host/contracts/children"
import { foldedSeparator, type LiveRequest } from "@mako/host/contracts/live-conversations"
import { goalStartPrompt } from "@mako/host/contracts/live-goals"
import { PrincipalIdSchema, SessionIdSchema } from "@mako/host/contracts/thread-identity"
import { continueTurnPrompt } from "@mako/host/contracts/turn-continuation"
import type { Entry } from "@mako/sessions/entries"
import { headingInto } from "../src/components/transcript/navigator-aim"
import { navigatorPrompts, navigatorRows, pendingPrompts, navigatorWords } from "../src/components/transcript/navigator-prompts"
import { projectLive } from "../src/state/live-projection"
import { snapshotPromptIndex } from "@mako/host/contracts/prompt-index"
import { longSnapshot } from "../src/dev/mock-long-thread"
import { arrayBlocks, historyCapture, HistoryVersions } from "@mako/host/contracts/history-pages"
import { writeFile } from "../src/lib/context/kinds"
import { writeMessage } from "../src/lib/context/wire"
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
/** What a tick shows: its turn and its line. */
const ticks = (navigation: ReturnType<typeof navigatorPrompts>) => navigation.prompts.map(({ id, label }) => ({ id, label }))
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
assert.deepEqual(ticks(navigatorPrompts(stubs)), ticks(nav))
assert.equal(navigatorPrompts(stubs).adjacent(id("first"), 1), id("joined"))
assert.deepEqual(ticks(navigatorPrompts(project(entries), authors)), ticks(nav))
const earlier = project([user("earlier", "Before the page."), user("wake", wait)])
const paged = navigatorPrompts([...earlier, ...stubs.slice(1)])
assert.equal(paged.adjacent(id("first"), -1), id("earlier"))
assert.equal(paged.active(id("joined")), id("joined"))
const opener: Exchange = { id: "background", opener: { role: "system", id: "bg", blocks: [{ type: "text", text: "Job finished" }] }, system: [], response: [] }
assert.equal(navigatorPrompts([opener, ...turns.slice(2, 4)]).prompts.length, 0)
// The context block can be longer than a label. Read it before clipping, and only after separating the person's part.
const file = { n: 1, ...writeFile({ name: "session.txt", mimeType: "text/plain", path: "/fixture/session.txt" }) }
const attached = (body: string) => writeMessage({ body, items: [file] })
const pasted = 'Explain <mako_context version="1"> and </mako_context>.'
const withContext = [
  user("file", attached("Check this file.")),
  user("only", attached("")),
  user("combined", attached("Compare these.") + foldedSeparator("fins", 20) + report),
  user("forwarded", passedOn("the lead") + "\n" + attached("Read the log.") + "\n\n" + PASSED_ON_NOTE + "\nAgent notes."),
  user("literal", attached(pasted)),
  user("quoted", writeMessage({ body: attached("Quoted example"), items: [] })),
  user("plain", "An example:\n<mako_context version=\"1\">\nmy text\n</mako_context>"),
  user("end", "Done."),
]
const expected = ["Check this file.", "session.txt", "Compare these.", "Read the log.", pasted,
  attached("Quoted example").replace(/\s+/g, " "), 'An example: <mako_context version="1"> my text </mako_context>', "Done."]
const withAuthors = promptAuthors([
  request("file", { actor: person }), request("only", { actor: person }),
  request("combined", { actor: person, joined: [{ id: "news", at: 20 }] }),
  request("forwarded", { actor: agent }),
])
const attachedTurns = project(withContext)
const navigated = navigatorPrompts(attachedTurns, withAuthors)
assert.deepEqual(navigated.prompts.map(prompt => prompt.label), expected)
assert.equal(navigated.adjacent(id("file"), 1), id("only"))
const saved = toExchanges(entriesToMessages(withContext, { kind: "saved", start: 0, provider: "claude" }).messages)
assert.deepEqual(navigatorPrompts(saved).prompts.map(prompt => prompt.label), expected)
const cold = historyTurns(attachedTurns, withContext, 0, [], 0, withAuthors)
const unloaded = releasedExchanges(project(releaseEntries(withContext, 0, cold, "blocks")), cold)
assert.deepEqual(ticks(navigatorPrompts(unloaded)), ticks(navigated))
const direct = { to: "build", fin: uuid, request: "send", received: "receive", delivery: "turn", at: 10 } as const
const routed = toExchanges([{ role: "system", id: "direct", blocks: [], note: { label: "Direct", body: attached("Open the file."), direct } }])
assert.deepEqual(ticks(navigatorPrompts(routed)), [{ id: "direct", label: "To build: Open the file." }])

// The prompt index names each prompt as the projection names its turn, so a tick read from the index and the same
// question once its page loads are one tick: a native history (a fork's parent, read as its record) then the
// journal's own prompts, steers and continuations among them, and a window holding only the newest page.
const record: Entry[] = [
  { type: "user", id: "rec-1", text: "Parent question one", at: 1000 },
  { type: "text", id: "rec-2", text: "Parent answer" },
  { type: "user", id: "rec-3", text: "Parent steer", steeringFor: "rec-1" },
  { type: "user", id: "rec-4", text: "Parent question two" },
  { type: "text", id: "rec-5", text: "Another answer" },
]
const own: Entry[] = [...entries.slice(1), { type: "user", text: "No request named" }, { type: "text", text: "Reply" }]
const snapshot = {
  session: { status: "ready" as const, harness: "claude" },
  base: { ref: { harness: "claude", nativeId: "parent", path: "/fixture/parent.jsonl", title: "Parent" }, entries: record, start: 0, total: record.length, hasEarlier: false },
  baseCoveredBlocks: 0, blocks: own, requests: [],
}
const index = snapshotPromptIndex("token", snapshot, arrayBlocks(own))
const whole = projectLive(snapshot).exchanges
assert.deepEqual(ticks(navigatorPrompts([], authors, index.prompts)), ticks(navigatorPrompts(whole, authors)),
  "every question the index lists is the loaded turn's, by id and line")
// The newest page alone, with the index of the prompts before it: the same ticks, in the same order.
const start = { blocks: 8, base: record.length }
const page = projectLive({ ...snapshot, base: { ...snapshot.base, entries: [], start: record.length }, blocks: own.slice(8),
  history: { token: "token", blockStart: 8, blockEnd: own.length, turnStart: 0, earlierRequests: [], before: start } }).exchanges
const before = snapshotPromptIndex("token", snapshot, arrayBlocks(own), start).prompts
assert.ok(before.length > 2 && before.length < index.prompts.length)
assert.deepEqual(ticks(navigatorPrompts(page, authors, before)), ticks(navigatorPrompts(whole, authors)), "a paged window and its index draw every tick once")
assert.ok(navigatorPrompts(page, authors, before).prompts[0]!.indexed, "the first ticks are the index's until their page loads")
assert.equal(navigatorRows(2400, 400).rows.length, 100, "2,400 questions in 400 px share rows of 4 px")
assert.deepEqual(navigatorRows(2400, 400).rows.at(-1), { first: 2376, last: 2399 })
assert.equal(navigatorRows(12, 400).pitch, 14, "a short conversation keeps a row a question")
// The rail's card opens left of the ticks: its near edge at x 100, from y 200 to 280, and the pointer starts on a tick
// at x 110. Going for the card it crosses other ticks, and the card holds its row; along the rail it follows at once.
const card = { right: 100, top: 200, bottom: 280 }
assert.equal(headingInto({ x: 110, y: 240 }, { x: 108, y: 236 }, card), true, "up and left, toward the card, holds the row")
assert.equal(headingInto({ x: 110, y: 270 }, { x: 109, y: 265 }, card), true, "steeply up from a low tick toward the card's corner holds it")
assert.equal(headingInto({ x: 110, y: 240 }, { x: 110, y: 226 }, card), false, "straight up the rail reads the next tick")
assert.equal(headingInto({ x: 110, y: 240 }, { x: 112, y: 238 }, card), false, "away from the card reads the next tick")
assert.equal(headingInto({ x: 110, y: 240 }, { x: 109, y: 200 }, card), false, "a move past the card's top corner is not on its way")
assert.equal(headingInto({ x: 99, y: 240 }, { x: 98, y: 240 }, card), false, "a pointer already over the card is not heading for it")

// A Fin-heavy Thread can open a page without one question. The snapshot already names dispatched requests
// in transcript order, even if the index with their exact cursors is still out.
const history = [
  ...Array.from({ length: 60 }, (_, i) => request(String(i), { text: `Question ${i}` })),
  ...Array.from({ length: 471 }, (_, i) => request(`fin-${i}`, { actor: agent, text: report })),
]
const earlierIds = history.slice(0, -26).map(r => r.id)
const byId = new Map(history.map(r => [r.id, r]))
const pending = pendingPrompts([...earlierIds, "0"], id => byId.get(id))
const finTail = navigatorPrompts([], promptAuthors(history), pending)
assert.equal(finTail.prompts.length, 60)
assert.equal(finTail.active(null), "acp-request-59")
assert.equal(navigatorWords(finTail.prompts[0]!), "Question 0")
assert.equal(finTail.prompts[0]!.indexed, undefined)
assert.equal(navigatorPrompts([], undefined, pending).prompts.length, 60)

const firstLoaded = project([user("59", "Question 59")])
const mixedPage = navigatorPrompts(firstLoaded, promptAuthors(history), pending)
assert.deepEqual(ticks(mixedPage), ticks(finTail))
assert.equal(mixedPage.prompts.at(-1)?.exchange, firstLoaded[0])
assert.equal(mixedPage.adjacent("acp-request-59", -1), "acp-request-58")
console.log("Prompt authors, attached context, folded words, jumps, paging, released turns, the prompt index and the card's aim passed.")

// A native quarter and the journal's own turns with steers. Compare each id, cursor and body to
// the authored fixture, independently of how the projection and index decide what to include.
const long = longSnapshot()
const expectedIds = Array.from({ length: 2400 }, (_, turn) => turn < 600
  ? `native-user-long-user-${turn}`
  : id(`10a90000-${String(turn).padStart(4, "0")}-4000-8000-000000000000`))
const versions = new HistoryVersions()
const live = arrayBlocks(long.blocks)
for (const from of [undefined, { blocks: 1200, base: 1800 }, { blocks: 0, base: 900 }, { blocks: 0, base: 0 }]) {
  const view = historyCapture("view", long, versions, from)
  const start = view.history!.before
  const prefix = start ? snapshotPromptIndex("view", long, live, start).prompts : []
  const projected = projectLive(view)
  const streaming = projectLive({ ...view, blocks: [...view.blocks, { type: "text", text: "Still working" }] }, projected)
  for (const projection of [projected, streaming]) {
    const navigation = navigatorPrompts(projection.exchanges, promptAuthors(view.requests), prefix)
    assert.deepEqual(navigation.prompts.map(prompt => prompt.id), expectedIds)
    for (const [i, prompt] of navigation.prompts.entries()) {
      assert.equal(navigation.indexOf(prompt.id), i)
      const entry = prompt.indexed
      if (!entry) continue
      const origin = entry.place.side === "live" ? long.blocks : long.base!.entries
      const original = origin[entry.place.index]!
      assert.ok(original.type === "user" && !original.steeringFor)
      assert.equal(entry.from[entry.place.side === "live" ? "blocks" : "base"], entry.place.index)
      const source = i < 600 ? long.base!.entries[i * 3]! : long.requests[i - 600]!
      assert.ok("text" in source)
      assert.equal(original.text, source.text)
    }
    for (const height of [32, 119, 400, 707]) {
      const grouped = navigatorRows(expectedIds.length, height).rows.flatMap(row =>
        navigation.prompts.slice(row.first, row.last + 1).map(prompt => prompt.id))
      assert.deepEqual(grouped, expectedIds)
    }
  }
}
assert.deepEqual(ticks(navigatorPrompts([], authors, [...before, ...before])), ticks(navigatorPrompts([], authors, before)))
assert.equal(navigatorPrompts([], promptAuthors([request("0", { quiet: true })]), pending.slice(0, 1)).prompts.length, 0)
console.log("2,400 distinct questions across four page boundaries, streaming and four rail heights passed.")
