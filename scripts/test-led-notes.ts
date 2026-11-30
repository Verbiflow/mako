import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * A Thread that leads Fins keeps notes files from its first Fin (`npm run test:apexes`), without being made an Apex:
 * the person's coordinating Threads on a real Mac led 139, 65, 16 and 15 Fins and none was ever promoted, so none kept
 * a plan or rules. Before its first Fin it keeps none and the tools say so; from it, its turns are told to write
 * PLAN.md from its roster and read it back, it keeps RULES.md and FIN-RULES.md with rules_write and rules_edit, and its
 * Fins read FIN-RULES.md. Only a top-level Thread: a Fin that starts Fins of its own has its Apex's notes.
 */

const root = mkdtempSync(join(tmpdir(), "mako-led-notes-"))
try {
  const texts = new Map<string, string[]>()
  const script: Script = async (turn) => {
    texts.set(turn.conversation, [...(texts.get(turn.conversation) ?? []), turn.text])
    return "ok"
  }
  const world = new AgentsWorld({ root, script, ledNotes: true })
  const lead = await world.apex("claude", "full")
  const apexes = world.apexes
  const thread = world.store.journalPlacement(lead.conversation)!.thread

  // No Fin yet: a plain Thread, nothing kept, and the tools say why.
  assert.equal(apexes.keeperOf(thread), undefined)
  assert.deepEqual(apexes.turnLines(lead.conversation), [])
  const early = apexes.planAct(lead.caller, { action: "write", text: "# Plan\n", clientKey: "early" })
  assert.ok("refused" in early && /from its first Fin/.test(early.why), JSON.stringify(early))

  const started = await world.agents.start(lead.caller, { brief: { objective: "Measure the Simulator baseline under load" }, harness: "codex", name: "baselines", clientKey: "b", cwd: world.root })
  assert.ok(!("refused" in started) && started.conversation)
  await world.settle(300)

  // Its first Fin: it keeps notes, and is told so in its standing lines and its turn's.
  assert.equal(apexes.keeperOf(thread)?.led, true)
  const standing = apexes.standing(lead.conversation, new Set())
  assert.match(standing["apex-role"]!, /^You lead Fins, so Mako keeps notes files for .+ as it does for an Apex/)
  assert.match(standing["apex-role"]!, /Your files are your memory across turns and sessions/)
  assert.match(standing["apex-role"]!, /one dated line under "## Learned" in RULES\.md, never also as a rule above it/)
  assert.match(standing["apex-role"]!, /apex rules_edit/)
  assert.ok(!standing["apex-role"]!.includes("an Apex the person keeps"), "it isn't told it's a deliberate Apex")
  assert.equal(standing["apex-system"], undefined, "no peers briefing: that's a deliberate Apex's")
  const first = apexes.turnLines(lead.conversation)
  assert.equal(first.length, 1)
  assert.match(first[0]!, /^You lead Fins now, so Mako keeps a plan and rules for this Thread; both are empty\. Before the task, write your plan \(apex plan_write\): Now with each Fin at work as "- \[ \] fin:<name> what it does"/)

  // End to end: its next turn's words carry them.
  world.say(lead.conversation, "How is the baseline going?")
  await world.settle(300)
  const heard = texts.get(lead.conversation)!.at(-1)!
  assert.match(world.agents.ruleLines(lead.conversation)["apex-role"] ?? "", /You lead Fins, so Mako keeps notes files/, "the standing line is among those its note carries")
  assert.match(heard, /both are empty\. Before the task, write your plan/, "and the first-turn line")

  // It writes its plan from its roster: read back at the next turn's start, the first-turn line gone.
  const plan = "# Baselines\n\n## Now\n\n- [ ] fin:baselines measure the Simulator baseline under load\n\n## Waiting on you\n\n## Blocked\n\n## Decided\n\n## Files\n\n## Revisit\n"
  const wrote = apexes.planAct(lead.caller, { action: "write", text: plan, clientKey: "plan" })
  assert.ok(!("refused" in wrote), JSON.stringify(wrote))
  assert.equal(readFileSync(join(root, "user", "apexes", thread, "PLAN.md"), "utf8"), plan)
  const next = apexes.turnLines(lead.conversation)
  assert.ok(!next.some((line) => line.includes("both are empty")), "once it wrote them, it isn't told again")
  assert.match(next.join("\n"), /Your plan, .*PLAN\.md, is as you last read or wrote it/, "a plan it wrote itself is named, not sent again")
  assert.match(apexes.turnLines(lead.conversation, true).join("\n"), /fin:baselines measure the Simulator baseline under load/, "its plan opens a turn whose transcript lost it")

  // Its rules: written whole, then a correction folded in place with rules_edit, in one place only.
  const rules = (text: string) => apexes.rulesAct(lead.caller, { action: "write", layer: "apex", text, clientKey: `r-${text.length}` })
  assert.ok(!("refused" in rules("- Measure under the load rule.\n\n## Learned\n\n- 2026-11-28: Open pull requests as drafts.")))
  const folded = apexes.rulesAct(lead.caller, { action: "edit", layer: "apex", old: "- 2026-11-28: Open pull requests as drafts.", new: "- 2026-11-29: Open pull requests ready for review, never as drafts.", clientKey: "fold" })
  assert.deepEqual(folded, { outcome: "edited", layer: "apex", replacements: 1, chars: "- Measure under the load rule.\n\n## Learned\n\n- 2026-11-29: Open pull requests ready for review, never as drafts.".length })
  assert.equal(readFileSync(join(root, "user", "apexes", thread, "RULES.md"), "utf8"), "- Measure under the load rule.\n\n## Learned\n\n- 2026-11-29: Open pull requests ready for review, never as drafts.\n")
  const missing = apexes.rulesAct(lead.caller, { action: "edit", layer: "apex", old: "no such line", new: "x", clientKey: "miss" })
  assert.ok("refused" in missing && /read it again with apex rules/.test(missing.why))
  const noOld = apexes.rulesAct(lead.caller, { action: "edit", layer: "fins", clientKey: "no-old" })
  assert.ok("refused" in noOld && /rules_edit needs old/.test(noOld.why))
  // Through the apex tool's own action, as an agent calls it.
  assert.ok(!("refused" in apexes.rulesAct(lead.caller, { action: "write", layer: "fins", text: "Run one heavy suite at a time.", clientKey: "fins" })))
  const viaTool = await apexes.act(lead.caller, { action: "rules_edit", layer: "fins", old: "one heavy suite", new: "one heavy suite or simulator", clientKey: "tool-edit" })
  assert.equal("outcome" in viaTool && viaTool.outcome, "edited", JSON.stringify(viaTool))

  // Its Fin reads FIN-RULES.md, without the Shiver words a deliberate Apex's Fin reads.
  const finLines = apexes.standing(started.conversation!, new Set())
  assert.match(Object.values(finLines).join("\n"), /Run one heavy suite or simulator at a time\./)
  assert.equal(finLines["apex-fin-role"], undefined)
  // A Fin that starts a Fin of its own keeps no notes of its own: its Apex's are the ones.
  const finThread = world.store.journalPlacement(started.conversation!)!.thread
  assert.equal(apexes.keeperOf(finThread), undefined)

  await world.close()
  console.log("led Thread notes: kept from its first Fin, written from its roster, rules folded with rules_edit: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
