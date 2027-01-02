import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AccountEventSchema } from "@mako/protocol/account-events"
import { rulesForProject, type AccountRules, type AccountRulesAnswer } from "@mako/protocol/account-rules"
import { applyPreferenceWrites } from "@mako/protocol/preferences"
import { SyncAreas } from "@mako/host/base/sync-areas"
import { z } from "zod"
import { MemorySchema } from "@mako/host/contracts/memory"
import { recallAnswer } from "@mako/host/contracts/memory-recall"
import { Apexes } from "@mako/host/conversations/apexes"
import { RulesAccount, accountRulesRoot, type PersonRules, type RulesScope } from "@mako/host/tools/rules-account"
import { ProjectIdentities } from "@mako/host/conversations/project-identities"
import { projectKeyOf } from "@mako/host/contracts/project-identity"

/**
 * How the person's rules and lessons reach their other devices, beyond `test-rules-account.ts`: lessons saved before
 * rules followed the account are taken into it and recall again; a project folder of several repositories syncs by
 * one of them; a write reaches another device on the account's word; a look reads each repository's config only when
 * it changed and confirms only the folders it used; one Windows folder spelled two ways is one folder; and each look
 * says where it stands in Settings › Diagnostics.
 * Scratch folders, a stand-in for the account.
 */
const OlderProfileSchema = z.lazy(() => z.looseObject({ version: z.literal(1), folders: z.record(z.string(), z.object({})), memories: z.array(MemorySchema).optional() }))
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
/** The account's key for each folder's project, as the host asks it: by the portable identity the rail groups by. */
function identities() {
  const known = new ProjectIdentities({ project: (folder) => folder, projectFolders: () => [] })
  return { projectOf: async (folder: string) => projectKeyOf(await known.identity(folder)) }
}
async function repository(folder: string, remote: string, modified?: Date): Promise<string> {
  await mkdir(join(folder, ".git"), { recursive: true })
  const config = join(folder, ".git", "config")
  await writeFile(config, `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${remote}\n`)
  if (modified) await utimes(config, modified, modified)
  return config
}

try {
  // No Thread is open. An unavailable file is different from an intentional empty document.
  {
    const userRoot = join(root, "markdown")
    const folder = join(root, "markdown-repo")
    let project = "github.com/acme/markdown"
    const local = apexes(userRoot)
    const saved = local.saveMemory({ scope: "you-folder", folder, topic: "Checks", lesson: "Run tests." })
    if ("refused" in saved) throw new Error(saved.why)
    const remote = account()
    const follower = new RulesAccount({
      scope: () => scope, store: remote.store, projectOf: async () => project,
      rules: { read: () => local.personRulesFile(), change: change => local.changePersonRules(change), folders: () => local.ruleFolders() },
      file: join(userRoot, "rules-account.json"),
    })
    await follower.follow()
    const key = `memory:${saved.id}`
    const original = remote.rules()[key]
    assert.ok(original?.value)
    const index = join(accountRulesRoot(userRoot, scope), "rule-layers.json")
    const backup = await readFile(index)
    const converted = JSON.parse(backup.toString())
    assert.equal(OlderProfileSchema.safeParse(converted).success, false)
    assert.doesNotMatch(backup.toString(), /Run tests/)
    const journal = join(accountRulesRoot(userRoot, scope), "rules-account.json")
    assert.doesNotMatch(await readFile(journal, "utf8"), /Run tests/)
    // Simulate a device upgrading after its last successful sync, with no edits to send.
    await writeFile(journal, JSON.stringify({ version: 1, projects: { [folder]: project }, agreed: remote.rules() }))
    await follower.upgradeJournals()
    assert.doesNotMatch(await readFile(journal, "utf8"), /Run tests/)
    await follower.follow()
    assert.deepEqual(remote.rules()[key], original, "import does not publish a new operation")
    const compact = await readFile(journal, "utf8")
    assert.equal(JSON.parse(compact).version, 2)
    assert.doesNotMatch(compact, /Run tests/)
    await follower.follow()
    assert.equal(await readFile(journal, "utf8"), compact)
    const partial = { ...converted, memoryFiles: undefined }
    await writeFile(index, JSON.stringify(partial))
    assert.equal(local.personRulesFile(), undefined, "a profile with no document list must never erase Markdown")
    await follower.follow()
    assert.deepEqual(remote.rules()[key], original)
    assert.match(await readFile(saved.file, "utf8"), /Run tests/)
    await rm(index)
    assert.equal(local.personRulesFile(), undefined, "a lost index must never look like an empty profile")
    await follower.follow()
    assert.deepEqual(remote.rules()[key], original)
    await writeFile(index, backup)
    await rm(saved.file)
    for (const incomplete of [undefined, "## Checks\n", "no heading"]) {
      if (incomplete !== undefined) await writeFile(saved.file, incomplete)
      assert.equal(local.personRulesFile(), undefined)
      local.changePersonRules(() => assert.fail("no edits while a memory file is unavailable"))
      await follower.follow()
      assert.deepEqual(remote.rules()[key], original)
    }
    await writeFile(saved.file, "## Checks\n\nRun lint first.\n")
    await follower.follow()
    assert.match(JSON.stringify(remote.rules()[key]), /Run lint first/)
    assert.doesNotMatch(await readFile(index, "utf8"), /Run lint first/)
    const revised = remote.rules()[key]
    await follower.follow()
    assert.deepEqual(remote.rules()[key], revised)
    const prior = MemorySchema.parse(local.personRulesFile()?.memories[0])
    const fromOlder = {
      version: 1, folders: {},
      memoryFiles: [{ ...JSON.parse(await readFile(index, "utf8")).memoryFiles[0], entries: undefined }],
      memories: [{ ...prior, lesson: "Keep both checks.", confirmedAt: prior.confirmedAt + 1 }],
    }
    await writeFile(index, JSON.stringify(fromOlder))
    await writeFile(saved.file, "## Checks\n\nConflicting edit.\n")
    assert.equal(local.personRulesFile(), undefined, "conflicting edits keep both sources and pause sync")
    await writeFile(saved.file, "## Checks\n\nRun lint first.\n")
    await follower.follow()
    assert.match(await readFile(saved.file, "utf8"), /Keep both checks/)
    await writeFile(saved.file, "")
    assert.deepEqual(local.ruleFolders(), [folder])
    await follower.follow()
    assert.equal(remote.rules()[key]?.value, null)
    await writeFile(saved.file, "## External\n\nOriginal project.\n")
    await follower.follow()
    project = "github.com/acme/replacement"
    await follower.follow()
    assert.equal(await readFile(saved.file, "utf8"), "")
    await writeFile(saved.file, "## External\n\nNew project.\n")
    await follower.follow()
    assert.deepEqual(rulesForProject(remote.rules(), "github.com/acme/markdown").memories.map(item => item.lesson), ["Original project."])
    assert.deepEqual(rulesForProject(remote.rules(), "github.com/acme/replacement").memories.map(item => item.lesson), ["New project."])
    console.log("ok  missing and incomplete files never delete account lessons, an empty file does")
  }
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
    for (const owner of [userRoot, scoped]) {
      const index = await readFile(join(owner, "rule-layers.json"), "utf8")
      assert.equal(JSON.parse(index).version, 2, "opening the host migrates before any call")
      assert.doesNotMatch(index, /before a pull request/)
    }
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

    // A device whose agreement is new still reads the account before taking anything in: a lesson or folder rules
    // another device removed from the account since stay removed, though nothing on this device recorded it.
    const fresh = join(root, "fresh")
    const repo = join(root, "fresh-repo")
    await repository(repo, "https://github.com/acme/notes")
    await mkdir(fresh, { recursive: true })
    await writeFile(join(fresh, "rule-layers.json"), JSON.stringify({
      version: 1,
      folders: { [repo]: { you: "Mine for this repository.", shared: "Removed for everyone." } },
      memories: [lesson("gone-elsewhere", "Another device forgot this one."), lesson("still-here", "Nobody forgot this one.")],
    }))
    const elsewhere = account()
    await elsewhere.store.write({
      "memory:gone-elsewhere": { value: null, at: 3_000, op: "elsewhere-1" },
      "shared:github.com/acme/notes": { value: null, at: 3_000, op: "elsewhere-2" },
    })
    const newer = apexes(fresh)
    await new RulesAccount({
      scope: () => scope, store: elsewhere.store,
      rules: { read: () => newer.personRulesFile(), change: (change) => newer.changePersonRules(change), folders: () => [folder, repo] },
      projectOf: identities().projectOf, file: join(fresh, "rules-account.json"), legacy: join(fresh, "rule-layers.json"),
    }).follow()
    assert.deepEqual(newer.personLayers(folder).memories.map((memory) => memory.id), ["still-here"], "a lesson the account removed isn't taken back from the old file")
    assert.equal(newer.personRulesFile()?.folders[repo]?.shared, undefined, "nor folder rules it removed")
    assert.equal(newer.personLayers(repo).youFolder, "Mine for this repository.", "while the person's own, still unsettled, come in")
    assert.equal(elsewhere.rules()["memory:gone-elsewhere"]?.value, null, "and the account's removal stands")
    console.log("ok  a removal the account holds keeps the older file from bringing a lesson or folder rules back")
  }

  // ── A project folder of several repositories, and the account's word ──
  {
    const shared = account()
    const device = async (name: string, members: Record<string, string>) => {
      const folder = join(root, name, "project")
      for (const [member, remote] of Object.entries(members)) await repository(join(folder, member), remote)
      await mkdir(join(root, name, "notes"), { recursive: true })
      const file: PersonRules = { folders: {}, memories: [] }
      // A new reading of the folders when asked: the host reads a project folder's members again as it learns of them.
      let projects = identities()
      const follow = new RulesAccount({
        store: shared.store,
        rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [folder, join(root, name, "notes")] },
        projectOf: (folder) => projects.projectOf(folder),
        file: join(root, name, "rules-account.json"),
      })
      return { folder, file, follow, projects: () => projects, reread: () => (projects = identities()) }
    }
    const mac = await device("mac", { web: "git@github.com:acme/web.git", api: "https://github.com/acme/api.git" })
    const pc = await device("pc", { api: "git@github.com:acme/api.git", web: "https://github.com/acme/web", docs: "https://github.com/acme/docs" })
    assert.equal(await mac.projects().projectOf(mac.folder), "github.com/acme/api/..")
    assert.equal(await pc.projects().projectOf(pc.folder), "github.com/acme/api/..", "the same project folder on another device, with a member more, is the same project")
    assert.equal(await mac.projects().projectOf(join(root, "mac", "notes")), undefined, "a folder that holds no repository has none")

    // The portable identity decides what a project folder is: the home folder and a folder of more than twelve
    // clones are none, and the same repositories under other names, in another order, are one.
    const home = join(root, "someone")
    for (const [name, remote] of [["dotfiles", "https://github.com/someone/dotfiles"], ["blog", "https://github.com/someone/blog"]] as const)
      await repository(join(home, name), remote)
    const before = process.env.HOME
    process.env.HOME = home
    try {
      assert.equal(await identities().projectOf(home), undefined, "the home folder, however many clones it holds, is no project")
    } finally {
      process.env.HOME = before
    }
    const code = join(home, "code")
    for (let index = 0; index < 13; index++) await repository(join(code, `clone-${index}`), `https://github.com/someone/clone-${index}`)
    assert.equal(await identities().projectOf(code), undefined, "a folder of more than twelve clones is a folder of projects")
    await repository(join(home, "first", "b-web"), "https://github.com/acme/web")
    await repository(join(home, "first", "a-api"), "https://github.com/acme/api")
    await repository(join(home, "second", "z-api"), "https://github.com/acme/api")
    await repository(join(home, "second", "y-web"), "https://github.com/acme/web")
    const named = identities()
    assert.equal(await named.projectOf(join(home, "first")), "github.com/acme/api/..")
    assert.equal(await named.projectOf(join(home, "second")), "github.com/acme/api/..", "named by the first repository, not the folder's order or names")
    console.log("ok  a project folder is what the portable identity says: never the home folder or a folder of projects")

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

    // A repository added that sorts first renames the project folder: its rules and lessons stay with it, and go to
    // the account under the new name.
    await repository(join(mac.folder, "aardvark"), "https://github.com/acme/aardvark")
    mac.reread()
    await mac.follow.follow()
    assert.deepEqual(mac.file.memories.map((memory) => MemorySchema.parse(memory).id), ["multi"], "the folder's lesson stays")
    assert.equal(mac.file.detached, undefined, "nothing is set aside as another project's")
    assert.equal(shared.rules()["shared:github.com/acme/aardvark/.."]?.value, "Both repositories ship together.", "its rules go under the folder's new name")
    console.log("ok  a project folder renamed by a repository it gained keeps its rules and lessons")
  }

  // ── A repository's folder that files under a project folder of several keeps its rules ──
  {
    // Before, a repository inside a project folder was keyed by its own remote; once this device knows the project
    // folder, it's the project's. Its rules are the same folder's under the project's key, never another project's, and
    // what the account kept under the repository's stays there for a clone of it on its own.
    const shared = account()
    const platform = join(root, "member", "platform")
    const web = join(platform, "web")
    await repository(web, "https://github.com/acme/web")
    await repository(join(platform, "api"), "https://github.com/acme/api")
    const file: PersonRules = { folders: { [web]: { shared: "Ship the web app behind the API.", sharedAt: 1_000 } }, memories: [] }
    let known = new ProjectIdentities({ project: (folder) => folder, projectFolders: () => [] })
    const follow = new RulesAccount({
      store: shared.store,
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [web] },
      projectOf: async (folder) => projectKeyOf(await known.identity(folder)),
      earlierOf: async (folder) => (await known.keys(folder)).slice(1).flatMap((key) => projectKeyOf(key) ?? []),
      file: join(root, "member", "rules-account.json"),
    })
    await follow.follow()
    assert.equal(shared.rules()["shared:github.com/acme/web"]?.value, "Ship the web app behind the API.", "first kept by the repository's key")
    known = new ProjectIdentities({ project: (folder) => folder, projectFolders: () => [platform] })
    assert.deepEqual(await known.keys(web), ["github.com/acme/api/..", "github.com/acme/web"])
    await follow.follow()
    assert.equal(file.detached, undefined, "nothing is set aside as another project's")
    assert.equal(file.folders[web]?.shared, "Ship the web app behind the API.", "the folder keeps its rules")
    assert.equal(shared.rules()["shared:github.com/acme/api/.."]?.value, "Ship the web app behind the API.", "and they go up under the project's key")
    assert.equal(shared.rules()["shared:github.com/acme/web"]?.value, "Ship the web app behind the API.", "while the repository's stay for a clone of it")
    console.log("ok  a repository's folder that files under a project folder keeps its rules under the project's key")
  }

  // ── A folder that gains a project keeps its lessons ──
  {
    const folder = join(root, "gains", "project")
    await mkdir(folder, { recursive: true })
    const file: PersonRules = { folders: {}, memories: [{ id: "early", scope: "folder", folder, topic: "Early", lesson: "Saved before the folder held a repository.", savedAt: 1_000, confirmedAt: 1_000 }] }
    const shared = account()
    let projects = identities()
    const follow = new RulesAccount({
      store: shared.store,
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [folder] },
      projectOf: (asked) => projects.projectOf(asked),
      file: join(root, "gains", "rules-account.json"),
    })
    await follow.follow()
    assert.deepEqual(follow.staying(), [folder])
    await repository(join(folder, "app"), "https://github.com/acme/app")
    await repository(join(folder, "site"), "https://github.com/acme/site")
    projects = identities()
    await follow.follow()
    assert.deepEqual(file.memories.map((memory) => MemorySchema.parse(memory).id), ["early"], "the lesson stays with its folder, never detached")
    assert.equal(file.detached, undefined)
    assert.ok(shared.rules()["memory:early"], "and now reaches the account")
    console.log("ok  a folder that gains a project keeps its lessons and sends them")
  }

  // ── Only the folders of the projects a look used are asked again ──
  {
    const projects = identities()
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
      projectOf: async (folder) => {
        asked++
        return projects.projectOf(folder)
      },
      file: join(root, "many", "rules-account.json"),
    })
    await follow.follow()
    asked = 0
    await follow.follow()
    assert.equal(asked, 40, "a look asks once a folder, and confirms nothing: it sent and took nothing")
    file.folders[folders[3]!] = { shared: "One project's rule.", sharedAt: 7_000 }
    asked = 0
    await follow.follow("edit")
    assert.equal(asked, 42, "a look that sends one project's rules confirms that project's folder alone, before it sends and before it takes")
    assert.equal(await projects.projectOf(join(folders[2]!, "src")), "github.com/acme/repo-2/src", "a folder inside a repository is named with its place in it")
    console.log("ok  a rules look confirms only the folders of the projects it used")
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

  // ── Each look reports where the rules stand, as Settings › Diagnostics reads it ──
  {
    const areas = new SyncAreas()
    const stop = areas.follow()
    const shared = account()
    let reachable = false
    const file: PersonRules = { folders: {}, memories: [] }
    const follow = new RulesAccount({
      store: { read: async () => (reachable ? shared.store.read() : Promise.reject(new Error("offline"))), write: shared.store.write },
      rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [] },
      projectOf: async () => undefined,
      file: join(root, "areas", "rules-account.json"),
    })
    const rules = () => areas.readings().areas.find((area) => area.area === "rules-sync")
    await follow.follow("event")
    assert.equal(rules()?.state, "failing")
    assert.equal(rules()?.failing?.reason, "account-unreachable", "a look that can't reach the account says so by its reason")
    reachable = true
    await follow.follow("poll")
    assert.equal(rules()?.state, "ok", "the next look that reaches it clears the failure")
    assert.equal(rules()?.label, "Your rules and lessons")
    assert.equal(rules()?.facts?.why, "poll")
    stop()
    console.log("ok  each rules look says where the rules stand, and why it failed, in Settings › Diagnostics")
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
