import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readFinReports, withoutFinReports } from "@mako/host/contracts/fin-reports"
import { FROM_AGENTS } from "@mako/host/conversations/agent-wakes"
import { AgentsWorld } from "./lib/agents-world.ts"

/*
 * What a lead's harness hears of its Fins' reports (`npm run test:wake-words`): the wake's words, whole, and never the
 * reports' block, which is the person's cards of them. The journal keeps the block, so the desk draws each report as
 * its card. Both a wake that starts the lead's turn and one steered into a turn it runs are sent without it.
 */

const SUMMARY = "There are 12 files."
const QUESTION = "Which folder should the count cover?"

async function until(what: string, done: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

// The block alone goes, wherever it sits: at the end, or folded into the middle of another message's words.
{
  const card = { report: "report:a", fin: "f", name: "count", status: "done", line: SUMMARY }
  const block = `\n\n<mako-reports>\n${JSON.stringify({ version: 1, reports: [card] })}\n</mako-reports>`
  assert.equal(withoutFinReports(`${FROM_AGENTS}\nwords${block}`), `${FROM_AGENTS}\nwords`)
  assert.equal(withoutFinReports(`person's words\n\n---${block}\n\nmore`), "person's words\n\n---\n\nmore")
  // Something that only looks like a block, which the person may have pasted, stays as written.
  const pasted = "see\n\n<mako-reports>\nnot json\n</mako-reports>"
  assert.equal(withoutFinReports(pasted), pasted)
  assert.equal(withoutFinReports("no block"), "no block")
}

async function run(root: string, options: { apex: string; busy: boolean }): Promise<void> {
  const reported = new Set<string>()
  const world = new AgentsWorld({
    root,
    script: async (turn) => {
      if (turn.text === "go") {
        for (const name of ["count", "ask"]) {
          const answer = await turn.world.agents.start(turn.caller, { brief: { objective: `Bench ${name}` }, name, harness: "codex", clientKey: name, cwd: root })
          assert.ok(!("refused" in answer), JSON.stringify(answer))
        }
        if (options.busy) await turn.world.hold(turn.conversation)
        return "Noted."
      }
      // Only a Fin's brief starts its work; whatever else the lead hears, it goes on.
      if (!turn.text.includes("You're fin:")) return "Going on."
      const asks = turn.text.includes("Bench ask")
      const told = await turn.world.agents.report(turn.caller, asks
        ? { status: "blocked", summary: "The count needs a folder I can't read.", question: QUESTION, options: [{ label: "src" }, { label: "docs" }], recommended: 0, clientKey: "r" }
        : { status: "done", summary: SUMMARY, artifacts: [{ kind: "pull-request", ref: "https://github.com/example/app/pull/7" }], clientKey: "r" })
      assert.ok(!("refused" in told), JSON.stringify(told))
      reported.add(asks ? "ask" : "count")
      return "Reported."
    },
  })
  try {
    const apex = await world.apex(options.apex)
    world.say(apex.conversation, "go")
    await until("both reports", () => reported.size === 2)
    const heard = () => [
      ...world.prompts.filter((prompt) => prompt.conversation === apex.conversation && prompt.text.includes(FROM_AGENTS)).map((prompt) => prompt.text),
      ...world.steers.filter((steer) => steer.conversation === apex.conversation && steer.text.includes(FROM_AGENTS)).map((steer) => steer.text),
    ]
    // At work, the lead takes the question into its turn at once; the result waits for that turn's end.
    if (options.busy) {
      await until("the question steered in", () => world.steers.some((steer) => steer.conversation === apex.conversation && steer.text.includes(QUESTION)))
      world.release(apex.conversation)
    }
    await until("the lead hearing both", () => heard().join("\n").includes(SUMMARY) && heard().join("\n").includes(QUESTION))
    await world.settle()
    const words = heard().join("\n")
    assert.ok(!words.includes("<mako-reports>"), `the harness was sent the reports' block:\n${words}`)
    // Each report whole in the words: the one-paragraph result on its line, the question, its options, and the ask's ID.
    assert.ok(words.includes(`done: ${SUMMARY}`), words)
    assert.ok(words.includes("https://github.com/example/app/pull/7"), words)
    assert.ok(words.includes("options: src (recommended) · docs"), words)
    const asked = world.store.edges().all.find((edge) => edge.name === "ask")!
    const askId = world.store.reportsOf(asked.child).find((report) => report.status === "blocked")!.id
    assert.ok(words.includes(`ask: ${askId}`), words)
    // The journal keeps the cards for the person, and a steer shows them as it was taken.
    const requests = world.live.held(apex.conversation)?.requests ?? []
    const shown = world.steers.filter((steer) => steer.conversation === apex.conversation).map((steer) => steer.shown ?? steer.text)
    const cards = [...requests.map((request) => request.text), ...shown].flatMap((text) => readFinReports(text).reports)
    assert.deepEqual(new Set(cards.map((card) => card.name)), new Set(["count", "ask"]), JSON.stringify(requests.map((request) => request.text)))
  } finally {
    await world.close()
  }
}

const root = mkdtempSync(join(tmpdir(), "mako-wake-words-"))
try {
  await run(join(root, "idle"), { apex: "codex", busy: false })
  // A Claude Code lead at work takes a blocked Fin's news into its running turn: the steer goes without the block too.
  await run(join(root, "busy"), { apex: "claude", busy: true })
  console.log("wake words: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
