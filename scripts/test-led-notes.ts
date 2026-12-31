import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AgentsWorld, type Script } from "./lib/agents-world.ts"

/*
 * Notes files (PLAN.md, RULES.md, FIN-RULES.md) are an Apex's (`npm run test:apexes`). A Thread that starts leading Fins
 * now keeps none, and the tools say so. One that led Fins when builds kept notes for any lead (a real Mac had six such
 * folders) keeps what it wrote: read at its turns, kept up with the same tools, its Fins reading its FIN-RULES.md, and
 * Make this an Apex adopts them where they are. No empty files: no placeholder plan, no emptied layer's file, no
 * placement lock beside each.
 */

const root = mkdtempSync(join(tmpdir(), "mako-led-notes-"))
try {
  const texts = new Map<string, string[]>()
  const script: Script = async (turn) => {
    texts.set(turn.conversation, [...(texts.get(turn.conversation) ?? []), turn.text])
    return "ok"
  }
  const world = new AgentsWorld({ root, script })
  const lead = await world.apex("claude", "full")
  const thread = world.store.journalPlacement(lead.conversation)!.thread
  const folderOf = (thread: string) => join(root, "user", "apexes", thread)

  // The local reminder journal records a harness even when the Thread has no plan or rules.
  const journal = (conversation: string) => `.kept-${createHash("sha256").update(conversation).digest("hex")}.json`
  const local = journal(lead.conversation)
  const legacyFiles = [local, "FIN-RULES.md", "PLAN.md", "RULES.md"]

  // Leading Fins alone gives the Thread no Apex role or plan.
  const started = await world.agents.start(lead.caller, { brief: { objective: "Measure the Simulator baseline under load" }, harness: "codex", name: "baselines", clientKey: "b", cwd: world.root })
  assert.ok(!("refused" in started) && started.conversation)
  await world.settle(300)
  const assertOrdinary = (clientKey: string) => {
    assert.equal(world.store.apex(thread), undefined)
    assert.equal(world.apexes.keeperOf(thread), undefined)
    assert.deepEqual(world.apexes.turnLines(lead.conversation), [])
    assert.equal(world.apexes.standing(lead.conversation, new Set())["apex-role"], undefined)
    const result = world.apexes.planAct(lead.caller, { action: "write", text: "# Plan\n", clientKey })
    assert.ok("refused" in result && result.refused === "not-apex", JSON.stringify(result))
    assert.match(result.why, /an Apex keeps them\. apex promote makes this one an Apex, when the person asks\./)
    assert.deepEqual(readdirSync(folderOf(thread)), [local])
    assert.equal(world.apexes.carriedNotes(thread), undefined)
  }
  assertOrdinary("early")
  await world.restart()
  assertOrdinary("after-restart")

  // Notes an earlier build kept for it are still its own, read as the host opens.
  writeFileSync(join(folderOf(thread), "PLAN.md"), "# Baselines\n\n## Now\n\n- [ ] fin:baselines measure the Simulator baseline under load\n")
  await world.restart()
  const apexes = world.apexes
  assert.equal(apexes.keeperOf(thread)?.led, true)
  const standing = apexes.standing(lead.conversation, new Set())
  assert.match(standing["apex-role"]!, /^You lead Fins, and .+ kept notes files from before: read them with apex plan and apex rules/)
  assert.match(standing["apex-role"]!, /If the person makes this Thread an Apex, they become its own\./)
  assert.match(standing["apex-role"]!, /one dated line under "## Learned" in RULES\.md, never also as a rule above it/)
  assert.ok(!standing["apex-role"]!.includes("an Apex the person keeps"), "it isn't told it's an Apex")
  assert.equal(standing["apex-system"], undefined, "no peers briefing: that's an Apex's")
  assert.match(apexes.turnLines(lead.conversation).join("\n"), /fin:baselines measure the Simulator baseline under load/, "its plan heard whole at its turn")
  world.say(lead.conversation, "How is the baseline going?")
  await world.settle(300)
  assert.match(world.agents.ruleLines(lead.conversation)["apex-role"] ?? "", /kept notes files from before/, "the standing line is among those its note carries")

  const plan = "# Baselines\n\n## Now\n\n- [ ] fin:baselines measure the Simulator baseline under load\n\n## Waiting on you\n\n## Blocked\n\n## Decided\n\n## Files\n\n## Revisit\n"
  const wrote = apexes.planAct(lead.caller, { action: "write", text: plan, clientKey: "plan" })
  assert.ok(!("refused" in wrote), JSON.stringify(wrote))
  assert.equal(readFileSync(join(folderOf(thread), "PLAN.md"), "utf8"), plan)
  assert.match(apexes.turnLines(lead.conversation).join("\n"), /Your plan, .*PLAN\.md, is as you last read or wrote it/, "a plan it wrote itself is named, not sent again")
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

  // Its Fin reads FIN-RULES.md, without the Shiver words an Apex's Fin reads.
  const finLines = apexes.standing(started.conversation!, new Set())
  assert.match(Object.values(finLines).join("\n"), /Run one heavy suite or simulator at a time\./)
  assert.equal(finLines["apex-fin-role"], undefined)
  // The journal stays beside the legacy files. No placement lock remains.
  assert.deepEqual(readdirSync(folderOf(thread)).sort(), legacyFiles)

  // A Fin can keep a shared decision for its own Fins without gaining a plan or rules.
  const finThread = world.store.journalPlacement(started.conversation!)!.thread
  const fin = { conversation: started.conversation!, caller: world.caller(started.conversation!) }
  const sub = await world.agents.start(fin.caller, { brief: { objective: "Count the Simulator runtimes", packet: { decisions: ["Count only installed runtimes."] } }, harness: "claude", name: "runtimes", clientKey: "r", cwd: world.root })
  assert.ok(!("refused" in sub) && sub.conversation)
  await world.settle(300)
  assert.equal(apexes.keeperOf(finThread), undefined, "a shared decision grants no plan")
  assert.ok("refused" in apexes.planAct(fin.caller, { action: "write", text: "## Now\n", clientKey: "fin-plan" }))
  assert.match(Object.values(apexes.standing(fin.conversation, new Set())).join("\n"), /Run one heavy suite or simulator at a time\./, "it still follows its lead's Fin rules")
  assert.deepEqual(readdirSync(folderOf(finThread)).sort(), [journal(fin.conversation), "NOTES.md", "NOTES.md.lock"])
  const shared = apexes.carriedNotes(finThread)!
  assert.deepEqual(Object.keys(shared.files), ["NOTES.md"])
  assert.match(shared.files["NOTES.md"]!, /Count only installed runtimes/)
  assert.equal(shared.apex, undefined)

  // Learned stays last and holds only lessons. A real model folded its first correction into the file's first rule, so
  // the heading landed between that rule and the next two, which then read as lessons: they go back above it.
  const misplaced = "Use published figures for comparisons.\n\n## Learned\n- 2026-12-01: Run primary evaluations on Linux.\nUse the existing Fin thread when reviving work.\nPreserve phone isolation."
  const placed = "Use published figures for comparisons.\n\nUse the existing Fin thread when reviving work.\nPreserve phone isolation.\n\n## Learned\n- 2026-12-01: Run primary evaluations on Linux.\n"
  assert.ok(!("refused" in apexes.rulesAct(lead.caller, { action: "write", layer: "apex", text: misplaced, clientKey: "misplaced" })))
  assert.equal(readFileSync(join(folderOf(thread), "RULES.md"), "utf8"), placed)
  writeFileSync(join(folderOf(thread), "RULES.md"), `${misplaced}\n`)

  // What earlier builds left goes once, at the host's start: placement locks, empty files, an untouched seeded plan,
  // and a Learned section holding rules.
  writeFileSync(join(folderOf(thread), "PLAN.md.mako-place-lock"), "")
  writeFileSync(join(folderOf(thread), "RULES.md.mako-place-lock"), "")
  apexes.migrate()
  assert.deepEqual(readdirSync(folderOf(thread)).sort(), legacyFiles)
  assert.equal(readFileSync(join(folderOf(thread), "RULES.md"), "utf8"), placed)

  // A move carries the notes and the Apex's profile (`carriedNotes`), and where it lands they are its notes (`adoptNotes`):
  // on a machine that had neither, its plan is heard whole at its next turn and it is the same Apex.
  assert.ok(!("refused" in apexes.promote(lead.conversation, { name: "Baselines" }, "person")))
  assert.equal(apexes.keeperOf(thread)?.led, false, "Make this an Apex adopts its notes where they are")
  assert.equal(readFileSync(join(folderOf(thread), "RULES.md"), "utf8"), placed, "and keeps what it wrote")
  const carried = apexes.carriedNotes(thread)!
  assert.deepEqual(Object.keys(carried.files).sort(), ["FIN-RULES.md", "PLAN.md", "RULES.md"])
  const before = Object.fromEntries(Object.keys(carried.files).map((name) => [name, readFileSync(join(folderOf(thread), name), "utf8")]))
  rmSync(folderOf(thread), { recursive: true })
  world.store.dropApex(thread)
  apexes.turnLines(lead.conversation)
  apexes.adoptNotes(thread, carried)
  assert.deepEqual(Object.fromEntries(readdirSync(folderOf(thread)).sort().map((name) => [name, readFileSync(join(folderOf(thread), name), "utf8")])), before, "its notes as they left, and nothing beside them")
  assert.equal(world.store.apex(thread)?.name, "Baselines", "the same Apex")
  assert.match(apexes.turnLines(lead.conversation).join("\n"), /fin:baselines measure the Simulator baseline under load/, "its plan heard whole where it landed")
  // A Thread of a public API run's tree carries its binding, and the host it lands on keeps it on that Thread.
  const bound = { key: "key-1", name: "CI", places: ["cloud"] }
  world.store.keepApiRun(thread, bound)
  assert.deepEqual(apexes.carriedNotes(thread)?.apiRun, bound)
  const landed = "5d1f3c2a-0000-4000-8000-00000000a1a1"
  apexes.adoptNotes(landed, { files: {}, apiRun: bound })
  assert.deepEqual(world.store.apiRun(landed), bound, "bound where it landed")
  // The way back carries files alone; one the other side emptied is gone here too.
  apexes.adoptNotes(thread, { files: { "PLAN.md": carried.files["PLAN.md"]! } })
  assert.deepEqual(readdirSync(folderOf(thread)), ["PLAN.md"])

  await world.restart()
  assert.deepEqual(world.apexes.carriedNotes(finThread), { ...shared, apiRun: bound })
  assert.equal(world.apexes.keeperOf(finThread), undefined)
  assert.equal(world.store.apex(finThread), undefined)
  const denied = world.apexes.planAct(fin.caller, { action: "write", text: "## Now\n", clientKey: "fin-restart" })
  assert.ok("refused" in denied && denied.refused === "not-apex", JSON.stringify(denied))
  await world.close()
  console.log("led Thread notes: no Apex plan or role from leading alone; an earlier build's read, kept up and adopted by Make this an Apex; no empty files: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
