import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { projectKey } from "@mako/protocol/account-rules"
import { ReportedSessionSchema, rowsForLink, type ReportedSession } from "@mako/protocol/thread-listing"
import { PROJECT_IDENTITY_VERSION } from "@mako/protocol"
import { isProjectFolderIdentity, portableProjectName, projectFolderIdentity, projectIdentityName, projectKeyOf, repositoryIdentity } from "@mako/host/contracts/project-identity"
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
const { learnProjectNames, projectNamesStore } = await import("../src/state/project-names")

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
    // The account's key, which the Thread index files a cloud copy under and the rail's Older Cloud copies ask by.
    assert.equal(projectKeyOf(answers[join(platform, "mako-backend")] ?? undefined), projectKeyOf(answers[platform] ?? undefined))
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
  const others = new Map<string, string>()
  for (const each of refs) here.add(threadFolderKey(each, filed))
  for (const each of live) others.set(threadFolderKey(each, filed), each.projectIdentity!)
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
  learnProjectNames(new Set(refs.map((each) => threadFolderKey(each, filed))), new Map(live.map((each) => [threadFolderKey(each, filed), each.projectIdentity!])))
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
