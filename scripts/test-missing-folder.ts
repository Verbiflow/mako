import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, normalize } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Git } from "@mako/git"
import { localWords } from "@mako/protocol/computer-words"
import { localProjectPath } from "@mako/host/contracts/local-folder"
import { followFolder, isFolder, nearestFolder, unmountedVolume } from "@mako/host/base/folder-return"
import { folderHeld, folderPause, holdForFolder, releaseFolder, type FolderHold } from "@mako/host/contracts/folder-hold"
import { folderHoldWords } from "@mako/host/contracts/folder-hold-words"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { holdOf, keepsLine, nextInLine, released } from "@mako/host/contracts/request-hold"
import type { WorktreeRestored } from "@mako/host/contracts/thread-worktrees"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ProviderLiveDriver, ProviderStartOptions } from "@mako/host/harnesses/live-driver"
import { MissingWorkingDirectoryError } from "@mako/host/harnesses/provider-process"
import { ThreadStore } from "@mako/host/threads/store"
import { ThreadWorktreeService } from "@mako/host/workspaces/thread-worktrees"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

/**
 * A Thread whose folder is gone (`npm run test:thread-worktrees`). Sending used to fail with Copy as its only way on;
 * now nothing is a dead end:
 *
 * - The hold: a start that finds the folder gone holds what waited, unsent, keeps its place in line, and lets it go
 *   once the folder is back; its words say what's gone and what brings it back.
 * - Following: a disk that isn't mounted is named as one, and a folder is followed down from the nearest folder that's
 *   there, by events, until it's back.
 * - The worktree, on real Git: one removed outside Mako, by `git worktree remove` or by deleting it and `git worktree
 *   prune`, is made again at its path on its branch, saying what the folder lost; detached at its tip where another
 *   checkout holds the branch; and when its project moved, said so, and made again from where the person says it is.
 * - The conversation, through the live engine: a message to a Thread whose folder went waits for it, sends by itself
 *   when the folder is back, and goes on in the folder the person chooses; a worktree made again before the start
 *   sends with nothing held, and one that can't be is held saying why, with Remake worktree.
 */
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-missing-folder-")))
const git = new Git()

async function until(what: string, check: () => boolean, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await delay(10)
  }
}

function request(id: string, status: LiveRequest["status"], extra: Partial<LiveRequest> = {}): LiveRequest {
  return { id, status, text: id, attachments: [], ...extra }
}

const owners: LiveConversations[] = []
let store: ThreadStore | undefined
try {
  // ── The hold ──
  {
    const hold: FolderHold = { path: "/Users/you/Code/billing-api", gone: { kind: "moved" }, at: 1 }
    const requests = [request("done", "completed"), request("first", "queued"), request("second", "queued")]
    const held = holdForFolder(requests, hold)
    assert.deepEqual(held.map((each) => [each.id, each.status, each.folder?.path]), [["done", "completed", undefined], ["first", "held", hold.path], ["second", "held", hold.path]], "what waited waits for the folder, unsent")
    assert.equal(folderHeld(requests, held), true)
    assert.deepEqual(folderPause(held), { hold, waiting: 2 })
    const first = held[1]!
    assert.deepEqual(holdOf(first), { kind: "folder", folder: hold })
    assert.equal(keepsLine({ kind: "folder", folder: hold }), true, "nothing sent after it goes first")
    assert.equal(nextInLine([...held, request("later", "queued")], false), undefined, "a message sent meanwhile waits behind it")
    assert.equal(released(first).folder, undefined, "Try now lets it go to look again")
    const back = releaseFolder(held)
    assert.deepEqual(back.map((each) => [each.id, each.status, each.folder]), [["done", "completed", undefined], ["first", "queued", undefined], ["second", "queued", undefined]], "back, they queue in order")
    const stopped = releaseFolder([request("paused", "held", { folder: hold, pause: "stop" })])
    assert.deepEqual([stopped[0]!.status, stopped[0]!.folder], ["held", undefined], "a Stop's pause outlasts the folder's")

    assert.deepEqual(folderHoldWords(hold), { title: "billing-api is gone", detail: "/Users/you/Code/billing-api was moved, renamed or deleted. Choose where it is now, and Mako sends what waits there." })
    assert.match(folderHoldWords({ ...hold, gone: { kind: "volume", volume: "/Volumes/Work" } }).title, /^Work isn't connected$/)
    assert.match(folderHoldWords({ ...hold, gone: { kind: "moved", project: "/Users/you/Code/shop" } }).detail, /Choose where the project is, and Mako makes the worktree again from it/)
    assert.equal(folderHoldWords({ ...hold, gone: { kind: "worktree", why: "Git couldn't add it." } }).detail, "Git couldn't add it.")
  }
  console.log("the hold: what waited waits for the folder in its place, and queues again in order once it's back")

  // ── Following ──
  {
    assert.equal(unmountedVolume("/Volumes/Mako Missing Disk 7f3a/Code/app", "darwin"), "/Volumes/Mako Missing Disk 7f3a", "a disk that isn't mounted is named")
    assert.equal(unmountedVolume(join(root, "nowhere", "app"), "darwin"), undefined, "a folder on no disk of its own is just gone")
    assert.equal(unmountedVolume("/media/you/Mako Missing 7f3a/app", "linux"), "/media/you/Mako Missing 7f3a")
    const gone = join(root, "follow", "a", "b")
    mkdirSync(join(root, "follow"))
    assert.equal(nearestFolder(gone), join(root, "follow"))
    let heard = 0
    const stop = followFolder(gone, () => { heard += 1 })
    mkdirSync(join(root, "follow", "a"))
    await delay(100)
    assert.equal(heard, 0, "a folder on the way isn't the folder")
    mkdirSync(gone)
    await until("the folder followed back", () => heard === 1)
    writeFileSync(join(gone, "file"), "x")
    await delay(100)
    assert.equal(heard, 1, "heard once")
    stop()
    let early = 0
    followFolder(gone, () => { early += 1 })
    assert.equal(early, 1, "one that's there is said at once")
  }
  console.log("following: a disk that isn't mounted is named, and a folder is followed by events until it's back")

  // A new tab is placed by Thread, including when two Threads share a
  // place. Neither its project nor another branch is an interchangeable cwd.
  {
    const repo = join(root, "source")
    mkdirSync(repo)
    await git.output(repo, ["init", "-q", "-b", "main"])
    await git.output(repo, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base"])
    const database = join(root, "places.sqlite")
    const places = join(root, "places")
    const old = new ThreadStore(database, { oneConversation: false })
    const actor = old.person()
    const journal = () => ({ conversationId: randomUUID(), createdAt: Date.now(), bindings: [], harness: "codex" })
    const make = async (name: string) => {
      const path = join(places, name)
      await git.output(repo, ["worktree", "add", "-qb", name, path])
      const owner = old.registerJournal(journal(), actor)
      old.attachWorktree({ path, thread: owner.thread, repoRoot: repo, project: repo, branch: name, base: await git.output(path, ["rev-parse", "HEAD"]) })
      return { path, ...owner }
    }
    const first = await make("first")
    const second = await make("second")
    const tabs = [1, 2].map(() => {
      const { session } = old.createSession({ operationId: randomUUID(), thread: first.thread, actor })
      const facts = { ...journal(), session }
      assert.equal(old.registerJournal(facts, actor).thread, first.thread)
      return facts
    })
    old.close()
    const store = new ThreadStore(database, { oneConversation: true })
    const service = new ThreadWorktreeService({ git, root: places, threads: store })
    writeFileSync(join(first.path, "note"), "local")
    // Two migrated siblings have independent Sessions, yet both view and
    // continue in the third Thread's checkout. A new tab inherits that place.
    const owners = store.worktrees().map((row) => row.thread)
    assert.equal(owners.length, 2)
    const seen = new Set()
    for (const facts of tabs) {
      const split = store.journalPlacement(facts.conversationId)!
      assert.equal(split.session, facts.session)
      assert.equal(owners.includes(split.thread), false)
      seen.add(split.thread)
      assert.equal(store.placeOf(split.thread), first.thread)
      assert.equal(service.ofConversation(facts.conversationId)?.path, first.path)
      assert.deepEqual(store.registerJournal(facts, actor), split)
      assert.equal(service.threadCheckout(facts.conversationId)?.path, first.path)
      const beside = store.createSession({ operationId: randomUUID(), thread: split.thread, actor })
      assert.equal(store.placeOf(beside.thread), first.thread)
      await service.checkSessionFolder(beside.session, first.path)
      await assert.rejects(service.checkSessionFolder(beside.session, second.path), /checkout changed/)
    }
    assert.equal(seen.size, 2)
    await service.checkSessionFolder(first.session, first.path)
    await service.checkSessionFolder(second.session, second.path)
    await assert.rejects(service.checkSessionFolder(first.session, second.path), /checkout changed/)
    await assert.rejects(service.checkSessionFolder(second.session, repo), /checkout changed/)
    symlinkSync(second.path, join(first.path, "other"), "junction")
    await assert.rejects(service.checkSessionFolder(first.session, join(first.path, "other")), /checkout changed/)
    assert.equal(readFileSync(join(first.path, "note"), "utf8"), "local")
    renameSync(first.path, join(root, "saved"))
    await assert.rejects(service.checkSessionFolder(first.session, first.path), /Restore/)
    await git.output(root, ["clone", "-q", repo, first.path])
    await assert.rejects(service.checkSessionFolder(first.session, first.path), /checkout changed/)
    await service.checkSessionFolder(second.session, second.path)
    store.close()
  }

  // ── The worktree ──
  {
    const repo = join(root, "shop")
    mkdirSync(repo)
    await git.output(repo, ["init", "-q", "-b", "main"])
    await git.output(repo, ["config", "user.name", "Test"])
    await git.output(repo, ["config", "user.email", "test@example.invalid"])
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n")
    writeFileSync(join(repo, "README.md"), "Shop\n")
    await git.output(repo, ["add", "."])
    await git.output(repo, ["commit", "-qm", "base"])
    store = new ThreadStore(join(root, "threads.sqlite"))
    const service = new ThreadWorktreeService({ git, root: join(root, "worktrees"), threads: store })
    const conversation = randomUUID()
    store.registerJournal({ conversationId: conversation, createdAt: Date.now(), bindings: [], harness: "codex" }, { kind: "service", name: "migration" })
    const otherPlatform = localProjectPath(repo, true) ? "/Users/someone/shop" : "C:/src/shop"
    await assert.rejects(service.prepare(randomUUID(), otherPlatform, "No project here"), /Choose a project folder on this computer/)
    const made = await service.prepare(conversation, repo, "Fix the cart")
    await service.attach(conversation)
    await service.settled() // Let spare checkouts finish before moving or deleting their repository.
    writeFileSync(join(made.path, "cart.ts"), "export const fixed = true\n")
    await git.output(made.path, ["add", "."])
    await git.output(made.path, ["commit", "-qm", "the Thread's work"])
    const head = await git.output(made.path, ["rev-parse", "HEAD"])
    const restored = (found: WorktreeRestored | undefined) => {
      assert.ok(found?.kind === "restored", JSON.stringify(found))
      return found
    }
    assert.equal(await service.remakeGone(made.path), undefined, "a worktree that's there is left alone")
    assert.equal(await service.remakeGone(join(root, "elsewhere")), undefined, "a folder no worktree of Mako's held asks nothing")

    // Removed with Git, outside Mako: made again on its branch, at its commit, saying what the folder lost.
    mkdirSync(join(made.path, "node_modules", "left-pad"), { recursive: true })
    await git.output(repo, ["worktree", "remove", "--force", made.path])
    await service.list()
    assert.deepEqual(store.worktrees(), [], "the list forgets a worktree that's gone")
    const child = join(made.path, "src")
    const sibling = join(`${made.path}-other`, "src")
    const alternate = process.platform === "win32" ? child.toUpperCase().replaceAll("\\", "/") : child
    const elsewhere = process.platform === "win32" ? child.replace(/^.:/, alternate.startsWith("Z:") ? "Y:" : "Z:") : child.toUpperCase()
    const foreign = process.platform === "win32" ? alternate.slice(2) : `C:${child}`
    for (const outside of [sibling, elsewhere, foreign, `${made.path}/../other`]) {
      assert.equal(await service.remakeGone(outside), undefined, outside)
    }
    const first = restored(await service.remakeGone(made.path))
    assert.deepEqual({ path: first.path, branch: first.branch, head: first.head }, { path: made.path, branch: made.branch, head })
    assert.match(first.note, /installed packages and build output went with the folder/)
    assert.equal(readFileSync(join(made.path, "cart.ts"), "utf8"), "export const fixed = true\n")
    assert.equal(existsSync(join(made.path, "node_modules")), false)
    assert.deepEqual(store.worktrees().map((each) => [each.path, each.branch]), [[made.path, made.branch]], "its row is back")

    // Deleted by hand and pruned: the same.
    rmSync(made.path, { recursive: true })
    await git.output(repo, ["worktree", "prune"])
    restored(await service.remakeGone(child))
    assert.equal(await git.output(made.path, ["symbolic-ref", "--short", "HEAD"]), made.branch)

    // Deleted by hand, Git not told, and another checkout holds the branch: detached at its tip, which says where.
    rmSync(made.path, { recursive: true })
    const other = join(root, "other")
    await git.output(repo, ["worktree", "prune"])
    await git.output(repo, ["worktree", "add", "-q", other, made.branch])
    const detached = restored(await service.remakeGone(made.path))
    const holding = await git.output(other, ["rev-parse", "--show-toplevel"])
    assert.equal(normalize(holding), other)
    assert.ok(detached.note.startsWith(`detached at the tip of ${made.branch}, because ${holding} has that branch checked out`), detached.note)
    await git.output(repo, ["worktree", "remove", "--force", other])
    await git.output(made.path, ["checkout", "-q", made.branch])

    // Its project moved: said so, nothing made; then made again from where the person says it is now.
    rmSync(made.path, { recursive: true })
    const moved = join(root, "Code", "shop")
    mkdirSync(join(root, "Code"))
    renameSync(repo, moved)
    const lost = await service.remakeGone(made.path)
    assert.ok(lost?.kind === "failed" && lost.project && normalize(lost.project) === repo && lost.why.includes(localWords("isn't a repository on this Mac anymore")), JSON.stringify(lost))
    assert.equal(existsSync(made.path), false)
    const wrong = join(root, "wrong")
    mkdirSync(wrong)
    await git.output(wrong, ["init", "-q", "-b", "main"])
    await git.output(wrong, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "unrelated", "--allow-empty"])
    assert.equal(await service.remakeFrom(sibling, moved), undefined)
    const refused = await service.remakeFrom(child, wrong)
    assert.ok(refused?.kind === "failed" && /isn't the project the worktree was made from/.test(refused.why), JSON.stringify(refused))
    const rehomed = restored(await service.remakeFrom(alternate, moved))
    assert.equal(rehomed.branch, made.branch)
    assert.equal(readFileSync(join(made.path, "cart.ts"), "utf8"), "export const fixed = true\n")
    assert.equal(normalize(await git.output(made.path, ["rev-parse", "--git-common-dir"])), join(moved, ".git"), "a worktree of the project where it is now")
    assert.deepEqual(store.worktrees().map((each) => [each.path, each.repoRoot]), [[made.path, moved]], "its row names the project where it is")
    rmSync(made.path, { recursive: true })
    restored(await service.remakeGone(made.path))

    // A retired checkout can also have a nested project. Keep its relative location when the repository moves.
    const [row] = store.worktrees()
    assert.ok(row)
    await git.output(moved, ["worktree", "remove", "--force", made.path])
    store.detachWorktree(row.path)
    const project = join(process.platform === "win32" ? moved.toUpperCase() : moved, "src")
    store.retireWorktree({ ...row, project, recorded: row.branch, head, at: Date.now() })
    const again = join(root, "relocated")
    renameSync(moved, again)
    assert.equal(await service.restoreRetired(sibling), undefined)
    const absent = await service.restoreRetired(child)
    assert.ok(absent?.kind === "failed" && absent.project === moved)
    assert.equal(await service.remakeFrom(sibling, again), undefined)
    assert.equal(restored(await service.remakeFrom(alternate, again)).head, head)
    assert.deepEqual(store.retiredWorktrees(), [])
    assert.deepEqual(store.worktrees().map((each) => [each.repoRoot, each.project]), [[again, join(again, "src")]])

    await git.output(again, ["worktree", "remove", "--force", made.path])
    store.detachWorktree(row.path)
    store.retireWorktree({ ...row, repoRoot: again, project: again, recorded: row.branch, head, at: Date.now() })
    const [nested, direct] = await Promise.all([service.restoreRetired(child), service.remakeGone(made.path)])
    assert.equal(restored(nested).head, head)
    assert.equal(nested, direct, "a child and its checkout share one restoration")
  }
  console.log("the worktree: removed outside Mako, made again on its branch saying what it lost, detached where its branch is held, and from its project where it moved")

  // ── The conversation ──
  {
    const fixture = (provider: string, deps: Pick<ConstructorParameters<typeof LiveConversations>[0], "restoreWorktree" | "tools" | "threads" | "checkWebStart" | "publicationOwner" | "projectFolderOfRemoved"> = {}) => {
      const starts: { cwd: string; options: ProviderStartOptions }[] = []
      let owner: LiveConversations | undefined
      const state = (cwd: string, id: string): LiveSessionState => ({ id, nativeId: `native-${provider}`, nativePath: join(root, `${provider}.jsonl`), harness: provider, cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] })
      const driver: ProviderLiveDriver = {
        ...noCapabilities,
        resume: fixtureResume({ elsewhere: { via: "fixture", verified: "fixture" } }),
        approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
        launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
        nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
        nativeExclusion: NO_NATIVE_EXCLUSION,
        nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
        planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
        backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
        turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
        provider, available: () => true,
        start: async (cwd, options) => {
          starts.push({ cwd, options })
          // As every harness's spawn does (`spawnProviderProcess`).
          if (!existsSync(cwd)) throw new MissingWorkingDirectoryError(cwd)
          return state(cwd, options.conversationId)
        },
        prompt: async (id, _text, _attachments, _settings, dispatch) => {
          dispatch.report({ kind: "submitted", source: "transport-call" })
          const cwd = starts.at(-1)!.cwd
          owner!.observe({ type: "live-session", session: { ...state(cwd, id), status: "running" } })
          owner!.observe({ type: "live-session", session: state(cwd, id) })
        },
        permission: async () => {}, cancel: async () => {}, setMode: async () => {}, close: async () => {},
      }
      owner = new LiveConversations({
        root: join(root, `journals-${provider}`), appPath: root, driver: () => driver,
        history: async () => null, emit() {}, providerIdleMs: 60_000, providerWarmLimit: 10,
        checkpoint: async () => "checkpoint",
        resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
        folderMissing: (cwd) => !isFolder(cwd),
        ...deps,
      })
      owners.push(owner)
      return { owner, starts }
    }
    /** A conversation that worked in `folder`, asleep, with `folder` gone since. */
    const asleepIn = async (provider: string, folder: string, deps?: Parameters<typeof fixture>[1]) => {
      mkdirSync(folder, { recursive: true })
      const made = fixture(provider, deps)
      const id = randomUUID()
      await made.owner.start(provider, folder, { conversationId: id })
      made.owner.submit(id, randomUUID(), "work there")
      await until("the first turn", () => made.owner.snapshot(id)?.requests[0]?.status === "completed" && made.owner.lifecycleWork().length === 0)
      await delay(10)
      assert.equal(made.owner.hibernateIfIdle(id), true)
      await until("asleep", () => made.owner.session(id)?.connection === "hibernated")
      rmSync(folder, { recursive: true })
      return { ...made, id }
    }

    // A desktop + reserves a Session before its first send. A restart can separate those two operations.
    for (const oneConversation of [true, false]) {
      const path = join(root, `desktop-${oneConversation}.sqlite`)
      let threads = new ThreadStore(path, { oneConversation })
      const account = "first"
      const initial = randomUUID()
      const firstProvider = `desktop-source-${oneConversation}`
      const firstLaunch = fixture(firstProvider, { threads, publicationOwner: () => account })
      try {
        await firstLaunch.owner.start(firstProvider, root, { conversationId: initial })
        assert.ok(threads.publication(account).conversations.has(initial))
      } finally {
        await firstLaunch.owner.stop()
        owners.pop()
      }
      const source = threads.journalPlacement(initial)!
      const tab = threads.createSession({ operationId: randomUUID(), thread: source.thread, actor: threads.person(), creator: account })
      assert.equal(threads.publication(account).sessions.has(tab.session), false)
      threads.close()
      threads = new ThreadStore(path, { oneConversation })
      const provider = `local-${oneConversation}`
      const desktop = fixture(provider, { threads, publicationOwner: () => account })
      try {
        const conversationId = randomUUID()
        await desktop.owner.start(provider, root, { conversationId, session: tab.session })
        assert.deepEqual(threads.journalPlacement(conversationId), tab)
        assert.deepEqual(threads.publication(account).sessions, new Set([source.session, tab.session]))
        assert.equal(threads.publication("other").sessions.size, 0)
      } finally {
        await desktop.owner.stop()
        owners.pop()
        threads.close()
      }
    }

    // A web + can lose its owner while the launch is being checked. Refuse before creating a place or a journal.
    {
      const threads = new ThreadStore(join(root, "web-start.sqlite"), { oneConversation: true })
      const conversation = randomUUID()
      const placed = threads.registerJournal({ conversationId: conversation, createdAt: Date.now(), harness: "web", bindings: [] }, threads.person(), "account")
      const generation = threads.execution(placed.session)!.generation
      const folder = join(root, "web")
      mkdirSync(folder)
      let account = "account"
      let changed = true
      const web = fixture("web", {
        threads,
        publicationOwner: () => account,
        projectFolderOfRemoved: (cwd) => changed && cwd === folder ? root : undefined,
        checkWebStart: async (source, cwd, beside) => {
          assert.equal(cwd, folder)
          assert.equal(beside, true)
          assert.equal(source.session, placed.session)
          if (changed) account = "other"
        },
      })
      const launch = (generation: number) => ({
        conversationId: randomUUID(), session: randomUUID(),
        webSource: { ...placed, account: "account", device: "device", conversation, generation, folder },
        initialRequest: { id: randomUUID(), text: "Hello", attachments: [] },
      })
      try {
        const before = threads.groups()
        const switched = launch(generation)
        await assert.rejects(web.owner.start("web", folder, switched), /account changed/)
        account = "account"
        changed = false
        const stale = launch(generation + 1)
        await assert.rejects(web.owner.start("web", folder, stale), /moved/)
        assert.deepEqual(threads.groups(), before)
        assert.equal(web.owner.snapshot(stale.conversationId), null)
        assert.equal(web.starts.length, 0)
        const accepted = launch(generation)
        await web.owner.start("web", folder, accepted)
        const snapshot = web.owner.snapshot(accepted.conversationId)!
        assert.equal(snapshot.sessionId, accepted.session)
        assert.ok(snapshot.threadId && snapshot.threadId !== placed.thread)
        assert.equal(snapshot.session.cwd, folder)
        assert.ok(threads.publication("account").sessions.has(accepted.session))
        await until("web start", () => web.owner.snapshot(accepted.conversationId)?.requests[0]?.status === "completed")
      } finally {
        await web.owner.stop()
        owners.pop()
        threads.close()
      }
    }

    // A synced project can name another computer's checkout. Nothing should reach an adapter
    // that might substitute the home folder, even if a checkout with the same name exists here.
    const foreign = "/Users/someone/.mako/worktrees/example/simulator"
    assert.equal(localProjectPath(foreign, true), false)
    assert.equal(localProjectPath("C:/src/simulator", false), false)
    assert.equal(localProjectPath("C:/src/simulator", true), true)
    assert.equal(localProjectPath(String.raw`D:\projects\simulator`, true), true)
    const local = join(root, "simulator")
    mkdirSync(local)
    const first = fixture("first")
    const conversationId = randomUUID()
    const initialRequest = { id: randomUUID(), text: "first message", attachments: [] }
    await first.owner.start("first", foreign, { conversationId, initialRequest })
    await until("first message waiting", () => first.owner.snapshot(conversationId)?.requests[0]?.status === "held")
    assert.equal(first.starts.length, 0)
    assert.equal(first.owner.snapshot(conversationId)?.requests[0]?.folder?.path, foreign)
    assert.deepEqual(await first.owner.folderChoose(conversationId, local), { kind: "back" })
    await until("first message sent in the folder chosen", () => first.owner.snapshot(conversationId)?.requests[0]?.status === "completed")
    assert.deepEqual(first.starts.map((start) => start.cwd), [local])
    assert.deepEqual(first.owner.snapshot(conversationId)?.requests.map((each) => each.id), [initialRequest.id])

    // A previous preflight failure already has a receipt. Seeing that start again or a late folder
    // choice must leave it failed, even after the folder disappears. Only a new held request can go.
    const old = join(root, "previous")
    mkdirSync(old)
    const failed = fixture("failed", { tools: () => { throw new Error("Preflight failed") } })
    const previous = { conversationId: randomUUID(), initialRequest: { ...initialRequest, id: randomUUID() } }
    await failed.owner.start("failed", old, previous)
    const failedRequest = () => failed.owner.snapshot(previous.conversationId)?.requests[0]
    await until("the failed preflight", () => failedRequest()?.status === "failed")
    const delivery = failedRequest()?.nativeDelivery
    assert.equal(delivery?.evidence.kind, "not-accepted")
    rmSync(old, { recursive: true })
    await failed.owner.start("failed", old, previous)
    await failed.owner.folderChoose(previous.conversationId, local)
    assert.equal(failedRequest()?.status, "failed")
    assert.deepEqual(failedRequest()?.nativeDelivery, delivery)
    assert.equal(failed.starts.length, 0)

    // Gone, then put back: the message waits for it, and sends by itself.
    const shelf = join(root, "shelf", "billing-api")
    const waiting = await asleepIn("waits", shelf)
    waiting.owner.submit(waiting.id, randomUUID(), "after it went")
    await until("held for its folder", () => waiting.owner.snapshot(waiting.id)?.requests[1]?.status === "held")
    const held = waiting.owner.snapshot(waiting.id)!
    assert.deepEqual(held.requests[1]?.folder?.gone, { kind: "moved" })
    assert.equal(held.requests[1]?.folder?.path, shelf)
    assert.equal(held.requests[1]?.error, undefined, "it didn't fail")
    assert.equal(held.session.status, "ready", "the session waits rather than failing")
    assert.equal(waiting.owner.summaries().find((summary) => summary.session.id === waiting.id)?.folderHold, shelf, "the listing says what it waits for, for a restart")
    mkdirSync(shelf)
    await until("sent once the folder is back", () => waiting.owner.snapshot(waiting.id)?.requests[1]?.status === "completed")
    assert.equal(waiting.starts.at(-1)!.cwd, shelf)
    assert.equal(waiting.owner.snapshot(waiting.id)?.requests[1]?.folder, undefined)

    // Moved: the person chooses where it is now, and it goes on there, in the same session.
    const before = join(root, "projects", "notes")
    const moving = await asleepIn("moves", before)
    moving.owner.submit(moving.id, randomUUID(), "where did it go")
    await until("held for its folder", () => moving.owner.snapshot(moving.id)?.requests[1]?.status === "held")
    assert.deepEqual(await moving.owner.folderChoose(moving.id, join(root, "nowhere")), { kind: "failed", why: `${join(root, "nowhere")} isn't a folder on this computer.` })
    const after = join(root, "projects", "notes-renamed")
    mkdirSync(after)
    assert.deepEqual(await moving.owner.folderChoose(moving.id, after), { kind: "back" })
    await until("sent in the folder chosen", () => moving.owner.snapshot(moving.id)?.requests[1]?.status === "completed")
    assert.deepEqual([moving.starts.at(-1)!.cwd, moving.starts.at(-1)!.options.resume], [after, "native-moves"], "the same native session, there")
    assert.equal(moving.owner.session(moving.id)?.cwd, after)

    // A Thread worktree Mako makes again before the start: sent with nothing held.
    const tree = join(root, "trees", "fix-cart")
    const remade = await asleepIn("remade", tree, { restoreWorktree: (_id, cwd) => {
      if (existsSync(cwd)) return undefined
      mkdirSync(cwd, { recursive: true })
      return Promise.resolve({ kind: "restored", path: cwd, head: "abc", note: "on its branch mako/fix-cart." })
    } })
    remade.owner.submit(remade.id, randomUUID(), "carry on")
    await until("sent", () => remade.owner.snapshot(remade.id)?.requests[1]?.status === "completed")
    assert.equal(remade.owner.snapshot(remade.id)?.requests.some((each) => each.folder), false, "nothing waited")

    // One Mako can't make again: held saying why, and Remake worktree sends it once it can.
    const stuck = join(root, "trees", "stuck")
    let can = false
    const failing = await asleepIn("stuck", stuck, { restoreWorktree: (_id, cwd) => {
      if (existsSync(cwd)) return undefined
      if (!can) return Promise.resolve({ kind: "failed", path: cwd, why: "Git couldn't add it to the project: a lock is held" })
      mkdirSync(cwd, { recursive: true })
      return Promise.resolve({ kind: "restored", path: cwd, head: "abc", note: "on its branch mako/stuck. Its files are that commit's." })
    } })
    failing.owner.submit(failing.id, randomUUID(), "please")
    await until("held for its worktree", () => failing.owner.snapshot(failing.id)?.requests[1]?.status === "held")
    assert.deepEqual(failing.owner.snapshot(failing.id)?.requests[1]?.folder?.gone, { kind: "worktree", why: "Git couldn't add it to the project: a lock is held." })
    assert.deepEqual(await failing.owner.folderRemake(failing.id), { kind: "failed", why: "Git couldn't add it to the project: a lock is held." }, "a try that can't says why")
    can = true
    assert.deepEqual(await failing.owner.folderRemake(failing.id), { kind: "back", note: "on its branch mako/stuck. Its files are that commit's." })
    await until("sent once it's made", () => failing.owner.snapshot(failing.id)?.requests[1]?.status === "completed")

    // A project that moved under a worktree: held as the project's, which Choose folder answers.
    const projectTree = join(root, "trees", "moved-project")
    const project = await asleepIn("project", projectTree, { restoreWorktree: (_id, cwd) => existsSync(cwd) ? undefined : Promise.resolve({ kind: "failed", path: cwd, why: "its project, /Users/you/Code/shop, isn't a repository on this Mac anymore", project: "/Users/you/Code/shop" }) })
    project.owner.submit(project.id, randomUUID(), "hello")
    await until("held for its project", () => project.owner.snapshot(project.id)?.requests[1]?.status === "held")
    assert.deepEqual(project.owner.snapshot(project.id)?.requests[1]?.folder?.gone, { kind: "moved", project: "/Users/you/Code/shop" })
  }
  console.log("the conversation: a message waits for its folder, sends once it's back, goes on where it's chosen, and a worktree is made again before it, or held saying why with Remake worktree")
} finally {
  store?.close()
  for (const owner of owners) await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
