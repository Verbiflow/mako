import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentCaller } from "@mako/host/contracts/agents"
import { leadWords, splitWords, suggestionKey } from "@mako/host/contracts/apexes"
import { AgentsWorld } from "./lib/agents-world.ts"

/*
 * What the Inbox suggests about Apexes (`npm run test:apexes`): a top-level Thread that started Fins on two or more
 * days of the last two weeks is offered as an Apex, one that did on one day isn't, nor an Apex, a Fin or one the person
 * waved off; an Apex whose Fins worked in two projects, three or more in each, is offered a split, keyed by the
 * second project. Nothing changes on its own.
 */
const root = mkdtempSync(join(tmpdir(), "mako-apex-suggestions-"))
const DAY = 24 * 60 * 60_000
try {
  const world = new AgentsWorld({ root, script: () => "ok", elsewhere: true })
  const start = async (caller: AgentCaller, name: string, cwd = world.root) => {
    const started = await world.agents.start(caller, { brief: { objective: `Do ${name}.` }, harness: "codex", name, clientKey: name, cwd })
    assert.ok(!("refused" in started) && started.conversation, JSON.stringify(started))
    return started.conversation!
  }
  const quiet = new Set<string>()
  const suggestions = () => world.apexes.suggestions((key) => quiet.has(key))

  const release = await world.apex("claude", "auto", undefined, "Release prep")
  const once = await world.apex("claude", "auto", undefined, "One-off fix")
  await start(release.caller, "changelog")
  await start(once.caller, "patch")
  const lead = await start(release.caller, "screens")
  await world.settle()
  assert.deepEqual(suggestions().leads, [], "one day of Fins is a task, not an area")

  // A Fin it took yesterday: an edge kept a day back, as a move or a link would keep one (the store's clock is today's).
  const yesterday = await world.apex("codex", "auto", undefined, "Store screenshots")
  const template = world.store.edges().children(world.store.journalPlacement(release.conversation)!.thread)[0]!
  world.store.keepEdge({ ...template, child: world.store.journalPlacement(yesterday.conversation)!.thread, op: "test:yesterday", name: "store-shots", createdAt: Date.now() - DAY })
  await start(world.caller(lead), "sizes")
  await world.settle()
  const releaseThread = world.store.journalPlacement(release.conversation)!.thread
  const [offered, ...others] = suggestions().leads
  assert.equal(others.length, 0, `only the Thread that started Fins on two days: ${JSON.stringify(suggestions().leads)}`)
  assert.equal(offered!.thread, releaseThread)
  assert.equal(offered!.title, "Release prep")
  assert.equal(offered!.days, 2)
  // Each Fin by its title where it has one (yesterday's, "Store screenshots"), by its name where it doesn't.
  assert.deepEqual(offered!.fins, ["screens", "changelog", "Store screenshots"], "its newest Fins first, by title; a lead Fin's own aren't its")
  assert.equal(offered!.key, suggestionKey({ thread: releaseThread }))
  assert.equal(leadWords(offered!), "Started Fins on 2 days in the last 2 weeks")
  quiet.add(offered!.key)
  assert.deepEqual(suggestions().leads, [], "waved off for good")
  quiet.clear()
  assert.ok(!("refused" in world.apexes.promote(release.conversation, { name: "Releases" }, "person")))
  assert.deepEqual(suggestions().leads, [], "an Apex isn't offered as one")

  // An Apex whose Fins work in two projects, three or more in each.
  assert.ok(!("refused" in world.apexes.promote(once.conversation, { name: "Clients" }, "person")))
  const clients = world.store.journalPlacement(once.conversation)!.thread
  const web = join(root, "web")
  const ios = join(root, "ios")
  mkdirSync(web)
  mkdirSync(ios)
  for (const [at, cwd] of [web, web, ios, ios, ios].entries()) await start(once.caller, `area-${at}`, cwd)
  await world.settle()
  assert.deepEqual(suggestions().splits, [], "two in one project is no area of its own")
  await start(once.caller, "area-5", web)
  await world.settle()
  const [split] = suggestions().splits
  assert.ok(split, "an area each")
  assert.equal(split.name, "Clients")
  assert.deepEqual(split.areas.map((area) => [area.name, area.fins]).sort(), [["ios", 3], ["web", 3]])
  assert.equal(split.key, suggestionKey({ apex: clients, folder: split.areas[1]!.folder }))
  assert.match(splitWords(split), /^Its Fins work in (web \(3\) and ios \(3\)|ios \(3\) and web \(3\))/)
  quiet.add(split.key)
  assert.deepEqual(suggestions().splits, [], "waved off for good")

  await world.close()
  console.log("apex suggestions: a Thread leading Fins on two days offered as an Apex, an Apex's Fins in two projects offered a split, × quiet for good: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
