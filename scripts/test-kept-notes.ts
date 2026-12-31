import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { LOSS_HEAD, notesAfterLoss, parseSharedNotes, withSharedNotes } from "@mako/host/contracts/shared-notes"
import { CONTEXT_COMPACTED } from "@mako/sessions/events"
import { conversationGateAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { PrincipalIdSchema } from "@mako/host/contracts/thread-identity"
import { KeptNotes } from "@mako/host/conversations/kept-notes"
import { LeadNotes } from "@mako/host/conversations/lead-notes"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { GROK_CALL_HOOKS } from "@mako/host/harnesses/grok/call-hooks"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * What a Thread was told outlives its harness's compactions (`npm run test:kept-notes`, `conversations/kept-notes.ts`):
 * each compaction writes what it was told since the last, and gives back what was written before, once, on the next tool
 * call or else with the next message.
 */

const root = mkdtempSync(join(tmpdir(), "mako-kept-notes-"))
try {
  const pulls = new Map<string, "open" | "merged">([["https://github.com/acme/app/pull/12", "merged"], ["https://github.com/acme/app/pull/14", "open"]])
  const file = withSharedNotes(undefined, [
    { kind: "asked", at: Date.parse("2026-12-19T09:00:00Z"), by: "person", text: "Name the flag --quiet" },
    { kind: "decided", at: Date.parse("2026-12-20T09:00:00Z"), by: "person", text: "Which port? → 4100" },
    { kind: "files", at: 1, by: "fin:a", text: "/work/log.txt" },
    ...[...pulls.keys()].map((text) => ({ kind: "pulls" as const, at: 2, by: "mako", text })),
  ])!
  assert.equal(notesAfterLoss(file, file, "/n/NOTES.md", (ref) => pulls.get(ref)), [
    LOSS_HEAD, "- 2026-12-19 person: Name the flag --quiet", "- 2026-12-20 person: Which port? → 4100",
    "- https://github.com/acme/app/pull/12 · merged now", "- https://github.com/acme/app/pull/14 · open now", "All of it: /n/NOTES.md",
  ].join("\n"))
  assert.equal(notesAfterLoss(undefined, undefined, "/n", () => undefined), "")
  const long = withSharedNotes(undefined, Array.from({ length: 60 }, (_, i) => ({ kind: "asked" as const, at: i * 1_000, by: "person", text: `Message ${i} ${"word ".repeat(30)}` })))!
  const cut = notesAfterLoss(long, long, "/n", () => undefined)
  assert.ok(cut.length < 1_900 && cut.includes("Message 59 ") && !cut.includes("Message 1 "), "the newest of them, within a fixed size")

  // Long evidence labels must leave room for the work that gave rise to them.
  const crowded = withSharedNotes(file, Array.from({ length: 8 }, (_, i) => ({
    kind: "pulls" as const, at: i * 1000, by: "fin:router", text: `https://example.com/pull/${i} ${"x".repeat(360)}`,
  })))!
  for (const reason of ["switch", "compaction"] as const) {
    const reminder = notesAfterLoss(crowded, crowded, "/n", () => "open", reason, (note) => !note.text.includes("/pull/7"))
    const lines = reminder.split("\n").slice(1, -1)
    assert.ok(lines.join("\n").length <= 1500, `reminder lines used ${lines.join("\n").length} characters`)
    assert.match(reminder, /Which port/)
    assert.match(reminder, /--quiet/)
    assert.match(reminder, /pull\/6 .* · open now/)
    assert.ok(!reminder.includes("/pull/7"))
  }

  const heard: string[] = []
  let hookTaken = false
  const script: Script = async (turn) => {
    heard.push(turn.text)
    if (turn.text.endsWith("Check the tool hook.")) {
      hookTaken = true
      turn.world.agents.compacted(turn.conversation, "said")
      assert.equal(turn.world.agents.keptNotes(turn.conversation, "other"), undefined)
      const notes = turn.world.agents.keptNotes(turn.conversation, turn.conversation)?.take()
      assert.ok(notes, "the next tool call receives the kept notes")
      assert.match(notes, /vendored fonts/)
      assert.equal(turn.world.agents.keptNotes(turn.conversation, turn.conversation), undefined)
    }
    return turn.text.endsWith("stale output.") ? "" : "ok"
  }
  let refuse = false
  const world = new AgentsWorld({ root, script, refusePrompt: () => refuse ? "Prompt refused" : undefined,
    heard: ({ conversation, text }) => {
      if (text.endsWith("Repeated stale output.")) {
        const prior = world.live.snapshot(conversation)?.requests.findLast((item) => item.status === "completed" && item.nativeRun)
        assert.ok(prior?.nativeRun)
        world.live.observe({ type: "live-session", session: { ...world.live.session(conversation)!, status: "running", nativeRunId: prior.nativeRun.runId } })
      }
      if (text.endsWith("stale output.")) world.live.observe({ type: "live-update", id: conversation, update: { kind: "text", text: "Previous turn" } })
    },
  })
  const usage = (conversation: string, used: number) => world.live.observe({ type: "live-session", session: { ...world.live.session(conversation)!, usage: { used, size: 1_000_000 } } })
  const compact = (conversation: string) => {
    usage(conversation, 300_000)
    usage(conversation, 20_000)
  }
  const notesOf = (conversation: string) => join(root, "user", "apexes", world.store.journalPlacement(conversation)!.thread, "NOTES.md")
  const say = async (conversation: string, text: string) => {
    world.say(conversation, text)
    await world.settle(300)
  }

  const one = await world.apex("claude", "full")
  await say(one.conversation, "Call the new flag --quiet, never --silent.")
  await say(one.conversation, "yes")
  assert.equal(existsSync(notesOf(one.conversation)), false, "nothing is written until a compaction")
  compact(one.conversation)
  const kept = parseSharedNotes(readFileSync(notesOf(one.conversation), "utf8"))
  assert.deepEqual(kept.map(({ kind, by, text }) => [kind, by, text]).slice(-1), [["asked", "person", "Call the new flag --quiet, never --silent."]], "an answer that says nothing alone isn't kept")
  await say(one.conversation, "Leave the legacy folder as it is, please.")
  assert.ok(!heard.at(-1)!.includes(LOSS_HEAD))

  compact(one.conversation)
  await say(one.conversation, "Go ahead.")
  const due = heard.at(-1)
  assert.match(due!, /person: Call the new flag --quiet, never --silent\./)
  assert.ok(!due!.includes("legacy folder"), "what was said since the last one isn't repeated")

  // Its harness says so and its context shrinks: one compaction, whichever came first, and from then on its word alone counts.
  await say(one.conversation, "Ship it on Thursday, not before that.")
  const announce = () => world.live.observe({ type: "live-update", id: one.conversation, update: { kind: "event", label: CONTEXT_COMPACTED } })
  compact(one.conversation)
  announce()
  await say(one.conversation, "Continue.")
  assert.ok(!heard.at(-1)!.includes("Thursday"))
  announce()
  compact(one.conversation)
  await say(one.conversation, "Continue.")
  assert.match(heard.at(-1)!, /Thursday/)
  await say(one.conversation, "Leave the vendored fonts alone too.")
  announce()

  // With no tool call to say it on, the next message carries it.
  announce()
  refuse = true
  const count = heard.length
  await say(one.conversation, "A message refused before submission.")
  assert.equal(heard.length, count)
  refuse = false
  await say(one.conversation, "Go on with the next part now.")
  assert.match(heard.at(-1)!, /Leave the vendored fonts alone too\./)

  await say(one.conversation, "Check the result again.")
  assert.ok(!heard.at(-1)!.includes(LOSS_HEAD), "the model answered the previous reminder")

  await say(one.conversation, "Check the tool hook.")
  assert.ok(hookTaken)
  await say(one.conversation, "Continue after the hook.")
  assert.ok(!heard.at(-1)!.includes(LOSS_HEAD), "an answer after a hook retires the reminder too")

  announce()
  await say(one.conversation, "Only stale output.")
  assert.ok(heard.at(-1)!.includes(LOSS_HEAD))
  await say(one.conversation, "Retry the ambiguous delivery.")
  assert.ok(heard.at(-1)!.includes(LOSS_HEAD), "text before the new run starts cannot confirm delivery")

  announce()
  await say(one.conversation, "Repeated stale output.")
  await say(one.conversation, "Retry after an old run.")
  assert.ok(heard.at(-1)!.includes(LOSS_HEAD), "a prior run reported again cannot confirm this attempt")

  // A project Apex works directly alongside a Thread with a quiet Fin. Each recovers only its own notes.
  const project = await world.apex("codex", "full")
  assert.ok(!("refused" in world.apexes.promote(project.conversation, { name: "Sockets" }, "person")))
  await say(project.conversation, "Keep a separate checklist for the project.")
  compact(project.conversation)
  compact(project.conversation)
  const started = await world.agents.start(one.caller, { brief: { objective: "Port the router to the new sockets" }, harness: "codex", name: "router", wake: "never", clientKey: "r", cwd: world.root })
  assert.ok(!("refused" in started) && started.conversation)
  await world.settle(300)
  compact(started.conversation)
  compact(started.conversation)
  await say(started.conversation, "Continue.")
  assert.match(world.prompts.findLast((item) => item.conversation === started.conversation)!.text, /lead: Port the router to the new sockets/)

  const beforeReport = heard.length
  const report = await world.agents.report(world.caller(started.conversation), {
    status: "done", summary: "The port is ready.", note: "Use the socket fixture for review.", clientKey: "port",
  })
  assert.ok(!("refused" in report))
  await world.settle(300)
  assert.equal(heard.length, beforeReport)
  world.agents.compacted(one.conversation, "said")
  await world.restart()
  await say(project.conversation, "Continue with the project.")
  assert.match(heard.at(-1)!, /separate checklist/)
  assert.ok(!heard.at(-1)!.includes("socket fixture"))
  await say(one.conversation, "What did the Fin learn?")
  assert.equal(heard.at(-1)!.split("fin:router: Use the socket fixture for review.").length, 2)
  assert.ok(!heard.at(-1)!.includes("separate checklist"))
  await say(one.conversation, "Any outstanding questions?")
  assert.ok(!heard.at(-1)!.includes("socket fixture"))

  // Where a harness's hooks post, its next call's answer carries it: never one refused, nor before a call where the model wouldn't read it.
  let said = 0
  const context = { thread: { folder: root, recipe: { kind: "none" as const } }, conversation: "c", binding: "b", notes: new CallNotes(), pending: new PendingNotes(), holds: new WriteHolds(), keptNotes: { key: "a", take: () => (said++ ? undefined : "kept") } }
  const call = { tool_name: "Bash", tool_input: { command: "ls" } }
  assert.deepEqual(await conversationGateAnswer("pre", call, context), {})
  assert.deepEqual(await conversationGateAnswer("post", call, context), { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "kept" } })
  assert.deepEqual(await conversationGateAnswer("post", call, context), {})
  said = 0
  assert.deepEqual(await conversationGateAnswer("before", call, context), { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: "kept" } })
  said = 0
  const named = { toolCall: { name: "run_command", args: { CommandLine: "ls" } }, conversationId: "root", rootConversationId: "root" }
  await conversationGateAnswer("hook", { hookEventName: "PostToolUse", ...named, conversationId: "child" }, context)
  assert.equal(said, 0, "a subagent's own context lost nothing")
  await conversationGateAnswer("hook", { hookEventName: "PostToolUse", ...named }, context)
  assert.equal(said, 0)
  assert.equal(await conversationGateAnswer("hook", { hookEventName: "PostInvocation", ...named }, { ...context, keptNotes: { ...context.keptNotes, key: "b" } }), undefined)
  assert.deepEqual(await conversationGateAnswer("hook", { hookEventName: "PostInvocation", ...named }, context), { injectSteps: [{ systemMessage: { systemMessage: "kept" } }] })
  // Going on in another harness, it hears all of them with its first message there, but not that message itself.
  const requests = ["Keep the old exports until the spring.", "Go on over there with the exports."].map((text, index): LiveRequest => ({ id: `r${index}`, text, attachments: [], status: index ? "dispatching" : "completed", createdAt: index, actor: { kind: "person", principal: PrincipalIdSchema.parse(randomUUID()) } }))
  const notes = new LeadNotes(join(root, "moved"))
  const thread = randomUUID()
  const restart = (target = thread) => new KeptNotes({ notes, threadOf: () => target, snapshot: () => ({ requests, session: { status: "running", nativeRunId: "run" } }), ledBy: () => false, pullsOf: () => [], now: () => 1 })
  const request = requests[1]!
  const running = (attemptId: string) => {
    request.nativeRun = { bindingId: "b", runId: "run" }
    request.nativeDelivery = { bindingId: "b", attemptId, ownerEpoch: "epoch", evidence: { kind: "submitted", source: "transport-call" } }
  }
  restart().prompted("c", "claude")
  const moving = restart()
  assert.equal(moving.take("c", "check"), undefined)
  moving.prompted("c", "codex")
  const there = restart().take("c", "first")
  assert.match(there!, /person: Keep the old exports until the spring\./)
  assert.ok(!there!.includes("over there"))
  assert.match(there!, /harness changed/)
  assert.ok(!there!.includes(LOSS_HEAD))
  const folder = dirname(notes.path(thread))
  const state = readdirSync(folder).find((file) => file.startsWith(".kept-"))
  assert.ok(state)
  assert.ok(!readFileSync(join(folder, state), "utf8").includes("old exports"))
  assert.equal(restart().take("another", "check"), undefined)
  const retry = restart()
  assert.equal(retry.take("c", "first"), undefined)
  retry.prompted("c", "codex")
  assert.equal(retry.take("c", "retry"), there, "an unanswered attempt is retried")
  retry.answered("c", "first")
  assert.equal(restart().take("c", "next"), there, "a late answer cannot retire the retry")
  running("next")
  restart().answered("c", "next")
  assert.equal(restart().take("c", "check"), undefined)
  restart().compacted("c", "said")
  const compacted = restart().take("c", "older")
  assert.ok(compacted?.includes(LOSS_HEAD))
  restart().compacted("c", "said")
  restart().answered("c", "older")
  assert.match(restart().take("c", "newer")!, /over there/)
  running("newer")
  restart().answered("c", "newer")
  assert.equal(restart().take("c", "check"), undefined)
  restart().compacted("c", "said")
  const prepared = { bindingId: "b", attemptId: randomUUID(), ownerEpoch: "epoch", evidence: { kind: "prepared" as const } }
  request.nativeDelivery = prepared
  request.nativeRun = { bindingId: "b", runId: "run" }
  assert.equal(restart().hook("c", "b"), undefined)
  request.nativeDelivery = { ...prepared, evidence: { kind: "not-accepted", source: "preflight", reason: "refused" } }
  assert.equal(restart().hook("c", "b"), undefined)
  request.nativeDelivery = { ...prepared, evidence: { kind: "submitted", source: "transport-call" } }
  const delayed = restart().hook("c", "b")
  assert.ok(delayed)
  request.nativeDelivery = { ...request.nativeDelivery, attemptId: randomUUID() }
  assert.equal(delayed.take(), undefined)
  const deferred = { ...context, keptNotes: restart().hook("c", "b") }
  assert.ok(deferred.keptNotes)
  await conversationGateAnswer("hook", { hookEventName: "PostToolUse", ...named }, deferred)
  rmSync(notes.path(thread))
  assert.equal(await conversationGateAnswer("hook", { hookEventName: "PostInvocation", ...named }, { ...deferred, keptNotes: restart().hook("c", "b") }), undefined)
  assert.equal(restart().take("c", "check"), undefined, "removing the file withdraws pending lines")
  requests.push({ ...requests[0]!, id: "new", text: "Keep the new exports for another year." })
  restart().prompted("c", "claude")
  const switched = restart().take("c", "switched")
  assert.match(switched!, /new exports/)
  assert.ok(!switched!.includes("old exports"))
  requests.push({ ...requests[0]!, id: "repeat" })
  restart().prompted("c", "codex")
  assert.match(restart().take("c", "repeat")!, /old exports/, "a new request can say the same thing")

  // Every processed request counts, even if the file kept only the most recent lines or folded duplicates.
  const history = randomUUID()
  const original = requests[0]!
  requests.length = 0
  for (let i = 0; i < 120; i++)
    requests.push({ ...original, id: String(i), createdAt: i * 1000, text: `Please remember instruction number ${i}` })
  restart(history).prompted("c", "claude")
  const sizes = new Set<number>()
  for (const harness of ["codex", "claude", "codex"]) {
    restart(history).prompted("c", harness)
    const retained = parseSharedNotes(notes.read(history)!)
    assert.deepEqual(retained.map((note) => note.text), requests.slice(60).map((item) => item.text))
    assert.equal(retained.at(-1)?.text, requests[119]!.text, "trimmed requests stay retired after a switch")
    assert.match(restart(history).take("c", randomUUID())!, /number 119/)
    sizes.add(readFileSync(join(dirname(notes.path(history)), state)).length - harness.length)
  }
  assert.equal(sizes.size, 1, "repeated switches over the same history do not grow reminder state")
  requests.push({ ...original, id: "duplicate", text: "PLEASE REMEMBER INSTRUCTION NUMBER 119!" })
  restart(history).prompted("c", "claude")
  rmSync(notes.path(history))
  restart(history).prompted("c", "codex")
  assert.equal(notes.read(history), undefined, "a normalized duplicate cannot restore a deleted line")

  mkdirSync(notes.path(history))
  requests.push({ ...original, id: "retry-write" })
  restart(history).prompted("c", "claude")
  rmSync(notes.path(history), { recursive: true })
  restart(history).prompted("c", "codex")
  assert.deepEqual(parseSharedNotes(notes.read(history)!).map((note) => note.text), [original.text], "a failed write leaves the request eligible")
  assert.deepEqual(GROK_CALL_HOOKS.withWords!({}, "kept"), { additionalContext: "kept" })
  assert.deepEqual(GROK_CALL_HOOKS.withWords!({ additionalContext: "a route" }, "kept"), { additionalContext: "a route\n\nkept" })
  await world.close()
  console.log("kept notes: written at a compaction, what the one before held given back once, on a call or with the next message")
} finally {
  rmSync(root, { recursive: true, force: true })
}
process.exit(0)
