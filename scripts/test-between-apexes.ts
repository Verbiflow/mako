import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mailWords } from "@mako/host/contracts/apex-mail-words"
import { betweenStateWords, betweenTime } from "@mako/host/contracts/apexes"
import { mailHeader } from "@mako/host/conversations/apex-mail"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/**
 * What the surfaces read of the mail between Apexes: the recipient's transcript draws a message from another Apex as
 * one line (`mailWords`, read back from the very header its agent reads), and each Apex's Overview lists its messages
 * with the others for a week, which way, with whom, what kind and where each stands (`Apexes.between`).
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
      const inbound = world.apexes.between(billingThread)
      assert.equal(inbound.length, 1)
      assert.deepEqual({ ...inbound[0]!, at: 0, key: "" }, { key: "", at: 0, way: "in", peer: "App", kind: "ask", state: "owed", conversation: inbound[0]!.conversation }, "Billing's list: an ask in from App, owed")
      // Its rail row counts it: one message from another Apex waiting for its turn, nothing owed yet, nothing queued.
      assert.deepEqual(world.apexes.list().find((apex) => apex.thread === billingThread)?.health, { waiting: 1, owes: 0, queued: 0 }, "Billing holds one")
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
} finally {
  rmSync(root, { recursive: true, force: true })
}
