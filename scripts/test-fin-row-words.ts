import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentRefused } from "@mako/host/contracts/agents"
import { startNamesThread } from "@mako/host/contracts/live-conversations"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * A Fin's row says the title its Apex started it under (`AgentsStartInput.title`), after a restart as before: the title
 * is its Thread's own name, kept in the store (`startNamesThread`), and its row reads that name first, whatever runs it
 * and whether or not its conversation is loaded yet. A Fin given no title starts under its name and isn't named by it,
 * so a generated title may still name it; the person's rename wins over both. On 2026-12-10 a Fin started as "Preview
 * images for environments + actors" read "previews", its name, once its host restarted.
 */
const TITLE = "Preview images for environments + actors"
const root = mkdtempSync(join(tmpdir(), "mako-fin-row-words-"))

function kept<T extends object>(value: T | AgentRefused): T {
  assert.ok(!("refused" in value), JSON.stringify(value))
  return value
}

// The rule itself: a Fin's start names its Thread only with a title that says more than its name.
const parent = { op: "op", parent: "apex", parentSession: "session", name: "previews", origin: "spawn", asked: { brief: { objective: "Build previews" } } } as const
assert.equal(startNamesThread({ title: TITLE, parent }), TITLE, "a Fin keeps the title its Apex gave it")
assert.equal(startNamesThread({ title: "previews", parent }), undefined, "one given none starts under its name, which names nothing")
assert.equal(startNamesThread({ title: TITLE }), TITLE, "a Thread the person started keeps its title as ever")
assert.equal(startNamesThread({ title: TITLE, resume: "native" }), undefined, "a resume names nothing")

const world = new AgentsWorld({ root: join(root, "world"), script: async () => "ok" })
try {
  const apex = await world.apex("codex", "full")
  const titled = kept(await world.agents.start(apex.caller, { name: "previews", title: TITLE, clientKey: "titled", harness: "claude", brief: { objective: "Build previews" }, cwd: root }))
  const plain = kept(await world.agents.start(apex.caller, { name: "plain", clientKey: "plain", harness: "claude", brief: { objective: "Tidy the docs" }, cwd: root }))
  await world.settle(100)
  const thread = (child: string | undefined) => world.store.thread(ThreadIdSchema.parse(child))
  const row = (child: string | undefined) => world.agents.roster(apex.conversation).find((agent) => agent.child?.thread === child)?.title

  assert.equal(thread(titled.child)?.title, TITLE, "the title is its Thread's own name, in the store")
  assert.equal(thread(titled.child)?.titleSource, "frozen", "Mako's choice, which no generated title replaces")
  assert.equal(row(titled.child), TITLE)
  assert.equal(thread(plain.child)?.title, undefined, "a Fin given no title isn't named by its name")
  assert.equal(row(plain.child), "plain", "its row says its name")

  await world.restart()
  await world.settle(100)
  assert.equal(row(titled.child), TITLE, "after a restart its row says its title, not its name")
  assert.equal(row(plain.child), "plain")

  world.store.renameThread({ operationId: randomUUID(), thread: ThreadIdSchema.parse(titled.child), title: "Previews runner", actor: world.store.person() })
  await world.settle(100)
  assert.equal(row(titled.child), "Previews runner", "the person's rename wins")
  process.stdout.write("ok a Fin's row: its title after a restart, its name without one, the person's rename over both\n")
} finally {
  await world.close()
  rmSync(root, { recursive: true, force: true })
}
