import assert from "node:assert/strict"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { mock } from "node:test"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mailWords } from "@mako/host/contracts/apex-mail-words"
import { betweenStateWords, betweenTime } from "@mako/host/contracts/apexes"
import { mailHeader } from "@mako/host/conversations/apex-mail"
import type { AgentCaller } from "@mako/host/contracts/agents"
import type { AgentsSendResult } from "@mako/host/contracts/agent-tools"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * What the surfaces read of the mail between Apexes: the recipient's transcript draws a message from another Apex as
 * one line (`mailWords`, read back from the very header its agent reads), and each Apex's Overview lists its messages
 * with the others for a week, which way, with whom, what kind and where each stands (`Apexes.between`); and the
 * person's Send it back on a handoff, which passes the handback rule once and says so in the Apex's header.
 */

const root = mkdtempSync(join(tmpdir(), "mako-between-apexes-"))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}

try {
  // A project can have several worktrees for one Thread. The first branch wins for this list only.
  {
    const world = new AgentsWorld({ root: join(root, "branches"), script: () => "ok" })
    try {
      const observer = await world.apex("claude")
      for (const name of ["Mobile", "Backend"]) {
        const peer = await world.apex("codex", "full", undefined, name)
        assert.ok(!("refused" in world.apexes.promote(peer.conversation, { name, description: name }, "person")))
      }
      const listed = async () => {
        const answer = await world.agents.list(observer.caller, { scope: "apexes" })
        assert.ok("apexes" in answer && answer.apexes.length === 2)
        return answer.apexes
      }
      const [first] = await listed()
      const thread = ThreadIdSchema.parse(first.thread)
      const rows = ["first", "second"].map(branch => ({ thread, path: join(root, branch), branch, repoRoot: root, project: root, base: "main", createdAt: 1 }))
      const worktrees = mock.method(world.store, "worktrees", () => rows)
      const branch = async () => (await listed()).find(peer => peer.thread === thread)?.branch
      assert.equal(await branch(), "first")
      rows.shift()
      assert.equal(await branch(), "second")
      assert.equal(worktrees.mock.callCount(), 2, "one worktree resolution per list")
    } finally {
      await world.close()
    }
  }
  // ── The line: read from the header the recipient's agent reads, whatever the kind.
  {
    const now = Date.now()
    const from = { session: randomUUID(), thread: randomUUID(), name: "Mobile", handle: "mobile-3k9d" }
    const chain = { root: `m:${from.session}:a`, hop: 1, path: [from.session] }
    const handoff = `${mailHeader({ id: `m:${from.session}:a`, kind: "handoff", from, task: "github:acme/app#431", chain }, now)}\n\n/v2/orders returns 100× prices since #412.`
    assert.deepEqual(mailWords(handoff), { from: "Mobile", handle: "mobile-3k9d", kind: "handoff", task: "github:acme/app#431", body: "/v2/orders returns 100× prices since #412." })
    const ask = `${mailHeader({ id: `m:${from.session}:b`, kind: "ask", from, chain: { ...chain, hop: 0 }, by: now + 3_600_000 }, now)}\n\nDoes /v2/orders still return cents?`
    assert.deepEqual(mailWords(ask), { from: "Mobile", handle: "mobile-3k9d", kind: "ask", body: "Does /v2/orders still return cents?" })
    const fyi = `${mailHeader({ id: `m:${from.session}:c`, kind: "fyi", from: { ...from, handle: undefined }, chain }, now)}\n\nMerged.`
    assert.equal(mailWords(fyi)?.kind, "fyi")
    assert.equal(mailWords("Please look at the crash log."), undefined, "the person's own words are no Apex's")
    assert.equal(betweenTime(now, now).length > 0, true)
    assert.equal(betweenTime(now - 86_400_000, now), "Yest.")
    assert.equal(betweenStateWords({ state: "held", way: "out" }, now), "held · their device is off")
    assert.equal(betweenStateWords({ state: "owed", way: "in" }, now), "you owe an answer")
  }
  console.log("the line: a message from another Apex read back from its own header, for every kind")

  // ── Between Apexes, through the engine: an ask from one Apex to another on this device, owed, then answered.
  {
    const script: Script = (turn) => turn.text.includes("hold while") ? turn.world.hold(turn.conversation).then(() => "held") : turn.text.includes("rates.ts") ? "Yes: billing-db edits src/billing/rates.ts until PR #12 merges." : "ok"
    const world = new AgentsWorld({ root: join(root, "engine"), script })
    try {
      const billing = await world.apex("claude", "full", undefined, "Billing")
      const app = await world.apex("codex", "full", undefined, "App")
      const billingThread = world.store.journalPlacement(billing.conversation)!.thread
      const appThread = world.store.journalPlacement(app.conversation)!.thread
      // Billing made one on purpose, so its rail row counts what it holds.
      assert.ok(!("refused" in world.apexes.promote(billing.conversation, { name: "Billing", description: "Billing and invoices." }, "person")))
      world.say(billing.conversation, "hold while billing works")
      await until("billing at work", () => world.live.session(billing.conversation)?.status === "running")
      const sent = await world.agents.send(app.caller, { to: "apex:Billing", text: "Do you own src/billing/rates.ts? I need to change its rounding.", clientKey: "m1" })
      assert.ok(!("refused" in sent), JSON.stringify(sent))
      // A read: an Overview opening it is never asked who calls, which took ~100 ms a call on the socket.
      assert.equal(hostCallReplay("mako:apex-between"), "read", "Between Apexes changes nothing")
      const inbound = world.apexes.between(billingThread)
      assert.equal(inbound.length, 1)
      assert.deepEqual({ ...inbound[0]!, at: 0, key: "" }, { key: "", at: 0, way: "in", peer: "App", kind: "ask", state: "owed", conversation: inbound[0]!.conversation }, "Billing's list: an ask in from App, owed")
      // Its rail row counts it: one message from another Apex waiting for its turn, nothing owed yet, nothing queued.
      assert.deepEqual(world.apexes.list().find((apex) => apex.thread === billingThread)?.health, { waiting: 1, owes: 0, queued: 0 }, "Billing holds one")
      // The router, belonging and an Apex's briefing read the same entries without the health only a rail row shows.
      assert.deepEqual(world.apexes.entries(), world.apexes.list().map(({ health: _health, ...entry }) => entry), "entries are the list without its health")
      // The account's mail is one table for every Apex: a list reads it once, not once an Apex.
      const mailReads = { out: 0, sent: 0 }
      const { mailOut, mailSent } = world.store
      world.store.mailOut = () => {
        mailReads.out += 1
        return mailOut.call(world.store)
      }
      world.store.mailSent = (since) => {
        mailReads.sent += 1
        return mailSent.call(world.store, since)
      }
      world.apexes.list()
      world.store.mailOut = mailOut
      world.store.mailSent = mailSent
      assert.deepEqual(mailReads, { out: 1, sent: 1 }, "a list reads the account's mail once")
      const outbound = world.apexes.between(appThread)
      assert.deepEqual([outbound[0]!.way, outbound[0]!.peer, outbound[0]!.state], ["out", "Billing", "owed"], "App's list: the same ask out, waiting")
      world.release(billing.conversation)
      await world.settle()
      await until("the answer", () => world.apexes.between(appThread)[0]?.state === "answered")
      const answered = world.apexes.between(appThread)[0]!
      assert.ok(answered.answeredAt !== undefined && answered.answeredAt >= answered.at, "answered, and when")
      assert.equal(world.apexes.between(billingThread)[0]!.state, "answered", "both lists say it")
      assert.equal(world.apexes.list().find((apex) => apex.thread === billingThread)?.health, undefined, "answered: nothing held or owed")
    } finally {
      await world.close()
    }
  }
  console.log("Between Apexes: each side lists the message, owed then answered, and the row's counts follow")

  // ── Pause all: a turn at work stops, a message from another Apex waits paused, and Resume sends it on.
  {
    const script: Script = (turn) => turn.text.includes("hold while") ? turn.world.hold(turn.conversation).then(() => "held") : turn.text.includes("rates.ts") ? "Yes, it's mine." : "ok"
    const world = new AgentsWorld({ root: join(root, "pause"), script })
    try {
      const billing = await world.apex("claude", "full", undefined, "Billing")
      const app = await world.apex("codex", "full", undefined, "App")
      const appThread = world.store.journalPlacement(app.conversation)!.thread
      world.say(billing.conversation, "hold while billing works")
      await until("billing at work", () => world.live.session(billing.conversation)?.status === "running")
      assert.ok((await world.live.pauseAll()) >= 1)
      assert.deepEqual(world.live.pauseAllState() !== null, true, "it stands")
      await until("billing's turn stopped", () => !world.live.atWork(billing.conversation))
      const sent = await world.agents.send(app.caller, { to: "apex:Billing", text: "Do you own src/billing/rates.ts?", clientKey: "p1" })
      assert.ok(!("refused" in sent), JSON.stringify(sent))
      await world.settle()
      const waiting = () => world.live.held(billing.conversation)?.requests.find((request) => request.id === sent.request)
      assert.equal(waiting()?.pause, "stop", "the ask waits, paused: the mailbox keeps holding")
      assert.equal(world.live.atWork(billing.conversation), false, "nothing wakes Billing while paused")
      // The person's own message isn't held by it.
      assert.equal(world.live.resumeAll([app.conversation]), 0, "resuming another Apex leaves Billing's held")
      world.live.resumeAll()
      assert.equal(world.live.pauseAllState(), null)
      await world.settle()
      await until("the answer after Resume", () => world.apexes.between(appThread)[0]?.state === "answered")
    } finally {
      await world.close()
    }
  }
  console.log("Pause all: a turn at work stops, Apex mail waits paused, Resume sends it on")

  // ── A handoff on one device, and the person's Send it back: past the handback rule, once, and the header says so.
  {
    let handedOn: AgentsSendResult | undefined
    const script: Script = async (turn) => {
      if (turn.text.includes("hold while")) return turn.world.hold(turn.conversation).then(() => "held")
      // The Apex the task went back to tries to hand it straight on again: the person's to decide, not its own.
      if (turn.text.includes("sent back by the person")) {
        handedOn = await turn.world.agents.send(mobileCaller!, { to: "apex:Backend", kind: "handoff", text: "Still yours, I think.", clientKey: "again" })
        return "Taking it: I'll fix the widget's division."
      }
      return "ok"
    }
    let mobileCaller: AgentCaller | undefined
    const world = new AgentsWorld({ root: join(root, "send-back"), script })
    try {
      const backend = await world.apex("claude", "full", undefined, "Backend")
      const mobile = await world.apex("codex", "full", undefined, "Mobile")
      mobileCaller = mobile.caller
      const backendThread = world.store.journalPlacement(backend.conversation)!.thread
      const mobileThread = world.store.journalPlacement(mobile.conversation)!.thread
      world.say(backend.conversation, "hold while backend works")
      await until("backend at work", () => world.live.session(backend.conversation)?.status === "running")
      const sent = await world.agents.send(mobile.caller, { to: "apex:Backend", kind: "handoff", task: "github:acme/app#431", text: "/v2/orders returns 100× prices since #412: the widget divides by 100.", clientKey: "orders" })
      assert.ok(!("refused" in sent), JSON.stringify(sent))
      const out = world.apexes.between(mobileThread).find((row) => row.key === sent.request)!
      assert.deepEqual([out.way, out.peer, out.kind, out.state, out.task, out.conversation], ["out", "Backend", "handoff", "owed", "github:acme/app#431", backend.conversation], "the sender's row: its request is the line's key, and Open Backend opens Backend here")
      const queued = world.live.held(backend.conversation)!.requests.find((request) => request.id === sent.request)!
      assert.equal(queued.status, "queued")
      const read = mailWords(queued.text)
      assert.deepEqual(read && { ...read, body: read.body.slice(0, 16) }, { from: "Mobile", kind: "handoff", task: "github:acme/app#431", body: "/v2/orders retur" }, "a handoff on one device reads as the line, too")

      // An Apex can't hand it back; the person can.
      const refused = await world.agents.sendBack(mobile.conversation, sent.request)
      assert.ok("refused" in refused, "only the Apex it was handed to sends it back")
      const back = await world.agents.sendBack(backend.conversation, sent.request)
      assert.ok(!("refused" in back), JSON.stringify(back))
      assert.equal(back.to, "Mobile")
      assert.deepEqual(await world.agents.sendBack(backend.conversation, sent.request), { to: "Mobile", at: back.at, deduped: true }, "a repeat is the same send")
      assert.equal(world.live.held(backend.conversation)!.requests.find((request) => request.id === sent.request)?.status ?? "canceled", "canceled", "it leaves Backend's queue, since it hadn't started")
      await until("Mobile to take it back", () => world.prompts.some((prompt) => prompt.conversation === mobile.conversation && prompt.text.includes("sent back by the person")))
      const told = world.prompts.find((prompt) => prompt.conversation === mobile.conversation && prompt.text.includes("sent back by the person"))!.text
      assert.match(told, /\[mako · Apex "Backend" \(apex:[^)]+\) hands you a task · task github:acme\/app#431 · sent back by the person\]/, told)
      assert.match(told, /The person sent back the task you handed Backend: they decided it's yours/)
      assert.match(told, /\/v2\/orders returns 100× prices since #412/, "its own words go back with it")
      const words = mailWords(told.slice(told.indexOf("[mako · Apex")))
      assert.deepEqual([words?.from, words?.kind, words?.back], ["Backend", "handoff", true])
      world.release(backend.conversation)
      await world.settle()
      assert.ok(handedOn && "refused" in handedOn && handedOn.refused === "handback", `handing it straight on again is the person's call: ${JSON.stringify(handedOn)}`)
      assert.ok(!world.prompts.some((prompt) => prompt.conversation === backend.conversation && prompt.text.includes("Taking it")), "a task sent back owes no reply")
      const backendRow = world.apexes.between(backendThread).find((row) => row.key === sent.request)!
      assert.equal(backendRow.sentBack, back.at, "Backend's line says it went back, and when")
      assert.equal(backendRow.state, "delivered", "it's owed nothing now")
      assert.equal(world.apexes.list().find((apex) => apex.thread === backendThread)?.health?.owes ?? 0, 0, "Backend's rail row owes nothing for it")
      const mobileRows = world.apexes.between(mobileThread)
      assert.equal(mobileRows.find((row) => row.key === sent.request)?.sentBack, back.at, "Mobile's line says it came back")
      assert.deepEqual(mobileRows.filter((row) => row.back).map((row) => [row.way, row.peer, row.kind]), [["in", "Backend", "handoff"]])
    } finally {
      await world.close()
    }
  }
  console.log("Send it back: the person's decision passes the handback rule once, and the Apex's header says they sent it")
} finally {
  rmSync(root, { recursive: true, force: true })
}
