import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { AgentRefused } from "@mako/host/contracts/agents"
import type { AgentsReportInput } from "@mako/host/contracts/agent-tools"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentsWorld, type ScriptedTurn } from "./lib/agents-world.ts"

/**
 * When a Fin's question stops waiting (`docs/access-and-steering.md`, "When a question stops waiting"). A question in
 * a Fin's report is live until it's answered, or until the Fin goes on past it: its Apex or the person sends it
 * something else, it reports a newer result or question from a later turn, or it's stopped, archived or moved. One it
 * went past is set aside (`AskAside`): out of Needs you, the counts and the Inbox, kept in its history, where an answer
 * still reaches it as a message. Mako's own wakes set nothing aside, so a question that still blocks a Fin stays the
 * person's. A host's start sets aside what a build that kept them open left stranded, once.
 *
 * On 2026-12-10 a Fin's "Which long-term home should the previews runner have?" stayed in Needs you for hours after
 * the person told its Apex, and the Apex sent the choice on with `agents_send`: a message never closed a question.
 * No real model or provider is called.
 */
const root = mkdtempSync(join(tmpdir(), "mako-stale-asks-"))
const AGAIN = "Report again."

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

const question = (key: string): AgentsReportInput => ({
  status: "done", summary: `${key} is ready.`, question: `Which home for ${key}?`, options: [{ label: "Modal" }, { label: "Small VM" }], recommended: 0, decides: "person", clientKey: key,
})

const script = async (turn: ScriptedTurn): Promise<string> => {
  // A later turn Mako started by itself: the Fin asks something newer, twice in the one turn.
  if (turn.text.includes(AGAIN)) {
    await turn.world.agents.report(turn.caller, question("newer-a"))
    await turn.world.agents.report(turn.caller, question("newer-b"))
  }
  return "ok"
}

const world = new AgentsWorld({ root: join(root, "world"), script })
try {
  const apex = await world.apex("codex", "full")
  const names = ["answered", "messaged", "typed", "reported", "stopped", "archived", "moved", "waits", "repaired"] as const
  const fins = new Map<string, { child: string; conversation: string }>()
  for (const name of names) {
    const started = kept(await world.agents.start(apex.caller, { name, clientKey: name, harness: "claude", brief: { objective: `Work on ${name}` }, cwd: root }))
    fins.set(name, { child: started.child!, conversation: started.conversation! })
  }
  await world.settle(100)
  const fin = (name: (typeof names)[number]) => fins.get(name)!
  const ask = async (name: (typeof names)[number], key = name) => kept(await world.agents.report(world.caller(fin(name).conversation), question(key))).id
  const open = (name: (typeof names)[number]) => world.store.openReportAsks(fin(name).child).map((report) => report.id)
  const entry = (name: (typeof names)[number]) => world.agents.roster(apex.conversation).find((agent) => agent.child?.thread === fin(name).child)
  const asked = new Map<string, string>()
  for (const name of names) asked.set(name, await ask(name))
  await world.settle(200)
  const personAsks = () => {
    const found = new Set<string>()
    for (const name of names) if (world.store.openReportAsks(fin(name).child).length) found.add(name)
    return found
  }
  assert.equal(personAsks().size, names.length, "every Fin's question waits on the person")

  // Answered: the answer settles it, nothing is set aside.
  kept(await world.agents.respond(apex.conversation, { fin: fin("answered").child, ask: asked.get("answered")!, option: 0, request: randomUUID() }))
  await world.settle(100)
  assert.deepEqual(open("answered"), [])
  assert.equal(world.store.asideOf(asked.get("answered")!), undefined, "an answered question is answered, not set aside")
  console.log("answered: the person's answer settled it")

  // Its Apex acted by message instead of agents_answer: the Fin went on, the question left Needs you and stays in its
  // history, where the person still answers it, as a message to the Fin.
  const sent = kept(await world.agents.send(apex.caller, { to: "messaged", text: "The person chose Modal. Build it.", clientKey: "acted" }))
  assert.deepEqual(sent.closes, [asked.get("messaged")])
  await world.settle(200)
  assert.deepEqual(open("messaged"), [])
  const messaged = world.store.asideOf(asked.get("messaged")!)
  assert.equal(messaged?.why, "message")
  assert.equal(messaged?.by, "lead")
  assert.equal(world.store.answerOf(asked.get("messaged")!), undefined)
  const row = entry("messaged")
  assert.ok(row?.child?.state?.kind !== "ended" || row.child.state.decision === undefined, "its row no longer holds a decision open")
  assert.deepEqual(row?.child?.asides?.map((aside) => [aside.question, aside.words]), [["Which home for messaged?", "went on without an answer"]], "its history keeps it as a quiet line")
  kept(await world.agents.respond(apex.conversation, { fin: fin("messaged").child, ask: asked.get("messaged")!, option: 1, request: randomUUID() }))
  await world.settle(200)
  assert.ok(world.prompts.some((turn) => turn.conversation === fin("messaged").conversation && turn.text.includes("Which home for messaged?") && turn.text.includes("Small VM")), "a late answer reaches the Fin as a message")
  assert.equal(world.store.answerOf(asked.get("messaged")!)?.answer, "Small VM")
  assert.equal(entry("messaged")?.child?.asides, undefined, "answered from its history, its quiet line goes")
  console.log("its Apex's message: set aside, kept in its history, and answered from there as a message")

  // The person writing to the Fin in its own Thread goes on past its question too.
  world.say(fin("typed").conversation, "Leave that, look at the logs first.")
  // Its result waits a while to wake the Apex after the person spoke to the Fin themselves: nothing here waits for it.
  await world.settle(200, 20_000, "ignore")
  assert.deepEqual(open("typed"), [])
  assert.equal(world.store.asideOf(asked.get("typed")!)?.by, "person")
  const withdrawn = asked.get("typed")!
  assert.equal(entry("typed")?.child?.asides?.[0]?.ask.id, withdrawn)
  kept(await world.agents.report(world.caller(fin("typed").conversation), { status: "progress", summary: "No longer needed.", supersedes: [withdrawn], clientKey: "withdraw" }))
  assert.equal(entry("typed")?.child?.asides, undefined, "history stops offering a withdrawn question")
  console.log("the person's own message sets a question aside until withdrawn")

  // Mako's own wake sets nothing aside; the Fin's newer questions from that later turn do, and both of a burst stay.
  await world.agents.noteFromMako(fin("reported").conversation, randomUUID(), `Time's up. ${AGAIN}`)
  await world.settle(200, 20_000, "ignore")
  const reported = world.store.asideOf(asked.get("reported")!)
  assert.equal(reported?.why, "reported", "a newer question from a later turn went past the first")
  assert.deepEqual(open("reported").map((id) => id.split(":").at(-1)), ["newer-a", "newer-b"], "two questions asked in one turn both wait")
  console.log("a newer report from a later turn: set aside; a burst in one turn stays")

  // Stopped, archived, moved.
  kept(await world.agents.stop(apex.caller, { child: "stopped" }))
  assert.equal(world.store.asideOf(asked.get("stopped")!)?.why, "stopped")
  world.archived.add(fin("archived").conversation)
  await world.agents.archived(fin("archived").conversation)
  assert.equal(world.store.asideOf(asked.get("archived")!)?.why, "archived")
  const move = await world.agents.move(apex.caller, { child: "moved", harness: "codex", clientKey: "move" })
  assert.ok(!("refused" in move), JSON.stringify(move))
  await world.settle(200, 20_000, "ignore")
  assert.equal(world.store.asideOf(asked.get("moved")!)?.why, "moved")
  console.log("stopped, archived and moved: set aside")

  // A question nothing went past still waits, through Mako's own wake and a restart.
  await world.agents.noteFromMako(fin("waits").conversation, randomUUID(), "Time's up.")
  await world.settle(200, 20_000, "ignore")
  assert.deepEqual(open("waits"), [asked.get("waits")])
  await world.restart()
  assert.deepEqual(open("waits"), [asked.get("waits")], "still the person's after a restart")
  console.log("a question that still waits: kept through Mako's wake and a restart")

  // A store a build that kept them open left: the Apex's message reached the Fin, and nothing set its question aside.
  kept(await world.agents.send(apex.caller, { to: "repaired", text: "Go on with the release.", clientKey: "repair" }))
  await world.settle(200, 20_000, "ignore")
  assert.equal(world.store.asideOf(asked.get("repaired")!)?.why, "message")
  const stranded = [asked.get("repaired")!, asked.get("stopped")!, asked.get("reported")!]
  await world.close()
  const db = new DatabaseSync(join(root, "world", "threads.sqlite"))
  for (const id of stranded) db.prepare("DELETE FROM agent_asks_aside WHERE ask = ?").run(id)
  db.close()
  world.open()
  await world.resumed
  for (const id of stranded) assert.equal(world.store.asideOf(id)?.why, "repaired", `${id} is settled at the start`)
  assert.deepEqual(open("waits"), [asked.get("waits")], "the repair leaves a question nothing went past")
  assert.deepEqual(open("reported").length, 2, "and the newer questions")
  const before = world.store.asidesOf(ThreadIdSchema.parse(fin("repaired").child))
  await world.restart()
  assert.deepEqual(world.store.asidesOf(ThreadIdSchema.parse(fin("repaired").child)), before, "a second start changes nothing")
  console.log("startup repair: stranded questions set aside once, a live one kept")
  console.log("stale asks: ok")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
