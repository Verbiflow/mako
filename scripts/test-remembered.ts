import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { MachineRules, machineRulesPath } from "@mako/host/harnesses/machine-rules"
import type { Actor } from "@mako/host/contracts/thread-identity"
import { learnedItems, learnedLast, rulesAboveLearned, withLearned, withRulesAbove } from "@mako/host/contracts/apexes"
import type { Memory } from "@mako/host/contracts/memory"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveStartOptions } from "@mako/host/contracts/live-conversations"
import { Apexes, type ApexesDeps } from "@mako/host/conversations/apexes"
import { ThreadStore, type JournalFacts } from "@mako/host/threads/store"
import { FinDefaultsStore } from "@mako/host/harnesses/fin-defaults"
import { PreferenceStore } from "@mako/host/harnesses/preferences"

/*
 * Settings › Rules & skills (`mako:remembered`, `mako:memory-put`): everything agents are told to remember, read off the files
 * their notes are made of, and each edit or Forget written back where it's kept, so the next note says it changed.
 */

/** What this test reads back of the files it wrote. */
const LayersFile = z.looseObject({ you: z.string().optional(), youAt: z.number().optional(), future: z.unknown().optional(), folders: z.record(z.string(), z.looseObject({ shared: z.string().optional() })) })
const PreferencesFile = z.looseObject({ unsent: z.record(z.string(), z.looseObject({ value: z.unknown() })) })

const root = mkdtempSync(join(tmpdir(), "mako-remembered-"))
const migration: Actor = { kind: "service", name: "migration" }
let clock = 1_700_000_000_000
const now = () => (clock += 1_000)

try {
  // ── RULES.md's Learned lessons, one at a time ──
  const rules = "Never merge without my word.\n\n## Learned\n- 2026-11-24: Run the landscape case too.\n  Portrait alone missed the footer.\n- Ask before bumping dependencies."
  assert.deepEqual(learnedItems(rules), [
    { index: 0, text: "Run the landscape case too.\nPortrait alone missed the footer.", date: "2026-11-24" },
    { index: 1, text: "Ask before bumping dependencies." },
  ], "each item with its continuation, its date apart")
  assert.equal(rulesAboveLearned(rules), "Never merge without my word.")
  assert.equal(rulesAboveLearned("Just rules."), "Just rules.")
  assert.equal(withLearned(rules, 0, "Run both orientations."), "Never merge without my word.\n\n## Learned\n- 2026-11-24: Run both orientations.\n- Ask before bumping dependencies.", "an edit keeps its date")
  assert.equal(withLearned(rules, 1), "Never merge without my word.\n\n## Learned\n- 2026-11-24: Run the landscape case too.\n  Portrait alone missed the footer.", "one forgotten, the rest as they were")
  assert.equal(withLearned(withLearned(rules, 1), 0), "Never merge without my word.", "the heading goes with its last lesson")
  assert.equal(withLearned(rules, 7), rules, "an item that isn't there changes nothing")
  assert.equal(withRulesAbove(rules, "Report blockers only."), "Report blockers only.\n\n## Learned\n- 2026-11-24: Run the landscape case too.\n  Portrait alone missed the footer.\n- Ask before bumping dependencies.", "the rules edited, the lessons kept")
  assert.equal(withRulesAbove(rules, ""), "## Learned\n- 2026-11-24: Run the landscape case too.\n  Portrait alone missed the footer.\n- Ask before bumping dependencies.", "the rules forgotten, the lessons kept")
  assert.equal(learnedLast(withRulesAbove(rules, "")), withRulesAbove(rules, ""), "what's written back is as the host keeps it")

  // ── The service on a real store ──
  const store = new ThreadStore(join(root, "threads.sqlite"), { now })
  const folder = join(root, "app")
  const other = join(root, "api")
  mkdirSync(folder)
  mkdirSync(other)
  const sessions = new Map<string, { cwd: string; harness: string; title?: string; modes: { id: string; access?: "auto" }[]; launchMode?: string; currentMode?: string }>()
  const conversationOf = new Map<string, string>()
  const events: HostEvent[] = []
  const deps: ApexesDeps = {
    store: () => store,
    live: {
      // SAFETY: the service reads only cwd, harness, title and the access fields of a session, which these hold.
      session: (id: string) => sessions.get(id) as never,
      listed: () => [],
      submit: () => {},
      held: () => undefined,
    },
    agents: () => ({ roster: () => [], leadsFins: () => false, conversationFor: (thread: string) => conversationOf.get(thread), membersChanged: () => {} }),
    startLive: async (harness: string, cwd: string, options: LiveStartOptions) => {
      const facts: JournalFacts = { conversationId: options.conversationId, createdAt: clock++, harness, bindings: [{ provider: harness, nativeId: randomUUID(), path: `/${harness}/${randomUUID()}` }] }
      const placed = store.registerJournal(facts, migration)
      sessions.set(options.conversationId, { cwd, harness, ...(options.title && { title: options.title }), modes: [{ id: "auto", access: "auto" }], launchMode: "auto", currentMode: "auto" })
      conversationOf.set(placed.thread, options.conversationId)
      if (options.apex) service.made(placed.thread, options.apex)
    },
    worktrees: async () => false,
    userRoot: join(root, "user"),
    emit: (event) => events.push(event),
    now,
  }
  const service = new Apexes(deps)
  assert.deepEqual(service.remembered(), { layers: [], memories: [], notes: [], titles: {} }, "nothing kept, nothing listed, and no file made")

  const made = await service.create({ name: "Mobile", description: "The apps", cwd: folder, harness: "claude", clientKey: "k1" }, "person")
  assert.ok(!("refused" in made))
  const mobile = made
  const saver = store.journalPlacement(mobile.conversation)!

  // The person's layers, each stamped when it was saved.
  assert.deepEqual(service.saveRule("you", "Sentence case everywhere.", {}), { chars: 25 })
  service.saveRule("folder", "npm run lint before every push.", { folder })
  service.saveRule("you-folder", "Short reports.", { folder: other })
  // Lessons in three scopes, one saved by Mobile's agent.
  const a = service.saveMemory({ scope: "you", topic: "reports", lesson: "Lead with the decision." })
  const b = service.saveMemory({ scope: "folder", folder, topic: "tests", lesson: "Run npm test first.", by: String(saver.thread) })
  const c = service.saveMemory({ scope: "you-folder", folder: other, topic: "db", lesson: "Start it with npm run db:up." })
  assert.ok(!("refused" in a) && !("refused" in b) && !("refused" in c))
  // Its notes: its rules with a lesson it learned, and its Fins' rules.
  service.saveRule("apex", rules, { thread: mobile.thread })
  service.saveRule("apex-fins", "Open pull requests as drafts.", { thread: mobile.thread })

  const read = service.remembered()
  assert.deepEqual(read.layers.map((layer) => [layer.layer, layer.folder ?? "", layer.text, layer.at !== undefined]), [
    ["you", "", "Sentence case everywhere.", true],
    ["folder", folder, "npm run lint before every push.", true],
    ["you-folder", other, "Short reports.", true],
  ], "every folder's layers, not only one, each with when it was saved")
  assert.deepEqual(read.memories.map((memory) => memory.topic).sort(), ["db", "reports", "tests"], "every lesson in every scope and folder")
  assert.deepEqual(read.titles, { [String(saver.thread)]: "Mobile" }, "the Thread that saved a lesson, by its name")
  assert.equal(read.notes.length, 1)
  const notes = read.notes[0]!
  assert.equal(notes.name, "Mobile")
  assert.equal(notes.deliberate, true)
  assert.equal(notes.folder, folder)
  assert.equal(notes.rules, learnedLast(rules))
  assert.equal(notes.finRules, "Open pull requests as drafts.")
  assert.equal(notes.rulesAt, statSync(join(root, "user", "apexes", mobile.thread, "RULES.md")).mtimeMs, "when its file changed")

  // An agent's next note reads what Settings shows.
  const heard = (read: Set<string>) => service.standing(mobile.conversation, read)
  const first = heard(new Set())
  assert.match(first["rules:you"]!, /Sentence case everywhere\.\n\nRemembered:\n- reports: Lead with the decision\./)
  assert.match(first["rules:folder"]!, /npm run lint before every push\.[\s\S]*- tests: Run npm test first\./)
  assert.match(first["rules:apex"]!, /Run the landscape case too/)

  // Edit a lesson: kept by its id, in its scope; a topic that meets another of that scope replaces it, as a save would.
  const tests = read.memories.find((memory) => memory.topic === "tests")!
  assert.equal(service.putMemory({ ...tests, lesson: "Run npm test -w app first.", confirmedAt: clock }), true)
  assert.match(heard(new Set())["rules:folder"]!, /- tests: Run npm test -w app first\./, "the edit is what agents read next")
  const extra = service.saveMemory({ scope: "folder", folder, topic: "lint", lesson: "Lint first." })
  assert.ok(!("refused" in extra))
  service.putMemory({ ...tests, topic: "Lint" })
  assert.deepEqual(service.remembered().memories.filter((memory) => memory.folder === folder && !memory.supersededBy).map((memory) => memory.topic), ["Lint"], "one live lesson per topic in a scope")
  assert.equal(service.remembered().memories.find((memory) => memory.id === extra.id)?.supersededBy, tests.id, "renaming keeps the displaced lesson recoverable")
  const folderless: Memory = { id: tests.id, scope: "folder", topic: tests.topic, lesson: tests.lesson, savedAt: tests.savedAt, confirmedAt: tests.confirmedAt }
  assert.equal(service.putMemory(folderless), false, "a folder's lesson names its folder")
  assert.equal(service.putMemory({ ...tests, topic: "x".repeat(81) }), false, "within a lesson's limits")

  // Forget a lesson and put it back (Undo): the same lesson, its id and times kept.
  const reports = service.remembered().memories.find((memory) => memory.topic === "reports")!
  events.length = 0
  assert.equal(service.forgetMemory(reports.id), true)
  assert.ok(events.some((event) => event.type === "apex-rules"), "every window reads it again")
  assert.doesNotMatch(heard(new Set())["rules:you"]!, /Lead with the decision/, "forgotten, no agent reads it")
  service.putMemory(reports)
  assert.deepEqual(service.remembered().memories.find((memory) => memory.id === reports.id), reports, "put back as it was")

  // Where a lesson came from: the person's words, a decision, and one that replaces another.
  const quoted = service.saveMemory({ scope: "folder", folder, topic: "release notes", lesson: "Keep them in RELEASES.md.", quote: "put the release notes in RELEASES.md, not the README", by: String(saver.thread) })
  assert.ok(!("refused" in quoted))
  const withQuote = service.remembered().memories.find((memory) => memory.topic === "release notes")!
  assert.deepEqual([withQuote.quote, withQuote.saidBy, withQuote.kind], ["put the release notes in RELEASES.md, not the README", "person", undefined], "the person's words, said by them")
  service.saveMemory({ scope: "folder", folder, topic: "release notes", lesson: "Keep them in RELEASES.md." })
  assert.equal(service.remembered().memories.find((memory) => memory.topic === "release notes")!.quote, withQuote.quote, "saved again in the same words, where it came from stays")
  const missing = service.saveMemory({ scope: "folder", folder, topic: "changelog", lesson: "x", replaces: "no such topic" })
  assert.ok("refused" in missing && missing.refused === "invalid", "replacing a lesson that isn't there is refused")
  const decided = service.saveMemory({ scope: "folder", folder, topic: "changelog", lesson: "One CHANGELOG.md at the root, written per release.", kind: "decision", replaces: "release notes" })
  if ("refused" in decided) throw new Error(decided.why)
  assert.equal(decided.superseded, "release notes")
  const replacedNow = service.remembered().memories
  assert.equal(replacedNow.find((memory) => memory.topic === "release notes")!.supersededBy, decided.id, "the older one is kept, replaced")
  assert.deepEqual([replacedNow.find((memory) => memory.topic === "changelog")!.kind, replacedNow.find((memory) => memory.topic === "changelog")!.saidBy], ["decision", "agent"])
  const replacedNote = heard(new Set())["rules:folder"]!
  assert.match(replacedNote, /- changelog: One CHANGELOG\.md at the root, written per release\. \(decided /, "a decision reads as decided")
  assert.doesNotMatch(replacedNote, /RELEASES\.md/, "the replaced lesson isn't read")
  assert.equal(service.forgetMemory(decided.id), true)
  assert.equal(service.remembered().memories.find((memory) => memory.topic === "release notes")!.supersededBy, undefined, "forgetting the newer one brings the older back")
  assert.match(heard(new Set())["rules:folder"]!, /- release notes: Keep them in RELEASES\.md\./)

  // Forget a layer: an agent that read it is told it no longer applies.
  service.saveRule("you", "", {})
  service.forgetMemory(reports.id)
  assert.equal(heard(new Set(["rules:you"]))["rules:you"], "Rules · You: none now; any it gave you before no longer apply.")
  assert.ok(!service.remembered().layers.some((layer) => layer.layer === "you"), "and Settings no longer lists it")
  const file = LayersFile.parse(JSON.parse(readFileSync(join(root, "user", "rule-layers.json"), "utf8")))
  assert.equal(file.you, undefined)
  assert.equal(file.youAt, undefined, "an emptied layer keeps no time")

  // Forget one Learned lesson: RULES.md without it, its rules kept.
  service.saveRule("apex", withLearned(notes.rules!, 0), { thread: mobile.thread })
  const kept = service.remembered().notes[0]!.rules!
  assert.equal(kept, "Never merge without my word.\n\n## Learned\n- Ask before bumping dependencies.")
  assert.doesNotMatch(heard(new Set())["rules:apex"]!, /landscape/)
  // Its Fins' rules forgotten: the file goes, and the Apex keeps its own.
  service.saveRule("apex-fins", "", { thread: mobile.thread })
  assert.equal(service.remembered().notes[0]!.finRules, undefined)
  // A Thread that keeps no notes any more (back to a Thread) isn't listed: no agent reads its files.
  service.demote(mobile.thread)
  assert.deepEqual(service.remembered().notes, [], "files nobody reads aren't listed as remembered")

  // A rule-layers.json from before Settings › Rules & skills: no times, read as it was; written again, its fields kept.
  writeFileSync(join(root, "user", "rule-layers.json"), `${JSON.stringify({ version: 1, you: "Old rules.", folders: { [folder]: { shared: "Old shared." } }, memories: [], future: { kept: true } })}\n`)
  assert.deepEqual(service.remembered().layers.map((layer) => [layer.layer, layer.text, layer.at]), [["you", "Old rules.", undefined], ["folder", "Old shared.", undefined]])
  service.saveRule("you", "New rules.", {})
  const after = LayersFile.parse(JSON.parse(readFileSync(join(root, "user", "rule-layers.json"), "utf8")))
  assert.deepEqual(after.future, { kept: true }, "a newer build's fields stay")
  assert.equal(after.folders[folder]!.shared, "Old shared.")

  // ── The account's own two: when each was written, and Forget goes to the account like any edit ──
  const preferences = new PreferenceStore({ file: join(root, "preferences.json"), announce: () => {}, now })
  const fins = new FinDefaultsStore(join(root, "fin-defaults.json"), preferences)
  assert.equal(fins.reading().roleRulesAt, undefined, "none written, no time")
  const written = fins.saveRoleRules("forFins", "Open pull requests as drafts.")
  assert.equal(written.policy.forFins, "Open pull requests as drafts.")
  assert.ok((written.roleRulesAt?.forFins ?? 0) > 0, "when it was written, as the account will keep it")
  assert.equal(written.roleRulesAt?.forApexes, undefined)
  const forgotten = fins.saveRoleRules("forFins", "")
  assert.equal(forgotten.policy.forFins, undefined)
  assert.equal(forgotten.roleRulesAt, undefined)
  const unsent = PreferencesFile.parse(JSON.parse(readFileSync(preferences.file(), "utf8"))).unsent
  assert.equal(unsent["fins.forFins"]?.value, null, "the clearing is an edit the account takes, so every device forgets it")

  // ── A cloud machine: the person's rules and lessons for the project, read from their account ──
  {
    const project = "github.com/acme/app"
    const answer = {
      you: "Account: sentence case everywhere.",
      youInProject: "Account: short reports in app.",
      shared: "Account: npm run lint before every push.",
      memoryPriority: [0],
      memories: [
        { scope: "folder", project, topic: "deploy", lesson: "Ship with npm run ship.", savedAt: 1, confirmedAt: 2 },
        { scope: "you", topic: "reports", lesson: "Lead with the decision.", savedAt: 1, confirmedAt: 2 },
      ],
      // The person's own instruction files, as the account keeps them while they're on.
      home: { files: [{ path: ".claude/CLAUDE.md", text: "Account home: short answers." }], at: 1_000 },
    }
    const asked: string[] = []
    const server = createServer((request, response) => {
      asked.push(`${request.url} ${request.headers.authorization}`)
      if (request.url !== machineRulesPath("m-0000000000000001", project)) return void response.writeHead(404).end("{}")
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      // SAFETY: a server listening on a TCP port answers its address as an AddressInfo.
      const { port } = server.address() as AddressInfo
      const linkUp = { gatewayUrl: `http://127.0.0.1:${port}`, machine: "m-0000000000000001", credential: "mmc_test" }
      // A machine's workspace opens before its link is up (staging, 2026-12-03): that read asks nothing and keeps
      // nothing, and the link coming up reads it.
      let link: typeof linkUp | null = null
      const placed: unknown[] = []
      const rules = new MachineRules({ link: () => link, projectOf: async (at) => (at === folder ? project : undefined), home: async (home) => void placed.push(home) })
      assert.equal(await rules.read(folder), undefined, "before the link, a read asks nothing")
      assert.deepEqual(asked, [], "and asks the account nothing")
      link = linkUp
      rules.linked()
      for (const deadline = Date.now() + 5_000; !rules.of(folder) && Date.now() < deadline; ) await new Promise((resolve) => setTimeout(resolve, 10))
      assert.ok(rules.of(folder), "linked, the folder asked about before is read at once, not after a minute of none")
      assert.deepEqual(placed, [answer.home], "the person's own instruction files the account keeps come with the read, to be written under the machine's home")
      assert.equal(await rules.read(other), undefined, "a folder that's no GitHub project reads none, asking nothing")
      assert.deepEqual(asked, [`${machineRulesPath("m-0000000000000001", project)} Bearer mmc_test`], "one read of its project, on the machine's credential")
      const machineRoot = join(root, "machine-user")
      mkdirSync(machineRoot)
      writeFileSync(join(machineRoot, "rule-layers.json"), JSON.stringify({ version: 1, you: "The machine's own, stale.", folders: {}, memories: [] }))
      const machine = new Apexes({ ...deps, userRoot: machineRoot, accountRules: (at) => rules.of(at) })
      const web = await machine.create({ name: "Web", description: "The site", cwd: folder, harness: "claude", clientKey: "machine" }, "person")
      assert.ok(!("refused" in web))
      const lines = machine.standing(web.conversation, new Set())
      assert.match(lines["rules:you"]!, /Account: sentence case everywhere\.\n\nRemembered:\n- reports: Lead with the decision\./, "the account's layer stands over the machine's own, with its lessons")
      assert.doesNotMatch(lines["rules:you"]!, /stale/)
      assert.match(lines["rules:you-folder"]!, /Account: short reports in app\./)
      assert.match(lines["rules:folder"]!, /Account: npm run lint before every push\.\n\nRemembered:\n- deploy: Ship with npm run ship\./, "and the project's, with its lessons")
      for (let i = 0; i < 12; i++) answer.memories.push({ scope: "folder", project, topic: `newer ${i}`, lesson: "Ordinary.", savedAt: 3 + i, confirmedAt: 3 + i })
      await rules.read(folder)
      assert.match(machine.standing(web.conversation, new Set())["rules:folder"]!, /npm run ship/, "a priority lesson survives twelve newer machine candidates")
      answer.memories.splice(2)
      await rules.read(folder)
      machine.saveMemory({ scope: "folder", folder, topic: " Deploy ", lesson: "Use the release job." })
      machine.saveMemory({ scope: "you-folder", folder, topic: "reports", lesson: "Lead with the decision." })
      const updated = machine.standing(web.conversation, new Set())
      assert.match(updated["rules:folder"]!, /Use the release job/)
      assert.doesNotMatch(updated["rules:folder"]!, /npm run ship/)
      assert.match(updated["rules:you-folder"]!, /Lead with the decision/)
      assert.match(updated["rules:you"]!, /Lead with the decision/)
      assert.equal(machine.proseOf(web.conversation).memories.length, 3)
      assert.deepEqual(rules.of(folder)?.memoryPriority, [0])
      answer.memories[0]!.confirmedAt = now()
      await rules.read(folder)
      assert.deepEqual(machine.proseOf(web.conversation).memories.filter((line) => /deploy/i.test(line)), ["deploy: Ship with npm run ship."])
      answer.memories.pop()
      await rules.read(folder)
      assert.doesNotMatch(machine.standing(web.conversation, new Set())["rules:you"]!, /Lead with the decision/)
      assert.equal(machine.personLayers(folder).memories.length, 2, "account snapshots never enter the machine's local file")
    } finally {
      server.close()
    }
  }

  console.log("remembered: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
