import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mock } from "node:test"
import { heavy } from "@mako/host/base/heavy-packages"
import { memorySecrets } from "@mako/host/base/secrets"
import { memoryAccountEventCursors } from "@mako/host/usage/account-event-cursor"
import { CloudAccounts } from "@mako/host/usage/cloud-account"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { rulesForProject, type AccountRules, type AccountRulesAnswer } from "@mako/protocol/account-rules"
import { applyPreferenceWrites } from "@mako/protocol/preferences"
import { MemorySchema } from "@mako/host/contracts/memory"
import { Apexes } from "@mako/host/conversations/apexes"
import { RulesAccount, accountRulesRoot, type RulesScope, type PersonRules } from "@mako/host/tools/rules-account"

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

  // An older build can silently evict a lesson before an upgrade, even with an interrupted PATCH.
  second.file.memories.splice(0)
  await second.follow.follow()
  assert.equal(second.file.memories.length, 1, "a missing lesson without a removal record comes back from the account")

  // A later edit wins wherever it was made, and a removal stays removed.
  second.file.you = "Answer in full."
  second.file.youAt = 2_100
  second.file.removedMemories = ["m-first"]
  second.file.memories.splice(0)
  clock = 2_200
  await second.follow.follow()
  await first.follow.follow()
  assert.equal(first.file.you, "Answer in full.")
  assert.equal(first.file.memories.length, 0, "a lesson forgotten on one Mac is forgotten on the other")
  assert.equal(account.rules["memory:m-first"]?.value, null)
  assert.match(account.rules["memory:m-first"]!.op, /:forget$/)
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

  // Use the real settings and lesson store. The sync journal alone cannot isolate the next person's first upload.
  const userRoot = join(root, "owners")
  const folder = join(userRoot, "project")
  const a = { cloud: "https://example.com", account: "person", device: "one", createdAt: "1" }
  const b = { ...a, account: "organization" }
  let scope: RulesScope | undefined
  const local = new Apexes({
    userRoot,
    rulesRoot: () => accountRulesRoot(userRoot, scope),
    store: () => undefined,
    agents: () => undefined,
    live: { session: () => undefined, listed: () => [], held: () => undefined, submit: () => {} },
    startLive: async () => {},
    emit: () => {},
    now: () => ++clock,
  })
  const held = new Map<string, AccountRules>()
  const writes: string[] = []
  const owner = () => accountRulesRoot(userRoot, scope)
  let project: string | undefined = PROJECT
  let during: (() => Promise<void>) | undefined
  let resolving: (() => void) | undefined
  let offline = false
  const exchange = async (delta?: AccountRules) => {
    assert.ok(scope)
    const id = owner()
    if (offline) return undefined
    if (delta) {
      held.set(id, { ...held.get(id), ...delta })
      writes.push(id)
    }
    const result = { rules: held.get(id) ?? {}, revision: writes.length }
    const wait = during
    during = undefined
    await wait?.()
    return result
  }
  const follower = () => new RulesAccount({
    scope: () => scope,
    trusted: () => ["example"],
    store: {
      read: () => exchange(),
      write: async (delta) => {
        const answer = await exchange(delta)
        if (!answer) throw new Error("Offline")
        return answer
      },
    },
    file: join(userRoot, "rules-account.json"),
    projectOf: async () => {
      resolving?.()
      resolving = undefined
      return project
    },
    rules: {
      read: () => local.personRulesFile(),
      change: (change) => local.changePersonRules(change),
      folders: () => [folder],
    },
  })
  const twice = async () => {
    await follower().follow()
    await follower().follow()
  }
  const layers = () => local.personLayers(folder)
  const empty = { you: "", youFolder: "", folder: "", memories: [] }
  local.saveRule("you", "Unassigned local edit.", {})
  await twice()
  scope = a
  assert.deepEqual(layers(), empty)
  local.saveRule("you", "Personal.", {})
  local.saveRule("you-folder", "Private project.", { folder })
  local.saveRule("folder", "Shared project.", { folder })
  local.saveMemory({ scope: "folder", folder, topic: "Run", lesson: "Run the suite." })
  local.saveMemory({ scope: "you", topic: "Reports", lesson: "Keep reports short." })
  await twice()
  const original = owner()
  assert.deepEqual(writes, [original])
  offline = true
  local.saveRule("folder", "Pending offline.", { folder })
  await follower().follow()
  offline = false
  scope = b
  await twice()
  assert.deepEqual(layers(), empty)
  assert.deepEqual(writes, [original])
  local.saveRule("you", "Organization.", {})
  await twice()
  assert.deepEqual(Object.keys(held.get(owner()) ?? {}), ["you"])
  scope = undefined
  assert.equal(layers().you, "Unassigned local edit.")
  await twice()
  scope = { ...a, cloud: "https://other.example.com" }
  await twice()
  assert.deepEqual(layers(), empty)
  scope = { ...a, device: "new", createdAt: "2" }
  await twice()
  assert.equal(owner(), original)
  assert.equal(layers().folder, "Pending offline.")
  assert.equal(layers().youFolder, "Private project.")
  assert.equal(layers().memories.length, 2)
  assert.equal(held.get(original)?.[`shared:${PROJECT}`]?.value, "Pending offline.")
  assert.equal(writes.filter((id) => id === original).length, 2)
  console.log("ok  local, two accounts and two origins stay apart through restart, offline edits and re-enrollment")

  local.saveRule("you", "New pending edit.", {})
  const count = writes.length
  resolving = () => { scope = b }
  await follower().follow()
  assert.equal(writes.length, count)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  scope = a
  during = async () => { entered.resolve(); await release.promise }
  const same = follower()
  const firstLook = same.follow()
  await entered.promise
  scope = b
  const secondLook = same.follow()
  release.resolve()
  await Promise.all([firstLook, secondLook])
  assert.deepEqual(layers(), { ...empty, you: "Organization." })
  assert.equal(writes.at(-1), original)
  scope = a
  await twice()
  assert.equal(layers().you, "New pending edit.")
  console.log("ok  a switch during project discovery, a late PATCH and overlapping follows keep their own enrollment")

  assert.equal(writes.length, count + 1, "the fresh look reconciled the interrupted write without replaying it")
  const remote = held.get(original)!
  const key = `shared:${PROJECT}`
  remote[key] = { value: "Late old reply.", at: ++clock, op: "late" }
  remote["memory:late"] = { value: { topic: "Late", lesson: "Keep private.", savedAt: clock, confirmedAt: clock, scope: "folder", project: PROJECT }, at: ++clock, op: randomUUID() }
  during = async () => { resolving = () => { scope = b } }
  await follower().follow()
  assert.deepEqual(layers(), { ...empty, you: "Organization." }, "an account switch during final project validation cannot apply another account's answer")
  delete remote["memory:late"]
  scope = a
  const next = "github.com/another/app/web"
  during = async () => { project = next }
  await follower().follow()
  assert.equal(layers().folder, "Pending offline.")
  local.saveRule("folder", "Ambiguous replacement.", { folder })
  const beforeReplacement = writes.length
  await twice()
  assert.equal(writes.length, beforeReplacement)
  assert.equal(remote[key]?.value, "Late old reply.")
  assert.deepEqual(layers().memories.map((item) => item.scope), ["you"])
  assert.equal(layers().folder, "")
  assert.equal(layers().youFolder, "")
  const detached = JSON.stringify(local.personRulesFile()?.detached)
  for (const text of ["Private project.", "Ambiguous replacement.", "Run the suite."]) assert.ok(detached.includes(text))
  local.saveRule("folder", "New project.", { folder })
  local.saveMemory({ scope: "folder", folder, topic: "Run", lesson: "Different suite." })
  await twice()
  assert.equal(held.get(original)?.[`shared:${next}`]?.value, "New project.")
  project = undefined
  local.saveRule("folder", "Offline without remote.", { folder })
  const withoutRemote = writes.length
  await twice()
  assert.equal(writes.length, withoutRemote)
  assert.equal(layers().folder, "Offline without remote.")
  project = PROJECT
  await twice()
  assert.equal(writes.length, withoutRemote)
  assert.equal(layers().folder, "Late old reply.")
  assert.equal(layers().memories.find((item) => item.topic === "Run")?.lesson, "Run the suite.")
  assert.equal(layers().memories.length, 2)
  assert.equal(held.get(original)?.[`shared:${next}`]?.value, "New project.")
  console.log("ok  replacement, missing remote and return neither retarget local words nor delete the previous owner's rules")
  const approved = `trust:example:${PROJECT}`
  assert.equal(held.get(original)?.[approved], undefined)
  await follower().keepTrust(folder, "example")
  assert.equal(held.get(original)?.[approved]?.value, true)
  scope = b
  await twice()
  assert.equal(held.get(owner())?.[approved], undefined)
  resolving = () => { scope = a }
  const granted = writes.length
  await follower().keepTrust(folder, "example")
  assert.equal(writes.length, granted, "an approval cannot cross a switch during repository discovery")
  console.log("ok  a local harness's path trust is not an approval from another account")
  scope = { ...a, account: "retention" }
  const saved = local.saveMemory({ scope: "you", topic: "Seed", lesson: "Initial." })
  assert.ok("file" in saved)
  await writeFile(saved.file, Array.from({ length: 61 }, (_, i) => `## Rule ${i}\n\nFixture ${i}.\n`).join("\n"))
  await twice()
  const topics = layers().memories
  assert.equal(topics.length, 61)
  const firstId = topics.find((item) => item.topic === "Rule 0")!.id
  const lastId = topics.find((item) => item.topic === "Rule 60")!.id
  local.saveMemory({ scope: "you", topic: "Rule 60", lesson: "Edited." })
  await twice()
  assert.ok(held.get(owner())?.[`memory:${firstId}`]?.value)
  offline = true
  assert.ok(local.forgetMemory(firstId))
  await follower().follow()
  offline = false
  await twice()
  assert.equal(held.get(owner())?.[`memory:${firstId}`]?.value, null)
  await writeFile(saved.file, "")
  await twice()
  assert.equal(held.get(owner())?.[`memory:${lastId}`]?.value, null)
  assert.equal(local.personRulesFile()?.removedMemories, undefined)
  console.log("ok  editing above 60 retains every topic, offline Forget and Markdown removals still sync")

  for (const mode of ["in flight", "lost response", "newer remote edit"]) {
    scope = { ...a, account: mode }
    const created = local.saveMemory({ scope: "you", topic: "First", lesson: "Initial." })
    assert.ok("id" in created)
    const key = `memory:${created.id}`
    during = async () => {
      if (mode !== "in flight") throw new Error("Response lost after acceptance")
      assert.ok(local.forgetMemory(created.id))
    }
    await follower().follow()
    const remote = held.get(owner())!
    assert.ok(remote[key]?.value)
    if (mode !== "in flight") assert.ok(local.forgetMemory(created.id))
    // Each follow opens a new journal reader. The restart begins offline.
    offline = true
    await follower().follow()
    offline = false
    if (mode === "newer remote edit") {
      remote[key] = { op: randomUUID(), at: ++clock, value: { topic: "First", lesson: "Updated.", scope: "you", savedAt: clock, confirmedAt: clock } }
    }
    await twice()
    await follower().follow()
    if (mode === "newer remote edit") {
      assert.equal(layers().memories[0]?.lesson, "Updated.")
      assert.ok(held.get(owner())?.[key]?.value)
    } else {
      assert.equal(layers().memories.length, 0, mode)
      assert.equal(held.get(owner())?.[key]?.value, null, mode)
    }
  }
  console.log("ok  Forget during a first save survives delayed and lost replies without deleting a newer edit")

  for (const mode of ["running", "restart", "offline"]) {
    let time = 101
    const key = "memory:retry"
    const lesson = { topic: "First", lesson: "Initial.", scope: "you", savedAt: time, confirmedAt: time }
    const file: PersonRules = { folders: {}, memories: [{ id: "retry", ...lesson }] }
    const attempts: AccountRules[] = []
    let remote: AccountRules = {}
    const start = () => new RulesAccount({
      now: () => time,
      file: join(root, mode, "rules-account.json"),
      projectOf: async () => undefined,
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [] },
      store: {
        read: async () => ({ rules: remote, revision: time }),
        write: async (delta) => {
          attempts.push(delta)
          if (time === 102 && mode === "offline") throw new Error("Offline")
          remote = applyPreferenceWrites(remote, delta, time).preferences
          if (time === 102) throw new Error("Lost Forget reply")
          return { rules: remote, revision: time }
        },
      },
    })
    let client = start()
    await client.follow()
    time = 102
    file.memories = []
    file.removedMemories = ["retry"]
    await client.follow()
    if (mode !== "offline") {
      assert.equal(remote[key]?.value, null)
      time = 103
      remote = applyPreferenceWrites(remote, { [key]: { op: randomUUID(), at: time, value: { ...lesson, lesson: "Newer.", confirmedAt: time } } }, time).preferences
    }
    if (mode !== "running") client = start()
    for (time = 104; time <= 107; time++) await client.follow()
    if (mode === "offline") {
      assert.equal(attempts.length, 3)
      assert.deepEqual(attempts[2], attempts[1], "an unchanged account receives the original timestamp and operation")
      assert.equal(remote[key]?.value, null)
    } else {
      assert.equal(attempts.length, 2, `a new remote save must survive the lost Forget reply (${mode})`)
      assert.equal(MemorySchema.parse(file.memories[0]).lesson, "Newer.")
      assert.equal(remote[key]?.at, 103)
    }
  }
  console.log("ok  a lost Forget reply cannot delete a newer save")

  await delayedRefusal()
  console.log("ok  a delayed refusal cannot resend rules with the next enrollment")
} finally {
  await rm(root, { recursive: true, force: true })
}

/** Hold a real rules request through sign-out and a fresh enrollment. All replies stay in process. */
async function delayedRefusal() {
  const url = "https://example.com"
  const account = { id: "person", name: "Person", image: null, email: "person@example.com", entitlements: ["cloud"] }
  const device = { id: "one", kind: "desktop", name: "Device", platform: "linux", appVersion: "0", enrolledBy: "browser", createdAt: "0", lastSeenAt: "0" }
  const secrets = memorySecrets()
  await secrets.write("mako-sign-in", "fixture", JSON.stringify({ version: 1, cloud: url, credential: randomUUID(), device, account }))
  const entered = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<number>()
  let sent = 0
  const http = await heavy.undici.load("the rules test's in-process replies")
  const answer = async (target: URL, request: { method: string }) => {
    if (target.pathname === "/v1/devices/token") return Response.json({ device, account, connection: { token: randomUUID(), expiresAt: Math.floor(Date.now() / 1000) + 300 } })
    if (request.method === "PATCH") {
      sent++
      entered.resolve()
      return new Response("", { status: await reply.promise })
    }
    if (request.method === "DELETE") return Response.json({})
    if (target.pathname === "/oauth/device/code") return Response.json({ device_code: randomUUID(), user_code: randomUUID(), verification_uri: url, expires_in: 30, interval: 1 })
    if (target.pathname === "/oauth/token") return Response.json({ access_token: randomUUID(), refresh_token: "mako_dc_" + "x".repeat(43), expires_in: 300, device: { ...device, id: "two" }, account })
    throw new Error("Unexpected request")
  }
  const stub = mock.method(heavy.undici, "load", async () => ({ ...http, fetch: answer }))
  const cloud = new CloudAccounts({
    url, links: false, secrets, secretName: "fixture", eventCursors: memoryAccountEventCursors(),
    onChange: () => {}, openExternal: async () => {}, device: async () => device,
  })
  try {
    await cloud.ready()
    assert.equal(cloud.rulesScope()?.device, "one")
    const result = assert.rejects(cloud.writeAccountRules({ you: { value: "Sample.", at: 42, op: "change" } }))
    await entered.promise
    await cloud.signOut()
    await cloud.join(() => {})
    assert.equal(cloud.rulesScope()?.device, "two")
    reply.resolve(401)
    await result
    assert.equal(sent, 1, "a delayed 401 cannot retry the previous enrollment's PATCH")
    const loading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    stub.mock.mockImplementationOnce(async () => {
      loading.resolve()
      await resume.promise
      return { ...http, fetch: answer }
    })
    const stale = assert.rejects(cloud.writeAccountRules({ you: { value: "Later.", at: 43, op: "next" } }))
    await loading.promise
    await cloud.signOut()
    resume.resolve()
    await stale
    assert.equal(sent, 1, "a request cannot begin after sign-out during HTTP setup")
  } finally {
    await cloud.close()
    stub.mock.restore()
  }
}
