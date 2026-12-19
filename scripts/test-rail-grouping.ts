import assert from "node:assert/strict"
import { test } from "node:test"
import type { LinkedCheckout } from "@mako/host/contracts/checkout-heads"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { threadList, withListedRef } from "@mako/host/contracts/thread-list"
import type { WorktreeSummary } from "@mako/host/contracts/thread-worktrees"
import { checkoutKey, checkoutSuffix, nearestCheckout, pathInside, plainPath, projectEnd, projectFolder, projectFolderOf, projectPathKey, worktreePathKey, worktreeAt as worktreeByPass, worktreeIn } from "@mako/host/contracts/worktree-paths"
import { workspaceName } from "../src/lib/format"
import { coldBefore, folderIsCold, groupThreadFolders, listedThreadFolders, threadFolderKey, visibleThreadFolders, type FolderMap, type ThreadFolder, type ThreadFolderActivity } from "../src/lib/thread-folders"
import type { ThreadRef } from "../src/lib/types"
import type { AcpPresence } from "../src/state/acp-presence"
import { chatFoldersStore, chatGroupOf } from "../src/state/chat-folders"
import { applyCheckoutHeads } from "../src/state/checkout-heads"
import { applyThreadRef, applyThreads, threadsStore } from "../src/state/threads"
import { applyWorktreeSummaries, refreshWorktreeSummaries, worktreeAt, worktreeSummariesStore, worktreesStore } from "../src/state/worktrees"

/**
 * The rail's grouping after it stopped passing over every worktree for every row: the folders are the ones the
 * passes gave, a changed row lands where sorting the list again put it, and what the rail hears in one event it
 * hears as one change. The functions it replaced are kept below, as they were, to be held against.
 */

// The grouping as it was: a folder key by two passes over the worktrees per row, and a pass over the conversations per
// folder. Its rule for a system's per-user temporary folders is left out: no row here is in one.
function normalizedPath(path: string | undefined): string {
  const normalized = (path ?? "").replaceAll("\\", "/").replace(/\/+$/, "")
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized
}

function folderPathBefore(path: string | undefined, folderMap: FolderMap): string {
  const project = path ? folderMap(path) : undefined
  const normalized = normalizedPath(project ?? path)
  if (!normalized) return ""
  if (/^\/(?:private\/)?tmp(?:\/|$)/.test(normalized)) return ""
  return normalized
}

function folderKeyBefore(ref: Pick<ThreadRef, "cwd" | "workspace" | "worktrees">, folderMap: FolderMap): string {
  const folder = ref.workspace ?? ref.cwd
  return folderPathBefore(projectFolder(ref.worktrees, folder) ?? folder, folderMap)
}

const isHomePath = (path: string) => /^\/(?:Users|home)\/[^/]+$/.test(path)

function compareFolders(a: ThreadFolder, b: ThreadFolder, sortBy: "recent" | "created" | "name"): number {
  if (a.cwd === null || b.cwd === null) return a.cwd === null ? 1 : -1
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  if (a.pinned && b.pinned) return a.pinRank - b.pinRank
  if (sortBy === "name") return a.name.localeCompare(b.name)
  return b.order.localeCompare(a.order)
}

interface Grouping {
  refs: ThreadRef[]
  live: AcpPresence[]
  currentCwd?: string
  pinnedThreads: string[]
  pinnedFolders: string[]
  priorities: Record<string, number>
  activity: Record<string, ThreadFolderActivity>
  sortBy: "recent" | "created" | "name"
  folderMap: FolderMap
}

function groupBefore({ refs, live, currentCwd, pinnedThreads, pinnedFolders, priorities, activity, sortBy, folderMap }: Grouping): ThreadFolder[] {
  const recency = (ref: ThreadRef): string => ref.updatedAt ?? ""
  const held = new Set(pinnedThreads)
  const byCwd = new Map<string, ThreadRef[]>()
  const allByCwd = new Map<string, ThreadRef[]>()
  for (const ref of refs) {
    const key = folderKeyBefore(ref, folderMap)
    const all = allByCwd.get(key)
    if (all) all.push(ref)
    else allByCwd.set(key, [ref])
    if (!byCwd.has(key)) byCwd.set(key, [])
    if (held.has(ref.path)) continue
    byCwd.get(key)?.push(ref)
  }
  for (const presence of live) {
    const key = folderKeyBefore(presence, folderMap)
    if (!byCwd.has(key)) byCwd.set(key, [])
  }
  const normalizedCurrent = folderPathBefore(currentCwd, folderMap)
  const currentKey =
    [...byCwd.keys()]
      .filter((key) => key && (key === normalizedCurrent || normalizedCurrent.startsWith(`${key}/`)))
      .sort((left, right) => right.length - left.length)[0] ?? normalizedCurrent
  if (currentKey && !byCwd.has(currentKey)) byCwd.set(currentKey, [])
  const rank = (row: ThreadRef | AcpPresence) => {
    if ("path" in row) return sortBy === "created" ? row.startedAt ?? "" : recency(row)
    return new Date(sortBy === "created" ? row.createdAt : row.movedAt ?? row.createdAt).toISOString()
  }
  const byOrder = (a: ThreadRef | AcpPresence, b: ThreadRef | AcpPresence): number => {
    if (sortBy === "name") return (a.title ?? "").localeCompare(b.title ?? "")
    return rank(b).localeCompare(rank(a))
  }
  const normalizedPinnedFolders = pinnedFolders.map((path) => folderPathBefore(path, folderMap))
  const pinned = new Set(normalizedPinnedFolders)
  const result: ThreadFolder[] = [...byCwd.entries()].map(([key, entries]) => {
    const allEntries = allByCwd.get(key) ?? entries
    const present = live.filter((presence) => folderKeyBefore(presence, folderMap) === key)
    const liveLatest = present.reduce((latest, presence) => Math.max(latest, presence.movedAt ?? presence.createdAt), 0)
    const latest = allEntries.reduce((top, ref) => ((ref.updatedAt ?? "") > top ? ref.updatedAt! : top), liveLatest ? new Date(liveLatest).toISOString() : "")
    const order =
      sortBy === "created"
        ? allEntries.reduce((top, ref) => ((ref.startedAt ?? "") > top ? ref.startedAt! : top), present.map(rank).sort().at(-1) ?? "")
        : allEntries.reduce((top, ref) => (recency(ref) > top ? recency(ref) : top), liveLatest ? new Date(liveLatest).toISOString() : "")
    let running = present.filter((presence) => presence.status === "running" || presence.status === "starting").length
    let needsInput = present.filter((presence) => presence.status === "needs-permission").length
    let failed = present.filter((presence) => presence.status === "failed").length
    let priority = needsInput ? 5 : failed ? 4 : running ? 2 : 0
    let unread = 0
    let active = 0
    for (const ref of allEntries) {
      priority = Math.max(priority, priorities[ref.path] ?? 0)
      const state = activity[ref.path]
      if (state?.running) running += 1
      if (state?.needsInput) needsInput += 1
      if (state?.failed) failed += 1
      if (state?.unread) unread += 1
      if (state?.active) active += 1
    }
    return {
      key: key || "~",
      name: key ? (isHomePath(key) ? "Home" : workspaceName(key)) : "Other sessions",
      cwd: key || null,
      rows: [...entries, ...present].sort(byOrder),
      current: Boolean(currentKey) && key === currentKey,
      pinned: Boolean(key) && (pinned.has(key) || allEntries.some((ref) => [ref.cwd, ref.workspace].some((path) => Boolean(path) && pinned.has(folderPathBefore(path, folderMap))))),
      pinRank: -1,
      latest,
      order,
      priority,
      running,
      needsInput,
      failed,
      unread,
      active,
    }
  })
  const pinIndex = (folder: ThreadFolder) => {
    const direct = folder.cwd ? normalizedPinnedFolders.indexOf(folder.cwd) : -1
    if (direct >= 0) return direct
    const entries = allByCwd.get(folder.cwd ?? "") ?? []
    return normalizedPinnedFolders.findIndex((path) => entries.some((ref) => [ref.cwd, ref.workspace].some((candidate) => folderPathBefore(candidate, folderMap) === path)))
  }
  for (const folder of result) if (folder.pinned) folder.pinRank = pinIndex(folder)
  result.sort((a, b) => compareFolders(a, b, sortBy))
  return result
}

/** The folder map as the worktrees store built it: a pass over each list per path. */
function folderMapBefore(): FolderMap {
  const { worktrees, outside, mirrors } = worktreesStore.get()
  const byPath = new Map<string, LinkedCheckout>(mirrors.map((mirror) => [plainPath(mirror.path), mirror]))
  const chats = chatFoldersStore.get()
  return (path) => {
    const found = worktreeByPass(outside, path)
    if (projectFolder(worktrees, path) !== undefined) return projectFolder(worktrees, path)
    if (found) return `${found.worktree.repoRoot}${found.inside}`
    const plain = plainPath(path)
    for (let folder = plain; folder; folder = folder.slice(0, Math.max(0, folder.lastIndexOf("/")))) {
      const mirror = byPath.get(folder)
      if (mirror) return `${mirror.repoRoot}${plain.slice(folder.length)}`
    }
    return chatGroupOf(path, chats)
  }
}

// A window's places: a worktree Mako made of one repository, a Thread's checkout of a project folder holding two (a
// worktree of each inside the folder mirroring it), worktrees made outside Mako (one nested inside its own project),
// and a checkout that was removed, known from its sessions alone.
const home = "/Users/you"
const app = `${home}/app`
const shop = `${home}/shop`
const suite = `${home}/suite`
const appTree = `${home}/.mako/worktrees/app-1/fix-login`
const suiteCheckout = `${home}/.mako/worktrees/suite-1/rename`
const goneCheckout = `${home}/.mako/worktrees/suite-0/old`
const claudeTree = { path: `${shop}/.claude/worktrees/fix-cart`, repoRoot: shop }
const codexTree = { path: `${home}/.codex/worktrees/77aa/shop`, repoRoot: shop }
const base = "0".repeat(40)
const made = [
  { thread: ThreadIdSchema.parse("00000000-0000-4000-8000-000000000001"), path: appTree, repoRoot: app, project: app, branch: "mako/fix-login", base, createdAt: 0 },
  ...["api", "web"].map((name) => ({ thread: ThreadIdSchema.parse("00000000-0000-4000-8000-000000000003"), path: `${suiteCheckout}/${name}`, repoRoot: `${suite}/${name}`, project: suite, branch: "mako/rename", base, createdAt: 0 })),
]

const at = (minute: number) => new Date(Date.UTC(2026, 8, 28, 9, minute)).toISOString()
const row = (id: string, minute: number, cwd: string | undefined, fields: Partial<ThreadRef> = {}): ThreadRef => ({ harness: "codex", nativeId: id, path: `/p/${id}.jsonl`, title: `Thread ${id}`, cwd, startedAt: at(minute - 5), updatedAt: at(minute), ...fields })
const refs: ThreadRef[] = [
  row("app", 50, app),
  row("app-web", 49, `${app}/web`),
  row("app-web-deep", 48, `${app}/web/src`, { workspace: `${app}/web` }),
  row("in-made", 47, `${appTree}/web`),
  row("in-made-spelled", 46, `/private${appTree}`),
  row("suite-member", 45, `${suiteCheckout}/api/src`),
  row("suite-checkout", 44, suiteCheckout),
  row("suite-notes", 43, `${suiteCheckout}/notes`),
  row("claude-tree", 42, claudeTree.path, { worktrees: [claudeTree] }),
  row("codex-tree", 41, `${codexTree.path}/api`, { worktrees: [codexTree] }),
  row("moved-in", 40, shop, { currentCwd: claudeTree.path, worktrees: [claudeTree] }),
  row("gone", 39, `${goneCheckout}/api`, { worktrees: [{ path: goneCheckout, repoRoot: suite, mirrors: true }] }),
  row("shop", 38, shop),
  row("same-time", 38, shop),
  row("home", 37, home),
  row("scratch", 36, "/private/tmp/scratch-run"),
  row("nowhere", 35, undefined),
  row("pinned-thread", 34, `${shop}/api`),
]
const presence = (key: string, cwd: string, status: AcpPresence["status"], minute: number, fields: Partial<AcpPresence> = {}): AcpPresence => ({ key, harness: "claude", cwd, status, createdAt: Date.parse(at(minute)), ...fields })
const live: AcpPresence[] = [
  presence("live-made", `${appTree}/web`, "running", 20),
  presence("live-outside", codexTree.path, "needs-permission", 21),
  presence("live-suite", `${suiteCheckout}/web`, "failed", 22, { movedAt: Date.parse(at(55)) }),
  presence("live-elsewhere", "/srv/work/app", "ready", 23, { workspace: app }),
  presence("live-scratch", "/tmp/elsewhere", "ready", 24),
  presence("live-own", `${home}/notes`, "starting", 25),
]

threadsStore.set({ threads: refs })
worktreesStore.set({ ...worktreesStore.get(), worktrees: made })
// A head read is what rebuilds the folder map over the worktrees now listed.
applyCheckoutHeads({ [claudeTree.path]: { kind: "branch", name: "worktree-fix-cart", linked: claudeTree } })

test("the owner and the window agree on checkout roots and keep the requested suffix", () => {
  const parent = "C:\\Projects\\Shop"
  const member = "c:/projects/shop/Web"
  const roots = new Map([[checkoutKey(parent), parent], [checkoutKey(member), member]])
  for (const request of ["C:/Projects/shop/WEB/src/Index.ts", "c:\\projects\\Shop\\Web\\src/Index.ts"]) {
    assert.equal(nearestCheckout(roots, request), member)
    assert.equal(pathInside(member, request), true)
    assert.equal(checkoutSuffix(member, request), request.slice(member.length))
    assert.equal(worktreeIn([{ path: member }], request)?.inside, request.slice(member.length))
  }
  assert.equal(nearestCheckout(roots, "c:/projects/shop/web-other"), parent)
  for (const path of ["c:/projects/shop-other", "D:/Projects/Shop", "\\\\?\\C:\\Projects\\Shop", "//?/C:/Projects/Shop", "\\\\server\\share\\Projects\\Shop"])
    assert.equal(nearestCheckout(roots, path), undefined)
  assert.equal(checkoutKey("/private/tmp/shop"), checkoutKey("/tmp/shop"))
  assert.notEqual(checkoutKey("/tmp/A"), checkoutKey("/tmp/a"))
  assert.notEqual(checkoutKey("/tmp/a\\b"), checkoutKey("/tmp/a/b"))
  const dotted = [{ path: "C:\\\u0130" }]
  assert.equal(worktreeIn(dotted, "c:/i\u0307/Src")?.inside, "/Src")
  assert.equal(worktreeByPass(dotted, "c:/i\u0307/Src")?.inside, "/Src")
  assert.equal(worktreeIn(dotted, "c:/i\u0307")?.inside, "")
})

test("an indexed worktree lookup answers as a pass over the list did", () => {
  const { worktrees, outside } = worktreesStore.get()
  assert.equal(worktrees.length, 3)
  assert.deepEqual(outside.map((entry) => entry.path), [claudeTree.path, codexTree.path])
  const overlapping = [{ path: "/a/b", repoRoot: "/r1" }, { path: "/a", repoRoot: "/r2" }, { path: "/a/b/c", repoRoot: "/r3" }, { path: "/a", repoRoot: "/r4" }, { path: "/private/tmp/t", repoRoot: "/r5" }]
  const paths = [
    ...refs.flatMap((ref) => [ref.cwd, ref.currentCwd, ref.workspace]), ...live.map((each) => each.cwd),
    appTree, `${appTree}-other`, `${appTree}/`, `/private${appTree}/web`, suiteCheckout, `${suiteCheckout}/api`, `${suiteCheckout}/apiary`, `${suiteCheckout}/notes/x`,
    claudeTree.path, `${claudeTree.path}/api/src`, codexTree.path, `${home}/.codex/worktrees`, home, "/", "", undefined, "relative/path", "/a", "/a/b", "/a/b/c/d", "/a/bc", "/a//b", "/tmp/t/x", "/private/tmp/t",
  ]
  // Windows folders end at `\` too (a Thread's folder there is `D:\a\project\pkg`); a POSIX name may hold a `\`.
  const windows = [{ path: "D:\\a\\project-wt", repoRoot: "D:\\a\\project" }, { path: "/posix/a", repoRoot: "/r6" }]
  paths.push("D:\\a\\project-wt", "D:\\a\\project-wt\\pkg", "D:\\a\\project-wt/pkg", "D:\\a\\project-wtx", "d:\\A\\Project-WT\\pkg", "/posix/a\\b", "/posix/a/b", "/POSIX/a/b")
  const lists: (readonly { path: string; repoRoot?: string; project?: string }[])[] = [worktrees, outside, overlapping, windows, []]
  for (const list of lists)
    for (const path of paths) assert.deepEqual(worktreeIn(list, path), worktreeByPass(list, path), `the worktree at ${path}`)
  assert.equal(pathInside("D:\\a\\project", "D:\\a\\project\\pkg"), true, "a Windows folder holds what's below it")
  assert.equal(pathInside("D:\\a\\project", "D:\\a\\project-wt"), false, "and not a sibling that starts with its name")
  assert.equal(pathInside("/posix/a", "/posix/a\\b"), false, "a POSIX name with a backslash in it is no folder of it")
  assert.equal(pathInside("D:\\a\\Project", "d:\\A\\project\\pkg"), true, "a Windows folder is the same whatever its case, the drive's too")
  assert.equal(pathInside("/posix/a", "/POSIX/a/b"), false, "a POSIX folder's case is its own")
  assert.equal(worktreeIn(windows, "d:\\A\\PROJECT-WT\\pkg")?.worktree.repoRoot, "D:\\a\\project")
  assert.equal(worktreeAt(windows, "D:\\a\\project-wt\\pkg")?.inside, "\\pkg")
  assert.equal(worktreeAt(worktrees, `${suiteCheckout}/notes`)?.worktree.repoRoot, `${suite}/api`, "a path in the checkout and outside its repositories finds its first worktree")
  assert.equal(worktreeAt(overlapping, "/a/b/c")?.worktree.repoRoot, "/r1", "of several that hold a path, the first listed")
  assert.equal(worktreeIn(undefined, appTree), undefined)
})

test("every row files under the folder it did, and the folders come out as they did", () => {
  const before = folderMapBefore()
  const { folderMap } = worktreesStore.get()
  for (const path of [...refs.flatMap((ref) => [ref.cwd, ref.workspace, ref.currentCwd]), ...live.map((each) => each.cwd), goneCheckout, `${goneCheckout}-other`, `/private${suiteCheckout}/web`])
    if (path !== undefined) assert.equal(folderMap(path), before(path), `the project of ${path}`)
  for (const each of [...refs, ...live]) assert.equal(threadFolderKey(each, folderMap), folderKeyBefore(each, before), `the folder of ${"path" in each ? each.path : each.key}`)
  assert.equal(threadFolderKey(refs[3]!, folderMap), `${app}/web`, "a folder in a worktree files under the project's same folder")
  assert.equal(threadFolderKey(refs[11]!, folderMap), `${suite}/api`, "a removed checkout's session files under its project")

  const priorities = { "/p/app.jsonl": 2, "/p/shop.jsonl": 5, "/p/gone.jsonl": 3 }
  const activity = { "/p/app.jsonl": { running: true }, "/p/shop.jsonl": { needsInput: true }, "/p/gone.jsonl": { unread: true }, "/p/home.jsonl": { active: true }, "/p/scratch.jsonl": { failed: true } } satisfies Record<string, ThreadFolderActivity>
  const pinnings = [
    { pinnedThreads: [], pinnedFolders: [] },
    // A pinned project, one pinned by a worktree's folder, a nested folder, and one no row is in.
    { pinnedThreads: ["/p/pinned-thread.jsonl", "/p/app-web.jsonl"], pinnedFolders: [shop, `${appTree}/web`, `${suiteCheckout}/api`, `${home}/empty`] },
    { pinnedThreads: ["/p/shop.jsonl", "/p/same-time.jsonl"], pinnedFolders: [`${app}/web`, codexTree.path] },
  ]
  let compared = 0
  for (const sortBy of ["recent", "created", "name"] as const)
    for (const currentCwd of [undefined, `${app}/web/src/deep`, `${appTree}/web`, `${suiteCheckout}/notes`, `${home}/elsewhere`])
      for (const pinning of pinnings) {
        const input = { refs, live, currentCwd, priorities, activity, sortBy, ...pinning }
        const now = groupThreadFolders({ ...input, folderMap })
        assert.deepEqual(now, groupBefore({ ...input, folderMap: before }), `sorted by ${sortBy}, in ${currentCwd}, with ${pinning.pinnedFolders.length} pinned`)
        assert.deepEqual(groupThreadFolders({ ...input, folderMap }), now, "and the same again, from what it kept of the first time")
        compared += 1
      }
  assert.equal(compared, 45)
  const folders = groupThreadFolders({ refs, live, pinnedThreads: [], pinnedFolders: [], sortBy: "recent", folderMap })
  assert.deepEqual(folders.map((folder) => folder.key).sort(), [app, `${app}/web`, home, `${home}/notes`, shop, `${shop}/api`, suite, `${suite}/api`, `${suite}/api/src`, `${suite}/notes`, `${suite}/web`, "~"].sort())
  assert.deepEqual(folders.find((folder) => folder.key === `${suite}/web`), { key: `${suite}/web`, name: "web", cwd: `${suite}/web`, rows: [live[2]], current: false, pinned: false, pinRank: -1, latest: at(55), order: at(55), priority: 4, running: 0, needsInput: 0, failed: 1, unread: 0, active: 0 })
})

test("a changed row lands where sorting the list again put it", () => {
  const sorted = (list: ThreadRef[]) => [...list].sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""))
  // Times that tie, as a burst of writes in one second does, and rows with none.
  const times = [at(10), at(10), at(10), at(11), at(12), at(12), undefined, undefined, at(13), at(9)]
  const list = sorted(times.map((updatedAt, index): ThreadRef => ({ harness: "codex", nativeId: `r-${index}`, path: `/p/r-${index}.jsonl`, updatedAt })))
  let placed = 0
  for (const [index, held] of list.entries())
    for (const updatedAt of [at(8), at(9), at(10), at(11), at(12), at(13), at(14), undefined, held.updatedAt]) {
      const changed = { ...held, updatedAt, bytes: 1 }
      assert.deepEqual(withListedRef(list, changed, index), sorted(list.map((ref, at) => (at === index ? changed : ref))), `row ${index} moved to ${updatedAt}`)
      const added = { ...held, nativeId: "new", path: "/p/new.jsonl", updatedAt }
      assert.deepEqual(withListedRef(list, added, -1), sorted([...list, added]), `a new row at ${updatedAt}`)
      placed += 2
    }
  assert.equal(placed, list.length * 18)
  assert.deepEqual(withListedRef([], list[0]!, -1), [list[0]])
})

test("a row seen moving is one change to the list's store", () => {
  applyThreads(threadList(refs))
  const quiet = refs.find((ref) => ref.nativeId === "shop")!
  assert.equal(threadsStore.get().observed[quiet.path], undefined)
  let said = 0
  const stop = threadsStore.subscribe(() => {
    said += 1
  })
  const moved = { ...quiet, updatedAt: at(59), bytes: 10 }
  applyThreadRef(moved)
  stop()
  assert.equal(said, 1, "the list and the row's having moved are said together")
  const state = threadsStore.get()
  assert.equal(state.observed[quiet.path], true)
  assert.deepEqual(state.threads.map((ref) => ref.path), threadList(refs.map((ref) => (ref.path === quiet.path ? moved : ref))).map((ref) => ref.path), "and the list is the one a reload gives")
  assert.equal(state.threads[0]?.path, quiet.path)
  // Its harness saying whether it's at work is the better word: the mark its file moving left goes, in the same change.
  let saidAgain = 0
  const stopAgain = threadsStore.subscribe(() => {
    saidAgain += 1
  })
  applyThreadRef({ ...moved, active: false })
  stopAgain()
  assert.equal(saidAgain, 1)
  assert.equal(threadsStore.get().observed[quiet.path], undefined)
})

test("a summary that says what it did stays the object it was", () => {
  const summary = (path: string, changes: number): WorktreeSummary => ({ path, into: "main", ahead: 1, changes, landing: { kind: "open", into: "main", commits: 1 }, pull: null, behind: { from: "origin/main", commits: 2 } })
  applyWorktreeSummaries([summary(appTree, 0), summary(`${suiteCheckout}/api`, 3), summary(`${suiteCheckout}/web`, 0)])
  const before = worktreeSummariesStore.get().byPath
  let said = 0
  const stop = worktreeSummariesStore.subscribe(() => {
    said += 1
  })
  applyWorktreeSummaries([summary(appTree, 0), summary(`${suiteCheckout}/api`, 3), summary(`${suiteCheckout}/web`, 0)])
  assert.equal(said, 0, "the same word again changes nothing")
  assert.equal(worktreeSummariesStore.get().byPath, before)
  applyWorktreeSummaries([summary(appTree, 0), summary(`${suiteCheckout}/api`, 4), summary(`${suiteCheckout}/web`, 0)])
  const after = worktreeSummariesStore.get().byPath
  assert.equal(said, 1)
  assert.equal(after[appTree], before[appTree], "a worktree that didn't change keeps its summary")
  assert.equal(after[`${suiteCheckout}/web`], before[`${suiteCheckout}/web`])
  assert.equal(after[`${suiteCheckout}/api`]?.changes, 4)
  applyWorktreeSummaries([summary(appTree, 0)])
  stop()
  assert.equal(said, 2, "a worktree gone is a change")
  assert.deepEqual(Object.keys(worktreeSummariesStore.get().byPath), [appTree])
})

test("callers asking for the summaries at once share one ask out and one behind it", async () => {
  const answers: ((summaries: WorktreeSummary[]) => void)[] = []
  Object.assign(globalThis, { window: { mako: { worktreeSummaries: () => new Promise<WorktreeSummary[]>((resolve) => answers.push(resolve)) } } })
  try {
    const first = refreshWorktreeSummaries()
    const behind = [refreshWorktreeSummaries(), refreshWorktreeSummaries(), refreshWorktreeSummaries()]
    assert.equal(answers.length, 1, "one ask is out, however many asked")
    assert.ok(behind.every((each) => each === behind[0]) && behind[0] !== first, "the rest wait for the next one together")
    answers[0]!([])
    await first
    await Promise.resolve()
    assert.equal(answers.length, 2, "which starts when the first lands, so it's no older than their asking")
    answers[1]!([])
    await Promise.all(behind)
    assert.equal(answers.length, 2)
    void refreshWorktreeSummaries()
    assert.equal(answers.length, 3, "and with nothing out, the next caller asks at once")
    answers[2]!([])
  } finally {
    Reflect.deleteProperty(globalThis, "window")
  }
})

// Worktrees made from worktrees: a Fin's from its Apex's, a Fin's Fin's from that. Each records the folder it was
// started from, so the project is where following them ends.
const thread = (n: number) => ThreadIdSchema.parse(`00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`)
const trees = `${home}/.mako/worktrees`
const one = (n: number, path: string, repoRoot: string) => ({ thread: thread(n), path, repoRoot, project: repoRoot, branch: `mako/${n}`, base, createdAt: 0 })
const mirroring = (n: number, checkout: string, project: string) =>
  ["api", "web"].map((name) => ({ thread: thread(n), path: `${checkout}/${name}`, repoRoot: `${project}/${name}`, project, branch: `mako/${n}`, base, createdAt: 0 }))
const apexTree = `${trees}/app-1/apex`
const finTree = `${trees}/apex-2/fin`
const finFinTree = `${trees}/fin-3/fin-fin`
const suiteApex = `${trees}/suite-1/apex`
const suiteFin = `${trees}/apex-4/fin`
const suiteFinFin = `${trees}/fin-5/fin-fin`

test("a remote checkout stays under its owner's project when focused, even when the same path exists here", () => {
  const cwd = "/Users/someone/.mako/worktrees/service-1234/retry"
  const workspace = "/Users/someone/Service"
  const remote = presence("remote", cwd, "ready", 10, { workspace, elsewhere: "Studio" })
  const sameName = presence("other", "/home/someone/Service", "ready", 11, { elsewhere: "Laptop" })
  const folders = groupThreadFolders({
    refs: [], live: [remote, sameName], currentCwd: cwd, listedProject: workspace, pinnedThreads: [], pinnedFolders: [], sortBy: "recent",
    folderMap: () => "/other/local",
  })
  assert.deepEqual(folders.map((f) => f.key).sort(), [workspace, sameName.cwd])
  assert.deepEqual(folders.filter((f) => f.current).map((f) => f.key), [workspace])
})

test("a new worktree and its listed sibling share one device project without merging other roots by name", () => {
  const workspace = "/home/example/store"
  const elsewhere = "build-box"
  const listed = presence("first", "/home/example/worktrees/payments", "ready", 1, { workspace, elsewhere })
  const started = presence("second", "/home/example/worktrees/refund", "running", 2, { workspace, elsewhere })
  const other = presence("third", "/srv/other/store", "ready", 3, { elsewhere })
  const local = row("local", 4, "/Users/someone/store")
  const folders = groupThreadFolders({
    refs: [local], live: [listed, started, other], currentCwd: started.cwd, listedProject: workspace,
    pinnedThreads: [], pinnedFolders: [], sortBy: "recent",
  })
  assert.deepEqual(folders.map(folder => folder.key).sort(), [workspace, other.cwd, local.cwd].sort())
  const current = folders.find(folder => folder.current)!
  assert.equal(current.key, workspace)
  assert.equal(current.remote, elsewhere)
  assert.deepEqual(current.rows, [started, listed])
})

test("a verified pair has one selected, pinned heading and keeps each row on its original checkout", () => {
  const roots = ["/Users/someone/shop", "C:\\Users\\someone\\.mako\\projects\\shop"]
  for (const home of roots) {
    const local = row("local", 1, home)
    const remote = presence("remote", "/trees/fix", "running", 2, { workspace: roots.find(root => root !== home), elsewhere: "Other device" })
    const unrelated = presence("other", "/srv/shop", "ready", 3, { elsewhere: "Other device" })
    const key = worktreePathKey(home)
    const folderMap = Object.assign(() => undefined, { linked: new Map([[remote.key, key]]) })
    const folders = groupThreadFolders({
      refs: [local], live: [remote, unrelated], listedProject: key, currentCwd: remote.cwd,
      pinnedThreads: [], pinnedFolders: [home], sortBy: "recent", folderMap,
    })
    assert.equal(folders.length, 2)
    const joined = folders.find(group => group.current)!
    assert.ok(joined.pinned)
    assert.equal(joined.key, key)
    assert.equal(joined.running, 1)
    assert.equal(joined.remote, undefined)
    assert.deepEqual(joined.rows, [remote, local])
    assert.equal(remote.cwd, "/trees/fix")
  }
})

test("a project checkout on another OS is found by its full path in both the list and its index", () => {
  const root = "D:\\Dev\\Suite"
  const parent = "C:\\Trees\\Parent"
  const child = "C:\\Trees\\Child"
  const made = [...mirroring(4, parent, root), ...mirroring(5, child, parent)].map((tree) => ({
    ...tree, path: tree.path.replaceAll("/", "\\"),
    repoRoot: tree.repoRoot.replaceAll("/", "\\").toLowerCase(),
  }))
  for (const path of ["c:/trees/CHILD", child, "C:/Trees\\child"]) {
    assert.equal(projectFolder(made, path), root)
    assert.equal(projectFolderOf(worktreeIn(made, path)!, path, made), root)
  }
  assert.equal(workspaceName(root), "Suite")
  assert.equal(workspaceName("/home/someone/a\\b"), "a\\b", "a backslash on Linux belongs to the name")
  assert.equal(threadFolderKey({ cwd: "d:/dev/SUITE", elsewhere: "Studio" }), threadFolderKey({ cwd: root, elsewhere: "Studio" }))
  assert.equal(projectFolder(made, "D:/Trees/Child"), undefined)
  assert.equal(projectFolder(made, "C:/trees/childish"), undefined)
  assert.equal(projectFolder(mirroring(4, "/home/test/Child", "/home/test/Suite"), "/home/test/child"), undefined)
})

const projectPathKeyOf = (path: string | undefined) => projectPathKey(path ?? "")

test("a Windows session reported in the extended spelling files under its worktree's project, as Mako recorded it", () => {
  // As a Windows device records them: the worktrees in the plain spelling (the project with backslashes, the repository
  // root with forward slashes), a Fin's made from its Apex's; the harness reports each session's folder with `\\?\`.
  const main = "C:\\Users\\someone\\.mako\\projects\\shop"
  const apex = "C:\\Users\\someone\\.mako\\worktrees\\shop-1\\feat-lab"
  const fin = "C:\\Users\\someone\\.mako\\worktrees\\feat-lab-2\\feat-review"
  const windows = [
    { ...one(1, apex, main.replaceAll("\\", "/")), project: main },
    { ...one(2, fin, apex.replaceAll("\\", "/")), project: apex },
  ]
  const extended = (path: string) => `\\\\?\\${path}`
  // The window's map over these worktrees, as `state/worktrees` makes it for a device's own list.
  const folderMap: FolderMap = (path) => projectFolder(windows, path)
  const apexRow = row("lab", 30, extended(apex), { workspace: extended(apex), currentCwd: apex })
  const finRow = row("lab-review", 31, extended(fin), { workspace: extended(fin) })
  assert.equal(threadFolderKey(apexRow, folderMap), projectPathKeyOf(main))
  assert.equal(threadFolderKey(finRow, folderMap), projectPathKeyOf(main), "a Fin's, made from its Apex's")
  const folders = groupThreadFolders({ refs: [apexRow, finRow, row("main", 29, main)], live: [], pinnedThreads: [], pinnedFolders: [], sortBy: "recent", folderMap })
  assert.deepEqual(folders.map((folder) => folder.name), ["shop"], "never a heading named for the worktree's branch")
  assert.equal(folders[0]!.rows.length, 3)
})

test("a worktree made from a worktree stands for the project, not for the worktree it was made from", () => {
  const chained = [one(1, apexTree, app), one(2, finTree, apexTree), one(3, finFinTree, finTree), ...mirroring(4, suiteApex, suite), ...mirroring(5, suiteFin, suiteApex), ...mirroring(6, suiteFinFin, suiteFin)]
  assert.equal(projectFolder(chained, apexTree), app, "one made from the project, as before")
  assert.equal(projectFolder(chained, `${finTree}/web`), `${app}/web`, "a Fin's worktree, made from its Apex's: the same folder of the project")
  assert.equal(projectFolder(chained, finFinTree), app, "three deep")
  assert.equal(projectFolder(chained, suiteFin), suite, "a checkout of several repositories made from another")
  assert.equal(projectFolder(chained, `${suiteFin}/api/src`), `${suite}/api/src`, "and a folder in one of its repositories")
  assert.equal(projectFolder(chained, `${suiteFinFin}/notes`), `${suite}/notes`, "three deep, outside its repositories")
  const found = worktreeIn(chained, `${suiteFinFin}/web`)!
  assert.equal(projectFolderOf(found, `${suiteFinFin}/web`, chained), `${suite}/web`, "the same from a worktree already found, given its list")
  assert.equal(projectFolderOf(found, `${suiteFinFin}/web`), `${suiteFin}/web`, "and without the list, what it was made from")
  assert.equal(projectFolder([one(2, finTree, apexTree)], finTree), apexTree, "a worktree whose own is listed nowhere is as far as the list knows")

  // Records that name each other never loop: the answer is the last folder not yet been through.
  const circular = [one(1, "/w/a", "/w/b"), one(2, "/w/b", "/w/c"), one(3, "/w/c", "/w/a")]
  assert.equal(projectFolder(circular, "/w/a/x"), "/w/c/x")
  assert.equal(projectFolder([one(1, "/w/a", "/w/b"), one(2, "/w/b", "/w/a")], "/w/a"), "/w/b")
  assert.equal(projectFolder([one(1, "/w/a", "/w/a")], "/w/a"), "/w/a")
  const long = Array.from({ length: 20 }, (_, index) => one(index, `/deep/${index}`, `/deep/${index + 1}`))
  assert.equal(projectFolder(long, "/deep/0"), "/deep/8", "and a run of them is followed eight back")
  let asked = 0
  assert.equal(projectEnd("/s/0", "/s/1", (folder) => { asked += 1; return `/s/${Number(folder.slice(3)) + 1}` }), "/s/8")
  assert.equal(asked, 7)
})

test("the window files a Fin's worktree under its project, whichever of its lists knows each worktree back", () => {
  const held = worktreesStore.get().worktrees
  // The Fin's worktree is this Mac's; its Apex's was removed and is known from its sessions alone, as `gone` is.
  const apexSession = row("apex-gone", 30, suiteApex, { worktrees: [{ path: suiteApex, repoRoot: suite, mirrors: true }] })
  const finSession = row("fin", 31, `${suiteFin}/api`)
  const finOfFin = row("fin-fin", 32, finFinTree)
  // A Fin whose own checkout is gone too, as a host from before told it: made from its Apex's.
  const told = row("fin-told", 33, `${trees}/apex-4/old`, { worktrees: [{ path: `${trees}/apex-4/old`, repoRoot: suiteApex, mirrors: true }] })
  worktreesStore.set({ ...worktreesStore.get(), worktrees: [one(1, apexTree, app), one(2, finTree, apexTree), one(3, finFinTree, finTree), ...mirroring(5, suiteFin, suiteApex)] })
  // The sessions' checkouts are what makes the folder map again, over the worktrees now listed.
  threadsStore.set({ ...threadsStore.get(), threads: [...refs, apexSession, finSession, finOfFin, told] })
  try {
    const { folderMap } = worktreesStore.get()
    assert.equal(folderMap(finFinTree), app, "three deep in the Thread worktrees")
    assert.equal(folderMap(`${suiteFin}/api`), `${suite}/api`, "from a Thread worktree to a checkout only sessions remember")
    assert.equal(folderMap(suiteFin), suite)
    assert.equal(threadFolderKey(finSession, folderMap), `${suite}/api`)
    assert.equal(threadFolderKey(finOfFin, folderMap), app)
    assert.equal(threadFolderKey(told, folderMap), suite, "and from what the host said to what the window knows")
    const folders = groupThreadFolders({ refs: [apexSession, finSession, finOfFin, told], live: [], pinnedThreads: [], pinnedFolders: [], sortBy: "recent", folderMap })
    assert.deepEqual(folders.map((folder) => folder.name).sort(), ["api", "app", "suite"], "no worktree's folder is a project of its own")
  } finally {
    worktreesStore.set({ ...worktreesStore.get(), worktrees: held })
    threadsStore.set({ ...threadsStore.get(), threads: refs })
  }
})

test("a project with nothing to list waits behind the rest, unless it's the window's, pinned, busy or kept by the person", () => {
  const now = Date.parse(at(59))
  const day = 24 * 3600_000
  const folder = (key: string, fields: Partial<ThreadFolder> = {}): ThreadFolder =>
    ({ key, name: key, cwd: key, rows: [row(key, 50, key)], current: false, pinned: false, pinRank: -1, latest: at(50), order: at(50), priority: 0, running: 0, needsInput: 0, failed: 0, unread: 0, active: 0, ...fields })
  const cold = { latest: new Date(now - 8 * day).toISOString(), order: new Date(now - 8 * day).toISOString() }
  const rowless = { rows: [] }
  const list = [
    folder("warm"), folder("cold", cold), folder("rowless", rowless), folder("six-days", { latest: new Date(now - 6 * day).toISOString(), order: new Date(now - 6 * day).toISOString() }),
    // Its newer rows haven't landed in this window yet, and the place it kept from the last one says it was worked in.
    folder("rows-to-come", { latest: cold.latest }),
    folder("cold-current", { ...cold, current: true }), folder("cold-pinned", { ...cold, pinned: true, pinRank: 0 }), folder("cold-placed", cold), folder("cold-unread", { ...cold, unread: 1 }),
    folder("rowless-current", { ...rowless, current: true, latest: "" }), folder("rowless-pinned", { ...rowless, pinned: true, pinRank: 1 }), folder("rowless-added", rowless),
    folder("rowless-running", { ...rowless, running: 1, priority: 2 }), folder("rowless-waiting", { ...rowless, needsInput: 1, priority: 5 }), folder("done-only", { rows: [row("done", 50, "done-only")] }),
  ]
  const rest = { now, rowless: (each: ThreadFolder) => each.rows.length === 0 || each.key === "done-only", kept: (key: string) => key === "cold-placed" || key === "rowless-added" }
  const { listed, resting } = listedThreadFolders(list, rest)
  assert.deepEqual(resting.map((each) => each.key), ["cold", "rowless", "done-only"], "a cold project, one with no Thread to draw, and one whose Threads are all folded away")
  assert.deepEqual(listed.map((each) => each.key), list.map((each) => each.key).filter((key) => !["cold", "rowless", "done-only"].includes(key)), "the rest stay, in the order they came in")
  assert.deepEqual(listedThreadFolders(list, undefined), { listed: list, resting: [] }, "a search or a filter lists every folder it found")
  // The first page is filled from the projects with something to list: a cold one no longer takes a row of it.
  const many = [folder("cold-1", cold), folder("a"), folder("cold-2", cold), folder("b"), folder("c")]
  assert.deepEqual(visibleThreadFolders(listedThreadFolders(many, rest).listed, 2).map((each) => each.key), ["a", "b"])
  assert.equal(folderIsCold(folder("old", cold), coldBefore(now)), true)
  assert.equal(folderIsCold(folder("running", { ...cold, priority: 2 }), coldBefore(now)), false, "a folder with a status to show isn't cold")
  assert.equal(folderIsCold(folder("timeless", { latest: "" }), coldBefore(now)), false, "nor one whose rows carry no time")
})
