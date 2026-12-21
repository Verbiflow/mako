import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WAKE_COALESCE_MS } from "@mako/host/conversations/agent-wakes"
import { AgentsWorld, STARTABLE } from "./lib/agents-world.ts"

/*
 * A turn wait and the news it waits for are one turn of the Apex (`npm run test:agents-wake`). A failure or a question a
 * wait ended with went ahead of that wait's note, which then woke the Apex again to say the same: each of 24 such reports
 * of one week, 2026-12-20. It still goes at once, with the note queued in the same step, and is never held for the other
 * Fins. A wait on all of several Fins isn't woken by the first, through a restart or a crash too.
 */
const root = mkdtempSync(join(tmpdir(), "mako-agents-waited-"))
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(what: string, done: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await delay(10)
  }
}

function spoken(text: string): string {
  return text.replace(/^<mako-local-control>[\s\S]*?<\/mako-local-control>\n\n/, "")
}

type Said = Parameters<AgentsWorld["agents"]["report"]>[1]
const asks = { question: "Main or next?", options: [{ label: "Main" }, { label: "Next" }] }
const reports = {
  failed: { status: "failed", summary: "The build broke." },
  blocked: { status: "blocked", summary: "No branch to use.", ...asks },
  question: { status: "needs-input", summary: "The branch isn't named.", ...asks },
  decision: { status: "done", summary: "Ready to land.", decides: "apex", ...asks },
  done: { status: "done", summary: "All checked." },
} satisfies Record<string, Omit<Said, "clientKey">>

/** An Apex with three Fins, each at work until `finish` lets it report, as done unless told otherwise. */
async function open(name: string, holdMs = 60_000, harness = "codex") {
  const fins = new Map<string, string>()
  const say = new Map<string, Omit<Said, "clientKey">>()
  const w = new AgentsWorld({
    root: join(root, name),
    holdMs,
    // As Cursor's own driver says: a message cuts its running command short, so its Apex hears its Fins at its turn's end.
    steering: { cursor: { lands: "interrupt", answersOnEnd: true } },
    script: async (turn) => {
      if (turn.text.includes("Think it through.")) return turn.world.hold(turn.conversation).then(() => "Thought.")
      const fin = /You're fin:(\w+),/.exec(turn.text)?.[1] ?? [...fins].find(([, conversation]) => conversation === turn.conversation)?.[0]
      if (!fin) return "ok"
      fins.set(fin, turn.conversation)
      await turn.world.hold(turn.conversation)
      const told = await turn.world.agents.report(turn.caller, { ...(say.get(fin) ?? { status: "done", summary: `${fin} checked its part.` }), clientKey: "r" })
      assert.ok(!("refused" in told), JSON.stringify(told))
      return "Reported."
    },
  })
  const apex = await w.apex(harness)
  for (const fin of ["a", "b", "c"]) assert.ok(!("refused" in await w.agents.start(apex.caller, { brief: { objective: `Check part ${fin}` }, harness: "claude", name: fin, clientKey: fin, cwd: w.root })))
  await until(`${name}: every Fin at work`, () => fins.size === 3 && [...fins.values()].every((conversation) => w.live.session(conversation)?.status === "running"))
  const turns = () => w.prompts.filter((prompt) => prompt.conversation === apex.conversation).map((prompt) => ({ at: prompt.at, text: spoken(prompt.text) }))
  const finish = (fin: string, said?: Omit<Said, "clientKey">) => {
    if (said) say.set(fin, said)
    w.release(fins.get(fin)!)
    return Date.now()
  }
  const wait = async (on: string[], returnWhen: "any" | "all") => {
    const armed = await w.agents.turnWait(apex.caller, { on: on.map((fin) => ({ fin })), returnWhen, description: `Waiting for ${on.join(" and ")}`, clientKey: on.join() })
    assert.ok("outcome" in armed && armed.outcome === "armed", JSON.stringify(armed))
    return armed.wait
  }
  const held = () => (w.live.held(apex.conversation)?.requests ?? []).filter((request) => request.digest && request.status === "held" && request.wake?.since !== undefined)
  /** Past the window a digest or a note could still come in, with the Apex idle. */
  const quiet = async () => {
    await delay(WAKE_COALESCE_MS + 500)
    await until(`${name}: the Apex idle`, () => w.live.session(apex.conversation)?.status !== "running")
  }
  /** Its turn, which the last host's end cut, running again in this one. */
  const resumed = (fin: string, since: number) => until(`${name}: ${fin} back at work`, () => w.prompts.some((prompt) => prompt.conversation === fins.get(fin) && prompt.at >= since))
  return { w, apex, resumed, turns, finish, wait, held, quiet }
}

const latencies: string[] = []

/** The wait's news comes while the Apex is idle and nothing is held. */
async function alone(what: string, said: Omit<Said, "clientKey">): Promise<void> {
  const f = await open(`one-turn-${what}`)
  try {
    const before = f.turns().length
    await f.wait(["a"], "any")
    const at = f.finish("a", said)
    await until(`${what}: the Apex's turn`, () => f.turns().length > before, 3_000)
    const took = f.turns()[before]!.at - at
    latencies.push(`${what} ${took} ms`)
    assert.ok(took < 1_000, `${what}: at once: ${took} ms`)
    await f.quiet()
    const heard = f.turns().slice(before)
    assert.equal(heard.length, 1, `${what}: the wait's end and its news are one turn:\n${heard.map((turn) => turn.text).join("\n---\n")}`)
    assert.ok(heard[0]!.text.includes(said.summary), `${what}: with what it said`)
    assert.match(heard[0]!.text, /Waiting for a/, `${what}: and the wait it ended`)
    assert.equal(f.w.store.undeliveredReports().length, 0)
  } finally {
    await f.w.close()
  }
}

/** The news that ends an all-wait comes while its other result is held: both go with the note, in one turn. */
async function joiningHeld(what: string, said: Omit<Said, "clientKey">): Promise<void> {
  const f = await open(`one-turn-held-${what}`)
  try {
    const first = f.turns().length
    f.finish("a")
    await until(`${what}: the first result's turn`, () => f.turns().length === first + 1)
    await until(`${what}: that turn's end`, () => f.w.live.session(f.apex.conversation)?.status !== "running")
    await f.wait(["b", "c"], "all")
    f.finish("b")
    await until(`${what}: the second result held`, () => f.held().length === 1)
    const at = f.finish("c", said)
    await until(`${what}: the Apex's turn on both`, () => f.turns().length > first + 1, 3_000)
    const took = f.turns()[first + 1]!.at - at
    assert.ok(took < 1_000, `${what}, joining a held result: at once: ${took} ms`)
    await f.quiet()
    const heard = f.turns().slice(first + 1)
    assert.equal(heard.length, 1, `${what}, joining a held result: one turn:\n${heard.map((turn) => turn.text).join("\n---\n")}`)
    for (const words of ["b checked its part.", said.summary, "Waiting for b and c"]) assert.ok(heard[0]!.text.includes(words), `${what}: carries "${words}"`)
  } finally {
    await f.w.close()
  }
}

/**
 * A wait on all of them: the first isn't what the Apex goes on with, so it is held though nothing woke the Apex before
 * it, and the last one's turn says all of it once.
 */
async function allWait(how: "running" | "restart" | "crashed"): Promise<void> {
  const f = await open(`all-wait-${how}`, 20_000)
  try {
    const before = f.turns().length
    await f.wait(["a", "b"], "all")
    f.finish("a")
    await until(`${how}: the first of the all-wait held`, () => f.held().length === 1)
    const kept = f.held()[0]!
    assert.equal(kept.wake!.at! - kept.wake!.since!, 20_000, "until the hold's own limit, no longer")
    const ended = Date.now()
    if (how !== "running") {
      await f.w[how]()
      const read = f.w.live.snapshot(f.apex.conversation)!.requests.find((request) => request.id === kept.id)!
      assert.deepEqual([read.status, read.wake], ["held", kept.wake], `${how}: still held, until the same time`)
    }
    assert.equal(f.turns().slice(before).filter((turn) => turn.text.includes("a checked its part.")).length, 0, `${how}: the first woke nobody`)
    if (how !== "running") await f.resumed("b", ended)
    f.finish("b")
    await until(`${how}: both heard`, () => f.turns().slice(before).some((turn) => turn.text.includes("b checked its part.")), 15_000)
    if (how !== "running") await f.resumed("c", ended)
    f.finish("c")
    await f.w.settle(2_600, 30_000)
    const heard = f.turns().slice(before)
    for (const fin of ["a", "b", "c"]) assert.equal(heard.filter((turn) => turn.text.includes(`${fin} checked its part.`)).length, 1, `${how}: ${fin}'s result is heard once`)
    const both = heard.find((turn) => turn.text.includes("a checked its part."))!
    assert.ok(both.text.includes("b checked its part."), `${how}: the all-wait's two results are one turn`)
    assert.equal(f.w.store.undeliveredReports().length, 0, `${how}: nothing left unheard`)
  } finally {
    await f.w.close()
  }
}

/**
 * The first of an all-wait fails or leaves the Apex something to do: that goes at once, however many others it still
 * waits for, and the wait stays armed for them.
 */
async function allWaitNow(what: string, said: Omit<Said, "clientKey">): Promise<void> {
  const f = await open(`all-wait-now-${what}`)
  try {
    const before = f.turns().length
    await f.wait(["a", "b"], "all")
    const at = f.finish("a", said)
    await until(what, () => f.turns().length > before, 3_000)
    assert.ok(f.turns()[before]!.at - at < 1_000, `at once: ${f.turns()[before]!.at - at} ms`)
    assert.ok(f.turns()[before]!.text.includes(said.summary))
    f.finish("b")
    await until(`${what}: the rest of the wait`, () => f.turns().slice(before).some((turn) => turn.text.includes("Waiting for a and b") && turn.text.includes("b checked its part.")), 5_000)
    assert.equal(f.turns().slice(before).length, 2, `${what}: one turn for it, one for the rest`)
  } finally {
    await f.w.close()
  }
}

/**
 * A result to act on reaches an Apex on any harness at once while it's idle, and as its next turn the moment a turn of
 * its own ends, with other Fins still at work, whole and with what settles its action; whether the harness takes a message mid-turn changes neither.
 */
async function onHarness(harness: string): Promise<string> {
  const f = await open(`on-${harness}`, 60_000, harness)
  try {
    const next = async (fin: string, since: number) => {
      const words = `${fin} is ready to land.`
      await until(`${harness}: ${words}`, () => f.turns().some((turn) => turn.text.includes(words)), 5_000)
      return f.turns().find((turn) => turn.text.includes(words))!.at - since
    }
    const ready = (fin: string) => ({ status: "done" as const, summary: `${fin} is ready to land.\n\nIts last paragraph.`, action: "Merge it.", followUp: { ref: "acme/app#7", version: fin } })
    const idle = await next("a", f.finish("a", ready("a")))
    await f.quiet()
    f.w.say(f.apex.conversation, "Think it through.")
    await until(`${harness}: its own turn`, () => f.turns().some((turn) => turn.text.includes("Think it through.")))
    const during = f.turns().length
    f.finish("b", ready("b"))
    await delay(500)
    assert.equal(f.turns().length, during, `${harness}: left to think`)
    f.w.release(f.apex.conversation)
    const after = await next("b", Date.now())
    await f.quiet()
    for (const fin of ["a", "b"]) {
      const heard = f.turns().filter((turn) => turn.text.includes(`${fin} is ready to land.`))
      assert.equal(heard.length, 1, `${harness}: ${fin} heard once`)
      assert.match(heard[0]!.text, /\n {4}Its last paragraph\.\n/, `${harness}: its whole report`)
      assert.ok(heard[0]!.text.includes(`"version":1,"target":{"ref":"acme/app#7","version":"${fin}"},"disposition":{"kind":"resolve",`), `${harness}: and what settles its action`)
    }
    assert.ok(idle < 1_000 && after < 1_000, `${harness}: idle ${idle} ms, after its turn ${after} ms`)
    return `${harness} ${idle}/${after} ms`
  } finally {
    await f.w.close()
  }
}

try {
  const harnesses = await Promise.all(STARTABLE.map(onHarness))
  console.log(`agents waited: a result to act on, to an idle Apex / after its own turn: ${harnesses.join(", ")}`)
  await Promise.all(Object.entries(reports).map(([what, said]) => alone(what, said)))
  await Promise.all(Object.entries(reports).map(([what, said]) => joiningHeld(what, said)))
  await Promise.all([allWait("running"), allWait("restart"), allWait("crashed"),
    allWaitNow("failure", reports.failed),
    allWaitNow("action", { status: "done", summary: "Ready to land.", action: "Merge it.", followUp: { ref: "acme/app#7", version: "head-1" } }),
    allWaitNow("commit", { status: "done", summary: "Fixed it.", artifacts: [{ kind: "commit", ref: "1a2b3c4" }] })])
  console.log(`agents waited: a wait and the news that ends it are one turn (${latencies.join(", ")}); an all-wait's results are one turn, held through a restart and a crash`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
