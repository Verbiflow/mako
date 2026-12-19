import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AccountEventSchema } from "@mako/protocol/account-events"
import { type AccountRules, type AccountRulesAnswer } from "@mako/protocol/account-rules"
import { applyPreferenceWrites } from "@mako/protocol/preferences"
import { MemorySchema } from "@mako/host/contracts/memory"
import { recallAnswer } from "@mako/host/contracts/memory-recall"
import { Apexes } from "@mako/host/conversations/apexes"
import { RulesAccount, accountRulesRoot, type PersonRules, type RulesScope } from "@mako/host/tools/rules-account"
import { RulesProjects } from "@mako/host/tools/rules-projects"

/**
 * How the person's rules and lessons reach their other devices, beyond `test-rules-account.ts`: lessons saved before
 * rules followed the account are taken into it and recall again; a project folder of several repositories syncs by
 * one of them; a write reaches another device on the account's word; a look reads each repository's config only when
 * it changed and confirms only the folders it used; and one Windows folder spelled two ways is one folder.
 * Scratch folders, a stand-in for the account.
 */
const root = await mkdtemp(join(tmpdir(), "mako-rules-sync-"))
const scope: RulesScope = { cloud: "https://example.com", account: "person", device: "one", createdAt: "1" }
const apexes = (userRoot: string) => new Apexes({
  userRoot,
  rulesRoot: () => accountRulesRoot(userRoot, scope),
  store: () => undefined,
  agents: () => undefined,
  live: { session: () => undefined, listed: () => [], held: () => undefined, submit: () => {} },
  startLive: async () => {},
  emit: () => {},
})
/** The account's rules, as the gateway keeps them, saying each change to every device as `rules-changed` does. */
function account() {
  let held: AccountRulesAnswer = { rules: {}, revision: 0 }
  const heard = new Set<(revision: number) => void>()
  return {
    heard,
    rules: () => held.rules,
    store: {
      read: async () => held,
      write: async (rules: AccountRules) => {
        const { preferences, changed } = applyPreferenceWrites(held.rules, rules, Date.now())
        if (!Object.keys(changed).length) return held
        held = { rules: preferences, revision: held.revision + 1 }
        const event = AccountEventSchema.parse({ type: "rules-changed", revision: held.revision })
        if (event.type === "rules-changed") for (const listener of heard) listener(event.revision)
        return held
      },
    },
  }
}
async function repository(folder: string, remote: string, modified?: Date): Promise<string> {
  await mkdir(join(folder, ".git"), { recursive: true })
  const config = join(folder, ".git", "config")
  await writeFile(config, `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${remote}\n`)
  if (modified) await utimes(config, modified, modified)
  return config
}

try {
  // ── Lessons saved before rules followed the account ──
  {
    const userRoot = join(root, "legacy")
    const folder = "/Users/someone/projects"
    const lesson = (id: string, words: string) => ({ id, scope: "folder", folder, topic: words.split(" ").slice(0, 3).join(" "), lesson: words, savedAt: 1_000, confirmedAt: 1_000 })
    await mkdir(userRoot, { recursive: true })
    await writeFile(join(userRoot, "rule-layers.json"), JSON.stringify({
      version: 1,
      folders: { [folder]: { you: "Keep notes short." } },
      memories: [
        lesson("kept-in-both", "Run the checks before a pull request."),
        lesson("only-legacy-a", "A reset credit is used before the plan limit is hit."),
        lesson("only-legacy-b", "Remote access between a person's own devices is free."),
        lesson("removed-there", "This one was forgotten on another device."),
      ],
    }))
    // What the device and the account agreed before agreements were kept per account: the account removed one.
    await writeFile(join(userRoot, "rules-account.json"), JSON.stringify({ version: 1, agreed: { "memory:removed-there": { value: null, at: 2_000, op: "x" } }, projects: {} }))
    const scoped = accountRulesRoot(userRoot, scope)
    await mkdir(scoped, { recursive: true })
    await writeFile(join(scoped, "rule-layers.json"), JSON.stringify({ version: 1, folders: {}, memories: [lesson("kept-in-both", "Run the checks before a pull request.")] }))
    const local = apexes(userRoot)
    const recalled = (query: string) => {
      const answer = recallAnswer(local.personLayers(folder).memories, { query }, () => undefined)
      return "memories" in answer ? answer.memories.map((memory) => memory.lesson) : []
    }
    assert.deepEqual(recalled("reset credit plan limit"), [], "before: the lesson saved before the account is lost to recall")
    const { store } = account()
    const follower = new RulesAccount({
      scope: () => scope,
      store,
      rules: { read: () => local.personRulesFile(), change: (change) => local.changePersonRules(change), folders: () => [folder] },
      projectOf: async () => undefined,
      file: join(userRoot, "rules-account.json"),
      legacy: join(userRoot, "rule-layers.json"),
    })
    await follower.follow()
    const ids = local.personLayers(folder).memories.map((memory) => memory.id).sort()
    assert.deepEqual(ids, ["kept-in-both", "only-legacy-a", "only-legacy-b"], "each lesson the account's copy lacks is taken in once; one the account removed stays removed")
    assert.equal(local.personLayers(folder).youFolder, "Keep notes short.", "and the folder's own rules")
    assert.ok(recalled("reset credit plan limit").includes("A reset credit is used before the plan limit is hit."))
    assert.ok(recalled("remote access devices free").includes("Remote access between a person's own devices is free."))
    assert.deepEqual(follower.staying(), [folder], "a folder with no repository is said to stay on this device")
    local.forgetMemory("only-legacy-a")
    await follower.follow()
    assert.ok(!local.personLayers(folder).memories.some((memory) => memory.id === "only-legacy-a"), "taken in once: a lesson forgotten after isn't put back")
    console.log("ok  lessons saved before rules followed the account are taken in once and recall again")

    // A device that followed two accounts can't tell whose the older file was: nothing is taken.
    const shared = join(root, "shared")
    await mkdir(join(shared, "rules", "someone-else"), { recursive: true })
    await writeFile(join(shared, "rule-layers.json"), JSON.stringify({ version: 1, folders: {}, memories: [lesson("whose", "Nobody can tell whose this is.")] }))
    const other = apexes(shared)
    await new RulesAccount({
      scope: () => scope, store: account().store,
      rules: { read: () => other.personRulesFile(), change: (change) => other.changePersonRules(change), folders: () => [] },
      projectOf: async () => undefined, file: join(shared, "rules-account.json"), legacy: join(shared, "rule-layers.json"),
    }).follow()
    assert.deepEqual(other.personLayers(folder).memories, [])
    console.log("ok  on a device that followed more than one account, the older file stays where it is")
  }

  // ── A project folder of several repositories, and the account's word ──
  {
    const shared = account()
    const device = async (name: string, members: Record<string, string>) => {
      const folder = join(root, name, "project")
      for (const [member, remote] of Object.entries(members)) await repository(join(folder, member), remote)
      await mkdir(join(root, name, "notes"), { recursive: true })
      const file: PersonRules = { folders: {}, memories: [] }
      const projects = new RulesProjects()
      const follow = new RulesAccount({
        store: shared.store,
        rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [folder, join(root, name, "notes")] },
        projectOf: projects.projectOf,
        file: join(root, name, "rules-account.json"),
      })
      return { folder, file, follow, projects }
    }
    const mac = await device("mac", { web: "git@github.com:acme/web.git", api: "https://github.com/acme/api.git" })
    const pc = await device("pc", { api: "git@github.com:acme/api.git", web: "https://github.com/acme/web", docs: "https://github.com/acme/docs" })
    assert.equal(await mac.projects.projectOf(mac.folder), "github.com/acme/api/..")
    assert.equal(await pc.projects.projectOf(pc.folder), "github.com/acme/api/..", "the same project folder on another device, with a member more, is the same project")
    assert.equal(await mac.projects.projectOf(join(root, "mac", "notes")), undefined, "a folder that holds no repository has none")
    await repository(join(mac.folder, "aardvark"), "https://github.com/acme/aardvark")
    assert.equal(await mac.projects.projectOf(mac.folder, "github.com/acme/api/.."), "github.com/acme/api/..", "a repository added later doesn't move the folder's rules")
    await rm(join(mac.folder, "aardvark"), { recursive: true })

    // The other device hears the account's word and looks then, without waiting for its ten-minute look.
    const heard: number[] = []
    shared.heard.add((revision) => {
      if (pc.follow.stale(revision)) heard.push(revision)
    })
    await pc.follow.follow()
    mac.file.memories.push({ id: "multi", scope: "folder", folder: mac.folder, topic: "Releases", lesson: "Release the API before the web app.", savedAt: 5_000, confirmedAt: 5_000 })
    mac.file.folders[mac.folder] = { shared: "Both repositories ship together.", sharedAt: 5_000 }
    await mac.follow.follow("edit")
    assert.equal(heard.length, 1, "the write is said to the other device, which hasn't read it")
    assert.equal(await pc.follow.follow("event"), 2)
    assert.deepEqual(pc.file.memories.map((memory) => MemorySchema.parse(memory).folder), [pc.folder], "the lesson lands in that device's own project folder")
    assert.equal(pc.file.folders[pc.folder]?.shared, "Both repositories ship together.")
    assert.ok(!pc.follow.stale(heard[0]) && !mac.follow.stale(heard[0]), "neither device looks again for a change it already has")
    console.log("ok  a project folder of several repositories syncs by one of them, and a write reaches another device by event")
  }

  // ── A folder that gains a project keeps its lessons ──
  {
    const folder = join(root, "gains", "project")
    await mkdir(folder, { recursive: true })
    const file: PersonRules = { folders: {}, memories: [{ id: "early", scope: "folder", folder, topic: "Early", lesson: "Saved before the folder held a repository.", savedAt: 1_000, confirmedAt: 1_000 }] }
    const shared = account()
    const follow = new RulesAccount({
      store: shared.store,
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [folder] },
      projectOf: new RulesProjects().projectOf,
      file: join(root, "gains", "rules-account.json"),
    })
    await follow.follow()
    assert.deepEqual(follow.staying(), [folder])
    await repository(join(folder, "app"), "https://github.com/acme/app")
    await follow.follow()
    assert.deepEqual(file.memories.map((memory) => MemorySchema.parse(memory).id), ["early"], "the lesson stays with its folder, never detached")
    assert.equal(file.detached, undefined)
    assert.ok(shared.rules()["memory:early"], "and now reaches the account")
    console.log("ok  a folder that gains a project keeps its lessons and sends them")
  }

  // ── Each repository's config read once until it changes; only what the look used is confirmed ──
  {
    const projects = new RulesProjects()
    const folders: string[] = []
    const old = new Date(Date.now() - 60_000)
    for (let index = 0; index < 40; index++) {
      const folder = join(root, "many", `repo-${index}`)
      await repository(folder, `https://github.com/acme/repo-${index}`, old)
      folders.push(folder)
    }
    let asked = 0
    const file: PersonRules = { folders: {}, memories: [] }
    const follow = new RulesAccount({
      store: account().store,
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => folders },
      projectOf: async (folder, known) => {
        asked++
        return projects.projectOf(folder, known)
      },
      file: join(root, "many", "rules-account.json"),
    })
    await follow.follow()
    assert.equal(projects.reads, 40, "the first look reads each repository's config")
    asked = 0
    await follow.follow()
    assert.equal(projects.reads, 40, "the next reads none: no config changed")
    assert.equal(asked, 40, "and confirms nothing: it sent and took nothing")
    file.folders[folders[3]!] = { shared: "One project's rule.", sharedAt: 7_000 }
    asked = 0
    await follow.follow("edit")
    assert.equal(asked, 42, "a look that sends one project's rules confirms that project's folder alone, before it sends and before it takes")
    await writeFile(join(folders[7]!, ".git", "config"), `[remote "origin"]\n\turl = https://github.com/acme/moved\n`)
    await follow.follow()
    assert.equal(projects.reads, 41, "a changed config is read again, and only it")
    assert.equal(await projects.projectOf(folders[7]!), "github.com/acme/moved")
    assert.equal(await projects.projectOf(join(folders[2]!, "src")), "github.com/acme/repo-2/src", "a folder inside a repository is named with its place in it")
    console.log("ok  a rules look reads a repository's config only when it changed, and confirms only the folders it used")
  }

  // ── One Windows folder, two spellings ──
  {
    const spellings = ["C:\\Users\\someone\\Projects\\App", "c:\\users\\someone\\projects\\app", "\\\\?\\C:\\Users\\someone\\Projects\\App"]
    const asked: string[] = []
    const file: PersonRules = { folders: {}, memories: [] }
    const path = join(root, "windows", "rules-account.json")
    const follow = new RulesAccount({
      store: account().store,
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => spellings },
      projectOf: async (folder) => {
        asked.push(folder)
        return "github.com/acme/app"
      },
      file: path,
    })
    await follow.follow()
    assert.deepEqual(asked, [spellings[0]], "asked once for the folder, however it's spelled")
    assert.deepEqual(Object.keys(JSON.parse(await readFile(path, "utf8")).projects), [spellings[0]], "bound once")
    console.log("ok  a Windows folder spelled in two cases or with \\\\?\\ is one folder")
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
