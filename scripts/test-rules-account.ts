import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { rulesForProject, type AccountRules, type AccountRulesAnswer } from "@mako/protocol/account-rules"
import { applyPreferenceWrites } from "@mako/protocol/preferences"
import { MemorySchema } from "@mako/host/contracts/memory"
import { RulesAccount, type PersonRules } from "@mako/host/tools/rules-account"

/**
 * The person's rules and lessons follow the account, a project named by its repository: what one Mac saves reaches
 * another whose clone sits at another path, a later edit wins wherever it was made, a removal stays removed, a lesson
 * two Macs saved apart on one topic settles on one, a folder with no remote keeps its rules, and an edit made while a
 * look is out is sent by the next. Scratch folders, a stand-in for the account.
 */
const root = await mkdtemp(join(tmpdir(), "mako-rules-account-"))
try {
  let account: AccountRulesAnswer = { rules: {}, revision: 0 }
  let clock = 1_000
  const store = {
    read: async () => account,
    write: async (rules: AccountRules) => {
      const { preferences, changed } = applyPreferenceWrites(account.rules, rules, clock)
      if (Object.keys(changed).length) account = { rules: preferences, revision: account.revision + 1 }
      return account
    },
  }
  const PROJECT = "github.com/acme/app"
  const device = (name: string, remotes: Record<string, string | undefined>, trusted: Record<string, string[]> = {}) => {
    const file: PersonRules = { folders: {}, memories: [] }
    let during: (() => void) | undefined
    const follow = new RulesAccount({
      store: { read: async () => { during?.(); return store.read() }, write: async (rules) => { during?.(); return store.write(rules) } },
      rules: {
        read: () => structuredClone(file),
        change: (change) => void change(file),
        folders: () => Object.keys(remotes),
      },
      projectOf: async (folder) => remotes[folder],
      trusted: (folder) => trusted[folder] ?? [],
      file: join(root, name, "rules-account.json"),
      now: () => clock,
    })
    return { file, follow, whileOut: (edit: () => void) => (during = () => { edit(); during = undefined }) }
  }

  const first = device("first", { "/Users/a/code/app": PROJECT, "/Users/a/scratch": undefined })
  first.file.you = "Answer briefly."
  first.file.youAt = 900
  first.file.folders["/Users/a/code/app"] = { shared: "Run npm test before a PR.", sharedAt: 900 }
  first.file.folders["/Users/a/scratch"] = { shared: "Scratch only.", sharedAt: 900 }
  first.file.memories.push({ id: "m-first", scope: "folder", folder: "/Users/a/code/app", topic: "Releases", lesson: "Tag before publishing.", savedAt: 900, confirmedAt: 900 })
  await first.follow.follow()
  assert.deepEqual(rulesForProject(account.rules, PROJECT), {
    you: "Answer briefly.",
    shared: "Run npm test before a PR.",
    memories: [{ scope: "folder", project: PROJECT, topic: "Releases", lesson: "Tag before publishing.", savedAt: 900, confirmedAt: 900 }],
  })
  assert.ok(!JSON.stringify(account.rules).includes("Scratch only"), "a folder with no GitHub remote keeps its rules here")
  console.log("ok  a Mac's rules and lessons go up keyed by the project's repository; a folder with no remote's stay")

  // Another Mac, its clone at another path, and a project it hasn't opened yet: it takes what it has a home for.
  const second = device("second", { "/Volumes/work/app": PROJECT })
  account = { rules: { ...account.rules, "shared:github.com/acme/other": { value: "Not here yet.", at: 950, op: "x" } }, revision: account.revision }
  clock = 2_000
  assert.equal(await second.follow.follow(), 3)
  assert.equal(second.file.you, "Answer briefly.")
  assert.equal(second.file.folders["/Volumes/work/app"]?.shared, "Run npm test before a PR.")
  assert.deepEqual(second.file.memories.map((raw) => MemorySchema.parse(raw).folder), ["/Volumes/work/app"])
  assert.equal(Object.keys(second.file.folders).length, 1, "a project with no folder here waits in the account")
  console.log("ok  another Mac takes them into its own clone's folder; a project it hasn't opened waits")

  // A later edit wins wherever it was made, and a removal stays removed.
  second.file.you = "Answer in full."
  second.file.youAt = 2_100
  second.file.memories.splice(0)
  clock = 2_200
  await second.follow.follow()
  await first.follow.follow()
  assert.equal(first.file.you, "Answer in full.")
  assert.equal(first.file.memories.length, 0, "a lesson forgotten on one Mac is forgotten on the other")
  assert.equal(account.rules["memory:m-first"]?.value, null)
  console.log("ok  a later edit wins on every Mac, and a forgotten lesson stays forgotten")

  // The same topic saved apart on both Macs: one lesson stays, the one confirmed last.
  first.file.memories.push({ id: "m-a", scope: "you", topic: "Tone", lesson: "Plain words.", savedAt: 2_300, confirmedAt: 2_300 })
  second.file.memories.push({ id: "m-b", scope: "you", topic: "tone", lesson: "Plain words, short.", savedAt: 2_400, confirmedAt: 2_400 })
  clock = 2_500
  await first.follow.follow()
  await second.follow.follow()
  await first.follow.follow()
  await second.follow.follow()
  for (const mac of [first, second]) assert.deepEqual(mac.file.memories.map((raw) => MemorySchema.parse(raw).id), ["m-b"])
  assert.equal(account.rules["memory:m-a"]?.value, null)
  console.log("ok  one topic saved apart on two Macs settles on the lesson confirmed last")

  // Edited while a look is out: left as the person wrote it, and sent by the next look.
  account.rules.you = { value: "From elsewhere.", at: 3_000, op: "y" }
  clock = 3_100
  first.whileOut(() => {
    first.file.you = "Mine, mid-look."
    first.file.youAt = 3_050
  })
  await first.follow.follow()
  assert.equal(first.file.you, "Mine, mid-look.", "an edit made while the look was out isn't written over")
  clock = 3_200
  await first.follow.follow()
  assert.equal(account.rules.you?.value, "Mine, mid-look.", "the next look sends it, after what it last agreed")
  console.log("ok  an edit made while a look is out stays, and the next look sends it")

  // Where a lesson came from stays on the device that knows it: the account carries its words alone (its shape is
  // unchanged), a confirmation from elsewhere keeps the quote here, and a lesson replaced by another is removed
  // everywhere else while this Mac keeps it as history.
  first.file.memories.push(
    { id: "m-quoted", scope: "you", topic: "Reviews", lesson: "Ask for one reviewer.", savedAt: 4_000, confirmedAt: 4_000, quote: "one reviewer is enough", saidBy: "person", kind: "decision" },
    { id: "m-old", scope: "you", topic: "Branches", lesson: "Prefix with the ticket.", savedAt: 4_000, confirmedAt: 4_000 },
  )
  clock = 4_100
  await first.follow.follow()
  await second.follow.follow()
  assert.deepEqual(account.rules["memory:m-quoted"]?.value, { scope: "you", topic: "Reviews", lesson: "Ask for one reviewer.", savedAt: 4_000, confirmedAt: 4_000 }, "the account's lesson is as it was: no provenance leaves the Mac")
  const quoted = (mac: typeof first) => mac.file.memories.map((raw) => MemorySchema.parse(raw)).find((memory) => memory.id === "m-quoted")
  assert.equal(quoted(second)?.quote, undefined, "another Mac has the lesson, not where it came from")
  // Confirmed on the other Mac: the same words come back, and the quote here stays.
  second.file.memories = second.file.memories.map((raw) => (MemorySchema.parse(raw).id === "m-quoted" ? { ...MemorySchema.parse(raw), confirmedAt: 4_500 } : raw))
  clock = 4_600
  await second.follow.follow()
  await first.follow.follow()
  assert.deepEqual([quoted(first)?.confirmedAt, quoted(first)?.quote, quoted(first)?.kind], [4_500, "one reviewer is enough", "decision"])
  // Replaced here: gone from the account and the other Mac, kept here with what replaced it.
  first.file.memories = first.file.memories.map((raw) => (MemorySchema.parse(raw).id === "m-old" ? { ...MemorySchema.parse(raw), supersededBy: "m-quoted" } : raw))
  clock = 4_700
  await first.follow.follow()
  await second.follow.follow()
  await first.follow.follow()
  assert.equal(account.rules["memory:m-old"]?.value, null)
  assert.ok(!second.file.memories.some((raw) => MemorySchema.parse(raw).id === "m-old"), "the other Mac no longer reads it")
  assert.equal(first.file.memories.map((raw) => MemorySchema.parse(raw)).find((memory) => memory.id === "m-old")?.supersededBy, "m-quoted", "this Mac keeps it, replaced")
  console.log("ok  provenance stays on its Mac, a confirmation elsewhere keeps it, and a replaced lesson leaves the account")

  // A harness's trust in a project goes up for its repository, once; another Mac takes nothing of it into its own
  // harness, and a Mac whose harness doesn't trust it never takes it back.
  await second.follow.follow()
  const trusting = device("trusting", { "/Users/a/code/app/web": `${PROJECT}/web` }, { "/Users/a/code/app/web": ["grok"] })
  clock = 5_000
  await trusting.follow.follow()
  assert.equal(account.rules[`trust:grok:${PROJECT}`]?.value, true, "kept for the repository, from a folder inside it")
  const revision = account.revision
  await trusting.follow.follow()
  assert.equal(account.revision, revision, "sent once: the next look finds it agreed")
  assert.equal(await second.follow.follow(), 0, "another Mac's harness isn't trusted from the account")
  assert.equal(account.rules[`trust:grok:${PROJECT}`]?.value, true, "and a Mac whose harness doesn't trust it doesn't take it back")
  assert.deepEqual(rulesForProject(account.rules, PROJECT).trusted, ["grok"])
  console.log("ok  a harness's trust in a project goes up for its repository once, and nothing takes it back")
} finally {
  await rm(root, { recursive: true, force: true })
}
