import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentsReportInput, AgentsStartInput } from "@mako/host/contracts/agent-tools"
import { agentWords, fromAgent, YOUR_LEAD } from "@mako/host/contracts/children"
import { newsForFin, noteLine, notesForBrief, notesSince, parseSharedNotes, personLines, pictureNote, SHARED_HEAD, SHARED_NOTE_CHARS, sharedBlock, siblingLines, withoutShared, withSharedNotes, type SharedNote } from "@mako/host/contracts/shared-notes"
import { newPeerSends } from "@mako/host/threads"
import { hearNews, prepareNews } from "@mako/host/conversations/fin-news"
import { LeadNotes } from "@mako/host/conversations/lead-notes"
import { briefGaps } from "@mako/host/conversations/brief-gaps"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * What a lead and its Fins know between them (`npm run test:shared-notes`, docs/access-and-steering.md "What a Fin
 * starts with"): NOTES.md, which Mako writes from briefs, answers and reports and no agent has to maintain; the few
 * lines of it a new Fin's brief carries; and the Fins at work beside it.
 */

// The file: each fact once, whatever its case; the oldest go first; a line written by hand stays.
const at = Date.parse("2026-12-20T10:00:00Z")
const note = (text: string, kind: SharedNote["kind"] = "learned", by = "fin:a"): SharedNote => ({ kind, at, by, text })
const file = withSharedNotes(undefined, [note("The staging key lives in  infra/keys\nnot in .env"), note("Ship the smaller fix.", "decided", "lead")])!
assert.deepEqual(parseSharedNotes(file).map(({ kind, by, text }) => [kind, by, text]), [["decided", "lead", "Ship the smaller fix."], ["learned", "fin:a", "The staging key lives in infra/keys not in .env"]])
assert.equal(withSharedNotes(file, [note("ship the smaller fix", "decided", "person")]), undefined, "said again, it changes nothing")
const byHand = file.replace("## Learned\n", "## Learned\n\n- Never restart the router by hand\n")
assert.match(withSharedNotes(byHand, [note("Another")])!, /\n- Never restart the router by hand\n/)
const many = withSharedNotes(undefined, Array.from({ length: 70 }, (_, i) => note(`Fact number ${i}`)))!
assert.equal(parseSharedNotes(many).length, 60)
assert.equal(parseSharedNotes(many)[0]!.text, "Fact number 10")
assert.equal(noteLine("x".repeat(900)).length, SHARED_NOTE_CHARS)

// What a brief carries: every Fin's lines, those that share its subject, never what it says itself or what doesn't bear on it.
const kept = withSharedNotes(undefined, [note("Commit in small steps.", "everyone", "lead"), note("The gateway router drops idle sockets after 30s"), note("Icons are drawn at 16px"), note("Use the router fixtures in scripts/lib", "decided", "lead")])!
const carried = notesForBrief(kept, "Fix the gateway router when idle sockets close. Use the router fixtures in scripts/lib.", "/notes/NOTES.md")
assert.deepEqual(carried, ["- Commit in small steps.", "- fin:a: The gateway router drops idle sockets after 30s", "1 more in /notes/NOTES.md"])
assert.deepEqual(notesForBrief(undefined, "Anything"), [])
const wide = withSharedNotes(undefined, Array.from({ length: 30 }, (_, i) => note(`Rule ${i} ${"word ".repeat(60)}`, "everyone", "lead")))!
assert.ok(notesForBrief(wide, "Anything").join("\n").length <= 1_200, "however many there are, a brief stays short")
assert.deepEqual(notesSince(kept, at - 1, "Fix the gateway router's idle sockets", "fin:a", "Go on"), ["- Commit in small steps."], "a Fin isn't told what it said itself")
assert.deepEqual(notesSince(kept, at, "Fix the gateway router's idle sockets", "fin:b", "Go on"), [], "nor what it heard already")

// A note written later in the same second survives a rewrite. Old timestamps still parse.
const later = { ...note("Same second", "everyone", "lead"), at: at + 500 }
const precise = withSharedNotes("## Learned\n\n- 2026-12-20T10:00:00Z lead: Earlier\n", [later])!
assert.deepEqual(parseSharedNotes(precise).map(each => each.at), [at + 500, at])
assert.deepEqual(notesSince(precise, at + 100, "", "fin:b", ""), ["- Same second"])
const privateFile = withSharedNotes(undefined, [note("Keep the narrow scope", "asked", "person")])!
assert.equal(withSharedNotes(privateFile, [note("Keep the narrow scope")]), undefined)
assert.equal(withSharedNotes(privateFile, [note("Keep the narrow scope", "everyone", "lead")], true), undefined)
const explicit = withSharedNotes(privateFile, [note("Keep the narrow scope!", "everyone", "lead")])!
assert.deepEqual(notesForBrief(explicit, ""), ["- Keep the narrow scope!"])
assert.equal(parseSharedNotes(explicit)[0]?.kind, "asked")
const tied = withSharedNotes(undefined, Array.from({length: 5}, (_, i) => note(`Tie ${i}`, "everyone", "lead")))!
assert.deepEqual(notesSince(tied, at - 1, "", "fin:b", ""), ["- Tie 0", "- Tie 1", "- Tie 2"])

// Its siblings: those that share its files or that its brief names come first, and a long list is cut.
const mates = siblingLines([{ name: "far", about: "Draw icons", touches: ["src/icons"] }, ...Array.from({ length: 6 }, (_, i) => ({ name: `other-${i}`, about: "Something else" })), { name: "near", about: "Port the router", branch: "near", touches: ["packages/router"] }], "Fix the router", ["packages/router/idle.ts"])
assert.match(mates[1]!, /^- fin:near \(branch near\): Port the router Edits packages\/router$/)
assert.equal(mates.at(-1), "and 3 more: agents_list scope shiver")

// The person's own message goes with a brief that doesn't quote it, never whole when it's long.
assert.deepEqual(personLines("Keep the old routes, please", "The person: \"keep the old routes, please\". Port the router."), [])
assert.deepEqual(personLines(undefined, "Port the router."), [])
assert.match(personLines("Keep the old\nroutes", "Port the router.")[0]!, /: "Keep the old routes"$/)
assert.ok(personLines("why ".repeat(2_000), "Port the router.")[0]!.length < 1_700)

// What a taken brief lacks: only what a host can see, and never for a Fin that only reads.
const asked = (more: Partial<AgentsStartInput> = {}): AgentsStartInput => ({ brief: { objective: "Port the router" }, clientKey: "k", ...more })
assert.equal(briefGaps(asked(), ["api"]), undefined, "one that writes nothing lacks nothing")
assert.equal(briefGaps(asked({ workspace: { branch: "x" }, role: "reviewer" }), ["api"]), undefined)
assert.equal(briefGaps(asked({ touches: ["src"], brief: { objective: "Port it", doneWhen: ["tests pass"] } }), ["api"]), undefined)
assert.match(briefGaps(asked({ workspace: { branch: "x" } }), ["api"])!, /no doneWhen.*no touches.*fin:api/)
assert.match(briefGaps(asked({ brief: { objective: `Read ${homedir()}/notes/plan.md, then port it` } }), [], "device:Studio")!, /runs on device:Studio, where .*\/notes\/plan\.md isn't there/)

// The card of the brief shows what the lead wrote.
const block = sharedBlock(["- one", "", "- two\nlines"])
assert.equal(block, `${SHARED_HEAD}\n- one\n- two lines`)
assert.equal(withoutShared(`Do it.\n\n${block}\n\nDone when:\n- green`), "Do it.\n\nDone when:\n- green")
// A picture a model may not get is said beneath the words, where a card leaves it out.
const picture = { mimeType: "image/png", path: "/work/a [1].png" }
assert.equal(pictureNote([{ mimeType: "text/plain", path: "/work/log.txt" }]), "")
assert.match(pictureNote([picture]), /A picture came with this: \/work\/a \[1\]\.png\. .*measure its pixels/)
assert.match(pictureNote([picture, picture]), /Pictures came with this: .*measure their pixels/)
assert.ok(!pictureNote([{ mimeType: "image/png" }]).includes("measure"), "one from another device has no path to measure")
for (const files of [[picture], [picture, picture], [{ mimeType: "image/png" }]]) assert.equal(withoutShared(`Do it.\n\n${block}\n\n${pictureNote(files)}`), "Do it.")

// A finished Fin the start didn't wait for is told of only when its result bears on the brief.
const renamed = { name: "rename", about: "Rename the calls", branch: "rename", result: "The client's fetchUser is now getUser, not merged yet." }
const unrelated = { name: "icons", about: "Draw icons", result: "Icons are drawn." }
assert.deepEqual(siblingLines([renamed, unrelated], "Load the user with fetchUser from the API client"), [`- fin:rename finished before you (branch rename): ${renamed.result}`])
assert.deepEqual(siblingLines([renamed, { ...unrelated, waited: true }], "Write the changelog"), ["- fin:icons finished before you: Icons are drawn."])

const root = mkdtempSync(join(tmpdir(), "mako-shared-notes-"))
try {
  // Preparing, changing or canceling a request does not retire its batch. Appending during delivery cannot
  // acknowledge a later line, even if both share a timestamp and only the character limit separates them.
  const parent = randomUUID()
  const child = randomUUID()
  const fresh = ["apricot", "plum"].map(word => ({ at, line: `- ${word} ${"x".repeat(300)}` }))
  const service = () => new LeadNotes(join(root, "user"))
  // A failed write leaves the batch retryable. Retention and normalized duplicates are successful writes.
  const retained = randomUUID()
  const recipient = randomUUID()
  const rules = Array.from({ length: 31 }, (_, i) => note(`Palette ${i}`, "everyone", "lead"))
  const pathToRules = service().path(retained)
  assert.equal(service().add(retained, []), true)
  mkdirSync(pathToRules, { recursive: true })
  assert.equal(service().add(retained, rules), false)
  rmSync(pathToRules, { recursive: true })
  assert.equal(service().add(retained, rules), true)
  assert.equal(service().add(retained, [note("PALETTE 30!", "everyone", "lead")]), true)
  const retainedNews = () => newsForFin(service().read(retained), at, "", "fin:b", "")
  assert.equal(retainedNews().length, 30)
  const sent = prepareNews(service(), retained, recipient, "retained", retainedNews())
  assert.equal(sent.block, sharedBlock(["- Palette 1", "- Palette 2", "- Palette 3"]))
  assert.equal(service().add(retained, [note("Palette 31", "everyone", "lead")]), true)
  hearNews(service(), recipient, "retained", sent.block)
  assert.equal(prepareNews(service(), retained, recipient, "later", retainedNews()).block, sharedBlock(["- Palette 4", "- Palette 5", "- Palette 6"]))

  const attempt = (request: string) => prepareNews(service(), parent, child, request, fresh)
  const original = attempt("cancel").block
  assert.match(original, /apricot/)
  assert.doesNotMatch(original, /plum/)
  hearNews(service(), child, "cancel", original.replace("apricot", "peach"))
  const retry = attempt("retry")
  assert.equal(retry.block, original)
  fresh.push({ at, line: "- pear" })
  hearNews(service(), child, "retry", retry.block)
  const rest = attempt("rest")
  assert.match(rest.block, /plum.*\n- pear/)
  assert.doesNotMatch(rest.block, /apricot/)
  hearNews(service(), child, "rest", rest.block)
  assert.equal(attempt("again").block, "")
  assert.equal(prepareNews(service(), parent, randomUUID(), "other", fresh).block, original)
  assert.doesNotMatch(readFileSync(`${service().path(child)}.receipts`, "utf8"), /apricot|plum|pear/)

  // A refused send can reuse its request after another line arrives. Either prepared version may win.
  for (const newer of [true, false]) {
    const target = randomUUID()
    const lines = ["- one", "- two"].map(line => ({ at, line }))
    const firstBlock = prepareNews(service(), parent, target, "same", lines.slice(0, 1)).block
    const secondBlock = prepareNews(service(), parent, target, "same", lines).block
    lines.push({ at, line: "- three" })
    const taken = newer ? secondBlock : firstBlock
    hearNews(service(), target, "same", taken)
    const expected = sharedBlock(newer ? ["- three"] : ["- two", "- three"])
    assert.equal(prepareNews(service(), parent, target, "next", lines).block, expected)
    // Neither a duplicate nor a late callback for the losing version can retire the next request.
    hearNews(service(), target, "same", taken)
    hearNews(service(), target, "same", newer ? firstBlock : secondBlock)
    assert.equal(prepareNews(service(), parent, target, "next", lines).block, expected)
    hearNews(service(), target, "next", expected)
    assert.equal(prepareNews(service(), parent, target, "after", lines).block, "")
  }
  const learned = withSharedNotes(undefined, [note("gateway sockets green!")])
  const broadcast = withSharedNotes(learned, [note("Gateway sockets green.", "everyone", "lead")])
  assert.deepEqual(notesSince(broadcast, at - 1, "gateway sockets", "fin:b", ""), ["- Gateway sockets green."])

  const reports = new Map<string, AgentsReportInput[]>()
  const script: Script = async (turn) => {
    if (turn.text.includes("Port the icons, but keep the old names.") && turn.conversation === lead.conversation)
      await world.agents.start(turn.caller, { brief: { objective: "Port the icons" }, harness: "codex", name: "from-person", clientKey: "from-person", cwd: world.root, workspace: { branch: "icons" } }).then((answer) => assert.ok("gaps" in answer && /no doneWhen/.test(answer.gaps ?? ""), JSON.stringify(answer)))
    if (turn.text.endsWith("Hold for cancellation.")) await world.hold(turn.conversation)
    const mine = [...reports].find(([objective]) => turn.text.includes(objective))
    if (mine) for (const report of mine[1].splice(0)) assert.ok(!("refused" in await world.agents.report(world.caller(turn.conversation), report)))
    return "ok"
  }
  const world: AgentsWorld = new AgentsWorld({ root, script })
  const lead = await world.apex("claude", "full")
  const thread = world.store.journalPlacement(lead.conversation)!.thread
  const path = join(root, "user", "apexes", thread, "NOTES.md")
  const start = async (name: string, brief: AgentsStartInput["brief"], more: Partial<AgentsStartInput> = {}) => {
    const started = await world.agents.start(lead.caller, { brief, harness: "codex", name, clientKey: name, cwd: world.root, ...more })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    await world.settle(300)
    return { ...started, conversation: started.conversation }
  }
  const heard = (conversation: string) => world.prompts.filter((prompt) => prompt.conversation === conversation).map((prompt) => prompt.text)
  const heardTimes = async (conversation: string, times: number) => {
    for (const until = Date.now() + 10_000; heard(conversation).length < times; await new Promise((done) => setTimeout(done, 10))) assert.ok(Date.now() < until, `${times} messages reached it`)
  }
  const briefOf = (conversation: string) => heard(conversation)[0]!

  // A first Fin with nothing to share reads its brief alone, and leaves no file behind.
  const rule = "Commit in small steps and never squash."
  const first = await start("first", { objective: "Port the router", boundaries: [rule] })
  assert.ok(!briefOf(first.conversation).includes(SHARED_HEAD))
  assert.equal(existsSync(path), false)

  // A brief's decisions, a report's line and its files, and an answered question are kept without anyone writing a file.
  reports.set("Measure the gateway", [
    { status: "done", summary: "Measured.", note: "The gateway's idle timer is 30s, not 60s", artifacts: [{ kind: "file", ref: "/data/gateway.csv", label: "timings" }], question: "Keep the 30s idle timer?", options: [{ label: "Keep" }, { label: "Raise" }], clientKey: "r1" },
  ])
  await start("second", { objective: "Measure the gateway", boundaries: [rule], packet: { decisions: ["The router stays in Go"] } })
  const answered = await world.agents.answer(lead.caller, { to: "fin:second", answer: "Keep", clientKey: "a1" })
  assert.ok(!("refused" in answered), JSON.stringify(answered))
  await world.settle(300)
  const written = parseSharedNotes(readFileSync(path, "utf8")).map(({ kind, by, text }) => [kind, by, text])
  assert.deepEqual(written, [
    ["decided", "lead", "The router stays in Go"],
    ["decided", "lead", "Keep the 30s idle timer? → Keep"],
    ["learned", "fin:second", "The gateway's idle timer is 30s, not 60s"],
    ["files", "fin:second", "/data/gateway.csv (timings)"],
  ])
  assert.equal(world.apexes.keeperOf(thread), undefined, "notes Mako keeps don't make a Thread the keeper of a plan")

  // The next Fin on the same subject reads what bears on it, and what the Fin it waited for found.
  const third = await start("third", { objective: "Tune the gateway idle timer", boundaries: [rule] }, { after: ["second"], touches: ["gateway/idle.ts"] })
  const brief = briefOf(third.conversation)
  assert.match(brief, /- fin:second finished before you: \/data\/gateway\.csv\. Measured\./)
  assert.match(brief, /- fin:second: The gateway's idle timer is 30s, not 60s/)
  assert.ok(brief.includes(path), "and where the rest is")
  const card = agentWords(brief.slice(brief.indexOf(fromAgent(YOUR_LEAD))))!.body
  assert.ok(card.startsWith("Tune the gateway idle timer") && !card.includes("fin:second"), card)

  // A boundary three briefs repeated word for word is everyone's: a fourth that forgot it reads it anyway.
  assert.deepEqual(parseSharedNotes(readFileSync(path, "utf8")).filter((each) => each.kind === "everyone").map((each) => each.text), [rule])
  const fourth = await start("fourth", { objective: "Draw the icons" })
  assert.match(briefOf(fourth.conversation), new RegExp(`- ${rule}`))
  assert.ok(!briefOf(fourth.conversation).includes("idle timer is 30s"), "never what doesn't bear on it")

  // A line sent with a message holds for all: a Fin at work reads it with the next message it gets, once.
  const said = "Main moved to the new router API"
  assert.ok(!("refused" in await world.agents.send(lead.caller, { to: "fin:first", text: "Rebase onto main.", note: said, clientKey: "s1" })))
  assert.ok(!("refused" in await world.agents.send(lead.caller, { to: "fin:fourth", text: "Use blue.", clientKey: "s2" })))
  await heardTimes(fourth.conversation, 2)
  assert.ok(heard(fourth.conversation).at(-1)!.includes(`- ${said}`))
  assert.ok(!("refused" in await world.agents.send(lead.caller, { to: "fin:fourth", text: "Use red.", clientKey: "s3" })))
  await heardTimes(fourth.conversation, 3)
  assert.ok(!heard(fourth.conversation).at(-1)!.includes(said), "and not again")

  const notes = new LeadNotes(join(root, "user"))
  const stamp = Date.now()
  const batch = Array.from({ length: 5 }, (_, i) => ({ ...note(`Batch ${i}`, "everyone", "lead"), at: stamp }))
  notes.add(thread, batch)
  const next = async (clientKey: string) => {
    const count = heard(fourth.conversation).length
    const sent = await world.agents.send(world.caller(lead.conversation), { to: "fin:fourth", text: "Continue.", clientKey })
    assert.ok(!("refused" in sent), JSON.stringify(sent))
    await heardTimes(fourth.conversation, count + 1)
    return heard(fourth.conversation).at(-1)!
  }
  assert.deepEqual((await next("batch1")).match(/Batch \d/g), ["Batch 0", "Batch 1", "Batch 2"])
  await world.settle()
  await world.restart()
  notes.add(thread, [{ ...note("Batch 5", "everyone", "lead"), at: stamp }])
  assert.deepEqual((await next("batch2")).match(/Batch \d/g), ["Batch 3", "Batch 4", "Batch 5"])
  assert.doesNotMatch(await next("batch3"), /Batch|Main moved/)

  await world.settle(300, 20_000, "ignore")
  const held = await world.agents.send(world.caller(lead.conversation), { to: "fin:fourth", text: "Hold for cancellation.", clientKey: "hold" })
  assert.ok(!("refused" in held))
  await heardTimes(fourth.conversation, 7)
  const queued = await world.agents.send(world.caller(lead.conversation), { to: "fin:fourth", text: "Withdraw this.", note: "Retain the original palette", clientKey: "cancel" })
  assert.ok(!("refused" in queued))
  const row = world.live.snapshot(fourth.conversation)!.requests.find(request => request.id === queued.request)!
  assert.equal(row.status, "queued")
  assert.match(row.text, /Retain the original palette/)
  world.live.editQueued(fourth.conversation, { requestId: row.id, expectedText: row.text, change: { kind: "remove" } })
  world.release(fourth.conversation)
  await world.settle(300, 20_000, "ignore")
  assert.match(await next("after-cancel"), /Retain the original palette/)

  // Three new messages an hour go from one Fin to another; what answers the other's question isn't one of them.
  assert.deepEqual(newPeerSends([{ mine: true, at: 1 }, { mine: false, at: 2 }, { mine: false, at: 3 }, { mine: true, at: 4 }], 0), { recent: [1], answers: false }, "an answer opens nothing to answer")
  assert.deepEqual(newPeerSends([{ mine: true, at: 1 }, { mine: true, at: 5 }, { mine: false, at: 6 }, { mine: false, at: 7 }, { mine: false, at: 8 }], 5), { recent: [5], answers: true })
  const tell = (from: string, to: string, key: string) => world.agents.send(world.caller(from), { to: `fin:${to}`, text: `Message ${key}.`, clientKey: key })
  const beforePeer = heard(fourth.conversation).length
  notes.add(thread, [{ ...note("The icon palette changed again", "everyone", "lead"), at: Date.now() }, { ...note("Unrelated gateway rollout", "learned", "fin:second"), at: Date.now() }])
  assert.equal(heard(fourth.conversation).length, beforePeer)
  for (const key of ["p1", "p2", "p3"]) {
    assert.ok(!("refused" in await tell(first.conversation, "fourth", key)))
    await heardTimes(fourth.conversation, beforePeer + Number(key.slice(1)))
    const prompt = heard(fourth.conversation).at(-1)!
    assert.equal(prompt.includes("The icon palette changed again"), key === "p1")
    assert.doesNotMatch(prompt, /Unrelated gateway rollout/)
  }
  const limited = await tell(first.conversation, "fourth", "p4")
  assert.ok("refused" in limited && limited.refused === "rate-limited", JSON.stringify(limited))
  for (const key of ["q1", "q2", "q3", "q4"]) assert.ok(!("refused" in await tell(fourth.conversation, "first", key)), "three answers, then one of its own")
  assert.ok(!("refused" in await tell(first.conversation, "fourth", "p5")), "its answer goes past the limit")
  const more = await tell(first.conversation, "fourth", "p6")
  assert.ok("refused" in more && more.refused === "rate-limited", "and only its answer")

  // The person's words reach a Fin whose lead only paraphrased them, and the start names what the brief lacks.
  world.say(lead.conversation, "Port the icons, but keep the old names.")
  const started = () => world.prompts.find((prompt) => prompt.text.includes("You're fin:from-person"))
  for (const until = Date.now() + 10_000; !started(); await new Promise((done) => setTimeout(done, 10))) assert.ok(Date.now() < until, "the Fin started")
  assert.match(started()!.text, /What the person wrote to your lead, .*: "Port the icons, but keep the old names\."/)

  // A move takes the file along, as it does an Apex's plan.
  const carriedNotes = world.apexes.carriedNotes(thread)!
  assert.deepEqual(Object.keys(carriedNotes.files), ["NOTES.md"])
  rmSync(path)
  world.apexes.adoptNotes(thread, carriedNotes)
  assert.equal(readFileSync(path, "utf8"), carriedNotes.files["NOTES.md"])
  await world.close()
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log("shared notes: ok")
