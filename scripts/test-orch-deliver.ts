import { runCases } from "./lib/cases.ts"
import assert from "node:assert/strict"
import { mock } from "node:test"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentsSendResult, AgentsSent } from "@mako/host/contracts/agent-tools"
import { agentWords, apexNote, DIGEST_WAITS } from "@mako/host/contracts/children"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { foldQueued } from "@mako/host/conversations/live-dispatch"
import { actionNotice } from "@mako/host/contracts/operation-recovery"
import { PrincipalIdSchema, SessionIdSchema } from "@mako/host/contracts/thread-identity"
import { agentMessageOrder } from "@mako/host/conversations/agent-message-order"
import { TurnInProgressError } from "@mako/host/harnesses/index"
import { AgentsWorld, type WorldOptions } from "./lib/agents-world.ts"
import { ranOut } from "./lib/ran-out.ts"

/**
 * How `agents_send` reaches a working Fin (`npm run test:orch-deliver`), by
 * the choice its sender makes: `queue` (the default) after its turn, `steer`
 * into the running turn, `interrupt` by stopping it first. Each Fin runs on a
 * scripted harness whose steering is its real driver's: Claude's at the next
 * step, Cursor's at once with a steer it holds while its subagent runs and
 * answers when its turn ends, Codex's none here. What each answer says
 * (`hears`) names the Fin's harness, whatever harness its Apex runs on, and
 * is what happened: a steer the harness refuses goes as the next message, a
 * steer it holds answers before it's taken, and nothing goes twice.
 */
const root = mkdtempSync(join(tmpdir(), "mako-orch-deliver-"))
const CLAUDE = "at its next step, once the command or subagent it's running returns"
const CURSOR = "at once, cutting a running command short; a running subagent finishes first"

async function until(what: string, done: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/** `call`, which must answer without the held steer's answer: a hang guard independent of the harness's answer. */
async function beforeAnswered<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const never = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("the call still waited after 150 s, so it waited for Cursor to answer the steer it holds")), 150_000)
  })
  try {
    return await Promise.race([call, never])
  } finally {
    clearTimeout(timer)
  }
}

function sent(result: AgentsSendResult): AgentsSent {
  assert.ok(!("refused" in result), JSON.stringify(result))
  return result
}

/** The words a prompt or steer carried past Mako's note and the Apex's header. */
function body(text: string): string {
  const spoken = text.replace(/^<mako-local-control>[\s\S]*?<\/mako-local-control>\n\n/, "")
  return agentWords(spoken)?.body ?? spoken
}

/** An Apex on `apexHarness` with one Fin on each of `fins`, every Fin's turn held while `busy`. */
async function team(name: string, apexHarness: string, fins: string[], options: Partial<WorldOptions> = {}) {
  const working: string[] = []
  const state = { busy: false, fins: working }
  const world = new AgentsWorld({
    root: join(root, name),
    steering: {
      claude: { lands: "step", hears: CLAUDE },
      cursor: { lands: "interrupt", answersOnEnd: true, hears: CURSOR, ...options.steering?.cursor },
    },
    ...options,
    script: async (turn) => {
      if (state.fins.includes(turn.conversation) && state.busy) await turn.world.hold(turn.conversation)
      return "Done."
    },
  })
  const apex = await world.apex(apexHarness)
  const conversations: Record<string, string> = {}
  for (const harness of fins) {
    const started = await world.agents.start(apex.caller, { brief: { objective: `Work on the ${harness} side.` }, harness, name: harness, clientKey: harness, cwd: world.root })
    assert.ok(!("refused" in started) && started.conversation)
    conversations[harness] = started.conversation
  }
  state.fins = Object.values(conversations)
  await world.settle()
  /** Sets each Fin to work on a turn that runs until `release`. */
  const work = async () => {
    state.busy = true
    for (const conversation of state.fins) world.live.submit(conversation, randomUUID(), "Next: the release build.", [])
    await until("every Fin at work", () => state.fins.every((conversation) => world.live.snapshot(conversation)?.session.status === "running"))
  }
  const release = async () => {
    state.busy = false
    for (const conversation of state.fins) world.release(conversation)
    await world.settle()
  }
  const prompts = (conversation: string) => world.prompts.filter((prompt) => prompt.conversation === conversation).map((prompt) => body(prompt.text))
  const steers = (conversation: string) => world.steers.filter((steer) => steer.conversation === conversation).map((steer) => body(steer.text))
  return { world, apex, fin: conversations, work, release, prompts, steers }
}

/** A Fin message behind a person's pending steer stays in its original queue slot. */
async function humanAndFinSteer(): Promise<void> {
  const { world, apex, fin, work, release, prompts, steers } = await team("concurrent", "codex", ["claude"], {
    steering: { claude: { lands: "step", holds: true } },
  })
  try {
    await work()
    const id = fin.claude!
    const requestId = world.live.snapshot(id)!.requests.find(request => request.status === "dispatching")!.id
    const human = world.live.act(id, { kind: "steer", id: randomUUID(), requestId, text: "Check the parser.", attachments: [] })
    await until("the pending human steer", () => world.live.snapshot(id)?.control?.actions?.at(-1)?.state.kind === "dispatching")
    const input = { to: "claude", text: "Review the tests.", deliver: "steer" as const, clientKey: "separate" }
    const queued = sent(await world.agents.send(apex.caller, input))
    assert.equal(queued.delivery, "queued")
    assert.ok(world.answerSteer(id, { kind: "accepted" }))
    assert.equal((await human).state.kind, "accepted")
    await release()
    assert.deepEqual(steers(id), ["Check the parser."])
    assert.equal(prompts(id).filter(text => text === input.text).length, 1)
    assert.ok(!prompts(id).includes("Check the parser."))
  } finally {
    await world.close()
  }
}

/** An idle Fin takes any choice as its next turn. */
async function idleTakesATurn(): Promise<void> {
  const { world, apex, fin, prompts } = await team("idle", "codex", ["claude"])
  try {
    const reads = mock.method(world.store, "pendingActionThreads")
    world.agents.frontDoor(fin.claude!, {})
    assert.equal(reads.mock.callCount(), 0, "a person writing to a Thread with no Fins needs no roster query")
    world.agents.frontDoor(apex.conversation, {})
    assert.deepEqual(reads.mock.calls.map(call => call.arguments), [[world.store.journalPlacement(apex.conversation)!.thread]])
    reads.mock.restore()
    for (const deliver of ["queue", "steer", "interrupt"] as const) {
      const answer = sent(await world.agents.send(apex.caller, { to: "claude", text: `Then ${deliver}.`, deliver, clientKey: `idle-${deliver}` }))
      assert.equal(answer.delivery, "turn", deliver)
      assert.equal(answer.hears, "claude takes it now, as its next turn.")
      await world.settle()
      assert.equal(prompts(fin.claude!).at(-1), `Then ${deliver}.`)
    }
  } finally {
    await world.close()
  }
}

/** Queued by default: the Fin hears it once its turn ends, and not before. */
async function queueByDefault(): Promise<void> {
  const { world, apex, fin, work, release, prompts, steers } = await team("queue", "cursor", ["claude"])
  try {
    await work()
    const answer = sent(await world.agents.send(apex.caller, { to: "claude", text: "Also cover the tablet layout.", clientKey: "q" }))
    assert.equal(answer.delivery, "queued")
    assert.equal(answer.hears, "claude hears it when its current turn ends, as its next message.")
    assert.equal(steers(fin.claude!).length, 0, "nothing went into the running turn")
    assert.ok(!prompts(fin.claude!).includes("Also cover the tablet layout."), "nor started a turn")
    await release()
    assert.equal(prompts(fin.claude!).at(-1), "Also cover the tablet layout.", "its next turn")
  } finally {
    await world.close()
  }
}

/** A Fin that goes straight on to a message isn't told as failed or stopped short: its lead once sent the same work again. */
async function goingOnIsNoEnd(): Promise<void> {
  const { world, apex, fin, work, release, prompts } = await team("interrupted", "codex", ["claude"], { cancelling: (id) => world.endWith(id, { lastStop: "cancelled" }) })
  try {
    await work()
    const thread = world.store.journalPlacement(fin.claude!)!.thread
    const before = world.store.reportsOf(thread, 0).length
    const answer = sent(await world.agents.send(apex.caller, { to: "claude", text: "Drop that: do the notes.", deliver: "interrupt", clientKey: "stop" }))
    assert.equal(answer.delivery, "interrupt")
    await until("the new work to start", () => prompts(fin.claude!).at(-1)?.includes("Drop that: do the notes.") === true)
    await release()
    const reports = world.store.reportsOf(thread, 0).slice(before)
    assert.deepEqual(reports.map(({ status }) => status), ["done"], `one end, the new work's: ${JSON.stringify(reports)}`)
    // The same for a turn that ended on progress while the message it waited for was queued behind it.
    await work()
    await world.agents.report(world.caller(fin.claude!), { status: "progress", summary: "Waiting for the word.", waitingOn: [{ kind: "other", text: "the word" }], clientKey: "waiting" })
    sent(await world.agents.send(apex.caller, { to: "claude", text: "The word is plum.", clientKey: "word" }))
    const waiting = world.store.reportsOf(thread, 0).length
    await release()
    assert.ok(prompts(fin.claude!).at(-1)?.includes("The word is plum."))
    assert.deepEqual(world.store.reportsOf(thread, 0).slice(waiting).map(({ status, unfinished }) => unfinished ? "unfinished" : status), ["done"], "it was never told as ended without a result")
    // Stopped with nothing after it, the Fin's lead does hear that it ended.
    await work()
    await world.live.cancel(fin.claude!)
    await until("the stopped turn's end", () => world.store.reportsOf(thread, 0).at(-1)?.status === "failed")
  } finally {
    await world.close()
  }
}

/**
 * Messages an Apex queues behind a long turn go as one turn when it ends, in order, not one a turn: land-2 (2026-11-16)
 * took ten in ten turns and read its Apex's newest last. A repeat finds the message it joined; a notification goes apart.
 */
async function queuedJoinOneTurn(): Promise<void> {
  const { world, apex, fin, work, release, prompts } = await team("joined", "codex", ["claude"])
  try {
    await work()
    const before = prompts(fin.claude!).length
    const first = sent(await world.agents.send(apex.caller, { to: "claude", text: "First: land #801.", clientKey: "j1" }))
    assert.equal(first.hears, "claude hears it when its current turn ends, as its next message.")
    const second = sent(await world.agents.send(apex.caller, { to: "claude", text: "Second: #801 is superseded; land #805 instead.", clientKey: "j2" }))
    assert.equal(second.delivery, "queued")
    assert.equal(world.live.snapshot(fin.claude!)!.requests.filter((request) => request.status === "queued").length, 2, "each waits as its own message, for the person to edit or remove")
    const again = sent(await world.agents.send(apex.caller, { to: "claude", text: "Second: #801 is superseded; land #805 instead.", clientKey: "j2" }))
    assert.equal(again.deduped, true, "a repeat finds the message it joined")
    const note = sent(await world.agents.send(apex.caller, { to: "claude", text: "FYI: CI is slow today.", reply: "none", clientKey: "j3" }))
    assert.equal(note.delivery, "queued")
    await release()
    const turns = prompts(fin.claude!).slice(before)
    assert.equal(turns.length, 2, `one turn for both instructions, one for the notification: ${JSON.stringify(turns)}`)
    const joined = turns[0]!
    assert.ok(joined.includes("First: land #801.") && joined.indexOf("First: land #801.") < joined.indexOf("Second: #801 is superseded"), `in the order sent: ${joined}`)
    assert.match(joined, /\[mako · the next message from the same sender, sent \d{4}-\d\d-\d\dT/)
    assert.equal(joined.split("Second: #801 is superseded").length - 1, 1, "the repeat added nothing")
    assert.equal(turns[1], "FYI: CI is slow today.", "a notification goes on its own")
    const requests = world.live.snapshot(fin.claude!)!.requests
    const carrier = requests.find((request) => request.joined?.length)
    assert.deepEqual(carrier?.joined?.map((each) => each.id), [second.request], "the folded message keeps its ID")
    assert.deepEqual(requests.find((request) => request.id === second.request)?.joinedInto, carrier?.id, "and says where it went")
    const late = sent(await world.agents.send(apex.caller, { to: "claude", text: "Second: #801 is superseded; land #805 instead.", clientKey: "j2" }))
    assert.equal(late.deduped, true, "a repeat after it went finds it")
  } finally {
    await world.close()
  }
}

/** Another Apex's message is owed its own reply, so it never folds, and nothing folds into it. */
function apexMessagesNeverFold(): void {
  const actor = { kind: "agent" as const, session: SessionIdSchema.parse(randomUUID()) }
  const message = (id: string, text: string, order: number): LiveRequest => ({ id, text, attachments: [], status: "queued", actor, admissionOrder: order })
  const plain = [message("a", "First.", 1), message("b", "Second.", 2)]
  assert.ok(foldQueued(plain, plain[0]!), "plain messages from one sender fold")
  const notes = plain.map((row): LiveRequest => ({ ...row, notification: true, preserveQuestions: true }))
  assert.ok(foldQueued(notes, notes[0]!), "one sender's FYIs can share a turn")
  const forward: LiveRequest = { ...plain[1]!, notification: true }
  assert.equal(foldQueued([notes[0]!, forward], notes[0]!), undefined, "a silent forward still gives direction")
  const peer = { ...notes[1]!, actor: { ...actor, session: SessionIdSchema.parse(randomUUID()) } }
  assert.equal(foldQueued([notes[0]!, peer], notes[0]!), undefined, "distinct senders keep their own turns")
  const fromApex = [message("a", `${apexNote("t-1")}\n\nFirst.`, 1), message("b", `${apexNote("t-1")}\n\nSecond.`, 2)]
  assert.equal(foldQueued(fromApex, fromApex[0]!), undefined, "messages from another Apex each go as their own turn")
  const mixed = [message("a", "First.", 1), message("b", `${apexNote("t-1")}\n\nSecond.`, 2)]
  assert.equal(foldQueued(mixed, mixed[0]!), undefined, "and never into another")
}

/**
 * One turn for what waits around the message going (`foldQueued`): the person's message carries it, its words first, and
 * is never folded into another's; Fins' news waiting out its window, ahead of it, goes along as its own section; a second
 * message from the person ends the fold; and Fins' news never carries a turn.
 */
function theInboxCarrier(): void {
  const apex = { kind: "agent" as const, session: SessionIdSchema.parse(randomUUID()) }
  const person = { kind: "person" as const, principal: PrincipalIdSchema.parse(randomUUID()) }
  const mako = { kind: "service" as const, name: "turn-wait" as const }
  const row = (id: string, text: string, order: number, extra: Partial<LiveRequest> = {}): LiveRequest => ({ id, text, attachments: [], status: "queued", admissionOrder: order, createdAt: order, ...extra })
  const queue = [row("a1", "Apex one.", 1, { actor: apex }), row("a2", "Apex two.", 2, { actor: apex }), row("p", "Use staging.", 3, { actor: person }), row("m", "Mako: your wait ended.", 4, { actor: mako })]
  const plan = foldQueued(queue, queue[0]!)
  assert.ok(plan, "the Apex's messages, the person's and Mako's note go as one turn")
  assert.equal(plan.carrier.id, "p", "carried by the person's message")
  assert.ok(plan.request.text.startsWith("Use staging."), `the person's words first: ${plan.request.text}`)
  const parts = ["Apex one.", "Apex two.", "Mako: your wait ended."].map((words) => plan.request.text.indexOf(words))
  assert.ok(parts.every((at, index) => at > 0 && (index === 0 || at > parts[index - 1]!)), "then the rest in the order sent")
  assert.match(plan.request.text, /\[mako · a message, sent [^\]]+\]\nApex one\./)
  assert.match(plan.request.text, /\[mako · the next message from the same sender, sent [^\]]+\]\nApex two\./)
  assert.match(plan.request.text, /\[mako · Mako's note, sent [^\]]+\]\nMako: your wait ended\./)
  assert.deepEqual(plan.request.joined?.map((each) => each.id), ["a1", "a2", "m"])
  const after = new Map(plan.requests.map((each) => [each.id, each]))
  assert.equal(after.get("p")?.status, "queued", "the person's row is never folded into another's")
  for (const id of ["a1", "a2", "m"]) assert.equal(after.get(id)?.joinedInto, "p", `${id} goes inside the person's turn`)

  const news = row("d", "[mako · from your Fins, not the person]\n1 finished.", 1, { actor: apex, status: "held", wake: { at: 99, after: DIGEST_WAITS }, digest: { notices: [] } })
  const inbox = [news, row("p", "Ship it after review.", 2, { actor: person })]
  const carried = foldQueued(inbox, inbox[1]!)
  assert.equal(carried?.carrier.id, "p", "Fins' news waiting out its window goes with the person's message")
  assert.match(carried!.request.text, /^Ship it after review\.\n\n\[mako · your Fins' news, sent [^\]]+\]\n\[mako · from your Fins/)
  assert.equal(carried!.requests.find((each) => each.id === "d")?.joinedInto, "p")
  const paused = [{ ...news, pause: "stop" as const }, inbox[1]!]
  assert.equal(foldQueued(paused, paused[1]!), undefined, "news a Stop paused stays where it is")

  const twice = [row("p1", "One.", 1, { actor: person }), row("p2", "Two.", 2, { actor: person })]
  assert.equal(foldQueued(twice, twice[0]!), undefined, "a second message from the person goes as its own turn")
  const onlyNews = [{ ...news, status: "queued" as const, wake: undefined }]
  assert.equal(foldQueued(onlyNews, onlyNews[0]!), undefined, "Fins' news never carries a turn")
}

/** A gate on a Fin's next send: held between its dispatch and its handoff until the test opens it. */
function sendGate() {
  let open: () => void = () => {}
  const gate = { on: false, fin: "", entered: false, opened: new Promise<void>((resolve) => { open = resolve }), open: () => open() }
  const refusePrompt = async (conversation: string) => {
    if (gate.on && conversation === gate.fin) { gate.on = false; gate.entered = true; await gate.opened }
    return undefined
  }
  return { gate, refusePrompt }
}

/** A fold is written only as its send commits: a Stop before that leaves every message as it was, its own row, editable. */
async function foldUndoneOnStop(): Promise<void> {
  const { gate, refusePrompt } = sendGate()
  const { world, apex, fin, work } = await team("fold-stop", "codex", ["claude"], { refusePrompt })
  try {
    gate.fin = fin.claude!
    await work()
    const ids: string[] = []
    for (const [key, words] of [["a", "First: A."], ["b", "Second: B."], ["c", "Third: C."]] as const)
      ids.push(sent(await world.agents.send(apex.caller, { to: "claude", text: words, clientKey: `fold-${key}` })).request)
    gate.on = true
    world.release(fin.claude!)
    await until("the folded send to wait at its handoff", () => gate.entered)
    await world.agents.stop(apex.caller, { child: "claude", reason: "pausing" })
    gate.open()
    await world.settle(300, 20_000, "ignore")
    const rows = () => world.live.snapshot(fin.claude!)!.requests
    const [carrier, b, c] = ids.map((id) => rows().find((request) => request.id === id)!)
    assert.equal(carrier!.status, "held", "the carrier the Stop reached waits, held")
    assert.equal(carrier!.joined, undefined, "with nothing folded into it")
    assert.ok(!carrier!.text.includes("Second: B.") && carrier!.text.endsWith("First: A."), `its own words: ${carrier!.text}`)
    for (const row of [b, c]) {
      assert.equal(row!.joinedInto, undefined, "each folded message is its own row again")
      assert.ok(row!.status === "held" || row!.status === "queued", `and still waits: ${row!.status}`)
    }
    world.live.editQueued(fin.claude!, { requestId: carrier!.id, expectedText: carrier!.text, change: { kind: "remove" } })
    for (const id of [ids[1]!, ids[2]!]) {
      const row = rows().find((request) => request.id === id)!
      assert.ok(row.status === "held" || row.status === "queued", "removing the carrier takes nothing else with it")
    }
  } finally {
    await world.close()
  }
}

/** A send its harness refuses before taking it (a turn of its own in progress) leaves the queue as it was, and the fold is worked out again, never added to. */
async function foldAfterTurnInProgress(): Promise<void> {
  let refuse = false
  let fins: Record<string, string> = {}
  const { world, apex, fin, work, release, prompts } = await team("fold-busy", "codex", ["claude"], {
    refusePromptWith: (conversation) => {
      if (!refuse || conversation !== fins.claude) return undefined
      refuse = false
      return new TurnInProgressError("Claude")
    },
  })
  fins = fin
  try {
    await work()
    const before = prompts(fin.claude!).length
    const ids: string[] = []
    for (const [key, words] of [["a", "First: A."], ["b", "Second: B."], ["c", "Third: C."]] as const)
      ids.push(sent(await world.agents.send(apex.caller, { to: "claude", text: words, clientKey: `busy-${key}` })).request)
    refuse = true
    await release()
    await until("the fold to go once the harness takes it", () => prompts(fin.claude!).length > before)
    await world.settle(300, 20_000, "ignore")
    const turns = prompts(fin.claude!).slice(before)
    assert.equal(turns.length, 1, `one turn: ${JSON.stringify(turns)}`)
    for (const words of ["First: A.", "Second: B.", "Third: C."]) assert.equal(turns[0]!.split(words).length - 1, 1, `${words} once`)
    const carrier = world.live.snapshot(fin.claude!)!.requests.find((request) => request.id === ids[0])!
    assert.deepEqual(carrier.joined?.map((each) => each.id), [ids[1], ids[2]], "joined names the two it carried, once each")
    assert.ok((carrier.joined?.length ?? 0) <= 32)
  } finally {
    await world.close()
  }
}

/** A steer sent as a turn is handed to its harness, before it runs, waits for it and goes into it, rather than queueing (land-2's 911d68d2). */
async function steerAsATurnBegins(): Promise<void> {
  const { gate, refusePrompt } = sendGate()
  const { world, apex, fin, work, steers } = await team("steer-race", "codex", ["claude"], { refusePrompt })
  try {
    gate.fin = fin.claude!
    await work()
    sent(await world.agents.send(apex.caller, { to: "claude", text: "Next: the docs.", clientKey: "race-a" }))
    gate.on = true
    world.release(fin.claude!)
    await until("the next turn to wait at its handoff", () => gate.entered)
    assert.equal(world.live.session(fin.claude!)?.status, "ready", "no run yet: the session still reads ready")
    const answer = beforeAnswered(world.agents.send(apex.caller, { to: "claude", text: "And skip the changelog.", deliver: "steer", clientKey: "race-b" }))
    await new Promise((resolve) => setTimeout(resolve, 100))
    gate.open()
    const steered = sent(await answer)
    assert.equal(steered.delivery, "steer", `it went into the turn that began: ${JSON.stringify(steered)}`)
    await until("the steer to reach that turn", () => steers(fin.claude!).includes("And skip the changelog."))
  } finally {
    await world.close()
  }
}

/** Steered into a step harness's turn, from an Apex on another harness: the answer is the Fin's harness's, not the Apex's. */
async function steerAcrossHarnesses(): Promise<void> {
  const { world, apex, fin, work, release, prompts, steers } = await team("steer", "cursor", ["claude", "codex"])
  try {
    await work()
    const claude = sent(await world.agents.send(apex.caller, { to: "claude", text: "Stop: use the v2 endpoint.", deliver: "steer", clientKey: "s1" }))
    assert.equal(claude.delivery, "steer")
    assert.equal(claude.hears, `claude hears it ${CLAUDE} (Claude).`, "Claude's step, though the Apex runs on Cursor")
    assert.deepEqual(steers(fin.claude!), ["Stop: use the v2 endpoint."])
    const codex = sent(await world.agents.send(apex.caller, { to: "codex", text: "Stop: use the v2 endpoint.", deliver: "steer", clientKey: "s2" }))
    assert.equal(codex.delivery, "queued", "a harness that takes no steer queues it")
    assert.equal(codex.hears, "codex hears it when its current turn ends, as its next message: Codex takes no message into a running turn.")
    const again = sent(await world.agents.send(apex.caller, { to: "claude", text: "Stop: use the v2 endpoint.", deliver: "steer", clientKey: "s1" }))
    assert.equal(again.deduped, true)
    await release()
    assert.deepEqual(steers(fin.claude!), ["Stop: use the v2 endpoint."], "once")
    assert.ok(!prompts(fin.claude!).includes("Stop: use the v2 endpoint."), "a steer it took isn't sent again as a message")
    assert.equal(prompts(fin.codex!).at(-1), "Stop: use the v2 endpoint.")
  } finally {
    await world.close()
  }
}

/** A steer the harness refuses goes as the next message, once, and says so. */
async function refusedSteerQueues(): Promise<void> {
  const { world, apex, fin, work, release, prompts } = await team("refused", "claude", ["claude"], { refuseSteers: true })
  try {
    await work()
    const answer = sent(await world.agents.send(apex.caller, { to: "claude", text: "Use the staging bucket.", deliver: "steer", clientKey: "r" }))
    assert.equal(answer.delivery, "queued")
    assert.equal(answer.hears, "Claude didn't take it into claude's running turn, so claude hears it when that turn ends, as its next message.")
    const held = world.live.snapshot(fin.claude!)?.control?.actions ?? []
    assert.equal(held.at(-1)?.state.kind, "not-accepted", "the harness refused it")
    assert.equal(actionNotice(held, []), undefined, "and whoever opens the Fin hears nothing of a steer its Apex sent")
    await release()
    assert.equal(prompts(fin.claude!).filter((text) => text === "Use the staging bucket.").length, 1)
  } finally {
    await world.close()
  }
}

/**
 * Cursor takes a steer at once, unless a subagent runs: then it holds it, the answer comes before it's taken, and a
 * turn that ends first sends it as the next message, once.
 */
async function cursorHoldsASteer(): Promise<void> {
  const { world, apex, fin, work, release, prompts, steers } = await team("cursor", "claude", ["cursor"], { steering: { cursor: { lands: "interrupt", answersOnEnd: true, hears: CURSOR, holds: true } } })
  try {
    await work()
    // The live driver owns the steer while this call waits only for its answer.
    const { result, waits } = await ranOut(() => beforeAnswered(world.agents.send(apex.caller, { to: "cursor", text: "Drop the retry loop.", deliver: "steer", clientKey: "c1" })))
    const held = sent(result)
    assert.ok(!waits.includes(2_000), "a recorded steer held until turn end answers pending without waiting out the deadline")
    assert.equal(held.delivery, "queued")
    assert.equal(held.continuity, "pending")
    assert.match(held.hears, /Steer pending/)
    const receipt = async (message: AgentsSent) => {
      const read = await world.agents.read(apex.caller, { child: `send:${message.child}:${message.request}` })
      assert.ok("text" in read, JSON.stringify(read))
      assert.ok(!read.text.includes("retry loop"))
      return read.text
    }
    assert.match(await receipt(held), /"steer":"pending"/)
    const second = sent(await world.agents.send(apex.caller, { to: "cursor", text: "And the second retry.", deliver: "steer", clientKey: "c2" }))
    assert.equal(second.delivery, "queued", "one steer at a time: the next waits for the turn's end")
    assert.match(second.hears, /^cursor hears it when its current turn ends, as its next message: it couldn't go into its running turn/)
    assert.ok(world.answerSteer(fin.cursor!, { kind: "not-accepted", reason: "The run ended before taking it." }), "Cursor answers the steer it held as its run ends")
    await release()
    // Both still waiting when the turn ended, both from its Apex: one turn, in order (`foldQueued`).
    const after = prompts(fin.cursor!).at(-1)!
    assert.ok(after.startsWith("Drop the retry loop.") && after.indexOf("Drop the retry loop.") < after.indexOf("And the second retry."), `both, in order, as its next turn: ${after}`)
    assert.equal(prompts(fin.cursor!).filter((text) => text.includes("Drop the retry loop.")).length, 1, "once")
    assert.equal(steers(fin.cursor!).length, 0)
    assert.match(await receipt(held), /"fallback":"queue"/)
    assert.match(await receipt(second), /"folded":true/)
    const repeat = sent(await world.agents.send(apex.caller, { to: "cursor", text: "Drop the retry loop.", deliver: "steer", clientKey: "c1" }))
    assert.equal(repeat.delivery, "turn")
    assert.equal(repeat.deduped, true)
    await work()
    const taken = sent(await world.agents.send(apex.caller, { to: "cursor", text: "Skip the flaky test.", deliver: "steer", clientKey: "c3" }))
    assert.equal(taken.continuity, "pending")
    assert.ok(world.answerSteer(fin.cursor!, { kind: "accepted" }))
    await until("Cursor takes it", () => steers(fin.cursor!).includes("Skip the flaky test."))
    await release()
    assert.match(await receipt(taken), /"provider":"accepted"/)
    assert.ok(!prompts(fin.cursor!).includes("Skip the flaky test."), "a steer it took never goes again")
  } finally {
    await world.close()
  }
}

/** A late refusal after completion releases the same row ahead of the sibling's later work. */
async function peerRefusalAfterCompletion(): Promise<void> {
  const { world, apex, fin, work, release, prompts } = await team("peer-race", "codex", ["claude", "cursor"], { steering: { cursor: { lands: "step", answersOnEnd: true, holds: true } } })
  try {
    await work()
    const caller = world.caller(fin.claude!)
    const first = sent(await world.agents.send(caller, { to: "cursor", text: "Wrong target.", deliver: "steer", clientKey: "peer-a" }))
    assert.equal(first.continuity, "pending")
    const next = sent(await world.agents.send(caller, { to: "cursor", text: "Later work.", clientKey: "peer-b" }))
    const child = `send:${first.child}:${first.request}`
    assert.ok("refused" in await world.agents.read(apex.caller, { child }))
    assert.ok("refused" in await world.agents.redirect(apex.conversation, { from: "cursor", to: "claude", request: first.request }))
    assert.ok("refused" in await world.agents.read(caller, { child, view: "transcript" }))
    const queued = await world.agents.read(caller, { child: `send:${next.child}:${next.request}` })
    assert.ok("text" in queued && queued.text.includes("queueAgeMs"), JSON.stringify(queued))
    const released = release()
    await until("the steered turn to finish", () => world.live.session(fin.cursor!)?.status === "ready")
    assert.ok(!prompts(fin.cursor!).some(text => text.includes("Later work.")))
    assert.ok(world.answerSteer(fin.cursor!, { kind: "not-accepted", reason: "Ended." }))
    await released
    const after = await world.agents.read(caller, { child })
    assert.ok("text" in after && after.text.includes('"fallback":"queue"') && after.text.includes("dispatchedAt"), JSON.stringify(after))
    const all = prompts(fin.cursor!).join("\n")
    assert.equal(all.split("Wrong target.").length, 2)
    assert.ok(all.indexOf("Wrong target.") < all.indexOf("Later work."))
  } finally {
    await world.close()
  }
}

/** An interrupted steer without a guaranteed answer stays unknown across a same-key retry. */
async function unknownSteerStaysUnknown(): Promise<void> {
  const { world, apex, fin, work, prompts } = await team("peer-unknown", "codex", ["claude"], {
    steering: { claude: { lands: "step", holds: true } },
    cancelling: id => world.endWith(id, { lastStop: "cancelled" }),
  })
  try {
    await work()
    const input = { to: "claude", text: "Use staging.", deliver: "steer" as const, clientKey: "held" }
    const first = sent(await world.agents.send(apex.caller, input))
    await world.live.cancel(fin.claude!)
    await until("uncertain receipt", () => world.live.snapshot(fin.claude!)?.control?.actions?.at(-1)?.state.kind === "uncertain")
    assert.ok(world.answerSteer(fin.claude!, { kind: "not-accepted", reason: "Too late." }))
    const again = sent(await world.agents.send(apex.caller, input))
    assert.equal(again.continuity, "uncertain")
    assert.equal(again.request, first.request)
    const receipt = await world.agents.read(apex.caller, { child: `send:${first.child}:${first.request}` })
    assert.ok("text" in receipt && receipt.text.includes('"provider":"unknown"'), JSON.stringify(receipt))
    assert.ok(!prompts(fin.claude!).includes(input.text))
  } finally {
    await world.close()
  }
}

/** A result kept under wake never has no lead notice. */
async function quietReportReceipt(): Promise<void> {
  const world = new AgentsWorld({ root: join(root, "quiet-report"), script: async () => "Done." })
  try {
    const apex = await world.apex("codex")
    const started = await world.agents.start(apex.caller, { wake: "never", harness: "claude", brief: { objective: "Review" }, name: "review", clientKey: "review", cwd: world.root })
    assert.ok(!("refused" in started) && started.conversation)
    await world.settle()
    const report = await world.agents.report(world.caller(started.conversation), { status: "done", summary: "Review done.", clientKey: "done" })
    assert.ok("delivered" in report && report.delivered === "none", JSON.stringify(report))
  } finally {
    await world.close()
  }
}

/** Interrupted, the Fin's turn stops and the message starts its next one, ahead of what was already queued for it. */
async function interruptGoesFirst(): Promise<void> {
  const { world, apex, fin, work, release, prompts } = await team("interrupt", "codex", ["claude"])
  try {
    await work()
    sent(await world.agents.send(apex.caller, { to: "claude", text: "Later: the changelog.", clientKey: "i1" }))
    const answer = sent(await world.agents.send(apex.caller, { to: "claude", text: "Stop. The migration is wrong; revert it first.", deliver: "interrupt", clientKey: "i2" }))
    assert.equal(answer.delivery, "interrupt")
    assert.equal(answer.hears, "Mako stopped claude's turn; this message starts its next one, ahead of anything queued for it.")
    await until("the interrupt's turn", () => prompts(fin.claude!).includes("Stop. The migration is wrong; revert it first."))
    await release()
    assert.deepEqual(prompts(fin.claude!).slice(-2), ["Stop. The migration is wrong; revert it first.", "Later: the changelog."], "the interrupt first, then what was queued, which a Stop alone would hold")
    assert.ok(world.live.snapshot(fin.claude!)!.requests.every((request) => request.status !== "held" && request.status !== "queued"), "nothing left waiting")
  } finally {
    await world.close()
  }
}

/** The person's message, forwarded, takes the same choice. */
async function forwardTakesTheChoice(): Promise<void> {
  const { world, apex, fin, work, release, steers } = await team("forward", "codex", ["claude"])
  try {
    await work()
    world.say(apex.conversation, "No, not that branch: work on release/2.4.")
    await until("the Apex's turn", () => world.prompts.some((prompt) => prompt.conversation === apex.conversation && prompt.text.endsWith("release/2.4.")))
    const answer = sent(await world.agents.send(apex.caller, { to: "claude", forward: true, deliver: "steer", clientKey: "f" }))
    assert.equal(answer.delivery, "steer")
    assert.deepEqual(steers(fin.claude!), ["No, not that branch: work on release/2.4."])
    await release()
  } finally {
    await world.close()
  }
}

/** A row's time on a real turn: from when it was sent to its harness, not when the Fin was spawned or the message waited. */
async function aRowCountsItsTurn(): Promise<void> {
  const { world, apex, fin, work, release } = await team("row-time", "codex", ["claude"])
  try {
    const conversation = fin.claude!
    const since = () => world.agents.roster(apex.conversation).find((agent) => agent.child?.conversation === conversation)?.since
    await new Promise((resolve) => setTimeout(resolve, 30))
    const beforeTurn = Date.now()
    await work()
    const first = since()
    assert.ok(first !== undefined && first >= beforeTurn, `the turn's start, not the Fin's: ${first} before ${beforeTurn}`)
    // A message that waits behind the turn starts its own from when it's sent, not from when it was admitted.
    world.live.submit(conversation, randomUUID(), "Then the changelog.", [])
    await new Promise((resolve) => setTimeout(resolve, 30))
    const sentAt = Date.now()
    assert.equal(since(), first, "a queued message doesn't move the turn it waits behind")
    world.release(conversation)
    await until("the queued turn", () => (since() ?? 0) >= sentAt)
    await release()
    await until("the Fin at rest", () => world.live.snapshot(conversation)?.session.status !== "running")
    const rested = since()
    assert.ok(rested !== undefined && rested >= sentAt, `at rest it stands from when it stopped: ${rested}`)
  } finally {
    await world.close()
  }
}

/** Notifications are not tasks; a task with no result is not successful completion. */
async function notificationDoesNotReportCompletion(): Promise<void> {
  let fin = ""
  let holdNotice = true
  // A real host reads the pull request it waits on, so that wait is watched and its turn's end stays quiet.
  const world = new AgentsWorld({ root: join(root, "notifications"), readPull: async () => null, script: async (turn) => {
    if (turn.text.includes("You're fin:")) {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "Waiting for integration.", waitingOn: [{ kind: "pull-request", ref: "acme/app#7", until: "merge" }], clientKey: "wait" })
      return "Waiting."
    }
    if (turn.text.includes("Question notification."))
      await turn.world.agents.report(turn.caller, { status: "needs-input", summary: "A decision is needed.", question: "Which branch?", clientKey: "notification-question" })
    if (holdNotice && turn.text.includes("Notify during restart.")) await turn.world.hold(turn.conversation)
    return turn.conversation === fin ? "" : "ok"
  } })
  try {
    const apex = await world.apex("codex", "full")
    const started = await world.agents.start(apex.caller, { harness: "claude", brief: { objective: "Finish integration" }, name: "worker", clientKey: "worker", cwd: world.root })
    assert.ok(!("refused" in started) && started.conversation)
    fin = started.conversation!
    await world.settle()
    const edge = world.store.edges().all.find((edge) => edge.name === "worker")!
    const reports = () => world.store.reportsOf(edge.child)
    const count = reports().length
    const notice = sent(await world.agents.send(apex.caller, { to: "worker", text: "Keep the hold; no acknowledgement needed.", reply: "none", clientKey: "notice" }))
    await world.settle()
    assert.equal(reports().length, count, "a completed notification creates no synthetic result or Apex wake")
    assert.ok(reports().at(-1)?.waitingOn?.length, "a notification does not discard the task's existing wait")
    assert.equal(world.agents.roster(apex.conversation).find((entry) => entry.child?.name === "worker")?.child?.state?.kind, "idle", "notification completion does not complete the waiting task")
    await world.restart()
    assert.equal(world.live.snapshot(fin)?.requests.find((request) => request.id === notice.request)?.notification, true, "notification intent survives restart")
    const saved = await world.agents.read(apex.caller, { child: `send:${notice.child}:${notice.request}` })
    assert.ok("text" in saved && saved.text.includes("none requested"), JSON.stringify(saved))
    sent(await world.agents.send(apex.caller, { to: "worker", text: "Notify during restart.", reply: "none", clientKey: "restart-notice" }))
    await until("the notification's turn", () => world.live.session(fin)?.status === "running")
    holdNotice = false
    await world.restart()
    await world.settle(1_000)
    assert.equal(reports().length, count, "a notification's continued turn remains a notification after restart")
    const task = sent(await world.agents.send(apex.caller, { to: "worker", text: "Report the integration result.", clientKey: "task" }))
    await world.settle()
    const result = reports().find((report) => report.id.endsWith(task.request))
    assert.equal(result?.status, "failed", "an empty task response cannot claim successful completion")
    world.endWith(fin, { fail: "provider failed" })
    const failed = sent(await world.agents.send(apex.caller, { to: "worker", text: "Another notification.", reply: "none", clientKey: "failed-notice" }))
    await world.settle()
    assert.equal(reports().find((report) => report.id.endsWith(failed.request))?.status, "failed", "notification failures still reach the Apex")
    sent(await world.agents.send(apex.caller, { to: "worker", text: "Question notification.", reply: "none", clientKey: "question-notice" }))
    await world.settle()
    assert.equal(reports().at(-1)?.question, "Which branch?", "an explicit question from a notification remains actionable")
  } finally {
    await world.close()
  }
}

/** One-way messages to another Apex suppress success replies but retain delivery failures. */
async function notificationsAcrossApexes(): Promise<void> {
  const { world, apex } = await team("apex-notifications", "codex", ["claude"])
  try {
    const other = await world.apex("cursor", "full")
    const child = await world.agents.start(other.caller, { harness: "codex", brief: { objective: "Work for the other Apex" }, name: "peer-worker", clientKey: "peer", cwd: world.root })
    assert.ok(!("refused" in child))
    await world.settle()
    const to = `apex:${world.store.journalPlacement(other.conversation)!.thread}`
    const replies = () => world.prompts.filter((turn) => turn.conversation === apex.conversation)
    const count = replies().length
    sent(await world.agents.send(apex.caller, { to, text: "The owner is handling it; no reply needed.", reply: "none", clientKey: "peer-notice" }))
    await world.settle()
    assert.equal(replies().length, count, "successful notification replies do not wake their sender")
    world.endWith(other.conversation, { fail: "peer provider failed" })
    sent(await world.agents.send(apex.caller, { to, text: "The follow-up notification.", reply: "none", clientKey: "peer-failure" }))
    await until("the peer's failure to reach its sender", () => replies().some((turn) => turn.text.includes("peer provider failed")))
  } finally {
    await world.close()
  }
}

/** A queued dispatch issued before a steered HOLD cannot present itself as fresh authorization (#539). */
async function oldQueuedKeepsNewerInstructions(): Promise<void> {
  for (const restart of [false, true]) {
    const { world, apex, fin, work, release } = await team(`order-${restart}`, "codex", ["claude"])
    try {
      await work()
      const old = sent(await world.agents.send(apex.caller, { to: "claude", text: "Land the approved change.", clientKey: "old-dispatch" }))
      sent(await world.agents.send(apex.caller, { to: "claude", text: "HOLD all landing until I explicitly RESUME.", deliver: "steer", clientKey: "hold" }))
      const snapshot = world.live.snapshot(fin.claude!)!
      // Admission order survives equal or backwards clocks, and queue priority is not admission order.
      const sameClock = { ...snapshot, requests: snapshot.requests.map((request) => ({ ...request, createdAt: 100 })) }
      assert.match(agentMessageOrder(sameClock, old.request).join("\n"), /HOLD all landing/, "same-millisecond instructions keep their admission order")
      const backwards = { ...snapshot, requests: snapshot.requests.map((request) => ({ ...request, createdAt: 1_000 - (request.admissionOrder ?? 0) })) }
      assert.match(agentMessageOrder(backwards, old.request).join("\n"), /HOLD all landing/, "a clock correction cannot make an old dispatch newer")
      const legacy = { ...snapshot, requests: snapshot.requests.map((request) => ({ ...request, createdAt: request.admissionOrder, admissionOrder: undefined })) }
      assert.match(agentMessageOrder(legacy, old.request).join("\n"), /HOLD all landing/, "older journals use their known admission times")
      const refused = { ...snapshot, control: { ...snapshot.control!, actions: snapshot.control!.actions?.map((action) => ({ ...action, state: { kind: "not-accepted" as const, reason: "refused" } })) } }
      assert.deepEqual(agentMessageOrder(refused, old.request), [], "a refused steer is not a newer instruction already received")
      const peer = SessionIdSchema.parse(randomUUID())
      const anotherSender = { ...snapshot, requests: snapshot.requests.map((request) => request.id !== old.request && request.actor?.kind === "agent" ? { ...request, actor: { kind: "agent" as const, session: peer } } : request) }
      assert.deepEqual(agentMessageOrder(anotherSender, old.request), [], "a peer's message does not supersede the sender's instructions")
      assert.match(agentMessageOrder(anotherSender, old.request, () => "same-thread").join("\n"), /HOLD all landing/, "a sender changing Sessions retains its instruction precedence")
      if (restart) await world.restart()
      await release()
      const prompt = world.prompts.find((turn) => turn.conversation === fin.claude && turn.text.endsWith("Land the approved change."))?.text ?? ""
      assert.match(prompt, /queued before newer instructions/, "an overtaken dispatch identifies itself as older")
      assert.match(prompt, /HOLD all landing until I explicitly RESUME/, "the current instruction accompanies the old dispatch")
      assert.match(prompt, /cannot revoke/, "later delivery cannot revoke a newer instruction")
      assert.ok(prompt.includes(`request ${old.request}`), "the delayed dispatch names its original request")
      assert.ok(prompt.includes(`admitted at ${snapshot.requests.find((request) => request.id === old.request)!.createdAt}`), "the original admission time survives delayed handoff and restart")
      const kept = world.live.held(fin.claude!)?.requests.find((request) => request.id === old.request)
      assert.ok(kept, "the old work is preserved")
      assert.equal(kept.text.endsWith("Land the approved change."), true)
    } finally {
      await world.close()
    }
  }
}

/** Fins of any Shiver message each other directly, by name, `fin:<name>` or Thread; their Apex isn't woken for it. */
async function siblingsMessageDirectly(): Promise<void> {
  const { world, apex, fin } = await team("sibling-direct", "codex", ["claude", "cursor"])
  try {
    const caller = world.caller(fin.claude!)
    const sibling = world.store.edges().all.find((edge) => edge.name === "cursor")!
    const shiver = await world.agents.list(caller, { scope: "shiver" })
    assert.ok("shiver" in shiver && shiver.shiver.some((mate) => mate.name === "cursor"))
    const before = world.live.snapshot(fin.cursor!)!.requests.length
    for (const to of ["cursor", "fin:cursor", sibling.child]) {
      const receipt = await world.agents.send(caller, { to, text: `Coordinate this change (${to}).`, clientKey: to })
      assert.ok(!("refused" in receipt) && receipt.child === sibling.child, JSON.stringify(receipt))
    }
    await world.settle()
    const heard = world.live.snapshot(fin.cursor!)!.requests.slice(before)
    assert.equal(heard.length, 3, "each message reached the sibling itself")
    assert.ok(heard.every((request) => request.text.includes("fin:claude, another Fin of your Shiver")), "named as a Fin's words, not the person's")
    assert.ok(!world.prompts.some((prompt) => prompt.conversation === apex.conversation && prompt.text.includes("Coordinate this change")), "the Apex isn't woken to pass it on")
    const fourth = await world.agents.send(caller, { to: "cursor", text: "Once more.", clientKey: "fourth" })
    assert.ok("refused" in fourth && fourth.refused === "rate-limited", "three an hour to one sibling, as to another Thread")
    assert.match(fourth.why, /handoff.*steer/)
    const unknown = await world.agents.send(caller, { to: "missing", text: "No target", clientKey: "missing" })
    assert.ok("refused" in unknown && !unknown.why.includes("sibling"), "unknown targets are not guessed to be siblings")
  } finally {
    await world.close()
  }
}

try {
  await runCases([humanAndFinSteer, unknownSteerStaysUnknown, quietReportReceipt, peerRefusalAfterCompletion, siblingsMessageDirectly, notificationDoesNotReportCompletion, notificationsAcrossApexes, oldQueuedKeepsNewerInstructions, aRowCountsItsTurn, idleTakesATurn, queueByDefault, goingOnIsNoEnd, queuedJoinOneTurn, apexMessagesNeverFold, theInboxCarrier, foldUndoneOnStop, foldAfterTurnInProgress, steerAsATurnBegins, steerAcrossHarnesses, refusedSteerQueues, cursorHoldsASteer, interruptGoesFirst, forwardTakesTheChoice], (name) => console.log(`ok ${name}`))
} finally {
  rmSync(root, { recursive: true, force: true })
}
