import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import type { Actor } from "@mako/host/contracts/thread-identity"
import {
  PLAN_SECTIONS,
  RULES_BUDGET_CHARS,
  apexDigest,
  newFins,
  withoutNew,
  apexDescription,
  apexNoteLine,
  gatherNeedsConfirm,
  asksNobody,
  descriptionParts,
  descriptionRefusal,
  planQuestion,
  checkPlanItem,
  digestNote,
  needsChanged,
  parsePlan,
  planGaps,
  planText,
  ruleLayerLines,
  ruleParts,
  seedPlan,
} from "@mako/host/contracts/apexes"
import { lessonsForTurn, type Memory } from "@mako/host/contracts/memory"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { CHILDREN_BINDING } from "@mako/host/contracts/native-agents"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveStartOptions, LiveSummary } from "@mako/host/contracts/live-conversations"
import { Apexes, type ApexLive, type ApexesDeps } from "@mako/host/conversations/apexes"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { HELD_BY_TABLE } from "@mako/host/threads/store-tables"
import { claudeRoutedCall } from "@mako/host/harnesses/claude/routing"
import { callGateAnswer } from "@mako/host/harnesses/call-gate"
import { LISTED_PLAN_CHARS, ListedApexSchema } from "@mako/protocol/thread-listing"

/**
 * Deliberate Apexes (`contracts/apexes.ts`, `conversations/apexes.ts`): the plan read and written back, the digest
 * built from typed state and resolving as that state moves, the layers fitted to their budget, routing a message with
 * no owner, and the service on a real Thread store: a new Apex made, a Thread promoted and demoted, Threads gathered
 * with every refusal in Mako's words, a Fin handed to another Apex, the plan, the rules and the lessons.
 */
const root = mkdtempSync(join(tmpdir(), "mako-apexes-"))
const migration: Actor = { kind: "service", name: "migration" }
let clock = 1_000_000
const now = () => (clock += 1_000)

/** The accepted branch of an answer: a refusal fails the test with what it said. */
function accepted<T extends object>(answer: T): Exclude<T, { refused: string }> {
  if ("refused" in answer) throw new Error(`refused: ${JSON.stringify(answer)}`)
  // SAFETY: an answer without `refused` is its union's accepted branch.
  return answer as Exclude<T, { refused: string }>
}

function fin(thread: string, name: string, state: NonNullable<NativeAgent["child"]>["state"], at = clock): NativeAgent {
  // SAFETY: a Fin's entry as `childEntry` makes one, with only the fields the digest reads.
  return {
    bindingId: CHILDREN_BINDING,
    provider: "claude",
    nativeId: `fin-${thread}`,
    kind: "subagent",
    title: name,
    state: { kind: "working" },
    observedAt: at,
    since: at,
    child: { thread, name, origin: "started", state },
  } as NativeAgent
}

try {
  // ── The plan ──
  const seeded = seedPlan("Mobile", "The iOS and Android apps")
  const plan = parsePlan(seeded)
  assert.equal(plan.title, "Mobile")
  assert.equal(plan.intro, "The iOS and Android apps")
  assert.deepEqual(plan.sections.map((section) => section.name), [...PLAN_SECTIONS], "a new plan has every section, in order")
  const written = planText({
    title: "Mobile",
    sections: [
      { name: "Now", items: [{ done: false, text: "fin:login fix the login crash", fin: "login" }, { done: true, text: "fin:icons new icons" }] },
      { name: "Waiting on you", items: [{ done: false, text: "Merge word for acme/app#12" }] },
      { name: "Files", items: [{ done: false, text: "reports/login.md" }] },
    ],
  })
  const round = parsePlan(written)
  assert.equal(round.sections[0]!.items[0]!.fin, "login", "an item names its Fin")
  assert.equal(round.sections[0]!.items[1]!.done, true)
  assert.equal(round.sections.find((section) => section.name === "Files")!.items[0]!.text, "reports/login.md", "Files are plain bullets")
  assert.equal(planText(round), written, "a plan reads back to the same text")
  const checked = checkPlanItem(written, "Waiting on you", 0, true)!
  assert.equal(parsePlan(checked).sections.find((section) => section.name === "Waiting on you")!.items[0]!.done, true)
  assert.equal(checkPlanItem(written, "Now", 9, true), undefined, "an item that isn't there isn't checked")

  // ── The digest ──
  const asking = fin(randomUUID(), "login", { kind: "blocked", on: "person", question: "Ship the fix behind a flag?" })
  const working = fin(randomUUID(), "icons", { kind: "working", step: "Edit Icons.swift" })
  const done = fin(randomUUID(), "docs", { kind: "ended", outcome: "done" }, clock + 50)
  const apexAsk = fin(randomUUID(), "tests", { kind: "blocked", on: "lead", question: "Which simulator?" })
  const digest = apexDigest([asking, working, done, apexAsk], written, undefined)
  assert.deepEqual(digest.needs.map((item) => item.line), ["Ship the fix behind a flag?", "Merge word for acme/app#12"], "Needs you: the person's asks, then the plan's waiting lines")
  assert.deepEqual(digest.new.map((item) => item.fin?.name), ["docs"])
  // New draws a finished Fin alone: the Overview's Done leaves it out until it's been read.
  assert.deepEqual([...newFins(digest)], [done.child!.thread])
  assert.deepEqual(withoutNew([asking, working, done, apexAsk], newFins(digest)).map((agent) => agent.child?.name), ["login", "icons", "tests"], "one Fin is never two rows")
  assert.equal(withoutNew([done], newFins(apexDigest([done], undefined, clock + 100))).length, 1, "read, it's back in Done")
  assert.deepEqual(digest.progress.map((item) => item.fin?.name).sort(), ["icons", "tests"], "a question for the Apex is still in progress for the person")
  const answered = apexDigest([{ ...asking, child: { ...asking.child!, state: { kind: "working" } } }, working, done], checked, clock + 100)
  assert.deepEqual(answered.needs, [], "answered and checked, nothing needs the person: the digest can't drift")
  assert.deepEqual(answered.new, [], "what finished before the person read it is no longer new")
  assert.ok(needsChanged([], digest))
  assert.ok(!needsChanged(digest.needs.map((item) => item.key), digest), "the same Needs you hasn't changed")
  assert.match(digestNote(digest, false), /unchanged since your last turn[\s\S]*Don't message the person/)
  assert.match(digestNote(digest, true), /changed since your last turn[\s\S]*Tell the person/)

  // A plan line that asks is a question with its offered answers; one that doesn't is the person's to-do.
  assert.deepEqual(planQuestion("Include usage examples? [Yes | No]"), { question: "Include usage examples?", options: ["Yes", "No"] })
  assert.equal(planQuestion("Merge word for acme/app#12"), undefined)
  const asks = apexDigest([], "## Waiting on you\n\n- [ ] Ship on Friday? [Yes | Wait]\n- [ ] Rotate the staging key\n", undefined)
  assert.deepEqual(asks.needs.map((item) => [item.kind, item.line, item.options, item.planAt]), [
    ["question", "Ship on Friday?", ["Yes", "Wait"], { section: "Waiting on you", index: 0 }],
    ["plan", "Rotate the staging key", undefined, { section: "Waiting on you", index: 1 }],
  ])
  assert.ok(asksNobody("apex", { action: "plan_write" }) && asksNobody("apex", { action: "list" }) && asksNobody("memory_save", {}), "an Apex's bookkeeping asks nobody")
  // Claude's PreToolUse answer lets it past the prompt; any other harness's hook reads the same answer.
  // SAFETY: claudeRoutedCall reads only the event name, tool name and tool input of a PreToolUse payload, which this holds.
  const pre = (tool: string, action: string) => ({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: { action }, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: "/" }) as never
  assert.equal(claudeRoutedCall({ spawns: false, conversation: "c" }, pre("mcp__mako__apex", "plan_write"))?.hookSpecificOutput?.hookEventName, "PreToolUse")
  assert.equal(claudeRoutedCall({ spawns: false, conversation: "c" }, pre("mcp__mako__apex", "create")), undefined, "creating an Apex goes to the person's approval as before")
  // SAFETY: the gate reads only the call's folder for a bookkeeping call it allows before any policy.
  assert.deepEqual(callGateAnswer("pre", { tool_name: "mcp__mako__memory_save", tool_input: {} }, { folder: "/" } as never, "c"), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } })
  assert.ok(!asksNobody("apex", { action: "create" }) && !asksNobody("apex", { action: "gather" }) && !asksNobody("agents_start", {}), "making Apexes and moving Threads still ask")
  assert.ok(asksNobody("agents_report", {}) && asksNobody("agents_send", { to: "fin:math" }) && asksNobody("agents_send", { to: "apex:mako-7f3k" }), "a tree's own reports ask nobody, and a message asks nobody whoever it's to: it's agents talking, bounded by its own limits")
  assert.ok(asksNobody("apex", { action: "describe" }), "a proposed description asks nobody: it's the person's to use or dismiss already")

  // ── Layers ──
  const big = "x".repeat(RULES_BUDGET_CHARS)
  const parts = ruleParts({ you: big, folder: "Use pnpm.", folderName: "mako", memories: [], apex: { name: "Mobile", rules: "Never merge.", finRules: "Open PRs as drafts." }, as: "apex" })
  assert.deepEqual(parts.map((part) => part.layer), ["you", "you-folder", "folder", "apex"], "an Apex reads its own rules, not its Fins'")
  assert.equal(parts.find((part) => part.layer === "apex")!.fit, undefined, "the most specific keep their room")
  assert.equal(parts.find((part) => part.layer === "you")!.fit, "cut", "the most general is cut to fit")
  assert.ok(parts.reduce((sum, part) => sum + part.sent, 0) <= RULES_BUDGET_CHARS)
  const finParts = ruleParts({ memories: [{ id: "m", scope: "folder", folder: "/x", topic: "tests", lesson: "Run npm test before a PR", savedAt: 1, confirmedAt: Date.UTC(2026, 10, 26) }], folderName: "x", apex: { name: "Mobile", rules: "secret", finRules: "Open PRs as drafts." }, as: "fin" })
  assert.deepEqual(finParts.map((part) => part.layer), ["you", "you-folder", "folder", "apex-fins"], "a Fin reads its Apex's Fin rules, never the Apex's own")
  const lines = ruleLayerLines(finParts, new Set(["rules:you"]))
  assert.match(lines["rules:folder"]!, /Remembered:\n- tests: Run npm test before a PR \(confirmed 2026-11-26\)/)
  assert.match(lines["rules:you"]!, /none now/, "a layer read before and now empty says so once")
  assert.equal(lines["rules:you-folder"], undefined, "a layer never read and empty adds nothing")

  // Past the budget the turn's words choose among the note's lessons (`lessonsForTurn`): those whose topics it names
  // stay, the rest go first, the most general scope's and the least recently confirmed first, before any layer's own
  // words are cut. A replaced lesson is never read.
  const lesson = (id: string, scope: Memory["scope"], topic: string, confirmedAt: number, extra: Partial<Memory> = {}): Memory => ({ id, scope, ...(scope !== "you" && { folder: "/x" }), topic, lesson: "y".repeat(500), savedAt: 1, confirmedAt, ...extra })
  const many = [
    ...Array.from({ length: 11 }, (_, n) => lesson(`you-${n}`, "you", `habit ${n}`, 1_000 + n)),
    lesson("deploy", "you", "deploy staging", 10),
    ...Array.from({ length: 10 }, (_, n) => lesson(`folder-${n}`, "folder", `folder habit ${n}`, 2_000 + n)),
    lesson("old", "folder", "release notes", 5, { supersededBy: "new" }),
    lesson("new", "folder", "changelog", 6, { kind: "decision" }),
  ]
  const wordy = "z".repeat(9_000)
  const unchosen = ruleParts({ you: wordy, memories: many, folderName: "x", as: "thread" })
  assert.equal(unchosen.find((part) => part.layer === "you")!.fit, "cut", "with no words, the most general is cut as before")
  const excess = unchosen.reduce((sum, part) => sum + part.chars, 0) - RULES_BUDGET_CHARS
  const unread = lessonsForTurn(many, "Please deploy to staging today", excess)
  const chosen = ruleParts({ you: wordy, memories: many, unread, folderName: "x", as: "thread" })
  const youPart = chosen.find((part) => part.layer === "you")!
  assert.equal(youPart.fit, undefined, "lessons the turn doesn't name went instead of a cut")
  assert.match(youPart.text, /- deploy staging: /, "the oldest lesson stays, since the turn names it")
  assert.ok(youPart.memories < 12, "the rest of the general layer's lessons went")
  assert.match(youPart.text, /more kept: memory_recall finds them by topic\./, "and the note says recall reaches them")
  const folderPart = chosen.find((part) => part.layer === "folder")!
  assert.equal(folderPart.memories, 11, "the more specific layer keeps every lesson while the general one has room to give")
  assert.match(folderPart.text, /- changelog: y+ \(decided 1970-01-01\)/, "a decision says it was decided")
  assert.doesNotMatch(folderPart.text, /release notes/, "a replaced lesson is never read")
  assert.ok(chosen.reduce((sum, part) => sum + part.sent, 0) <= RULES_BUDGET_CHARS)
  assert.equal(lessonsForTurn(many, "x", 0).size, 0, "within the budget, the words change nothing")

  // ── Gaps in a plan: Fins it says nothing of ──
  const gapFins = [fin("t1", "widget", { kind: "working" }), fin("t2", "api", { kind: "ended", outcome: "done" }, 5_000), fin("t3", "old", { kind: "ended", outcome: "done" }, 10)]
  gapFins[1]!.settledAt = 5_000
  gapFins[2]!.settledAt = 10
  assert.equal(planGaps(gapFins, "## Now\n- [ ] fin:widget the widget\n- [x] api done\n", 1_000), undefined, "a plan that names them has no gaps")
  assert.equal(planGaps(gapFins, "## Now\n", 1_000), "Your plan doesn't mention fin:widget (working), fin:api (finished): say where they stand in it before you end this turn.", "one at work and one that ended since its last turn; not one that ended before")

  // ── The description ──
  const described = "The iOS and Android apps: features, TestFlight builds and crash fixes.\r\nCovers: apps/mobile, the release lanes.  \n\n\n\nNot: the API (Backend)."
  assert.deepEqual(descriptionParts(described), { line: "The iOS and Android apps: features, TestFlight builds and crash fixes.", more: "Covers: apps/mobile, the release lanes.\n\nNot: the API (Backend)." }, "its line, and the rest tidied")
  assert.equal(descriptionParts("  \n "), undefined)
  assert.equal(descriptionRefusal(described), undefined)
  assert.match(descriptionRefusal("x".repeat(141))!, /first line .* at most 140 characters; this one is 141/)
  assert.match(descriptionRefusal(`Mobile\n${"y".repeat(601)}`)!, /at most 600 characters; this is 601/)
  assert.equal(apexDescription({ purpose: "The apps" }), "The apps", "a profile from before descriptions has its line")
  assert.equal(apexDescription({ purpose: "The apps", description: "The apps\nNot: web." }), "The apps\nNot: web.")
  assert.equal(apexDescription({ purpose: "The apps and iPad", description: "The apps\nNot: web." }), "The apps and iPad\nNot: web.", "a line an older build changed wins, over the rest it kept")

  // ── The service on a real store ──
  const store = new ThreadStore(join(root, "threads.sqlite"), { now })
  assert.equal(HELD_BY_TABLE.get("apexes"), "neither")
  const folder = join(root, "app")
  const elsewhere = join(root, "other")
  mkdirSync(folder)
  mkdirSync(elsewhere)
  type Session = { cwd: string; harness: string; title?: string; modes: { id: string; access?: "auto" | "full" | "edits" }[]; launchMode?: string; currentMode?: string }
  const sessions = new Map<string, Session>()
  const submitted: { conversation: string; text: string; actor?: Actor }[] = []
  const apexTold: { thread: string; text: string }[] = []
  const worktreeStarts: string[] = []
  const events: HostEvent[] = []
  const archived = new Set<string>()
  const conversationOf = new Map<string, string>()
  function thread(harness: string, cwd: string, title: string, access: "auto" | "full" = "auto") {
    const facts: JournalFacts = { conversationId: randomUUID(), createdAt: clock++, harness, bindings: [{ provider: harness, nativeId: randomUUID(), path: `/${harness}/${randomUUID()}` }] }
    const placed = store.registerJournal(facts, migration)
    store.keepThreadTitle(placed.thread, title)
    sessions.set(facts.conversationId, { cwd, harness, title, modes: [{ id: "auto", access: "auto" }, { id: "full", access: "full" }], launchMode: access, currentMode: access })
    conversationOf.set(placed.thread, facts.conversationId)
    return { thread: String(placed.thread), conversation: facts.conversationId }
  }
  let fins: NativeAgent[] = []
  const deps: ApexesDeps = {
    store: () => store,
    live: {
      // SAFETY: the service reads only cwd, harness, title and the access fields of a session, which these hold.
      session: (id: string) => sessions.get(id) as never,
      // SAFETY: the service reads only a summary's session ID and title.
      listed: () => [...sessions.keys()].map((id) => ({ session: { id, title: sessions.get(id)!.title } }) as never),
      submit: (...args: Parameters<ApexLive["submit"]>) => {
        const [conversation, , text, , , , , actor] = args
        submitted.push({ conversation, text, ...(actor && { actor }) })
      },
      held: () => undefined,
    },
    agents: () => ({
      roster: () => fins,
      leadsFins: (conversation: string) => [...conversationOf].some(([thread, each]) => each === conversation && store.edges().children(thread).length > 0),
      conversationFor: (thread: string) => conversationOf.get(thread),
      membersChanged: () => {},
      tellApex: (thread: string, text: string) => apexTold.push({ thread, text }),
    }),
    startLive: async (harness: string, cwd: string, options: LiveStartOptions) => {
      const facts: JournalFacts = { conversationId: options.conversationId, createdAt: clock++, harness, bindings: [{ provider: harness, nativeId: randomUUID(), path: `/${harness}/${randomUUID()}` }] }
      const placed = store.registerJournal(facts, migration)
      sessions.set(options.conversationId, { cwd, harness, ...(options.title && { title: options.title }), modes: [{ id: "auto", access: "auto" }], launchMode: "auto", currentMode: "auto" })
      conversationOf.set(placed.thread, options.conversationId)
      if (options.apex) service.made(placed.thread, options.apex)
      if (options.worktree) worktreeStarts.push(options.conversationId)
      if (options.initialRequest) submitted.push({ conversation: options.conversationId, text: options.initialRequest.text })
    },
    archived: (conversation: string) => archived.has(conversation),
    // A checkout a worktree can be made of, unless the test says it isn't.
    worktrees: async (_conversation: string, cwd: string) => !cwd.endsWith("not-a-checkout"),
    userRoot: join(root, "user"),
    emit: (event) => events.push(event),
    now,
  }
  const service = new Apexes(deps)

  // A new Apex: its profile and its title, before it runs; a repeat of the key is the same Apex.
  const created = await service.create({ name: "Mobile", description: "The iOS and Android apps\nCovers: apps/mobile.\nNot: the API (Backend).", cwd: folder, harness: "claude", clientKey: "k1" }, "person")
  const mobile = accepted(created)
  assert.equal(store.apex(mobile.thread)?.name, "Mobile")
  assert.equal(store.thread(ThreadIdSchema.parse(mobile.thread))?.title, "Mobile", "its Thread is named for it")
  // No placeholder notes: a plan of empty headings said nothing, and read to the person as an empty file. It writes its own at its first task.
  assert.equal(existsSync(join(root, "user", "apexes", mobile.thread)), false, "making one writes no notes file")
  assert.equal(submitted.length, 0, "making an Apex runs no turn")
  assert.deepEqual(worktreeStarts, [mobile.conversation], "it starts in its own worktree: its integration branch, the person's checkout left theirs")
  assert.equal(store.apex(mobile.thread)?.owner?.kind, "person", "it is the person's, a seam for teams")
  assert.equal(store.apex(mobile.thread)?.purpose, "The iOS and Android apps", "its line is kept for older builds")
  assert.equal(store.apex(mobile.thread)?.description, "The iOS and Android apps\nCovers: apps/mobile.\nNot: the API (Backend).")
  const again = await service.create({ name: "Mobile", cwd: folder, harness: "claude", clientKey: "k1" }, "person")
  assert.equal(accepted(again).deduped, true)
  assert.equal(store.apexes().length, 1)
  const notCheckout = join(root, "not-a-checkout")
  mkdirSync(notCheckout, { recursive: true })
  const inPlace = accepted(await service.create({ name: "Notes", cwd: notCheckout, harness: "claude", clientKey: "k-plain" }, "person"))
  assert.ok(!worktreeStarts.includes(inPlace.conversation), "a folder that isn't a checkout runs in place")
  service.demote(inPlace.thread)
  const long = await service.create({ name: "x".repeat(10), description: "y".repeat(141), cwd: folder, harness: "claude", clientKey: "k2" }, "person")
  assert.ok("refused" in long && /at most 140/.test(long.why))
  assert.ok(events.some((event) => event.type === "apexes"))

  // Its first turn: it's told it's new and to write the lasting parts of its description into its rules and plan, and what needs the person.
  const first = service.turnLines(mobile.conversation)
  assert.match(first[0]!, /You're new: .*Your description says what you handle/)
  assert.match(first.at(-1)!, /Nothing needs the person now/)
  const standing = service.standing(mobile.conversation, new Set())
  assert.match(standing["apex-role"]!, /Your files are your memory across turns and sessions/, "its files are its memory")
  assert.match(standing["apex-role"]!, /write it once, in the same turn, as one dated line under "## Learned" in RULES\.md, never also as a rule above it/, "a correction is written into its rules once, not memory_save")
  assert.ok(!standing["apex-role"]!.includes("memory_save"))
  assert.match(standing["apex-role"]!, /never permission/)
  assert.match(standing["apex-system"]!, /The person has no other Apexes yet\.\nProve significant work: /, "alone, its briefing says so and when to prove work")
  assert.match(standing["apex-role"]!, /You're Mobile, an Apex the person keeps\. What you handle, in the person's words:\nThe iOS and Android apps\nCovers: apps\/mobile\.\nNot: the API \(Backend\)\.\nYou own this area/)

  // Its plan and rules, through the tools.
  const caller = { kind: "agent" as const, session: store.journalPlacement(mobile.conversation)!.session }
  const wrote = service.planAct(caller, { action: "write", text: written, clientKey: "p" })
  assert.equal(accepted(wrote).outcome, "written")
  const edited = accepted(service.planAct(caller, { action: "edit", old: "new icons", new: "the new icon set", clientKey: "e" }))
  assert.ok(edited.outcome === "edited" && edited.replacements === 1)
  assert.equal(accepted(service.rulesAct(caller, { action: "write", layer: "apex", text: "Never merge without a word.", clientKey: "r" })).outcome, "written")
  assert.equal(accepted(service.rulesAct(caller, { action: "write", layer: "fins", text: "Open PRs as drafts.", clientKey: "f" })).outcome, "written")
  const after = service.turnLines(mobile.conversation)
  assert.ok(!after.some((line) => line.includes("You're new")), "once it wrote them, it isn't new")
  // It wrote its plan itself, so the next turn names it in a line; a transcript that lost it hears it whole.
  assert.match(after.join("\n"), /Your plan, Mobile's PLAN\.md, is as you last read or wrote it \(\d+ characters\): apex plan reads it again\./, "an unchanged plan isn't sent again")
  assert.doesNotMatch(after.join("\n"), /the new icon set/)
  assert.match(service.turnLines(mobile.conversation, true).join("\n"), /the new icon set/, "after a compaction or a new process it's whole again")
  assert.doesNotMatch(service.turnLines(mobile.conversation).join("\n"), /the new icon set/, "and then a line again")
  assert.match(after.at(-1)!, /Needs the person now \(changed since your last turn\):\n- Merge word/)
  assert.match(service.turnLines(mobile.conversation).at(-1)!, /unchanged since your last turn/, "the next turn hears it didn't change")
  const read = accepted(service.rulesAct(caller, { clientKey: "read" }))
  assert.ok(read.outcome === "read" && read.apex.some((part) => part.text === "Never merge without a word.") && !read.fins.some((part) => part.text.includes("Never merge")))

  // A question in its plan is answered, not ticked: the line is checked with the answer, which reaches the Apex as the person's words.
  accepted(service.planAct(caller, { action: "edit", old: "## Waiting on you\n\n", new: "## Waiting on you\n\n- [ ] Ship the fix behind a flag? [Flag | Straight]\n", clientKey: "q" }))
  const before = submitted.length
  const question = service.digest(mobile.conversation, store.apex(mobile.thread)!).needs.find((item) => item.kind === "question")!
  assert.deepEqual(question.options, ["Flag", "Straight"])
  accepted(service.answerPlan(mobile.thread, question.planAt!.section, question.planAt!.index, "Flag"))
  assert.equal(submitted.length, before + 1)
  assert.equal(submitted.at(-1)!.text, "About “Ship the fix behind a flag?”: Flag")
  assert.equal(submitted.at(-1)!.actor, undefined, "the person's own words")
  assert.ok(!service.digest(mobile.conversation, store.apex(mobile.thread)!).needs.some((item) => item.kind === "question"), "answered, it leaves Needs you")
  assert.match(service.plan(mobile.thread).text, /- \[x\] Ship the fix behind a flag\? You: Flag/)

  // A lesson, saved twice under one topic, is one lesson confirmed again.
  const saved = service.memoryAct(caller, { scope: "folder", topic: "Tests", lesson: "Run npm test first.", clientKey: "m1" })
  assert.equal(accepted(saved).outcome, "saved")
  const resaved = service.memoryAct(caller, { scope: "folder", topic: "tests", lesson: "Run npm test -w app first.", clientKey: "m2" })
  assert.equal(accepted(resaved).replaced, true)
  assert.equal(service.personLayers(folder).memories.length, 1)
  // One folder however it's spelled: through a symlink (macOS's /tmp is /private/tmp), its lessons are the same ones.
  const alias = join(root, "app-link")
  symlinkSync(folder, alias)
  assert.equal(service.personLayers(alias).memories.length, 1, "the folder's lessons, spelled another way")
  assert.match(service.standing(mobile.conversation, new Set())["rules:folder"]!, /Run npm test -w app first/)

  // Following rules checks the same folders again after the account answers. Hundreds of Sessions in a Fin's
  // worktree should cost one lookup of the project's identity, and a changed symlink must be seen on the next pass.
  {
    const parent = join(root, "parent")
    const fin = join(root, "fin")
    const branch = { branch: "topic", base: "main" }
    store.attachWorktree({ ...branch, thread: ThreadIdSchema.parse(mobile.thread), path: parent, repoRoot: elsewhere, project: elsewhere })
    store.attachWorktree({ ...branch, thread: ThreadIdSchema.parse(inPlace.thread), path: fin, repoRoot: parent, project: parent })
    const row = (cwd: string): LiveSummary => ({
      session: { id: randomUUID(), cwd, harness: "codex", status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
      revision: 1, createdAt: clock,
    })
    const missing = join(root, "gone")
    const link = join(root, "project-link")
    symlinkSync(folder, link)
    const rows = [row(missing), { ...row(notCheckout), elsewhere: "another device" }]
    for (let i = 0; i < 128; i += 1) rows.push(row(link), row(fin))
    const rules = new Apexes({ ...deps, live: { ...deps.live, listed: () => rows } })
    const lookups = mock.method(realpathSync, "native")
    try {
      assert.deepEqual(rules.ruleFolders(), [folder, missing, elsewhere])
      assert.ok(lookups.mock.callCount() <= 5, `one per path plus the missing folder's parent, saw ${lookups.mock.callCount()}`)
      unlinkSync(link)
      symlinkSync(elsewhere, link)
      assert.deepEqual(rules.ruleFolders(), [folder, missing, link])
    } finally {
      lookups.mock.restore()
      store.detachWorktree(fin)
      store.detachWorktree(parent)
    }
  }

  // Gathering: one moves in; every refusal reads in Mako's words.
  const plain = thread("codex", folder, "Fix the login crash")
  const wide = thread("claude", folder, "Refresh icons", "full")
  const far = thread("claude", elsewhere, "Other folder work")
  const gone = thread("claude", folder, "Old spike")
  const spelled = thread("codex", alias, "Same folder spelled another way")
  archived.add(gone.conversation)
  const docs = accepted(await service.create({ name: "Docs", description: "Public docs and the API reference\nNot: the apps (Mobile).", cwd: folder, harness: "claude", clientKey: "d" }, "person"))
  const briefing = service.standing(mobile.conversation, new Set())["apex-system"]!
  assert.match(briefing, /^The person's other Apexes \(agents_list scope apexes has what each covers and doesn't\): Docs \(apex:[\w-]+\): Public docs and the API reference\. Work that's theirs goes to them with agents_send kind handoff/, "its peers by name, handle and line, and which kind of message is for what")
  assert.match(service.standing(docs.conversation, new Set())["apex-system"]!, /Mobile \(apex:/, "each hears of the other")
  const gathered = await service.gather(mobile.thread, [plain.thread, wide.thread, far.thread, gone.thread, docs.thread, mobile.thread, "no such thread"], false, "person")
  const result = accepted(gathered)
  assert.deepEqual(result.moved.map((each) => each.thread), [plain.thread])
  assert.equal(store.edges().of(plain.thread)?.origin, "attached")
  assert.deepEqual(result.stayed.map((each) => each.refused), ["access-wider", "other-folder", "archived", "is-apex", "self", "not-found"])
  const words = Object.fromEntries(result.stayed.map((each) => [each.refused, each.why]))
  assert.equal(words["access-wider"], "“Refresh icons” runs on Full access, more than Mobile's Auto. Moving it in lowers it to Auto.")
  assert.equal(words["other-folder"], "“Other folder work” is in other, and Mobile works in app. Moved in, Mobile and its Fins can read it; it keeps working in other.")
  assert.equal(words.archived, "“Old spike” is archived. Restore it first, then move it in.")
  assert.equal(words["is-apex"], "“Docs” is an Apex itself. An Apex doesn't work for another: message it instead.")
  assert.ok(result.stayed.find((each) => each.refused === "access-wider")?.confirmable, "less access can be confirmed past")
  assert.ok(result.stayed.find((each) => each.refused === "other-folder")?.confirmable, "another project can be confirmed past")
  // Only a move that changes who reads it is the person's to confirm: another project, never less access alone.
  assert.deepEqual(result.stayed.filter(gatherNeedsConfirm).map((each) => each.refused), ["other-folder"])
  assert.match(submitted.at(-1)!.text, /fin:fix-login-crash \(“Fix the login crash”\) joined your Shiver\. The person moved it in with its history, and its turns report to you from now on\./, "the Apex hears who joined, as Mako's note")
  assert.equal(submitted.at(-1)!.actor?.kind, "service")
  assert.equal(apexNoteLine(submitted.at(-1)!.text), "Fix the login crash joined the Shiver", "the person reads it as a line")
  const confirmed = accepted(await service.gather(mobile.thread, [wide.thread], true, "person"))
  assert.equal(confirmed.moved.length, 1, "confirmed, it moves in at the Apex's access")
  assert.equal(store.edges().of(wide.thread)?.asked.access, "auto")
  const twice = accepted(await service.gather(docs.thread, [plain.thread], false, "person"))
  assert.equal(twice.stayed[0]!.why, "“Fix the login crash” already works for Mobile. A Thread works for one Apex: hand it over from there.")

  // A Thread that leads Fins of its own is filed as a lead Fin: its Fins come with it, as the Apex's grandchildren.
  const leading = thread("codex", folder, "Checkout rewrite")
  const leadingSession = store.journalPlacement(leading.conversation)!.session
  const grandchild = thread("claude", folder, "Checkout tests")
  store.keepEdge({
    child: ThreadIdSchema.parse(grandchild.thread), parent: ThreadIdSchema.parse(leading.thread), parentSession: leadingSession, name: "tests", role: "worker", origin: "started",
    asked: { brief: { objective: "Write the checkout tests." } }, op: `start:${leading.thread}:tests`, startedBy: { kind: "agent", session: leadingSession }, createdAt: clock++,
  })
  const filed = accepted(await service.gather(mobile.thread, [leading.thread], false, "person"))
  assert.deepEqual(filed.moved.map((each) => each.thread), [leading.thread], "a Thread leading Fins is filed")
  assert.equal(store.edges().of(leading.thread)?.role, "lead", "as a lead Fin")
  assert.equal(store.edges().of(grandchild.thread)?.parent, leading.thread, "its Fins stay its own, the Apex's grandchildren")

  // Handed to another Apex: a move.
  const handed = await service.hand(mobile.thread, plain.thread, "Docs", false)
  assert.ok(!("refused" in handed))
  assert.equal(store.edges().of(plain.thread)?.parent, docs.thread)

  assert.deepEqual(accepted(await service.gather(docs.thread, [spelled.thread], false, "person")).moved.map((each) => each.thread), [spelled.thread], "a Thread in the same folder spelled another way isn't another folder's")

  // Another project, once confirmed: it keeps its folder, and its Apex hears where it works.
  const across = thread("claude", elsewhere, "Shared login helper")
  const notes = submitted.length
  assert.equal(accepted(await service.gather(docs.thread, [across.thread], false, "person")).stayed[0]?.refused, "other-folder")
  assert.equal(submitted.length, notes, "asked, nothing moved and nobody was told")
  assert.deepEqual(accepted(await service.gather(docs.thread, [across.thread], true, "person")).moved.map((each) => each.thread), [across.thread])
  assert.match(submitted.at(-1)!.text, /fin:shared-login-helper \(“Shared login helper”\) joined your Shiver\..* works in other, another project: its files are there, not in yours\./)

  // A Thread that leads Fins without a profile takes Threads too, named by its Thread's title.
  const lead = thread("codex", folder, "Checkout rewrite")
  const stray = thread("codex", folder, "Cart totals bug")
  const notLed = await service.gather(lead.thread, [stray.thread], false, "person")
  assert.ok("refused" in notLed && notLed.refused === "not-apex", "a Thread leading no Fin isn't an Apex")
  const tax = thread("codex", folder, "Checkout tax rounding")
  store.keepEdge({ child: ThreadIdSchema.parse(tax.thread), parent: ThreadIdSchema.parse(lead.thread), parentSession: store.journalPlacement(lead.conversation)!.session, name: "tax", role: "worker", origin: "started", asked: { brief: { objective: "Round tax per line" } }, op: "start:tax", startedBy: store.person(), createdAt: now() })
  const ledMove = accepted(await service.gather(lead.thread, [stray.thread], false, "person"))
  assert.deepEqual(ledMove.moved.map((each) => each.thread), [stray.thread], "one that leads a Fin takes it")
  // Where a Thread shows now, said to every window at once: its row and its open conversation go inside the Apex.
  const placedAs = () => events.flatMap((event) => (event.type === "thread-parents" ? event.changes.filter((change) => change.thread === stray.thread) : [])).at(-1)
  assert.deepEqual(placedAs(), { thread: stray.thread, parent: { thread: lead.thread, session: store.journalPlacement(lead.conversation)!.session } })
  assert.equal(submitted.at(-1)!.conversation, lead.conversation, "and hears who joined")

  // Remove from Apex: back to a Thread of its own, its Apex told once; moved in again, it's news again.
  const released = service.release(stray.thread)
  assert.ok("released" in released && released.released.apex === lead.thread)
  assert.equal(store.edges().of(stray.thread), undefined, "its edge is gone")
  assert.deepEqual(placedAs(), { thread: stray.thread, parent: null }, "and every window hears it's a Thread of its own again, at once")
  assert.match(submitted.at(-1)!.text, /fin:cart-totals-bug \(“Cart totals bug”\) left your Shiver\. The person took it out/)
  assert.equal(apexNoteLine(submitted.at(-1)!.text), "Cart totals bug left the Shiver")
  const twiceOut = service.release(stray.thread)
  assert.ok("refused" in twiceOut && twiceOut.refused === "not-fin", "taken out twice, the second finds no Fin")
  const told = submitted.length
  accepted(await service.gather(lead.thread, [stray.thread], false, "person"))
  assert.equal(submitted.length, told + 1, "moved in again, the Apex hears it again")
  // A Fin the Apex started leaves too; a harness's own subagent never does.
  assert.ok("released" in service.release(tax.thread), "a started Fin leaves")
  const inner = thread("codex", folder, "Explore subagent")
  store.keepEdge({ child: ThreadIdSchema.parse(inner.thread), parent: ThreadIdSchema.parse(lead.thread), parentSession: store.journalPlacement(lead.conversation)!.session, name: "explore", role: "worker", origin: "discovered", asked: { brief: { objective: "Explore" } }, op: "found:explore", startedBy: store.person(), createdAt: now() })
  const stays = service.release(inner.thread)
  assert.ok("refused" in stays && stays.refused === "in-process")
  assert.ok(store.edges().of(inner.thread), "it stays its Apex's")

  // Listed for every other device, on the row of its own conversation alone: its name, purpose and plan as they
  // stand, said again whole as any of them changes, and when (`at`), so the account keeps the newer of two.
  const listed = service.listed(mobile.thread, mobile.conversation)!
  assert.deepEqual(ListedApexSchema.parse(listed), listed, "what a row carries")
  assert.equal(listed.name, "Mobile")
  assert.equal(listed.purpose, "The iOS and Android apps")
  assert.equal(listed.description, "The iOS and Android apps\nCovers: apps/mobile.\nNot: the API (Backend).", "the whole description, for every device")
  assert.equal(listed.plan, readFileSync(join(root, "user", "apexes", mobile.thread, "PLAN.md"), "utf8"))
  assert.equal(service.listed(mobile.thread, randomUUID()), undefined, "another Session of its Thread carries none of it")
  assert.equal(service.listed(plain.thread, plain.conversation), undefined, "nor does a Thread that isn't an Apex")
  const replanned = "## Now\n- [ ] Ship the onboarding fix\n\n## Waiting on you\n- [ ] Approve the release notes\n"
  accepted(service.savePlan(mobile.thread, replanned))
  assert.ok(events.some((event) => event.type === "apex-plan" && event.thread === mobile.thread), "a plan saved is said, which reports its row")
  const replannedListed = service.listed(mobile.thread, mobile.conversation)!
  assert.equal(replannedListed.plan, replanned)
  assert.ok(replannedListed.at >= listed.at, "it says when it changed")
  accepted(service.update(mobile.thread, { purpose: "The iOS, Android and iPad apps" }))
  const renamed = service.listed(mobile.thread, mobile.conversation)!
  assert.equal(renamed.purpose, "The iOS, Android and iPad apps")
  assert.equal(renamed.description, "The iOS, Android and iPad apps\nCovers: apps/mobile.\nNot: the API (Backend).", "a line alone replaces the line and keeps the rest")
  accepted(service.update(mobile.thread, { description: "The iOS, Android and iPad apps\nNot: the API (Backend)." }))
  assert.equal(store.apex(mobile.thread)?.description, "The iOS, Android and iPad apps\nNot: the API (Backend).")
  accepted(service.update(mobile.thread, { description: null }))
  assert.equal(store.apex(mobile.thread)?.description, undefined, "cleared, it's gone")
  assert.equal(store.apex(mobile.thread)?.purpose, undefined, "and its line with it")
  accepted(service.update(mobile.thread, { description: "The iOS, Android and iPad apps\nCovers: apps/mobile.\nNot: the API (Backend)." }))
  // A description the Apex proposes waits for the person (design §6, §33.6): never applied by itself; Use this makes it
  // the description and the proposal goes; × drops it and tells the Apex once.
  const describedNow = store.apex(mobile.thread)?.description
  const widened = "The iOS, Android and iPad apps and their home-screen widgets\nCovers: apps/mobile, the widgets.\nNot: the API (Backend)."
  const proposalWhy = "You've sent me the widget work twice and I did it."
  assert.equal(accepted(service.propose(mobile.thread, widened, proposalWhy)).outcome, "proposed")
  assert.deepEqual([store.apex(mobile.thread)?.description, store.apex(mobile.thread)?.proposed?.text, store.apex(mobile.thread)?.proposed?.why], [describedNow, widened, proposalWhy], "kept beside the description, not applied")
  assert.ok("refused" in service.propose(mobile.thread, describedNow, proposalWhy), "the description it has already is no proposal")
  accepted(service.useProposal(mobile.thread))
  assert.equal(store.apex(mobile.thread)?.description, widened, "Use this: it's the description")
  assert.equal(store.apex(mobile.thread)?.proposed, undefined, "and the proposal goes")
  assert.ok("refused" in service.useProposal(mobile.thread), "nothing left to use")
  accepted(service.propose(mobile.thread, describedNow, proposalWhy))
  accepted(service.dismissProposal(mobile.thread))
  assert.deepEqual([store.apex(mobile.thread)?.description, store.apex(mobile.thread)?.proposed], [widened, undefined], "×: it keeps its description")
  assert.deepEqual(apexTold.map((each) => each.thread), [mobile.thread], "and the Apex hears it once")
  assert.match(apexTold[0]!.text, /dismissed the description you proposed/)
  accepted(service.dismissProposal(mobile.thread))
  assert.equal(apexTold.length, 1, "a second × tells it nothing")
  accepted(service.update(mobile.thread, { description: "The iOS, Android and iPad apps\nCovers: apps/mobile.\nNot: the API (Backend)." }))
  assert.ok(renamed.at >= replannedListed.at)
  assert.ok(store.apex(mobile.thread)?.changedAt !== undefined, "a change of its profile is kept with when")
  const longPlan = `## Now\n${Array.from({ length: 400 }, (_, index) => `- [ ] Step ${index} of the long migration`).join("\n")}\n`
  accepted(service.savePlan(mobile.thread, longPlan))
  const cut = service.listed(mobile.thread, mobile.conversation)!
  assert.equal(cut.planCut, true, "a plan longer than a row carries is cut, and says so")
  assert.ok(cut.plan!.length <= LISTED_PLAN_CHARS && cut.plan!.endsWith("\n") && longPlan.startsWith(cut.plan!), "at a whole line")
  accepted(service.savePlan(mobile.thread, replanned))

  // Promote and demote: a Thread made an Apex keeps its title; demoted, the Threads moved in are their own again.
  const promoted = service.promote(far.conversation, { purpose: "Other things" }, "person")
  assert.ok(!("refused" in promoted))
  assert.equal(store.apex(far.thread)?.name, "Other folder work")
  assert.equal(store.apex(far.thread)?.from, "thread")
  const demoted = service.demote(mobile.thread)
  assert.deepEqual(accepted(demoted).released, [wide.thread, leading.thread])
  assert.equal(store.edges().of(wide.thread), undefined, "a Thread moved in goes back to being its own")
  assert.deepEqual(events.findLast((event) => event.type === "thread-parents"), { type: "thread-parents", changes: [{ thread: wide.thread, parent: null }, { thread: leading.thread, parent: null }] }, "and every window hears it")
  assert.equal(store.edges().of(grandchild.thread)?.parent, leading.thread, "with its own Fins")
  assert.equal(store.apex(mobile.thread), undefined)
  assert.ok(existsSync(join(root, "user", "apexes", mobile.thread, "PLAN.md")), "its files stay")
  assert.equal(service.turnLines(mobile.conversation).length, 0, "a Thread again, it reads no plan")
  assert.match(service.standing(mobile.conversation, new Set(["apex-role"]))["apex-role"]!, /no longer an Apex/)

  // A row a build before descriptions wrote (its line alone, and the Fins' defaults) reads and is migrated once; one it
  // wrote over a newer row (its line changed, the description kept from before) reads with its line.
  const old = thread("claude", folder, "Release")
  const changed = thread("claude", folder, "Phones")
  const raw = new DatabaseSync(join(root, "threads.sqlite"))
  const rowOf = (id: string) => JSON.parse(String(raw.prepare("SELECT record FROM apexes WHERE thread_id = ?").get(id)!.record))
  raw.prepare("INSERT INTO apexes (thread_id, record, updated_at) VALUES (?, ?, ?)").run(old.thread, JSON.stringify({ thread: old.thread, name: "Release", purpose: "Release trains and the changelog", fins: { harness: "codex", run: "here" }, createdAt: 5, from: "thread", by: "person", newer: "a field a later build added" }), 5)
  raw.prepare("INSERT INTO apexes (thread_id, record, updated_at) VALUES (?, ?, ?)").run(changed.thread, JSON.stringify({ thread: changed.thread, name: "Phones", purpose: "Phones and tablets", description: "Phones\nNot: the API (Backend).", fins: { harness: "claude", model: "claude-opus-5-5", run: "device:studio" }, createdAt: 6, from: "thread", by: "person" }), 6)
  assert.equal(store.apex(old.thread)?.description, undefined)
  assert.equal(service.list().find((each) => each.thread === old.thread)?.description, "Release trains and the changelog", "read before it's migrated")
  service.migrate()
  service.migrate()
  assert.equal(store.apex(old.thread)?.description, "Release trains and the changelog", "migrated: its line is its description")
  assert.equal(store.apex(old.thread)?.purpose, "Release trains and the changelog", "and the line stays for older builds")
  assert.equal(rowOf(old.thread).newer, "a field a later build added", "what a later build added stays")
  assert.equal(rowOf(old.thread).fins, undefined, "the Fins' defaults are dropped once migrated")
  assert.equal(rowOf(old.thread).owner?.kind, "person", "and it is the person's")
  assert.equal(readFileSync(join(root, "user", "apexes", old.thread, "RULES.md"), "utf8"), "- Start your Fins on harness codex (agents_start harness, model) unless a Fin rule or the person names another.\n", "and kept as a line of its own rules, which it reads; once, however often it runs")
  assert.equal(service.list().find((each) => each.thread === changed.thread)?.description, "Phones and tablets\nNot: the API (Backend).", "a line an older build changed wins, over the rest it kept")
  assert.equal(readFileSync(join(root, "user", "apexes", changed.thread, "RULES.md"), "utf8"), "- Start your Fins on harness claude, model claude-opus-5-5 (agents_start harness, model) unless a Fin rule or the person names another.\n- Run your Fins on studio when it's online (agents_start place: device:studio) unless the work needs another place.\n")
  assert.match(service.standing(changed.conversation, new Set())["rules:apex"]!, /Run your Fins on studio/, "the Apex reads them in its note")
  assert.equal(rowOf(changed.thread).fins, undefined)
  raw.close()

  // A reopened store keeps the profiles.
  store.close()
  const reopened = new ThreadStore(join(root, "threads.sqlite"), { now })
  assert.deepEqual(reopened.apexes().map((apex) => apex.name).sort(), ["Docs", "Other folder work", "Phones", "Release"])
  reopened.close()
  console.log("apexes: plan, digest, layers, create, listing, promote, demote, gather, hand, release, rules and lessons hold")
} finally {
  rmSync(root, { recursive: true, force: true })
}
