import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { Git } from "@mako/git"
import type { Json } from "@mako/protocol"
import { captureFinSource, checkedFinSource, FinSourceError, instructionEdits, sealFinSource, verifyFinSource } from "@mako/host/conversations/fin-source"
import { finProjectFolders } from "@mako/host/contracts/fin-source"
import { accountCloudFins } from "@mako/host/conversations/index"
import { agentWords, briefText } from "@mako/host/contracts/children"
import { ORCHESTRATION_VERSION, type AgentsPlaceInput } from "@mako/host/contracts/agents"
import { hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { AgentsWorld } from "./lib/agents-world"
import { AgentPlaces } from "@mako/host/conversations/agent-places"

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-fin-source-")))
const repo = join(root, "apex"), remote = join(root, "remote.git"), clone = join(root, "clone")
const url = "https://github.com/acme/source", git = new Git()
const run = (cwd: string, ...args: string[]) => git.output(cwd, args)
const reason = (wanted: FinSourceError["reason"]) => (error: Error) => error instanceof FinSourceError && error.reason === wanted
const commit = async (text: string) => {
  await writeFile(join(repo, "src/file"), text)
  await run(repo, "add", ".")
  await run(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture")
}
try {
  await mkdir(join(repo, "src"), { recursive: true })
  await run(repo, "init", "-q", "-b", "main")
  await commit("first")
  await run(root, "clone", "--bare", "--", repo, remote)
  await run(repo, "remote", "add", "origin", url)
  // Git really fetches the local bare remote; no network, provider or account is used.
  await run(repo, "config", `url.${remote}.insteadOf`, url)
  const first = await captureFinSource(git, join(repo, "src"))
  assert.equal(first.cwd, "src")
  assert.equal(first.repository.url, url)
  assert.deepEqual(checkedFinSource({ ...first, repository: { branch: "main", url } }), first, "JSON key order does not change identity")
  assert.throws(() => checkedFinSource({ ...first, commit: "a".repeat(40) }), reason("digest"))
  for (const cwd of ["../outside", "/outside", "a/../b", "a\\b", "a\0b", "a//b"])
    assert.throws(() => sealFinSource({ ...first, cwd }))
  await run(repo, "checkout", "--detach", first.commit)
  const detached = await captureFinSource(git, repo)
  assert.equal(detached.repository.branch, undefined)
  await run(repo, "checkout", "main")
  await writeFile(join(repo, "untracked"), "not committed")
  await assert.rejects(captureFinSource(git, repo), reason("dirty")); await rm(join(repo, "untracked"))
  await run(repo, "update-index", "--assume-unchanged", "src/file")
  await assert.rejects(captureFinSource(git, repo), reason("unsupported"))
  await run(repo, "update-index", "--no-assume-unchanged", "src/file")

  await run(root, "clone", "--", remote, clone)
  await run(clone, "remote", "set-url", "origin", url)
  assert.equal(await verifyFinSource(git, clone, first), join(clone, "src"))
  await commit("second")
  await assert.rejects(captureFinSource(git, repo), reason("unpublished"))
  await run(repo, "push", "origin", "main")
  const second = await captureFinSource(git, join(repo, "src"))
  assert.notEqual(first.sha256, second.sha256)
  assert.equal(await verifyFinSource(git, clone, first), join(clone, "src"), "a moved remote branch cannot change the sealed input")
  await assert.rejects(verifyFinSource(git, clone, second), reason("checkout"))
  await run(clone, "config", `url.${remote}.insteadOf`, url)
  await run(clone, "fetch", "origin", "main")
  await run(clone, "checkout", "--detach", second.commit)
  await assert.rejects(verifyFinSource(git, clone, first), reason("checkout"), "a normal clone at the newer tip refuses the earlier input before a brief")
  await run(clone, "checkout", "--detach", first.commit)
  await run(clone, "remote", "set-url", "origin", "https://github.com/acme/other")
  await assert.rejects(verifyFinSource(git, clone, first), reason("checkout"))
  await run(clone, "remote", "set-url", "origin", url)
  await symlink(root, join(clone, "escape"))
  const escaped = sealFinSource({ ...first, cwd: "escape" })
  await assert.rejects(verifyFinSource(git, clone, escaped), reason("dirty"))
  // A configured carried/ignored directory still cannot escape the prepared root.
  await writeFile(join(clone, ".git/info/exclude"), "escape\n")
  await assert.rejects(verifyFinSource(git, clone, escaped), reason("cwd")); await rm(join(clone, "escape"))
  await assert.rejects(verifyFinSource(git, clone, sealFinSource({ ...first, cwd: "missing" })), reason("cwd"))
  await assert.rejects(verifyFinSource(git, clone, sealFinSource({ ...first, cwd: "src/file" })), reason("cwd"))

  const native = git.run.bind(git)
  const denied = mock.method(git, "run", async (options: Parameters<Git["run"]>[0]) => {
    if (options.args[0] === "ls-remote") throw new Error("PRIVATE-AUTH-OUTPUT")
    return native(options)
  })
  await assert.rejects(captureFinSource(git, repo), error => error instanceof FinSourceError && !String(error).includes("PRIVATE"))
  denied.mock.restore()
  const racing = mock.method(git, "run", async (options: Parameters<Git["run"]>[0]) => {
    const result = await native(options)
    if (options.args[0] === "ls-remote") await native({ cwd: repo, args: ["checkout", "--detach", first.commit] })
    return result
  })
  await assert.rejects(captureFinSource(git, repo), reason("changed"), "a HEAD move during publication inspection refuses the capture")
  racing.mock.restore(); await run(repo, "checkout", "main")
  const truncated = mock.method(git, "run", async (options: Parameters<Git["run"]>[0]) => {
    const result = await native(options)
    return { ...result, truncated: true }
  })
  await assert.rejects(verifyFinSource(git, clone, first), reason("unavailable"))
  truncated.mock.restore()

  let inspections = 0, changeAtFinal = false
  const world = new AgentsWorld({ root: join(root, "host"), verifySource: async (folder, source) => {
    if (++inspections === 2 && changeAtFinal) await run(clone, "checkout", "--detach", second.commit)
    return verifyFinSource(git, folder, source)
  }, script: () => "ok" })
  try {
    const apex = await world.apex("claude")
    assert.equal(apex.caller.kind, "agent")
    if (apex.caller.kind !== "agent") throw new Error("Fixture caller missing")
    const thread = world.store.journalPlacement(apex.conversation)!.thread
    const key = "committed", op = `start:${apex.caller.session}:${key}`
    const input: AgentsPlaceInput = { version: ORCHESTRATION_VERSION, op, clientKey: key, parent: { device: randomUUID(), thread, session: apex.caller.session, access: "auto" }, brief: { objective: "Use the exact committed source" }, name: "reader", harness: "codex", access: "auto", workspace: { folder: clone, source: first } }
    const wire = hostCallSchema("mako:agents-place").parse([input])[0]
    assert.deepEqual(wire.workspace.source, first, "normal generated host input retains the manifest")
    assert.equal(world.agents.capabilities().committedSource, 1)
    const calls: string[] = []
    let supported = false
    const sender = new AgentPlaces({ jobs: world.jobs, waiting: () => [], taken: () => {}, standing: () => ({ heard: 1, working: true, owner: 1, seq: 1 }), link: {
      self: async () => wire.parent.device, devices: async () => [], call: async (_target, channel): Promise<Json> => {
        calls.push(channel)
        return channel === "mako:agents-capabilities"
          ? { orchestration: { version: ORCHESTRATION_VERSION }, slots: { used: 0, of: 1 }, harnesses: ["codex"], ...(supported && { committedSource: 1 }) }
          : { child: randomUUID(), name: "reader", harness: "codex", access: "auto", state: "idle", sourceSha256: "0".repeat(64) }
      },
    } })
    try {
      const unsupported = await sender.place({ kind: "cloud", thread: "t-fixture" }, wire)
      assert.ok("refused" in unsupported && unsupported.refused === "unsupported")
      assert.deepEqual(calls, ["mako:agents-capabilities"], "an older host never receives a source it could silently strip")
      supported = true
      const unknown = await sender.place({ kind: "cloud", thread: "t-fixture" }, wire)
      assert.ok("lost" in unknown, "a mismatched receipt retains an unknown outcome under the existing op")
    } finally { sender.dispose() }
    const invalid = await world.agents.place({ ...wire, workspace: { folder: clone, source: { ...first, sha256: "0".repeat(64) } } })
    assert.ok("refused" in invalid)
    assert.equal(inspections, 0, "a malformed seal refuses before any checkout inspection")
    const finStarts = () => world.starts.filter(start => start.conversation !== apex.conversation).length
    const before = finStarts()
    await run(clone, "checkout", "--detach", second.commit)
    const wrong = await world.agents.place(wire)
    assert.ok("refused" in wrong)
    assert.equal(finStarts(), before, "no harness or brief starts for the wrong checkout")
    await run(clone, "checkout", "--detach", first.commit)
    const placed = await world.agents.place(wire)
    assert.ok(!("refused" in placed), JSON.stringify(placed))
    if ("refused" in placed) throw new Error("Fixture placement refused")
    assert.deepEqual(world.store.edges().of(placed.child)?.source, first, "source is kept atomically with the normal edge")
    assert.equal(placed.sourceSha256, first.sha256, "receipt is derived from the retained edge")
    const repeated = await world.agents.place(wire)
    assert.ok(!("refused" in repeated) && repeated.deduped && repeated.child === placed.child)
    const conflicting = await world.agents.place({ ...wire, workspace: { folder: clone, source: second } })
    assert.ok("refused" in conflicting && conflicting.refused === "conflict")
    await world.restart()
    const restored = await world.agents.place(wire)
    assert.ok(!("refused" in restored) && restored.child === placed.child && restored.deduped)
    assert.ok("refused" in await world.agents.place({ ...wire, workspace: { folder: clone, source: second } }), "conflicting input remains refused after restart")
    inspections = 0; changeAtFinal = true
    const late = { ...wire, op: `start:${wire.parent.session}:late`, clientKey: "late" }
    const changed = await world.agents.place(late)
    assert.ok("refused" in changed, "a checkout changed during admission never reaches the first brief")
    assert.equal(world.store.edges().byOp(late.op), undefined)
    changeAtFinal = false
    await run(clone, "checkout", "--detach", first.commit)
    const stopped = { ...wire, op: `start:${wire.parent.session}:stopped`, clientKey: "stopped" }
    await world.agents.cancel({ version: ORCHESTRATION_VERSION, op: stopped.op, parent: stopped.parent })
    const beforeStop = inspections
    assert.ok("refused" in await world.agents.place(stopped))
    assert.equal(inspections, beforeStop, "a cancelled start never acquires source readiness")
  } finally { await world.close() }
  const old = new AgentsWorld({ root: join(root, "unsupported"), script: () => "ok" })
  try { assert.equal(old.agents.capabilities().committedSource, undefined, "hosts without the source gate advertise no support") }
  finally { await old.close() }
  // A Fin's worktree is made from commits: the instruction files its checkout changed and didn't commit are named in its
  // brief, for the Fin alone, and Git's ignored ones (which the worktree carries) and other changes aren't.
  {
    const project = join(root, "instructions"), member = join(project, "api")
    await mkdir(join(member, "sub"), { recursive: true })
    await mkdir(join(member, ".cursor", "rules"), { recursive: true })
    await run(member, "init", "-q", "-b", "main")
    await writeFile(join(member, ".gitignore"), "CLAUDE.local.md\n")
    await writeFile(join(member, "AGENTS.md"), "committed\n")
    await writeFile(join(member, "code.ts"), "export {}\n")
    await run(member, "add", ".")
    await run(member, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture")
    assert.equal(await instructionEdits(git, member), undefined, "a clean checkout has none")
    await writeFile(join(member, "AGENTS.md"), "committed\nand an edit\n")
    await writeFile(join(member, "sub", "CLAUDE.md"), "new\n")
    await writeFile(join(member, ".cursor", "rules", "style.mdc"), "new\n")
    await writeFile(join(member, "CLAUDE.local.md"), "ignored, carried\n")
    await writeFile(join(member, "code.ts"), "export const changed = 1\n")
    assert.deepEqual(await instructionEdits(git, join(member, "sub")), { folder: member, files: [".cursor/rules/style.mdc", "AGENTS.md", "sub/CLAUDE.md"] }, "named from the repository's root, wherever the Thread is in it")
    assert.deepEqual(await instructionEdits(git, project), { folder: project, files: ["api/.cursor/rules/style.mdc", "api/AGENTS.md", "api/sub/CLAUDE.md"] }, "a project folder's repositories by their place in it")
    assert.equal(await instructionEdits(git, join(root, "nowhere")), undefined, "a folder Git can't read has none")
    const edits = (await instructionEdits(git, member))!
    const brief = briefText({ objective: "Fix the build" }, "fixer", undefined, edits)
    assert.ok(brief.includes(`${member} has uncommitted changes to .cursor/rules/style.mdc, AGENTS.md, sub/CLAUDE.md, so your worktree has them as last committed. Read them there`))
    assert.equal(agentWords(brief)?.body, "Fix the build", "the person's card of the brief leaves the line out")
    assert.equal(briefText({ objective: "Fix the build" }, "fixer"), briefText({ objective: "Fix the build" }, "fixer", undefined, { folder: member, files: [] }))
    // Through a Fin's start: only one in a worktree of its own hears it.
    const world = new AgentsWorld({ root: join(root, "edits-world"), script: () => "ok", instructionEdits: (folder) => instructionEdits(git, folder) })
    try {
      const apex = await world.apex("claude", "full")
      for (const [name, more] of [["apart", { workspace: { base: "main" } }], ["here", {}]] as const) {
        const started = await world.agents.start(apex.caller, { brief: { objective: `Work ${name}` }, harness: "codex", name, clientKey: name, cwd: member, ...more })
        assert.ok(!("refused" in started), JSON.stringify(started))
      }
      await world.settle()
      const sent = (name: string) => world.prompts.find((prompt) => prompt.text.includes(`You're fin:${name}`))!.text
      assert.match(sent("apart"), /Instructions not in your worktree: .* has uncommitted changes to .*AGENTS\.md/)
      assert.doesNotMatch(sent("here"), /Instructions not in your worktree/, "a Fin in the checkout itself reads them there already")
    } finally { await world.close() }
  }
  // A project folder of several repositories, each a committed, pushed tip: one source for them all, its first by path
  // the manifest's repository, the others at their places, verified at every one where a machine prepared them.
  {
    const project = join(root, "project"), names = ["api", "web"] as const
    const remotes = { api: join(root, "api.git"), web: join(root, "web.git") }
    const urls = { api: "https://github.com/acme/api", web: "https://github.com/acme/web" }
    const commitIn = async (at: string, text: string) => {
      await writeFile(join(at, "file"), text)
      await run(at, "add", ".")
      await run(at, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", "fixture")
    }
    for (const name of names) {
      const at = join(project, name)
      await mkdir(at, { recursive: true })
      await run(at, "init", "-q", "-b", "main")
      await commitIn(at, name)
      await run(root, "clone", "--bare", "--", at, remotes[name])
      await run(at, "remote", "add", "origin", urls[name])
      await run(at, "config", `url.${remotes[name]}.insteadOf`, urls[name])
      await run(at, "fetch", "-q", "origin")
    }
    const source = await captureFinSource(git, project)
    assert.equal(source.repository.url, urls.api, "its first repository by path is the manifest's")
    assert.equal(source.cwd, ".")
    assert.deepEqual(source.project?.path, "api")
    assert.deepEqual(source.project?.others.map(other => [other.path, other.repository.url, other.repository.branch]), [["web", urls.web, "main"]])
    assert.deepEqual(checkedFinSource(source), source)
    assert.ok(!JSON.stringify(source).includes(root), "no local path crosses")
    const single = sealFinSource({ version: 1, repository: { url, branch: "main" }, commit: first.commit, cwd: "src" })
    assert.equal(single.sha256, first.sha256, "a source of one repository seals as it always did")
    assert.throws(() => sealFinSource({ ...source, project: { path: "api", others: [{ path: "api/inner", repository: { url: urls.web }, commit: first.commit }] } }), "a project's repositories don't overlap")
    assert.throws(() => sealFinSource({ ...source, project: { path: "api", others: [{ path: "web", repository: { url: urls.api }, commit: first.commit }] } }), "each repository once")
    await writeFile(join(project, "web", "untracked"), "not committed")
    await assert.rejects(captureFinSource(git, project), (error: Error) => error instanceof FinSourceError && error.reason === "dirty" && error.repository === "web", "uncommitted work in any repository refuses it, naming which: nothing uncommitted is carried")
    await rm(join(project, "web", "untracked"))
    await commitIn(join(project, "web"), "unpushed")
    await assert.rejects(captureFinSource(git, project), (error: Error) => error instanceof FinSourceError && error.reason === "unpublished" && error.repository === "web")
    await run(join(project, "web"), "push", "-q", "origin", "main")
    const pushed = await captureFinSource(git, project)
    assert.notEqual(pushed.sha256, source.sha256)
    assert.deepEqual((await captureFinSource(git, join(project, "web"))).project, undefined, "a folder inside one repository is that one's alone")
    await assert.rejects(captureFinSource(git, join(root, "host")), reason("unavailable"), "a folder that holds no repository is none")

    // A workspace branch pushed in every repository: the Fin starts from that branch's tips, whatever the Apex's own
    // checkouts hold on theirs, even someone else's untracked files in a sibling repository.
    {
      const branch = "fin/bench"
      for (const name of names) {
        const at = join(project, name)
        await run(at, "branch", branch)
        const worktree = join(root, "worktrees", name)
        await run(at, "worktree", "add", "-q", worktree, branch)
        await commitIn(worktree, `${name} on the branch`)
        await run(worktree, "push", "-q", "origin", branch)
      }
      const tips = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await run(join(root, "worktrees", name), "rev-parse", "HEAD")] as const)))
      await writeFile(join(project, "web", "audit.png"), "someone else's")
      await assert.rejects(captureFinSource(git, project), (error: Error) => error instanceof FinSourceError && error.reason === "dirty" && error.repository === "web", "with no workspace a dirty sibling still refuses it")
      const onBranch = await captureFinSource(git, project, { branch })
      assert.equal(onBranch.commit, tips.api!.trim())
      assert.deepEqual(onBranch.repository, { url: urls.api, branch })
      assert.deepEqual(onBranch.project?.others.map(other => [other.path, other.repository.url, other.repository.branch, other.commit]), [["web", urls.web, branch, tips.web!.trim()]], "each repository at its branch's pushed tip")
      assert.equal(await run(join(project, "web"), "status", "--porcelain"), "?? audit.png", "the Apex's checkout is left as it was")
      assert.notEqual(onBranch.sha256, pushed.sha256)
      // Work on the branch itself is work the Fin would need: refused, naming the repository, never dropped.
      await writeFile(join(root, "worktrees", "web", "draft"), "not committed")
      await assert.rejects(captureFinSource(git, project, { branch }), (error: Error) => error instanceof FinSourceError && error.reason === "dirty" && error.repository === "web", "the branch's own checkout with uncommitted work refuses it")
      await rm(join(root, "worktrees", "web", "draft"))
      await commitIn(join(root, "worktrees", "web"), "ahead of its remote")
      await assert.rejects(captureFinSource(git, project, { branch }), (error: Error) => error instanceof FinSourceError && error.reason === "unpublished" && error.repository === "web", "the branch with commits its remote lacks refuses it")
      await run(join(root, "worktrees", "web"), "reset", "-q", "--hard", tips.web!.trim())
      await assert.rejects(captureFinSource(git, project, { branch: "fin/never-pushed" }), (error: Error) => error instanceof FinSourceError && error.reason === "unpublished" && error.repository === "api", "a branch its remote lacks refuses it")
      // Behind its remote is fine: the Fin starts further on.
      await commitIn(join(root, "worktrees", "web"), "pushed by another")
      await run(join(root, "worktrees", "web"), "push", "-q", "origin", branch)
      const ahead = (await run(join(root, "worktrees", "web"), "rev-parse", "HEAD")).trim()
      await run(join(root, "worktrees", "web"), "reset", "-q", "--hard", tips.web!.trim())
      assert.equal((await captureFinSource(git, project, { branch })).project?.others[0]?.commit, ahead, "a local branch behind its remote starts at the remote's tip")
      assert.equal((await captureFinSource(git, join(project, "api"), { branch })).commit, tips.api!.trim(), "and one repository's folder alone takes its branch's tip too")
      // The host's own cloud Fins pass the start through to the capture: a branch reaches it, never dropped on the way.
      assert.deepEqual(await accountCloudFins(git, () => undefined).capture(project, { branch }), await captureFinSource(git, project, { branch }), "the host's wiring captures at the branch")

      // A base and no branch: each repository at the base's pushed tip, as a local start makes its worktree from base's
      // commits. Uncommitted work in a checkout on the base isn't the Fin's either way, so it doesn't refuse it.
      const fromBase = await captureFinSource(git, project, { base: "main" })
      assert.deepEqual([fromBase.repository, fromBase.commit], [{ url: urls.api, branch: "main" }, pushed.commit])
      assert.deepEqual(fromBase.project?.others.map(other => [other.repository.branch, other.commit]), [["main", pushed.project!.others[0]!.commit]], "each at main's pushed tip, the sibling's untracked files and all")
      assert.equal((await captureFinSource(git, project, { base: "origin/main" })).sha256, fromBase.sha256, "origin/main names the same branch")
      assert.equal((await captureFinSource(git, project, { base: "refs/heads/main" })).sha256, fromBase.sha256)
      assert.deepEqual(await accountCloudFins(git, () => undefined).capture(project, { base: "main" }), fromBase, "and the host's wiring captures at the base")
      await run(join(project, "api"), "tag", "v1")
      await run(join(project, "api"), "push", "-q", "origin", "v1")
      await assert.rejects(captureFinSource(git, project, { base: "v1" }), (error: Error) => error instanceof FinSourceError && error.reason === "unpublished" && error.repository === "api", "a tag is no base for a machine that clones a branch")
      await assert.rejects(captureFinSource(git, project, { base: pushed.commit }), (error: Error) => error instanceof FinSourceError && error.reason === "unpublished", "nor is a bare commit")
      const before = (await run(join(project, "web"), "rev-parse", "HEAD")).trim()
      await commitIn(join(project, "web"), "on main, not pushed")
      await assert.rejects(captureFinSource(git, project, { base: "main" }), (error: Error) => error instanceof FinSourceError && error.reason === "unpublished" && error.repository === "web", "a base with commits its remote lacks refuses it: a Fin started here would have them")
      // The commit took the untracked file with it, and the reset takes both away.
      await run(join(project, "web"), "reset", "-q", "--hard", before)
      for (const name of names) await run(join(project, name), "worktree", "remove", "--force", join(root, "worktrees", name))
    }

    // The machine: the first prepared where the placement named, the others cloned beside it.
    const machine = join(root, "machine", "project")
    for (const name of names) {
      await run(root, "clone", "-q", "--", remotes[name], join(machine, name))
      await run(join(machine, name), "remote", "set-url", "origin", urls[name])
    }
    assert.deepEqual(finProjectFolders(join(machine, "api"), source), { root: machine, others: [{ path: join(machine, "web"), url: urls.web, branch: "main" }] })
    assert.equal(finProjectFolders(join(machine, "web"), source), undefined, "the first's folder must be at its place")
    assert.equal(await verifyFinSource(git, join(machine, "api"), pushed), machine, "it works in the project folder")
    await assert.rejects(verifyFinSource(git, join(machine, "api"), source), (error: Error) => error instanceof FinSourceError && error.reason === "checkout" && error.repository === "web", "another repository at another commit refuses it")
    await writeFile(join(machine, "web", "stray"), "x")
    await assert.rejects(verifyFinSource(git, join(machine, "api"), pushed), (error: Error) => error instanceof FinSourceError && error.reason === "dirty")
    await rm(join(machine, "web"), { recursive: true, force: true })
    await assert.rejects(verifyFinSource(git, join(machine, "api"), pushed), (error: Error) => error instanceof FinSourceError && error.reason === "cwd" && error.repository === "web", "one not cloned refuses it")
    await symlink(join(root, "clone"), join(machine, "web"))
    await assert.rejects(verifyFinSource(git, join(machine, "api"), pushed), (error: Error) => error instanceof FinSourceError && error.reason === "cwd", "never a checkout outside the project folder")
    await rm(join(machine, "web"))
    await run(root, "clone", "-q", "--", remotes.web, join(machine, "web"))
    await run(join(machine, "web"), "remote", "set-url", "origin", urls.web)

    // Placing it: a host that verifies project sources is asked to clone the others first, then the start; one that
    // doesn't is never sent it.
    const calls: [string, Json | undefined][] = []
    let projects = false
    const placer = new AgentsWorld({ root: join(root, "project-world"), script: () => "ok" })
    const sender = new AgentPlaces({ jobs: placer.jobs, waiting: () => [], taken: () => {}, standing: () => ({ heard: 1, working: true, owner: 1, seq: 1 }), link: {
      self: async () => randomUUID(), devices: async () => [], call: async (_target, channel, args): Promise<Json> => {
        calls.push([channel, args[0]])
        if (channel === "mako:agents-capabilities") return { orchestration: { version: ORCHESTRATION_VERSION }, slots: { used: 0, of: 1 }, harnesses: ["codex"], committedSource: 1, ...(projects && { projectSource: 1 }) }
        if (channel === "mako:move-ready") return { folder: join(machine, "api") }
        return { child: randomUUID(), name: "reader", harness: "codex", access: "auto", state: "idle", sourceSha256: pushed.sha256 }
      },
    } })
    try {
      const placing: AgentsPlaceInput = { version: ORCHESTRATION_VERSION, op: "start:s:project", clientKey: "project", parent: { device: randomUUID(), thread: randomUUID(), session: randomUUID(), access: "auto" }, brief: { objective: "Use both" }, name: "reader", harness: "codex", access: "auto", workspace: { folder: join(machine, "api"), source: pushed } }
      const older = await sender.place({ kind: "cloud", thread: "t-fixture" }, placing)
      assert.ok("refused" in older && older.refused === "unsupported" && older.why.includes("pass cwd naming one repository"), JSON.stringify(older))
      assert.deepEqual(calls.map(([channel]) => channel), ["mako:agents-capabilities"], "a host from before project sources is sent nothing")
      projects = true; calls.length = 0
      const placed = await sender.place({ kind: "cloud", thread: "t-fixture" }, placing)
      assert.ok(!("refused" in placed) && !("lost" in placed), JSON.stringify(placed))
      assert.deepEqual(calls.map(([channel]) => channel), ["mako:agents-capabilities", "mako:move-ready", "mako:agents-place"])
      assert.deepEqual(calls[1]![1], { folder: join(machine, "api"), repositories: [{ path: join(machine, "web"), url: urls.web, branch: "main" }], harnesses: ["codex"] }, "the others cloned beside the first, at their places")
    } finally { sender.dispose(); await placer.close() }
  }
  console.log("Committed Fin source: actual Git publication, pinning, confinement, bounded refusals and normal placement/receipt/restart gates passed")
} finally {
  mock.restoreAll()
  await git.close()
  await rm(root, { recursive: true, force: true })
}
