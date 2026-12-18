import "./lib/scratch-git.mjs"
import { dirtyCheckout, init, linkedProject, localGit, LocalGit, source } from "./lib/synced-project.js"
import assert from "node:assert/strict"
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { personalRunsFolder } from "@mako/host/contracts/chat-folders"
import { linkableLocalFolder } from "@mako/host/contracts/local-folder"
import { projectPathKey, worktreePathKey } from "@mako/host/contracts/worktree-paths"
import { Git, type RunOptions } from "@mako/git"
import { withHostClient } from "@mako/host/base/host-client"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import type { ProjectPreview, ProjectRequest } from "@mako/host/contracts/synced-project"
import { CheckoutRepositories } from "@mako/host/conversations/listed-repositories"
import { ProjectLinks } from "@mako/host/conversations/project-links"
import { PlacedCheckouts } from "@mako/host/conversations/placed-checkouts"
import { projectHere, projectOrigins, readProjectSource } from "@mako/host/conversations/synced-project"

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "project-here-")))
const git = new LocalGit()
const request = { source, folder: join(scratch, "source") }
const destination = join(scratch, "different-name")

function replacePointer(path: string, bytes: Buffer) {
  // Git hides this file on Windows, where opening it with a create flag can fail.
  const fd = openSync(path, "r+")
  try {
    ftruncateSync(fd, 0)
    writeFileSync(fd, bytes)
  } finally {
    closeSync(fd)
  }
}

async function checkoutCandidates(empty: string[]) {
  const projects = join(scratch, "managed")
  const first = init(scratch, "original", "app")
  const second = init(scratch, "duplicate", "app")
  localGit(second, "-c", "user.name=Example", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "different")
  const remote = "https://github.com/example/app"
  const at = new Date().toISOString()
  const catalog = [{
    thread: "thread", session: "session", conversation: "local", harness: "fixture", generation: 1,
    state: "idle", activityAt: at, createdAt: at, project: { folder: second, head: { kind: "branch", name: "main" } },
  }] as const
  const listed = new CheckoutRepositories({ listed: () => catalog, ask: async () => null })
  let order = [...empty, first, second]
  const placed = new PlacedCheckouts({ git, projects, known: () => order, knownCheckout: folder => listed.hasCheckout(folder) })
  const picks = async (folder: string) => {
    git.calls = 0
    assert.deepEqual(await placed.find(remote), { folder })
    assert.ok(git.calls <= 9, "empty folders must not start Git")
    assert.deepEqual(git.blocked, [], "no clone or fetch")
  }
  await picks(first)
  listed.prepare()
  assert.ok(listed.hasCheckout(second))
  await picks(first)
  order = [second, first]
  await picks(second)
  localGit(second, "remote", "set-url", "origin", "https://github.com/another/app")
  await picks(first)
  localGit(second, "remote", "remove", "origin")
  await picks(first)
  await listed.read(first)
  assert.ok(listed.hasCheckout(first))

  // A shared parent without a marker can become the first match between requests.
  const parent = join(scratch, "parent")
  order = ["a", "b"].map(part => join(parent, part))
  for (const folder of order) mkdirSync(folder, { recursive: true })
  order.push(first)
  await picks(first)
  init(scratch, "parent", "app")
  await picks(parent)

  // Git looks above the physical target of the link, then follows the worktree's common directory.
  const linked = join(scratch, "linked")
  localGit(first, "worktree", "add", "--quiet", "--detach", linked)
  const nested = join(linked, "src")
  mkdirSync(nested)
  const alias = join(scratch, "alias")
  symlinkSync(nested, alias, "junction")
  localGit(first, "config", "url.https://github.com/example/.insteadOf", "example:")
  localGit(first, "remote", "set-url", "origin", "example:app")
  order = [alias]
  await picks(first)

  // A folder listed before it was a repository becomes eligible on its first commit.
  const managed = join(projects, "app")
  mkdirSync(managed, { recursive: true })
  await listed.read(managed)
  await picks(first)
  localGit(managed, "init", "-q")
  localGit(managed, "remote", "add", "origin", remote)
  await picks(first)
  localGit(managed, "-c", "user.name=Example", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "published")
  await picks(managed)
}

try {
  // Even a matching remote cannot give a generic caller permission to use desktop Git.
  assert.equal(hostCallReplay("mako:project-here"), "never")
  const candidates = Array.from({ length: 128 }, (_, i) => {
    const path = join(scratch, "candidate-" + i)
    mkdirSync(path)
    return path
  })
  await checkoutCandidates(candidates)
  git.calls = 0
  const held = new PlacedCheckouts({ git, projects: join(scratch, "projects"), known: () => [...candidates, ...candidates, destination] })
  const device = async () => "here"
  const read = () => projectOrigins(git, request.folder)
  const here = (approved?: ProjectPreview) => projectHere(git, held, request, approved, device, read)
  await assert.rejects(withHostClient("gateway:desktop:there", () => here()), /project changed/)
  await assert.rejects(withHostClient("agent", () => here(), false, undefined, { sessionProof: "fixture" }), /project changed/)
  mkdirSync(request.folder)
  await assert.rejects(here(), /GitHub origin/)
  assert.equal(git.calls, 0)
  const web = init(request.folder, "web")
  // The host may report its home through an alias while a Session holds the physical path.
  const variable = process.platform === "win32" ? "USERPROFILE" : "HOME"
  const savedHome = process.env[variable]
  const personal = join(scratch, "Mako", "Chats", "Automations")
  const otherRuns = join(scratch, "examples", "Automations")
  const peerRuns = { source, folder: "D:\\Users\\someone\\Mako\\Chats\\Automations" }
  const runs = new ProjectLinks(join(scratch, "receiver"))
  mkdirSync(personal, { recursive: true })
  mkdirSync(otherRuns, { recursive: true })
  try {
    process.env[variable] = scratch
    const answer = await runs.identity(git, personal, true)
    assert.ok(answer, "the host can identify its built-in folder without a checkout receipt")
    assert.equal(await runs.identity(git, otherRuns, true), null)
    const match = (folder: string, read: () => Promise<typeof answer | null>, known = [folder]) =>
      runs.resolve(git, folder, peerRuns, device, read, () => known)
    assert.equal(await match(personal, async () => answer), personal)
    for (const alias of ["\\\\?\\" + peerRuns.folder, "//?/" + peerRuns.folder.toLowerCase().replaceAll("\\", "/")]) {
      assert.ok(personalRunsFolder(alias, "D:\\Users\\someone\\Mako\\Chats"))
      assert.equal(projectPathKey(alias), projectPathKey(peerRuns.folder))
      assert.notEqual(worktreePathKey(alias), worktreePathKey(peerRuns.folder))
      assert.equal(linkableLocalFolder(alias, true), false, "a heading does not grant device path access")
      const peer = { source, folder: alias }
      assert.equal(await runs.resolve(git, personal, peer, device, async () => answer, () => [personal]), personal)
      assert.equal(await runs.resolve(git, personal, peer, device, async () => null, () => [personal]), null)
    }
    if (process.platform === "win32") {
      const alias = "\\\\?\\" + personal.toLowerCase()
      assert.equal(await runs.identity(git, alias, true), answer)
      assert.equal(await match(alias, async () => answer, [personal]), personal)
      assert.equal(await match(personal, async () => answer, [alias]), personal)
    }
    for (const prefix of ["//?/UNC/server/", "//server/", "//./", "//?/GLOBALROOT/", "//?/Volume{0000}/"]) {
      const folder = prefix + "D:/Users/someone/Mako/Chats/Automations"
      assert.equal(await runs.resolve(git, personal, { source, folder }, device, async () => answer, () => [personal]), null)
    }
    assert.equal(await match(personal, async () => null), null, "an older owner's path alone is no proof")
    assert.equal(await match(otherRuns, async () => answer), null)
    assert.equal(await match(personal, async () => answer, []), null)
    assert.equal(await runs.resolve(git, personal, { source, folder: "/work/Automations" },
      device, async () => answer, () => [personal]), null)
    const runsAlias = join(scratch, "linked-runs")
    symlinkSync(personal, runsAlias, "junction")
    init(personal, "private")
    await assert.rejects(projectOrigins(git, runsAlias), /original device/)
    assert.equal(git.calls, 0, "a link to personal runs never advertises nested repositories")
    mkdirSync(join(personal, ".git"))
    assert.equal(await match(personal, async () => answer), null, "a repository is not a personal runs folder")
    assert.equal(await runs.identity(git, personal, true), null)
    await assert.rejects(projectOrigins(git, personal), /original device/)
    assert.equal(git.calls, 0)
    assert.ok(!existsSync(join(scratch, "receiver")))
  } finally {
    if (savedHome === undefined) delete process.env[variable]
    else process.env[variable] = savedHome
  }
  const alias = join(scratch, "home-alias")
  symlinkSync(request.folder, alias, "junction")
  try {
    process.env[variable] = alias
    for (const home of [alias, request.folder]) await assert.rejects(projectOrigins(git, home), /original device/)
    assert.equal(git.calls, 0, "no Git probes inside Home")
    assert.deepEqual(await projectOrigins(git, web), [{ path: "", remote: "https://github.com/example/web" }])
  } finally {
    if (savedHome === undefined) delete process.env[variable]
    else process.env[variable] = savedHome
  }
  const local = init(destination, "web")
  const single = { ...request, folder: web }
  const direct = new PlacedCheckouts({ git, projects: join(scratch, "projects"), known: () => [local] })
  const openOne = (approved?: ProjectPreview) => projectHere(git, direct, single, approved, device, () => projectOrigins(git, web))
  const one = await openOne()
  assert.ok("preview" in one)
  assert.deepEqual(one.preview, { device: "here", github: false, repositories: [{ path: "", remote: "https://github.com/example/web" }] })
  git.calls = 0
  await assert.rejects(projectHere(git, direct, single, one.preview, device, async () => undefined), /project changed/)
  assert.equal(git.calls, 0, "an offline owner cannot be replaced by a matching local checkout")
  assert.deepEqual(await openOne(one.preview), { folder: local })
  init(request.folder, "api")
  init(destination, "api")
  const verifyWork = dirtyCheckout(local)
  const start = performance.now()
  const review = await here()
  assert.ok("preview" in review)
  const { preview } = review
  const reviewed = performance.now()
  assert.deepEqual(preview.repositories.map(row => row.path), ["api", "web"])
  assert.deepEqual(await here(preview), { folder: destination })
  const opened = performance.now()
  git.calls = 0
  assert.deepEqual(await Promise.all([here(preview), here(preview)]), [{ folder: destination }, { folder: destination }])
  console.log("Warm duplicate opens across 128 candidate folders", { ms: Math.round(performance.now() - opened), gitCalls: git.calls, previewBytes: Buffer.byteLength(JSON.stringify(preview)) })
  assert.ok(git.calls < 20, "missing member folders must not start Git")
  verifyWork()
  const extra = join(scratch, "extra")
  for (const member of ["api", "web", "another"]) init(extra, member)
  const ambiguous = new PlacedCheckouts({ git, projects: join(scratch, "projects"), known: () => [extra, destination] })
  await assert.rejects(projectHere(git, ambiguous, request, preview, device, read), /project changed/)
  assert.deepEqual(git.blocked, [], "a different layout cannot silently redirect or clone")
  console.log(`Two local repositories. Preview ${Math.round(reviewed - start)} ms, revalidate and reuse ${Math.round(opened - reviewed)} ms.`)

  // A stale selection must not even start a clone after looking at a mismatched checkout.
  const stale = join(scratch, "stale")
  const mismatch = join(scratch, "mismatch")
  init(mismatch, "api")
  const other = init(mismatch, "web", "other")
  let selected = true
  const scanning = new class extends LocalGit {
    override async run(options: RunOptions) {
      const result = await super.run(options)
      if (options.cwd === other && options.args[0] === "remote") selected = false
      return result
    }
  }()
  const withdrawn = new PlacedCheckouts({ git: scanning, projects: stale, known: () => [mismatch] })
  await assert.rejects(projectHere(git, withdrawn, request, preview, async () => selected ? "here" : "elsewhere", read), /Git couldn’t open/)
  assert.equal(selected, false)
  assert.deepEqual(scanning.blocked, [])
  assert.ok(!existsSync(stale))

  // Losing placement during an ordinary clone stops later members and discards the private checkout.
  for (const stop of ["api", "web"]) {
    let current = true
    const started: string[] = []
    const ordinary = new class extends Git {
      override async run(options: RunOptions) {
        if (options.args[0] !== "clone") return super.run(options)
        const member = preview.repositories.find(row => row.remote === options.args.at(-2))!
        started.push(member.path)
        if (member.path === stop) current = false
        return super.run({ ...options, args: ["clone", "-q", join(request.folder, member.path), options.args.at(-1)!] })
      }
    }()
    const staging = join(scratch, "ordinary")
    const alone = new PlacedCheckouts({ git: ordinary, projects: staging, known: () => [] })
    await assert.rejects(projectHere(git, alone, request, preview, async () => current ? "here" : "elsewhere", read), /Git couldn’t open/)
    assert.deepEqual(started, stop === "api" ? ["api"] : ["api", "web"])
    assert.deepEqual(readdirSync(staging), [])
  }

  const approved: string[] = []
  const projects = join(scratch, "approved", "projects")
  let account = source.account
  let placed = true
  let afterRead: (() => void) | undefined
  const desktop = {
    accountId: () => account,
    deviceId: device,
    desktopGitRead: async (input: { account: string; device: string; remote: string; operation: string; folder: string }) => {
      assert.equal(input.account, source.account)
      assert.equal(input.device, "here")
      assert.equal(input.operation, "clone")
      approved.push(input.remote)
      const member = preview.repositories.find(row => row.remote === input.remote)!
      localGit(scratch, "clone", "-q", join(request.folder, member.path), input.folder)
      localGit(input.folder, "remote", "set-url", "origin", input.remote)
      afterRead?.()
      return true
    },
  }
  const checked = new PlacedCheckouts({ git, projects, desktop: () => desktop, known: () => [] })
  const check = (expected?: ProjectPreview) => projectHere(git, checked, request, expected, async () => placed ? "here" : "elsewhere", read)
  const expected = { ...preview, github: true }
  const long = new class extends Git {
    override async run(options: RunOptions) {
      if (options.args[0] !== "clone") return super.run(options)
      mkdirSync(options.args.at(-1)!)
      throw new Error("fatal: unable to create file private: Filename too long")
    }
  }()
  const failed = new PlacedCheckouts({ git: long, projects, desktop: () => desktop, known: () => [] })
  await assert.rejects(projectHere(git, failed, request, expected, device, read), /^Error: A file path is too long/)
  assert.deepEqual(readdirSync(projects), [])
  assert.deepEqual(approved, [], "a path error must not request new access")
  assert.deepEqual(await check(), { preview: expected })
  await assert.rejects(check(preview), /project changed/)
  await assert.rejects(check({ ...expected, device: "other" }), /project changed/)
  let first = true
  await assert.rejects(projectHere(git, checked, request, expected, async () => {
    if (!first) return "switched"
    first = false
    return "here"
  }, read), /project changed/)
  for (const path of ["../escape", "C:/folder", "aux", "aux .txt", "x".repeat(256), "WEB", "web/repo"]) {
    await assert.rejects(projectHere(git, checked, request, undefined, device, async () =>
      [{ ...expected.repositories[0]!, path }, expected.repositories[1]!]), /project changed/)
  }
  assert.equal(approved.length, 0)
  for (const invalidate of [() => { account = "other" }, () => { placed = false }]) {
    afterRead = invalidate
    await assert.rejects(check(expected), /Git couldn’t open/)
    assert.deepEqual(readdirSync(projects), [])
    assert.deepEqual(approved.splice(0), [expected.repositories[0]!.remote])
    placed = true
    account = source.account
  }
  afterRead = undefined
  git.blocked.length = 0
  desktop.deviceId = async () => "changed"
  await assert.rejects(check(expected), /Git couldn’t open/)
  assert.deepEqual(approved, [])
  assert.deepEqual(git.blocked, [])
  desktop.deviceId = device
  // clone can exit successfully with nothing checked out if the default branch is missing.
  const head = localGit(web, "symbolic-ref", "HEAD").trim()
  localGit(web, "symbolic-ref", "HEAD", "refs/heads/missing")
  await assert.rejects(check(expected), /Git couldn’t open/)
  assert.deepEqual(readdirSync(projects), [], "do not publish a partial project")
  localGit(web, "symbolic-ref", "HEAD", head)
  approved.length = 0
  const copies = await Promise.all([check(expected), check(expected)])
  assert.deepEqual(copies, Array(2).fill({ folder: join(projects, "source") }))
  assert.deepEqual(readdirSync(projects), ["source"])
  assert.deepEqual(await check(expected), copies[0])
  assert.equal(localGit(join(projects, "source", "web"), "config", "--local", "--get-regexp", "^remote\\.origin\\.url").trim(), "remote.origin.url https://github.com/example/web")
  // Each device computes its own evidence. Reversing the view cannot swap, skip or add a slot.
  const original = new ProjectLinks(join(scratch, "original-host"))
  const receiving = new ProjectLinks(join(scratch, "approved"))
  const copy = join(projects, "source")
  const reverse = { source: { ...source, device: "here" }, folder: copy }
  const fromOriginal = () => original.identity(git, request.folder, false)
  const fromCopy = () => receiving.identity(git, copy, true)
  const match = (links: ProjectLinks, local: string, request: ProjectRequest, destination: typeof device, read: Parameters<ProjectLinks["resolve"]>[4]) =>
    links.resolve(git, local, request, destination, read, () => [local]).then(folder => folder === local)
  const forward = () => match(receiving, copy, request, device, fromOriginal)
  const backward = () => match(original, request.folder, reverse, async () => source.device, fromCopy)
  const before = git.calls
  const began = performance.now()
  assert.ok(await forward(), "a managed clone from before receipts")
  assert.ok(await backward(), "the source sees the same pair")
  assert.equal(git.calls - before, 8, "one origin per slot, per device and comparison")
  console.log("Verified headings, both directions", (performance.now() - began).toFixed(1), "ms")
  const unrelated = join(scratch, "unrelated", "source")
  for (const member of ["api", "web"]) init(unrelated, member)
  assert.equal(await match(original, unrelated, request, device, fromOriginal), false, "independent checkout with the same name and slots")
  assert.equal(await receiving.automatic(request, "here", unrelated, expected.repositories), false)
  assert.equal(await match(receiving, copy, request, device, read), false, "older peer gave no grouping evidence")
  const prepared = join(projects, "renamed-2")
  for (const name of ["web", "api"]) init(prepared, name)
  const restart = new ProjectLinks(join(scratch, "approved"))
  const scope = { account: source.account, device: "here", roots: [{ device: source.device, folder: request.folder }, { device: "here", folder: prepared }] }
  await receiving.remember(request, expected, prepared, "123")
  assert.deepEqual(await restart.hints(scope), [0])
  assert.ok(await restart.approved(request, expected, "123"))
  assert.equal(await restart.approved(request, expected, "456"), false)
  assert.equal(await restart.approved(request, { ...expected, repositories: expected.repositories.slice(1) }, "123"), false)
  assert.equal(await restart.resolve(git, "", request, device, fromOriginal, () => []), prepared, "no local Thread or matching name needed")
  assert.equal(await original.resolve(git, "", { ...reverse, folder: prepared }, async () => source.device,
    () => restart.identity(git, prepared, true), () => [unrelated, request.folder]), request.folder, "reverse ignores the independent clone")
  assert.ok(await restart.sync(scope))
  await receiving.sync(scope, false)
  assert.equal(await restart.sync(scope), false)
  assert.equal(await restart.enabled(source.account, "here", "here", prepared), false)
  assert.ok(await restart.sync({ ...scope, account: "other" }))
  assert.ok(await restart.sync({ ...scope, device: "other" }))
  await restart.sync(scope, true)
  assert.ok(await receiving.sync(scope))
  assert.ok(await receiving.automatic(request, "here", copy, expected.repositories, "123"), "a verified replacement can have a suffix")
  assert.equal(await receiving.automatic(request, "here", copy, expected.repositories, "456"), false)
  await receiving.remember(request, expected, copy)
  assert.ok(await forward())
  assert.ok(await backward())
  assert.equal(await match(receiving, copy, { ...request, source: { ...source, account: "other" } }, device, fromOriginal), false)
  assert.equal(await match(receiving, copy, request, async () => "replacement", fromOriginal), false)
  assert.equal(await match(receiving, copy, { ...request, folder: join(scratch, "unrelated", "source") }, device, fromOriginal), false)
  let enrolled = true
  assert.equal(await match(receiving, copy, request, async () => enrolled ? "here" : "other", () => {
    enrolled = false
    return fromOriginal()
  }), false)
  const member = join(copy, "api")
  localGit(member, "remote", "set-url", "origin", "https://github.com/example/changed")
  assert.equal(await forward(), false)
  assert.equal(await backward(), false)
  localGit(member, "remote", "set-url", "origin", "https://github.com/example/api")
  const keepCopy = dirtyCheckout(member)
  assert.ok(await forward())
  keepCopy()
  localGit(web, "remote", "set-url", "origin", "https://github.com/example/changed")
  await assert.rejects(check(expected), /project changed/)
  assert.deepEqual(approved, expected.repositories.map(row => row.remote))

  // A split is borrowing a Thread worktree. The project it came from is itself linked,
  // on a different branch from both its Threads and GitHub's default.
  const { main, linked, keep, worktrees } = linkedProject(scratch)
  const { path: cwd } = worktrees[0]!
  const store = {
    journalPlacement: () => source,
    execution: () => ({ state: "here", generation: source.generation }),
    placeOf: () => "owner",
    worktrees: () => worktrees,
  }
  const published = { threads: new Set([source.thread]), sessions: new Set([source.session]), conversations: new Set([source.conversation]), natives: new Map() }
  const accessOnOwner = { store, published, enrollment: "source", hidden: new Set(), summary: () => ({ session: { id: source.conversation, cwd } }) }
  // SAFETY: this fixture supplies the store, placement and publication fields used by readPeerHistory and readProjectSource.
  const peer = (folder = linked) => readProjectSource(git, () => accessOnOwner as never, store as never, { source, folder })
  await assert.rejects(peer(), /project changed/)
  await withHostClient("gateway:desktop:destination", async () => {
    for (const folder of [main, ...worktrees.map(row => row.path)]) await assert.rejects(peer(folder), /project changed/)
    const listed = await peer()
    assert.deepEqual(listed, [{ path: "", remote: "https://github.com/example/engine" }])
    const pointer = join(linked, ".git")
    const original = readFileSync(pointer)
    const other = readFileSync(join(cwd, ".git"))
    try {
      replacePointer(pointer, other)
      assert.deepEqual(readFileSync(pointer), other)
      await assert.rejects(peer())
    } finally {
      replacePointer(pointer, original)
    }
    assert.deepEqual(readFileSync(pointer), original)
    assert.equal(localGit(linked, "rev-list", "--count", "@{upstream}..HEAD").trim(), "1")
    keep()
    store.placeOf = () => "unrelated"
    await assert.rejects(peer(), /project changed/)
    published.sessions.clear()
    await assert.rejects(peer(), /no longer shared/)
  })
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
