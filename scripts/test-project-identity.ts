import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { projectKey } from "@mako/protocol/account-rules"
import { ReportedSessionSchema, rowsForLink, type ReportedSession } from "@mako/protocol/thread-listing"
import { PROJECT_IDENTITY_VERSION } from "@mako/protocol"
import { isProjectFolderIdentity, portableProjectName, PROJECT_FOLDER_RECORDS, projectFolderIdentity, projectIdentityName, projectKeyOf, repositoryIdentity, type ProjectFolderRecords } from "@mako/host/contracts/project-identity"
import { fittedProjectFolders, settleProjectFolder } from "@mako/host/contracts/project-folders"
import { PREFERENCE_SCHEMAS } from "@mako/host/contracts/preferences"
import { preferenceJsonProblem } from "@mako/protocol/preferences"
import { ProjectIdentities } from "@mako/host/conversations/project-identities"
import type { ThreadRef } from "../src/lib/types"
import type { AcpPresence } from "../src/state/acp-presence"

/**
 * One project identity (`@mako/host/contracts/project-identity`) for every Thread of a project, wherever it runs: in
 * the main checkout, a worktree Mako made or one it didn't, a repository inside a project folder of several, on
 * another device, or only as a cloud copy. The rail groups by it, the account keeps a project's choices and its cloud
 * copies by it, and a branch's name never becomes a project.
 */

// The desk's modules read the bridge as they load.
const identities = new Map<string, string | null>()
Object.assign(globalThis, {
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  window: {
    location: { search: "" },
    addEventListener() {},
    removeEventListener() {},
    mako: { projectIdentities: async (folders: string[]) => Object.fromEntries(folders.map((folder) => [folder, identities.get(folder) ?? null])) },
  },
})
const { CLOUD_COPIES, groupThreadFolders, orderThreadFolders, threadFolderKey, withCloudProjects } = await import("../src/lib/thread-folders")
const { learnProjectFolderNames, learnProjectNames, projectNamesStore } = await import("../src/state/project-names")
const { projectHints } = await import("../src/lib/rail-marks")
type ElsewhereFolder = import("../src/state/project-names").ElsewhereFolder

test("every spelling of a repository's remote is one project, and a remote only this device reaches is none", () => {
  for (const remote of ["git@github.com:Acme/Shop.git", "https://github.com/acme/shop", "https://github.com/Acme/Shop.git/", "ssh://git@github.com:22/acme/shop.git", "http://GitHub.com/acme/shop/"])
    assert.equal(portableProjectName(remote), "github.com/acme/shop", remote)
  for (const remote of ["/Users/someone/repos/shop.git", "C:\\repos\\shop", "file:///srv/shop.git", "http://127.0.0.1/shop", ""])
    assert.equal(portableProjectName(remote), undefined, remote)
  assert.equal(repositoryIdentity("git@github.com:acme/shop.git", "web\\src"), "github.com/acme/shop/web/src", "a folder inside it, with either separator")
  assert.equal(repositoryIdentity("git@github.com:acme/shop.git", "../other"), undefined)
  // The account's key (`projectKey`) for a repository on GitHub is the identity itself, so rules, index and rail agree.
  assert.equal(projectKeyOf(repositoryIdentity("git@github.com:Acme/Shop.git", "cli")), projectKey("https://github.com/acme/shop", "cli"))
  assert.equal(projectKeyOf("gitlab.example.com/acme/shop"), undefined, "the account keys GitHub projects only")
})

test("a project folder of several repositories is named by its first repository, in any order, and a folder of projects is none", () => {
  const mako = "github.com/acme/mako"
  const backend = "github.com/acme/mako-backend"
  assert.equal(projectFolderIdentity([backend, mako]), `${mako}/..`)
  assert.equal(projectFolderIdentity([mako, backend, undefined]), `${mako}/..`, "the order the folder lists them in, and a repository with no remote, change nothing")
  assert.ok(isProjectFolderIdentity(`${mako}/..`))
  assert.ok(!isProjectFolderIdentity(mako))
  assert.notEqual(projectFolderIdentity([mako, backend]), mako, "the repository on its own is another project")
  assert.equal(projectKeyOf(`${mako}/..`), `${mako}/..`, "and the account keeps it, as it keeps a project folder's rules")
  assert.equal(projectFolderIdentity([]), undefined)
  assert.equal(projectFolderIdentity([undefined]), undefined)
  assert.equal(projectFolderIdentity(Array.from({ length: 13 }, (_, index) => `github.com/someone/clone-${index}`)), undefined, "a folder of thirteen clones is a folder of projects")
})

/** A repository at `root` with `origin`, and a linked worktree of it at each of `worktrees`, as Git lays them out. */
function repository(root: string, origin: string, worktrees: string[] = []): void {
  mkdirSync(join(root, ".git", "refs"), { recursive: true })
  writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
  writeFileSync(join(root, ".git", "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n`)
  for (const [index, worktree] of worktrees.entries()) {
    const gitDir = join(root, ".git", "worktrees", `tree-${index}`)
    mkdirSync(gitDir, { recursive: true })
    mkdirSync(worktree, { recursive: true })
    writeFileSync(join(gitDir, "commondir"), "../..\n")
    writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/feat/interaction-lab\n")
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`)
  }
}

test("the host names a folder's project from its Git files, wherever the folder is a checkout of it", async () => {
  const root = mkdtempSync(join(tmpdir(), "mako-project-identity-"))
  try {
    const shop = join(root, "shop")
    // A worktree Mako made, which a Thread's record maps to the project, and one a harness made, which none does: each
    // in a folder named for its branch.
    const made = join(root, "worktrees", "shop-1", "feat-interaction-lab")
    const outside = join(root, "codex", "a1b2", "feat-measured-contact")
    repository(shop, "git@github.com:Acme/Shop.git", [made, outside])
    mkdirSync(join(shop, "web"))
    // A project folder of two repositories, a project worktree of it, and a clone of one of them on its own.
    const platform = join(root, "platform")
    repository(join(platform, "mako-backend"), "https://github.com/acme/mako-backend.git")
    repository(join(platform, "mako"), "https://github.com/acme/mako")
    const projectTree = join(root, "worktrees", "platform-1", "release")
    repository(join(projectTree, "mako-backend"), "https://github.com/acme/mako-backend.git")
    const clone = join(root, "code", "mako")
    repository(clone, "git@github.com:acme/mako.git")
    // A folder of more clones than a project holds.
    const clones = join(root, "clones")
    for (let index = 0; index < 13; index++) repository(join(clones, `clone-${index}`), `https://github.com/someone/clone-${index}`)

    const projects = new ProjectIdentities({
      // As the host's Thread store maps its worktrees: Mako's own to its project; the one a harness made, to nothing.
      project: (folder) => folder.startsWith(made) ? `${shop}${folder.slice(made.length)}` : folder.startsWith(projectTree) ? `${platform}${folder.slice(projectTree.length)}` : folder,
      projectFolders: () => [],
    })
    // The member repository is asked about before its project folder is: the answers are the same in any order.
    const answers = await projects.identities([join(projectTree, "mako-backend"), join(platform, "mako-backend"), shop, made, outside, join(shop, "web"), platform, clone, clones, join(root, "nowhere")])
    assert.equal(answers[shop], "github.com/acme/shop")
    assert.equal(answers[made], "github.com/acme/shop", "a Mako worktree is its project, never its branch")
    assert.equal(answers[outside], "github.com/acme/shop", "a Git worktree Mako didn't make is its repository's too")
    assert.equal(answers[join(shop, "web")], "github.com/acme/shop/web")
    assert.equal(answers[platform], "github.com/acme/mako/..")
    assert.equal(answers[join(platform, "mako-backend")], "github.com/acme/mako/..", "a repository inside a project folder files under it")
    assert.equal(answers[join(projectTree, "mako-backend")], "github.com/acme/mako/..", "and so does its checkout in a project worktree")
    assert.equal(answers[clone], "github.com/acme/mako", "the same repository opened on its own is its own project")
    assert.equal(answers[clones], null, "a folder of thirteen clones is no project")
    assert.equal(answers[join(root, "nowhere")], null)
    // A listing made without waiting says what's kept (`peek`); a project worktree of a project folder this device made.
    assert.equal(projects.peek(made), "github.com/acme/shop")
    const fresh = new ProjectIdentities({ project: (folder) => folder, projectFolders: () => [platform] })
    assert.equal(await fresh.identity(join(platform, "mako-backend")), "github.com/acme/mako/..", "a project folder this device's worktrees were made from is known before it's asked about")
    // What reaches each: the project's key, then a repository's own, which what the account kept before (an MCP
    // server, a rule) is under, so it still reaches the repository's Threads in the project folder.
    assert.deepEqual(await projects.keys(join(platform, "mako-backend")), ["github.com/acme/mako/..", "github.com/acme/mako-backend"])
    assert.deepEqual(await projects.keys(join(projectTree, "mako-backend")), ["github.com/acme/mako/..", "github.com/acme/mako-backend"], "and its checkout in a project worktree")
    assert.deepEqual(await projects.keys(platform), ["github.com/acme/mako/.."], "the project folder itself was never a repository's")
    assert.deepEqual(await projects.keys(clone), ["github.com/acme/mako"])
    assert.deepEqual(await projects.keys(join(root, "nowhere")), [])
    // The account's key, which the Thread index files a cloud copy under and the rail's Older Cloud copies ask by.
    assert.equal(projectKeyOf(answers[join(platform, "mako-backend")] ?? undefined), projectKeyOf(answers[platform] ?? undefined))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a project folder keeps the identity the account recorded: a repository added first, a device holding a subset or a superset", () => {
  const [api, docs, ui, web] = ["github.com/acme/api", "github.com/acme/aaa-docs", "github.com/acme/ui", "github.com/acme/web"]
  const first = settleProjectFolder({}, [ui, api], "platform", 1)
  assert.deepEqual(first, { identity: `${api}/..`, record: { members: [api, ui], name: "platform", at: 1 } }, "a new project folder is named as before, and recorded")
  const records: ProjectFolderRecords = { [first!.identity]: first!.record! }
  assert.ok(PREFERENCE_SCHEMAS["projects.folders"].safeParse(records).success, "as the account keeps it")

  const added = settleProjectFolder(records, [docs, api, ui], "platform", 2)
  assert.equal(added?.identity, `${api}/..`, "a repository added that sorts first doesn't rename the project")
  assert.deepEqual(added?.record?.members, [docs, api, ui], "and the project records it")
  assert.deepEqual(settleProjectFolder(records, [ui], "checkout", 2), { identity: `${api}/..` }, "a device holding only some of its repositories, in a folder of another name, has the same project")
  assert.equal(settleProjectFolder(records, [ui, api, web], "platform", 2)?.identity, `${api}/..`, "so does one holding more")
  assert.equal(settleProjectFolder({ [`${api}/..`]: { members: [api, docs, ui, web], at: 1 } }, [ui], "platform", 2)?.identity, `${api}/..`, "and one whose folder lost a repository")
  assert.equal(settleProjectFolder(records, [ui, web], "platform", 2)?.identity, `${api}/..`, "half of its repositories, in a folder of its name, is the project too")

  // Two projects that share one library are two: a folder with half of another's repositories and another name is new.
  const admin = "github.com/acme/admin"
  const shared = settleProjectFolder(records, [admin, ui], "admin", 3)
  assert.deepEqual(shared, { identity: `${admin}/..`, record: { members: [admin, ui], name: "admin", at: 3 } })
  records[shared!.identity] = shared!.record!
  assert.equal(settleProjectFolder(records, [ui], "admin", 4)?.identity, `${admin}/..`, "its library alone, in a folder of its name, is that project")
  assert.equal(settleProjectFolder(records, [ui], "elsewhere", 4)?.identity, `${api}/..`, "and otherwise the project recorded first")

  // A folder that overlaps both: the one it shares most with, then the one first seen in a folder of its name, then the
  // one recorded first. Neither project changes: a repository the other holds isn't added.
  assert.deepEqual(settleProjectFolder(records, [api, admin, ui], "bridge", 5), { identity: `${api}/..` })
  assert.deepEqual(settleProjectFolder(records, [api, admin, ui], "admin", 5), { identity: `${admin}/..` })
  records[`${api}/..`] = added!.record!
  assert.deepEqual(settleProjectFolder(records, [docs, api, admin, ui], "admin", 5), { identity: `${api}/..` }, "sharing more outweighs the name, and the other project's repository isn't added")

  // A new project whose first repository already names another is named by its next one.
  assert.equal(settleProjectFolder(records, [api, "github.com/acme/zed"], "other", 6)?.identity, "github.com/acme/zed/..")
  assert.equal(settleProjectFolder(records, [], "empty", 7), undefined)
})

test("the recorded project folders always fit one preference: the oldest no folder here is named by go first", () => {
  // Long identities with all the repositories a record keeps: a few dozen of them pass the account's 16 KB.
  const long = (project: number, member: number) => `github.com/${"acme".repeat(20)}/project-${project}-repository-${member}-${"x".repeat(120)}`
  const recordOf = (project: number) => ({ members: Array.from({ length: 24 }, (_, member) => long(project, member)).sort(), name: `project-${project}`, at: 1_000 + project })
  const many: ProjectFolderRecords = Object.fromEntries(Array.from({ length: 40 }, (_, project) => [`${long(project, 0)}/..`, recordOf(project)]))
  assert.ok(preferenceJsonProblem(JSON.stringify(many)), "unfitted, the account would refuse it")
  const here = new Set([`${long(0, 0)}/..`, `${long(39, 0)}/..`])
  const fitted = fittedProjectFolders(many, here)!
  assert.equal(preferenceJsonProblem(JSON.stringify(fitted)), undefined, "fitted, it's one the account keeps")
  assert.ok(PREFERENCE_SCHEMAS["projects.folders"].safeParse(fitted).success)
  assert.ok([...here].every((identity) => identity in fitted), "the oldest, named by a folder here, stays")
  const kept = Object.keys(fitted).filter((identity) => !here.has(identity)).map((identity) => fitted[identity]!.at)
  const dropped = Object.keys(many).filter((identity) => !(identity in fitted)).map((identity) => many[identity]!.at)
  assert.ok(dropped.length && Math.max(...dropped) < Math.min(...kept), "the oldest of the rest went first")
  assert.deepEqual(fittedProjectFolders({ a: { members: ["github.com/acme/a"], at: 1 } }, new Set()), { a: { members: ["github.com/acme/a"], at: 1 } }, "what fits is left as it is")
  const counted = Object.fromEntries(Array.from({ length: PROJECT_FOLDER_RECORDS + 1 }, (_, index) => [`github.com/acme/r${index}/..`, { members: [`github.com/acme/r${index}`], at: index }]))
  assert.deepEqual(Object.keys(fittedProjectFolders(counted, new Set())!).length, PROJECT_FOLDER_RECORDS, "and at most as many as it records")
  assert.equal(fittedProjectFolders(many, new Set(Object.keys(many))), undefined, "those named here that don't fit on their own: nothing is written")
})

test("a project folder's identity is the account's on every device, and each answer is read again when its files change", async () => {
  const root = mkdtempSync(join(tmpdir(), "mako-project-identity-"))
  try {
    let now = 1_000
    const book: ProjectFolderRecords = {}
    const writes: string[] = []
    const recorded = { read: () => book, record: (identity: string, record: ProjectFolderRecords[string]) => { book[identity] = record; writes.push(identity) } }
    const later = (folder: string) => {
      now += 5_000
      utimesSync(folder, now / 1000, now / 1000)
    }
    const platform = join(root, "platform")
    repository(join(platform, "mako"), "https://github.com/acme/mako")
    repository(join(platform, "mako-backend"), "https://github.com/acme/mako-backend")
    const here = new ProjectIdentities({ project: (folder) => folder, projectFolders: () => [], recorded, now: () => now })
    assert.equal(await here.identity(platform), "github.com/acme/mako/..")
    assert.deepEqual(writes, ["github.com/acme/mako/.."], "a new project folder is recorded")

    // A repository that sorts first is cloned into it: read again by its folder's stamp, the identity stays.
    repository(join(platform, "aardvark"), "https://github.com/acme/aardvark")
    assert.equal(here.peek(platform), "github.com/acme/mako/..")
    later(platform)
    assert.equal(await here.identity(platform), "github.com/acme/mako/..", "a repository added that sorts first renames nothing")
    assert.deepEqual(book["github.com/acme/mako/.."]?.members, ["github.com/acme/aardvark", "github.com/acme/mako", "github.com/acme/mako-backend"])

    // Another device holds some of its repositories in a folder of another name, and another holds them all and one more.
    const subset = join(root, "other-device", "work")
    repository(join(subset, "mako-backend"), "git@github.com:acme/mako-backend.git")
    const superset = join(root, "third-device", "platform")
    for (const name of ["aardvark", "mako", "mako-backend", "web"]) repository(join(superset, name), `https://github.com/acme/${name}`)
    const there = new ProjectIdentities({ project: (folder) => folder, projectFolders: () => [], recorded: { read: () => book }, now: () => now })
    assert.equal(await there.identity(subset), "github.com/acme/mako/..", "a device holding a subset")
    assert.equal(await there.identity(join(subset, "mako-backend")), "github.com/acme/mako/..", "and its repository in it")
    assert.equal(await there.identity(superset), "github.com/acme/mako/..", "a device holding a superset")

    // A repository's remote changes: its answer is read again from its config, at most every two seconds.
    const clone = join(root, "code", "shop")
    repository(clone, "https://github.com/acme/shop")
    assert.equal(await here.identity(clone), "github.com/acme/shop")
    writeFileSync(join(clone, ".git", "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/acme/storefront\n`)
    now += 1_000
    assert.equal(await here.identity(clone), "github.com/acme/shop", "an answer checked under two seconds ago stands")
    now += 1_500
    assert.equal(await here.identity(clone), "github.com/acme/storefront", "then a changed config is read again")

    // A repository removed from the project folder: read again, and the project keeps its identity.
    rmSync(join(platform, "mako"), { recursive: true })
    later(platform)
    assert.equal(await here.identity(platform), "github.com/acme/mako/..", "a repository removed renames nothing")
    rmSync(join(platform, "mako-backend"), { recursive: true })
    rmSync(join(platform, "aardvark"), { recursive: true })
    later(platform)
    assert.equal(await here.identity(platform), undefined, "a folder holding no repository is no project")

    // The account's records change (another device recorded first): every answer is read again.
    const fresh = join(root, "fresh")
    repository(join(fresh, "api"), "https://github.com/acme/api")
    repository(join(fresh, "tools"), "https://github.com/acme/tools")
    const device = new ProjectIdentities({ project: (folder) => folder, projectFolders: () => [], recorded: { read: () => book }, now: () => now })
    assert.equal(await device.identity(fresh), "github.com/acme/api/..")
    book["github.com/acme/tools/.."] = { members: ["github.com/acme/api", "github.com/acme/tools"], at: 1 }
    device.recordsChanged()
    assert.equal(device.peek(fresh), "github.com/acme/api/..", "what's kept stands while it's read again")
    assert.equal(await device.identity(fresh), "github.com/acme/tools/..", "and then it's the account's")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("another device lists a Session with its project's identity, and a link from before goes without it", () => {
  const row: ReportedSession = ReportedSessionSchema.parse({
    session: "00000000-0000-4000-8000-000000000001", thread: "00000000-0000-4000-8000-000000000002", conversation: "c-1", harness: "codex", state: "idle",
    createdAt: "2026-12-18T00:00:00.000Z", activityAt: "2026-12-18T00:00:00.000Z", generation: 1,
    project: { folder: "C:\\Users\\someone\\.mako\\projects\\shop", identity: "github.com/acme/shop" },
  })
  assert.deepEqual(rowsForLink([row], PROJECT_IDENTITY_VERSION)[0]?.project, row.project)
  assert.deepEqual(rowsForLink([row], PROJECT_IDENTITY_VERSION - 1)[0]?.project, { folder: "C:\\Users\\someone\\.mako\\projects\\shop" })
})

test("the rail lists each project once: its checkouts here and there, its worktrees, and a project folder's repositories", async () => {
  const home = "/Users/someone"
  const shop = `${home}/shop`
  const unmapped = `${home}/.mako/worktrees/shop-1/feat-interaction-lab`
  const outside = `${home}/.codex/worktrees/a1b2/feat-measured-contact`
  const platform = `${home}/platform`
  const member = `${platform}/mako-backend`
  const clone = `${home}/code/mako`
  for (const [folder, identity] of [[shop, "github.com/acme/shop"], [unmapped, "github.com/acme/shop"], [outside, "github.com/acme/shop"], [platform, "github.com/acme/mako/.."], [member, "github.com/acme/mako/.."], [clone, "github.com/acme/mako"], [home, null]] as const)
    identities.set(folder, identity)
  const row = (id: string, cwd: string): ThreadRef => ({ harness: "codex", nativeId: id, path: `/p/${id}.jsonl`, title: id, cwd, updatedAt: new Date(Date.UTC(2026, 11, 18, 9, Number(id.length))).toISOString() })
  const refs = [row("main", shop), row("unmapped", unmapped), row("outside", outside), row("folder", platform), row("member", member), row("clone", clone), row("home", home)]
  // Another device's Session, in its own checkout of the project, and another of a project this device hasn't cloned.
  const there = (key: string, workspace: string, projectIdentity: string): AcpPresence => ({ key, harness: "claude", cwd: `${workspace}\\feat-x`, workspace, projectIdentity, elsewhere: "Studio PC", status: "ready", createdAt: Date.UTC(2026, 11, 18, 8) })
  const live = [there("elsewhere", "C:\\Users\\someone\\.mako\\projects\\shop", "github.com/acme/shop"), there("only-there", "C:\\work\\tools", "github.com/acme/tools"), there("also-there", "D:\\other\\tools", "github.com/acme/tools")]
  const filed = () => undefined
  const here = new Set<string>()
  const others = new Map<string, ElsewhereFolder>()
  for (const each of refs) here.add(threadFolderKey(each, filed))
  for (const each of live) others.set(threadFolderKey(each, filed), { device: each.elsewhere!, identity: each.projectIdentity! })
  learnProjectNames(here, others)
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  const { same, tokens } = projectNamesStore.get()
  const folderMap = Object.assign((): undefined => undefined, { same })
  const folders = groupThreadFolders({ refs, live, pinnedThreads: [], pinnedFolders: [], sortBy: "name", folderMap })
  assert.deepEqual(folders.map((folder) => [folder.name, folder.rows.length]), [["Home", 1], ["mako", 1], ["platform", 2], ["shop", 4], ["tools", 2]], "no heading is a branch's folder, and no project is listed twice")
  assert.equal(folders.find((folder) => folder.name === "shop")?.cwd, shop, "a project's heading is its checkout here, so a new Thread starts here")
  // The window shows the other device's Session: its project is the heading it's under, not one of its own.
  const focused = groupThreadFolders({ refs, live, listedProject: "C:\\Users\\someone\\.mako\\projects\\shop", pinnedThreads: [], pinnedFolders: [], sortBy: "name", folderMap })
  assert.deepEqual(focused.map((folder) => folder.name), ["Home", "mako", "platform", "shop", "tools"])
  assert.ok(focused.find((folder) => folder.name === "shop")?.current)
  assert.equal(folders.find((folder) => folder.name === "tools")?.remote, "Studio PC", "one only another device has stays that device's")
  assert.ok(tokens.has(shop) && tokens.has(platform) && !tokens.has(home), "the account keeps a project's pin by its identity; Home has none")
})

test("a heading of another device's worktree says its project's name, and a project with only Cloud copies gets a heading of its own", async () => {
  assert.equal(projectIdentityName("github.com/acme/tools"), "tools")
  assert.equal(projectIdentityName("github.com/acme/mono/web"), "web", "a project inside a repository is its folder's")
  assert.equal(projectIdentityName("github.com/acme/mako/.."), undefined, "a project folder keeps its own folder's name")
  const shop = "/Users/someone/shop"
  identities.set(shop, "github.com/acme/shop")
  const refs: ThreadRef[] = [{ harness: "codex", nativeId: "main", path: "/p/main.jsonl", title: "main", cwd: shop, updatedAt: "2026-12-18T09:00:00.000Z" }]
  // Studio PC's Thread runs in a worktree Mako made there, its folder named for the branch.
  const worktree = "C:\\Users\\someone\\.mako\\worktrees\\tools-9f8e\\fix-login"
  const live: AcpPresence[] = [{ key: "there", harness: "claude", cwd: worktree, workspace: worktree, projectIdentity: "github.com/acme/tools", elsewhere: "Studio PC", status: "ready", createdAt: Date.UTC(2026, 11, 18, 8) }]
  const filed = () => undefined
  learnProjectNames(new Set(refs.map((each) => threadFolderKey(each, filed))), new Map(live.map((each) => [threadFolderKey(each, filed), { device: each.elsewhere!, identity: each.projectIdentity! }])))
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  const { same, names, identities: headings } = projectNamesStore.get()
  const folders = groupThreadFolders({ refs, live, pinnedThreads: [], pinnedFolders: [], sortBy: "recent", folderMap: Object.assign((): undefined => undefined, { same, names }) })
  assert.deepEqual(folders.map((folder) => folder.name).sort(), ["shop", "tools"], "never the branch's folder, fix-login")

  // This device's older Threads of Tools, of Docs (cloned here once, gone since) and of a scratch folder are only Cloud copies.
  const day = (n: number) => Date.UTC(2026, 10, n)
  const cloud = [
    { id: "project:github.com/acme/tools", name: "tools", project: "github.com/acme/tools", activity: day(20) },
    { id: "project:github.com/acme/docs", name: "docs", project: "github.com/acme/docs", activity: day(10) },
    { id: "folder:5f2c", name: "scratch", activity: day(1) },
  ]
  const shown = orderThreadFolders(withCloudProjects(folders, cloud, headings), {}, "recent")
  assert.deepEqual(shown.map((folder) => [folder.name, folder.remote ?? "here", folder.cloud ?? null]), [
    ["shop", "here", null],
    ["tools", "Studio PC", "project:github.com/acme/tools"],
    ["docs", CLOUD_COPIES, "project:github.com/acme/docs"],
    ["scratch", CLOUD_COPIES, "folder:5f2c"],
  ], "Tools' heading offers its Cloud copies; Docs and the scratch folder get headings of their own, after the rest")
  assert.deepEqual(shown.filter((folder) => folder.cloud && !folder.rows.length).map((folder) => folder.cwd), [null, null], "a Cloud copies heading has no folder to start a Thread in")
})

test("one project folder is one heading on every device, named as the account recorded it, with no 'Local · #n'", async () => {
  // A Windows PC whose project folder is called mako, and a Mac whose folder of the same project is called platform:
  // the account recorded the project as platform. The PC's Mako chats live under its folder, and are no project.
  const project = "github.com/acme/mako/.."
  const here = "C:\\Users\\someone\\mako"
  const extended = "\\\\?\\C:\\Users\\someone\\mako"
  const clone = "C:\\Users\\someone\\.mako\\projects\\platform"
  const chats = "C:\\Users\\someone\\mako\\Chats\\Automations"
  const filed = () => undefined
  const key = (cwd: string) => threadFolderKey({ cwd }, filed)
  for (const [folder, identity] of [[key(here), project], [key(clone), project], [key(chats), null]] as const) identities.set(folder, identity)
  const ref = (id: string, cwd: string): ThreadRef => ({ harness: "codex", nativeId: id, path: `/p/${id}.jsonl`, title: id, cwd, updatedAt: "2026-12-18T09:00:00.000Z" })
  const refs = [ref("pc-plain", here), ref("pc-extended", extended), ref("pc-lower", here.toLowerCase()), ref("pc-clone", clone), ref("pc-chats", chats)]
  // The Mac lists its project folder with the identity, and its worktree Threads by the repository inside it, without
  // one (a row from the account's copy, or a link from before identities) or as that repository's own.
  const mac = "/Users/someone/platform"
  const there = (id: string, cwd: string, workspace: string, elsewhere: string, projectIdentity?: string): AcpPresence => ({ key: id, harness: "claude", cwd, workspace, elsewhere, status: "ready", createdAt: Date.UTC(2026, 11, 18, 8), ...projectIdentity && { projectIdentity } })
  const live = [
    there("mac-folder", "/Users/someone/.mako/worktrees/platform-1/fix-a", mac, "Studio Mac", project),
    there("mac-worktree", "/Users/someone/.mako/worktrees/platform-1/fix-b/mako", `${mac}/mako`, "Studio Mac"),
    there("mac-repository", `${mac}/mako-backend`, `${mac}/mako-backend`, "Studio Mac", "github.com/acme/mako-backend"),
    // A cloud machine's clone of one repository on its own is its own project; one listing a folder it can't read has none.
    there("cloud-clone", "/home/node/work/acme/mako", "/home/node/work/acme/mako", "a cloud machine"),
    there("cloud-moved", "/Users/someone/.mako/worktrees/platform-1/fix-c/mako", "/Users/someone/.mako/worktrees/platform-1/fix-c/mako", "a cloud machine"),
  ]
  const others = new Map<string, ElsewhereFolder>()
  for (const each of live) if (!others.get(key(each.workspace!))?.identity) others.set(key(each.workspace!), { device: each.elsewhere!, ...each.projectIdentity && { identity: each.projectIdentity } })
  learnProjectFolderNames({ [project]: { members: ["github.com/acme/mako", "github.com/acme/mako-backend"], name: "platform", at: 1 } })
  learnProjectNames(new Set(refs.map((each) => threadFolderKey(each, filed))), others)
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  const { same, names } = projectNamesStore.get()
  const folders = groupThreadFolders({ refs, live, pinnedThreads: [], pinnedFolders: [], sortBy: "name", folderMap: Object.assign((): undefined => undefined, { same, names }) })
  const heading = folders.find((folder) => folder.cwd === key(here))
  assert.equal(heading?.name, "platform", "the account's recorded name, not this folder's own")
  assert.deepEqual(heading?.rows.map((row) => ("path" in row ? row.nativeId : row.key)).sort(), ["mac-folder", "mac-repository", "mac-worktree", "pc-clone", "pc-extended", "pc-lower", "pc-plain"],
    "every spelling of the folder, its clone, and the Mac's Threads in the project folder and the repositories inside it")
  assert.equal(folders.find((folder) => folder.cwd === key(chats))?.name, "Automations", "Mako's chats under the folder stay out of the project")
  const hints = projectHints(folders)
  assert.equal(hints.get(key(here)), undefined, "the project's one heading needs no hint")
  assert.deepEqual([...hints.values()].filter((hint) => hint.startsWith("Local")), [], "no 'Local · #n' for one project")
  assert.deepEqual(folders.filter((folder) => folder.name === "mako").map((folder) => hints.get(folder.key)).sort(), ["a cloud machine · #1", "a cloud machine · #2"])
  learnProjectFolderNames(undefined)
})

test("a hint numbers only the headings one device has twice", () => {
  const hints = projectHints([
    { name: "mako", key: "/Users/someone/.mako/worktrees/platform-1/fix-c/mako", remote: "a cloud machine" },
    { name: "mako", key: "/Users/someone/platform/mako", remote: "Studio Mac" },
    { name: "mako", key: "/home/node/work/acme/mako", remote: "a cloud machine" },
    { name: "mako", key: "c:/users/someone/mako" },
  ])
  assert.deepEqual([...hints], [
    ["/Users/someone/.mako/worktrees/platform-1/fix-c/mako", "a cloud machine · #1"],
    ["/Users/someone/platform/mako", "Studio Mac"],
    ["/home/node/work/acme/mako", "a cloud machine · #2"],
    ["c:/users/someone/mako", "Local"],
  ])
})
