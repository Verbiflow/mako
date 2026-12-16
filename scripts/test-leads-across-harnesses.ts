import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ORCHESTRATION_INSTRUCTIONS } from "@mako/host/contracts/agent-tools"
import { FROM_AGENTS, fromAgent, LEAD_BRIEF, YOUR_LEAD } from "@mako/host/contracts/children"
import { codexRoutingConfig } from "@mako/host/harnesses/codex/routing"
import { layerOf, spawnsRemoved } from "@mako/host/harnesses/mako-layer"
import { launchRouting } from "@mako/host/conversations/live-runtime"
import { AgentsWorld } from "./lib/agents-world.ts"

/*
 * Leading Fins is any Thread's, across harnesses (`npm run test:orch-comms`): an ordinary Claude Thread, never made an
 * Apex, starts Codex, Grok and Antigravity Fins in one turn; the Codex one, started as a lead, starts Claude and Cursor
 * Fins of its own. Each lead's roster names its Fins on their harnesses, their reports come back as digests to the
 * Thread that started them, and neither lead is ever called an Apex: it isn't listed as one, its words say it leads,
 * and only the person's Apexes are peers. Its harness's own subagent tools stay refused all along (#1588).
 */
const root = mkdtempSync(join(tmpdir(), "mako-leads-across-"))
try {
  const world = new AgentsWorld({ root, script: (turn) => (turn.text.includes(FROM_AGENTS) ? "Noted." : `Done on ${turn.harness}.`) })
  const thread = await world.apex("claude", "auto", undefined, "Release prep")
  const threadId = world.store.journalPlacement(thread.conversation)!.thread

  // An ordinary Thread: not an Apex, no Fins yet, and its harness's own spawning switched off as it launches.
  assert.equal(world.agents.isMadeApex(threadId), false)
  assert.equal(world.agents.leadsFins(thread.conversation), false)
  assert.equal(world.agents.toolRole(thread.conversation), "thread")
  const computer = { computerUrl: "http://127.0.0.1:1/computer", token: "t" }
  const computerOnly = launchRouting({ agents: () => world.agents }, thread.conversation, computer)
  assert.equal(computerOnly, undefined, "a computer grant alone offers no agents_start to replace native agents")
  assert.deepEqual(codexRoutingConfig(thread.conversation, computerOnly), {})
  const routing = launchRouting({ agents: () => world.agents }, thread.conversation, { ...computer, makoUrl: "http://127.0.0.1:1/mako" })
  assert.equal(routing?.().role, "thread")
  assert.equal(spawnsRemoved(layerOf({ nativeRouting: routing }), "claude", "a switch", thread.conversation), true, "an ordinary Thread's own subagent tools are refused")
  assert.deepEqual(codexRoutingConfig(thread.conversation, routing), { "agents.enabled": false, "features.multi_agent_v2": false })

  // Three harnesses at once, from one turn of a Claude Thread; the Codex Fin as a lead.
  const start = async (caller: typeof thread.caller, name: string, harness: string, role?: "lead") => {
    const started = await world.agents.start(caller, { brief: { objective: `Prove the release build (${name}).` }, harness, name, clientKey: name, cwd: world.root, ...(role && { role }) })
    assert.ok(!("refused" in started) && started.conversation, `${harness}: ${JSON.stringify(started)}`)
    return started.conversation!
  }
  const codex = await start(thread.caller, "api", "codex", "lead")
  await start(thread.caller, "docs", "grok")
  await start(thread.caller, "ui", "antigravity")
  const lead = world.caller(codex)
  await start(lead, "compat", "claude")
  await start(lead, "lint", "cursor")
  await world.settle()

  // Each roster: its own Fins, on their harnesses, ended done.
  const harnessOf = new Map<string, string | undefined>(world.store.edges().all.map((edge) => [edge.child, edge.asked.harness]))
  const roster = (conversation: string) => world.agents.roster(conversation).map((agent) => `${agent.child?.name}:${harnessOf.get(agent.child!.thread)}:${agent.child?.state?.kind}`).sort()
  assert.deepEqual(roster(thread.conversation), ["api:codex:ended", "docs:grok:ended", "ui:antigravity:ended"])
  assert.deepEqual(roster(codex), ["compat:claude:ended", "lint:cursor:ended"], "the lead Fin's own, on two more harnesses")
  const listed = await world.agents.list(thread.caller, { scope: "tree" })
  assert.ok("children" in listed, JSON.stringify(listed))
  assert.deepEqual(listed.children.map((child) => `${child.under ?? "-"}/${child.name}:${child.harness}`).sort(), ["-/api:codex", "-/docs:grok", "-/ui:antigravity", "api/compat:claude", "api/lint:cursor"])

  // Both lead their Fins; neither is an Apex.
  assert.equal(world.agents.leadsFins(thread.conversation), true)
  assert.equal(world.agents.toolRole(thread.conversation), "lead")
  assert.equal(world.agents.toolRole(codex), "fin-lead")
  assert.equal(world.agents.isMadeApex(threadId), false)
  assert.equal(routing?.().role, "lead", "a Thread that leads still has its own subagent tools refused")
  assert.equal(spawnsRemoved(layerOf({ nativeRouting: routing }), "claude", "a switch", thread.conversation), true)

  // Reports come back as digests: the Thread hears its three, the lead Fin its two, and nobody's words call either an Apex.
  const heard = (conversation: string) => world.prompts.filter((prompt) => prompt.conversation === conversation && prompt.text.startsWith(FROM_AGENTS)).map((prompt) => prompt.text).join("\n")
  for (const name of ["api", "docs", "ui"]) assert.match(heard(thread.conversation), new RegExp(`"${name}" \\(\\w+\\) done: Done on`), `the Thread's digest carries ${name}`)
  for (const name of ["compat", "lint"]) assert.match(heard(codex), new RegExp(`"${name}" \\(\\w+\\) done: Done on`), `the lead Fin's digest carries ${name}`)
  assert.ok(!/"(compat|lint)"/.test(heard(thread.conversation)), "a lead Fin's own Fins report to it, not past it")
  const brief = world.prompts.find((prompt) => prompt.conversation === codex)!.text
  assert.ok(brief.startsWith(fromAgent(YOUR_LEAD)) && brief.includes(LEAD_BRIEF), "the lead Fin's brief is from its lead, and says it leads Fins of its own")
  for (const text of [brief, ORCHESTRATION_INSTRUCTIONS, ...world.agents.frontDoor(thread.conversation, {}, true, true)])
    assert.ok(!/your Apex|its Apex|their Apex|You're this Thread's Apex|an Apex too/.test(text), `no lead is called an Apex: ${text.slice(0, 200)}`)
  assert.match(world.agents.frontDoor(thread.conversation, {}, true, true).join("\n"), /^You lead these Fins: the person writes to you/m)

  // Peers are the person's Apexes alone: none here, so a lead reads none, nor the other lead.
  const peers = await world.agents.list(thread.caller, { scope: "apexes" })
  assert.deepEqual(peers, { apexes: [] })
  const fromLead = await world.agents.list(lead, { scope: "apexes" })
  assert.deepEqual(fromLead, { apexes: [] })

  await world.close()
  console.log("leads across harnesses: an ordinary Claude Thread starts Codex, Grok and Antigravity Fins, a Codex lead Fin starts Claude and Cursor ones; rosters, digests and refusals hold, and no lead is an Apex: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
