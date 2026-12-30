import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FROM_AGENTS } from "@mako/host/contracts/children"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { answeredTurns } from "@mako/host/conversations/fin-requests"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * A reply owed (`docs/delivery-queue.md`, rule 17; `npm run test:orch-comms`): a question its Apex sent with
 * `expects: "answer"` that the Fin's harness took is owed an answer. A result settles it, and so does progress that
 * hands work on, waits on someone else or names it in `answers`; progress on a wait Mako watches doesn't. A turn that
 * ends owing one hears one reminder on its next turn; a second that ends owing it tells its Apex once. A task, a
 * `reply: none` message and a brief owe nothing beyond their result.
 */
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(20)
  }
}

const REMINDER = "You haven't answered your lead's message"
const ASK = "What's the status of #12?"
const waiting = { kind: "pull-request" as const, ref: "acme/app#12", until: "checks" as const }

// Progress on a watched wait isn't an answer: one reminder, then its Apex hears it once. A reply: none message owes nothing.
{
  const root = mkdtempSync(join(tmpdir(), "mako-fin-owed-"))
  let n = 0
  const script: Script = async (turn) => {
    if (turn.text.includes("You're fin:")) return "Started."
    if (turn.text.includes(FROM_AGENTS) || !turn.text.includes("fin:")) {
      // A Fin's own turns: progress on the PR's checks every time, which its Apex's question isn't answered by.
      n += 1
      if (turn.text.includes(ASK) || turn.text.includes("Also:") || turn.text.includes("FYI:")) {
        await turn.world.agents.report(turn.caller, { status: "progress", summary: `Pushed again; waiting on #12's checks (${n}).`, waitingOn: [waiting], clientKey: `progress-${n}` })
      }
      return "ok"
    }
    return "ok"
  }
  const world = new AgentsWorld({ root, script, readPull: async () => null })
  try {
    const apex = await world.apex("claude", "full")
    const started = await world.agents.start(apex.caller, { brief: { objective: "Land #12." }, harness: "codex", name: "lander", clientKey: "lander", cwd: world.root })
    assert.ok(!("refused" in started) && started.conversation)
    const fin = started.conversation!
    await world.settle(300, 20_000, "ignore")
    const finPrompts = () => world.prompts.filter((prompt) => prompt.conversation === fin).map((prompt) => prompt.text)
    const apexHeard = () => world.prompts.filter((prompt) => prompt.conversation === apex.conversation).map((prompt) => prompt.text)

    const fyi = await world.agents.send(apex.caller, { to: "lander", text: "FYI: main moved.", reply: "none", clientKey: "fyi" })
    assert.ok(!("refused" in fyi))
    await world.settle(300, 20_000, "ignore")
    const ask = await world.agents.send(apex.caller, { to: "lander", text: ASK, expects: "answer", clientKey: "ask" })
    assert.ok(!("refused" in ask) && "request" in ask, JSON.stringify(ask))
    await world.settle(300, 20_000, "ignore")
    const receipt = await world.agents.read(apex.caller, { child: `send:${ask.child}:${ask.request}` })
    assert.ok("text" in receipt && receipt.text.includes("no linked answer"), JSON.stringify(receipt))
    assert.ok(!finPrompts().some((text) => text.includes(REMINDER)), "no reminder before a turn ended owing it")
    const also = await world.agents.send(apex.caller, { to: "lander", text: "Also: rebase on main.", clientKey: "also" })
    assert.ok(!("refused" in also))
    await until("the next turn", () => finPrompts().some((text) => text.includes("Also: rebase")))
    const next = finPrompts().find((text) => text.includes("Also: rebase"))!
    assert.ok(next.includes(REMINDER) && next.includes(ASK.slice(0, 20)), `the turn after a miss carries the reminder: ${next.slice(0, 600)}`)
    assert.ok(!next.includes("FYI: main moved"), "a reply: none message owes nothing")
    const reminders = () => finPrompts().flatMap((text) => text.split("\n").filter((line) => line.startsWith(REMINDER)))
    assert.ok(!reminders().some((line) => line.includes("Also: rebase")), `nor a task: its answer is its result: ${reminders().join(" | ")}`)
    await world.settle(400, 20_000, "ignore")
    await until("its Apex to hear it went unanswered", () => apexHeard().some((text) => text.includes("hasn't answered your message")))
    const told = apexHeard().filter((text) => text.includes("hasn't answered your message"))
    assert.equal(told.length, 1, "once")
    assert.ok(told[0]!.includes(ASK.slice(0, 20)), told[0])
    assert.equal(finPrompts().filter((text) => text.includes(REMINDER) && text.includes(ASK.slice(0, 20))).length, 1, "the reminder went once")
    // Its Apex was told: its list shows the Fin whatever changed since, with what it owes (`owes`, `needsApex`).
    const marked = await world.agents.list(apex.caller, {})
    assert.ok("children" in marked && marked.mark)
    const since = await world.agents.list(apex.caller, { since: marked.mark })
    assert.ok("children" in since)
    const owing = since.children.find((strip) => strip.name === "lander")
    assert.equal(owing?.owes, 1, `a Fin owing its Apex an answer is listed though unchanged: ${JSON.stringify(since.children.map((strip) => [strip.name, strip.owes]))}`)
    // Idle since, it's let go of, as one that owes an answer usually is: its list still shows what it owes, read from
    // what its Apex was told, with nothing of the Fin read in.
    const unloading = Date.now() + 20_000
    // Its harness's process goes first, as an idle one's does (`hibernateIfIdle`), then its conversation.
    while (!world.live.letGo(fin)) {
      world.live.hibernateIfIdle(fin)
      assert.ok(Date.now() < unloading, "the idle Fin let go of")
      await pause(20)
    }
    assert.equal(world.live.loaded(fin), false)
    const unloaded = await world.agents.list(apex.caller, { since: marked.mark })
    assert.ok("children" in unloaded)
    assert.equal(unloaded.children.find((strip) => strip.name === "lander")?.owes, 1, "an unloaded Fin still owes it, and is listed")
    assert.equal(world.live.loaded(fin), false, "and listing it read nothing of it in")
    console.log("owed: progress on a watched wait left the question open; one reminder, then its Apex heard it once; a reply: none message owed nothing")
  } finally {
    await world.close()
    rmSync(root, { recursive: true, force: true })
  }
}

// Progress naming it in `answers` settles it and wakes the Apex; a result settles it with nothing more said.
{
  const root = mkdtempSync(join(tmpdir(), "mako-fin-owed-answers-"))
  const script: Script = async (turn) => {
    if (turn.text.includes("You're fin:")) return "Started."
    // The reminder quotes the question, so it's read first.
    const reminded = /\(request ([0-9a-f-]{36})\)/.exec(turn.text)?.[1]
    if (!reminded && turn.text.includes(ASK)) {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "Waiting on #12's checks.", waitingOn: [waiting], clientKey: "first" })
      return "ok"
    }
    if (reminded) {
      await turn.world.agents.report(turn.caller, { status: "progress", summary: "#12: two checks pass, e2e still running; I'll land it once it passes.", waitingOn: [waiting], answers: [reminded], clientKey: "answer" })
      return "ok"
    }
    if (turn.text.includes("Then: tidy the docs.")) return "Docs tidied."
    return "ok"
  }
  const world = new AgentsWorld({ root, script, readPull: async () => null })
  try {
    const apex = await world.apex("claude", "full")
    const started = await world.agents.start(apex.caller, { brief: { objective: "Land #12." }, harness: "codex", name: "lander", clientKey: "lander", cwd: world.root })
    assert.ok(!("refused" in started) && started.conversation)
    const fin = started.conversation!
    await world.settle(300, 20_000, "ignore")
    const ask = await world.agents.send(apex.caller, { to: "lander", text: ASK, expects: "answer", clientKey: "ask" })
    assert.ok(!("refused" in ask))
    await world.settle(300, 20_000, "ignore")
    assert.ok(!("refused" in await world.agents.send(apex.caller, { to: "lander", text: "And: keep going.", clientKey: "go" })))
    await world.settle(400, 20_000, "ignore")
    const apexHeard = () => world.prompts.filter((prompt) => prompt.conversation === apex.conversation).map((prompt) => prompt.text)
    await until("its Apex to hear the answer", () => apexHeard().some((text) => text.includes("answers your message")))
    assert.ok(apexHeard().some((text) => text.includes("two checks pass")), "progress that answers wakes its Apex with it")
    const receipt = await world.agents.read(apex.caller, { child: `send:${ask.child}:${ask.request}` })
    assert.ok("text" in receipt && receipt.text.includes('"reply":"answered"'), JSON.stringify(receipt))
    const answered = await world.agents.list(apex.caller, {})
    assert.ok("children" in answered)
    assert.equal(answered.children.find((strip) => strip.name === "lander")?.owes, undefined, "and it owes nothing once answered")
    // A result settles a message without naming it: no reminder on the turn after.
    assert.ok(!("refused" in await world.agents.send(apex.caller, { to: "lander", text: "Then: tidy the docs.", expects: "answer", clientKey: "docs" })))
    await world.settle(400, 20_000, "ignore")
    assert.ok(!("refused" in await world.agents.send(apex.caller, { to: "lander", text: "Thanks.", clientKey: "thanks" })))
    await world.settle(400, 20_000, "ignore")
    const last = world.prompts.filter((prompt) => prompt.conversation === fin).at(-1)!.text
    assert.ok(!last.includes(REMINDER), `nothing owed once answered: ${last.slice(0, 400)}`)
    assert.ok(!apexHeard().some((text) => text.includes("hasn't answered your message")), "and its Apex is never told it wasn't")
    console.log("owed: progress naming it in answers settled it and woke its Apex; a result settled the next with nothing said")
  } finally {
    await world.close()
    rmSync(root, { recursive: true, force: true })
  }
}

// A Fin whose agent was listed no agents_report (a Thread gathered after it launched) hears no reminder to call it.
{
  const root = mkdtempSync(join(tmpdir(), "mako-fin-owed-untooled-"))
  // Its turn on the question ends on a wait it armed, which its end reports as progress: the question stays open.
  const script: Script = async (turn) => {
    if (turn.text.includes("You're fin:")) return "Started."
    if (turn.text.includes(ASK)) await turn.world.agents.turnWait(turn.caller, { description: "Waiting on #12's checks", seconds: 3600, clientKey: "checks" })
    return "ok"
  }
  const world = new AgentsWorld({ root, script, readPull: async () => null, toolsListed: () => new Set(["agents_send", "wait"]) })
  try {
    const apex = await world.apex("claude", "full")
    const started = await world.agents.start(apex.caller, { brief: { objective: "Land #12." }, harness: "codex", name: "lander", clientKey: "lander", cwd: world.root })
    assert.ok(!("refused" in started) && started.conversation)
    const fin = started.conversation!
    await world.settle(300, 20_000, "ignore")
    assert.ok(!("refused" in await world.agents.send(apex.caller, { to: "lander", text: ASK, expects: "answer", clientKey: "ask" })))
    await world.settle(300, 20_000, "ignore")
    assert.ok(!("refused" in await world.agents.send(apex.caller, { to: "lander", text: "Also: rebase on main.", clientKey: "also" })))
    const finPrompts = () => world.prompts.filter((prompt) => prompt.conversation === fin).map((prompt) => prompt.text)
    await until("the next turn", () => finPrompts().some((text) => text.includes("Also: rebase")))
    assert.ok(!finPrompts().some((text) => text.includes(REMINDER)), "no reminder to call a tool it hasn't got")
    console.log("owed: a Fin without agents_report heard no reminder to call it")
  } finally {
    await world.close()
    rmSync(root, { recursive: true, force: true })
  }
}

// Only turns its model answered count: one a limit, a failure or a stop cut, after its harness took the message, doesn't.
{
  const turn = (id: string, status: LiveRequest["status"], dispatchedAt: number): LiveRequest => ({ id, text: id, attachments: [], status, dispatchedAt })
  const taken = { at: 10, into: "asked" }
  assert.equal(answeredTurns([turn("asked", "failed", 10), turn("continued", "completed", 20)], taken), 1, "a turn a limit cut after taking it, then its continuation: one answered turn")
  assert.equal(answeredTurns([turn("asked", "interrupted", 10)], taken), 0, "a stopped one: none")
  assert.equal(answeredTurns([turn("before", "completed", 5), turn("asked", "completed", 10), turn("next", "completed", 30)], taken), 2, "answered turns from the one that took it on")
  console.log("owed: only turns the model answered count toward the reminder and the Apex's line")
}

console.log("reply owed: opened when the harness takes it, settled by an answer, reminded once, then said to the Apex once")
