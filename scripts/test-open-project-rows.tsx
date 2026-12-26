import assert from "node:assert/strict"
import { mock } from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { localComputerWords } from "@mako/protocol/computer-words"
import { projectQuery } from "../src/lib/project-query"
import { completionRow, FOUND_SHOWN, projectRows, RECENT_SHOWN, type ProjectRowsInput } from "../src/lib/open-project-rows"
import type { FolderBrowse, FoundCheckout, FoundCheckouts } from "@mako/host/contracts/projects"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import {
  cancelClone,
  closeProjectPalette,
  moveDraft,
  newFound,
  openProjectStore,
  recentProjects,
  startClone,
  takeDrop,
  type CloneView,
  type RecentProject,
} from "../src/state/open-project"
import { chooseRunPlace } from "../src/state/place-choice"
import { composerDraftKey, forgetTabPlace, projectTab, runPlaceStore, showTabPlace } from "../src/state/run-place"
import { startNewThread } from "../src/state/new-thread-start"
import { availableProject, listedProject, prepareRecentProjects, refreshProjectLinks } from "../src/state/synced-project"
import { cloudAccountStore } from "../src/state/cloud-account"
import { acpStore, type AcpState } from "../src/state/acp-state"
import { SYNC_WINDOW_MS } from "@mako/host/contracts/sync-window"
import { changeWithAgent } from "../src/state/recipe-change"
import { startThreadFromIssue } from "../src/components/pulls/start-from-issue"
import { chatFoldersStore } from "../src/state/chat-folders"
import { tabsStore } from "../src/state/tabs"
import { prefsStore } from "../src/state/prefs"
import { combinedOrder } from "../src/state/project-order"
import { setProjectHidden, togglePinnedProject } from "../src/state/rail-projects"
import { projectLinks } from "../src/state/project-links"
import { threadsStore } from "../src/state/thread-store"
import { acp } from "../src/state/acp"
import { openConversation } from "../src/state/window-open"
import { routeWindow } from "../src/state/window-routes"
import { actions, store } from "../src/state/session"
import { legacyProjectDraft } from "../src/state/project-draft"
import { draftsStore, draftText, projectDraftKey, rememberDraft } from "../src/state/drafts"
import { FirstProject } from "../src/components/rail/first-project"
import { claimOpen, personNow, WINDOW } from "../src/state/screen-origin"

/**
 * Open project (⌘O) below its window: the rows each query lists and what choosing one does (`projectRows`), the order
 * of recent projects and found checkouts, a clone's life in the palette and after it closes, a draft moving with its
 * project, a folder dropped on the rail, and the empty rail's first run. The query, Git's progress, paths and the host's
 * side are `test-open-project.ts`'s.
 */

const HOME = "/Users/you"
// SAFETY: a recent project's latest Thread reduced to what its row and ⌘Enter read.
const recent: RecentProject[] = [
  { path: `${HOME}/mako`, name: "mako", at: 3_000, latest: { harness: "claude", nativeId: "m", path: "/t/m.jsonl", cwd: `${HOME}/mako`, title: "Mako work" } as RecentProject["latest"] },
  { path: `${HOME}/api`, name: "api", at: 2_000 },
  { path: `${HOME}/site`, name: "site", at: 1_000 },
]
const checkout = (name: string, extra: Partial<FoundCheckout> = {}): FoundCheckout => ({ path: `${HOME}/code/${name}`, name, touchedAt: 0, ...extra })
const found: FoundCheckouts = {
  home: HOME,
  state: "ready",
  checkouts: [checkout("harbor", { remote: "acme/harbor", touchedAt: 5 }), checkout("lantern", { remote: "acme/lantern", touchedAt: 9 }), checkout("notes", { touchedAt: 20 }), { path: `${HOME}/api`, name: "api", remote: "acme/api", touchedAt: 30 }],
  skipped: [`${HOME}/Desktop`, `${HOME}/Documents`],
  refused: [],
}
const fresh = newFound(found.checkouts, recent)
const base: ProjectRowsInput = { query: "", parsed: projectQuery(""), mode: "open", recent, fresh, found, home: HOME, into: HOME, listing: undefined, clone: undefined, creating: undefined, adopt: undefined, branch: (path) => (path.endsWith("/mako") ? "main" : undefined), when: () => "2h" }
const rowsFor = (query: string, extra: Partial<ProjectRowsInput> = {}) => projectRows({ ...base, query, parsed: projectQuery(query), ...extra })
const ids = (rows: ReturnType<typeof projectRows>) => rows.map((row) => row.id)
const browse = (folder: string, entries: Array<{ name: string; git?: boolean }>, exact: FolderBrowse["exact"]): FolderBrowse => ({ home: HOME, folder, listed: true, entries: entries.map(({ name, git = false }) => ({ name, path: `${folder}/${name}`, git })), exact })

// Found checkouts: none Mako already has, those with a remote first, the newest first within each.
assert.deepEqual(fresh.map((each) => each.name), ["lantern", "harbor", "notes"], "a checkout already in Mako isn't offered twice")

// 1. Nothing typed: Recent, On this Mac, the guarded folders as one line, Start something new.
{
  const rows = rowsFor("")
  assert.deepEqual(ids(rows), [
    `recent:${HOME}/mako`, `recent:${HOME}/api`, `recent:${HOME}/site`,
    `found:${HOME}/code/lantern`, `found:${HOME}/code/harbor`, `found:${HOME}/code/notes`,
    "found:skipped",
    "start:clone", "start:new", "start:finder",
  ], "recent projects first, newest first: Enter opens the first")
  assert.equal(rows[0]!.detail, "~/mako · main · 2h", "where, its branch and when")
  assert.equal(rows[0]!.keysLabel, "Latest Thread", "⌘↩ on a project with a Thread opens its newest")
  assert.equal(rows[1]!.keysLabel, undefined)
  assert.deepEqual(rows[0]!.action, { kind: "recent", project: recent[0] })
  assert.deepEqual(rows.filter((row) => row.id.startsWith("start:")).map((row) => row.title), ["Clone from GitHub…", "New empty project…", "Choose in Finder…"])
  assert.equal(rows.find((row) => row.id === "found:skipped")?.title, "Also look in Desktop, Documents", "the guarded folders are one line with the action that adds them")
  assert.deepEqual(rows.find((row) => row.id === "found:skipped")?.action, { kind: "scan-guarded" })
  const many = Array.from({ length: 12 }, (_, index) => checkout(`c${index}`, { touchedAt: index }))
  const capped = rowsFor("", { recent: Array.from({ length: 12 }, (_, index) => ({ path: `/p/${index}`, name: `${index}`, at: index })), fresh: many })
  assert.equal(capped.filter((row) => row.id.startsWith("recent:")).length, RECENT_SHOWN)
  assert.equal(capped.filter((row) => row.id.startsWith("found:/")).length, FOUND_SHOWN, "at most five found")
  // macOS keeping the scan out of Documents is one line with the action that fixes it.
  const refused = rowsFor("", { found: { ...found, refused: [`${HOME}/Documents`] } })
  const line = refused.find((row) => row.id === "found:refused")
  assert.match(line?.title ?? "", /^macOS keeps Mako out of Documents$/)
  assert.equal(line?.keysLabel, "Open settings")
  assert.deepEqual(line?.action, { kind: "privacy" })
  assert.ok(!refused.some((row) => row.id === "found:skipped"), "refused, it offers nothing more to scan")
  const scanning = rowsFor("", { fresh: [], found: { ...found, state: "scanning", checkouts: [] } })
  assert.ok(scanning.some((row) => row.id === "found:scanning"), "while the first scan runs, a line says so")
}
console.log("PASS: nothing typed lists recent projects, then checkouts found here, then ways to start")

// 2. A path: the folder itself first, its folders after with Tab to go in; a missing one offers to be made; a file, its folder.
{
  const listing = browse(`${HOME}`, [{ name: "code" }], { path: `${HOME}/co`, kind: "missing", git: false })
  const typed = rowsFor("~/co", { listing: { ...listing, entries: [{ name: "code", path: `${HOME}/code`, git: false }] } })
  assert.equal(typed[0]!.id, `dir:${HOME}/code`, "~/co lists ~/code")
  assert.equal(completionRow(typed, undefined)?.complete, "~/code/", "Tab completes to ~/code/")
  assert.equal(typed.at(-1)?.title, "Create ~/co and open it")
  const inside = rowsFor("~/code/", { listing: browse(`${HOME}/code`, [{ name: "harbor", git: true }, { name: "lantern", git: true }], { path: `${HOME}/code`, kind: "folder", git: false }) })
  assert.deepEqual(ids(inside), [`open:${HOME}/code`, `dir:${HOME}/code/harbor`, `dir:${HOME}/code/lantern`], "the folder itself comes first, then its checkouts")
  assert.deepEqual(inside[0]!.action, { kind: "open", path: `${HOME}/code` }, "Enter opens it, Git or not")
  assert.equal(inside[1]!.icon, "folder-git")
  assert.equal(completionRow(inside, inside[2])?.complete, "~/code/lantern/", "Tab goes into the selected folder")
  assert.equal(completionRow(inside, inside[0])?.complete, "~/code/harbor/", "or the first folder when the selected row isn't one")
  const known = rowsFor("~/", { listing: browse(HOME, [{ name: "api", git: true }, { name: "code" }], { path: HOME, kind: "folder", git: false }) })
  assert.equal(known.find((row) => row.id === `dir:${HOME}/api`)?.badge, "In Mako", "a folder Mako works in says so")
  const missing = rowsFor("~/code/kelp", { listing: browse(`${HOME}/code`, [], { path: `${HOME}/code/kelp`, kind: "missing", git: false }) })
  assert.equal(missing.at(-1)?.title, "Create ~/code/kelp and open it", "a missing path offers Create")
  assert.deepEqual(missing.at(-1)?.action, { kind: "make", path: `${HOME}/code/kelp`, git: false }, "a plain folder, opened")
  const file = rowsFor("~/code/notes.md", { listing: browse(`${HOME}/code`, [], { path: `${HOME}/code/notes.md`, kind: "file", git: false }) })
  assert.deepEqual(file.map((row) => [row.title, row.detail]), [["Open ~/code", "the folder notes.md is in"]])
  assert.deepEqual(ids(rowsFor("~/code/")), ["path:reading"], "until the host answers, a line says it's reading")
}
console.log("PASS: a path lists its folders, Tab goes in, a missing one is made, a file opens its folder")

// 3. Words find a project by name.
{
  const rows = rowsFor("lant")
  assert.deepEqual(ids(rows), [`found:${HOME}/code/lantern`, "start:finder"], "lant finds lantern; Choose in Finder stays")
  assert.ok(ids(rowsFor("clone")).includes("start:clone"), "a way to start is found by its words")
}
console.log("PASS: words find a project by name")

// 4. A GitHub address: clone into where recent projects sit; one already here opens; a taken folder asks for another.
{
  const clone = rowsFor("https://github.com/acme/tidepool", { listing: browse(HOME, [], { path: `${HOME}/tidepool`, kind: "missing", git: false }) })
  assert.deepEqual(clone.map((row) => row.title), ["Clone acme/tidepool into ~/tidepool", "Clone into…"])
  assert.deepEqual(clone[0]!.action, { kind: "clone", repository: "acme/tidepool", into: HOME }, "Enter clones there; ⌥ asks where")
  assert.deepEqual(clone[1]!.action, { kind: "clone-elsewhere", repository: "acme/tidepool" })
  const already = rowsFor("github.com/acme/lantern", { listing: browse(HOME, [], { path: `${HOME}/lantern`, kind: "missing", git: false }) })
  assert.equal(already[0]!.id, "repo:open")
  assert.equal(`${already[0]!.title} ${already[0]!.detail}`, "Open ~/code/lantern already cloned", "a repository already here opens")
  const taken = rowsFor("acme/notes", { listing: browse(HOME, [], { path: `${HOME}/notes`, kind: "folder", git: false }) })
  assert.equal(taken[0]!.title, "~/notes already exists", "another folder by that name is never cloned over")
  assert.deepEqual(taken[0]!.action, { kind: "clone-elsewhere", repository: "acme/notes" })
  assert.deepEqual(rowsFor("not a repo", { mode: "clone" }).map((row) => row.title), ["That isn't a GitHub repository. Try owner/name, or paste its address."])
  assert.deepEqual(rowsFor("", { mode: "clone" }).map((row) => row.title), ["Clones go in ~"])
}
console.log("PASS: an address clones, one already cloned opens, a taken folder asks for another")

// A clone this palette started stands alone: its progress while it runs, with Esc to cancel; a refused sign-in names
// the fix and Enter tries again; another failure offers another folder.
{
  const view = (state: CloneView["state"]): CloneView => ({ id: "c1", repository: "acme/reef", path: `${HOME}/reef`, into: HOME, background: false, by: WINDOW, openWhenReady: false, state })
  const cloning = rowsFor("acme/reef", { clone: view({ kind: "cloning", phase: "Receiving objects", percent: 45 }) })
  assert.deepEqual(cloning.map((row) => [row.title, row.detail, row.progress, row.keysLabel]), [["Cloning acme/reef into ~/reef", "Receiving objects", 45, "Cancel"]])
  assert.equal(cloning[0]!.action, undefined, "Enter does nothing while it runs")
  const signIn = rowsFor("acme/private-notes", { clone: view({ kind: "failed", message: "GitHub didn't let this Mac clone acme/private-notes. If it's private, run gh auth login in Terminal, then try again.", signIn: true }) })
  assert.deepEqual(signIn.map((row) => row.keysLabel), ["Try again"])
  assert.match(signIn[0]!.title, /gh auth login/)
  assert.deepEqual(signIn[0]!.action, { kind: "retry-clone", id: "c1", repository: "acme/reef", into: HOME, signIn: true })
  assert.deepEqual(rowsFor("acme/reef", { clone: view({ kind: "failed", message: "No room", signIn: false }) }).map((row) => row.keysLabel), ["Clone into…"])
  assert.deepEqual(ids(rowsFor("acme/reef", { clone: view({ kind: "cancelled" }), listing: browse(HOME, [], { path: `${HOME}/reef`, kind: "missing", git: false }) })), ["repo:clone", "repo:elsewhere"], "cancelled, the clone row is back")
}
console.log("PASS: a clone's row says its progress, and a refused sign-in names gh auth login with Try again")

// 5. New empty project: a name, made where clones go, with git init; Turn into project moves a chat there instead.
{
  assert.deepEqual(rowsFor("", { mode: "create" }).map((row) => row.title), ["Type a name; it's made in ~"])
  const named = rowsFor("driftwood", { mode: "create", listing: browse(HOME, [], { path: `${HOME}/driftwood`, kind: "missing", git: false }) })
  assert.deepEqual(named.map((row) => [row.id, row.title, row.detail]), [["create:make", "Create ~/driftwood", "with git init"]])
  assert.deepEqual(named[0]!.action, { kind: "make", path: `${HOME}/driftwood`, git: true, name: "driftwood" }, "Enter makes it; ⌥ asks where")
  assert.equal(rowsFor("a/b", { mode: "create" })[0]!.id, "create:problem")
  assert.equal(rowsFor("api", { mode: "create", listing: browse(HOME, [], { path: `${HOME}/api`, kind: "folder", git: true }) })[0]!.title, "Open ~/api", "a name already there opens")
  const adopted = rowsFor("plan", { mode: "create", adopt: { folder: "/chats/plan", title: "Plan" } })
  assert.deepEqual([adopted[0]!.section, adopted[0]!.title], ["Turn “Plan” into a project", "Move it to ~/plan"])
  assert.equal(rowsFor("driftwood", { mode: "create", creating: { path: `${HOME}/driftwood`, error: "No room" } }).at(-1)?.title, "No room", "what stopped it")
}
console.log("PASS: New empty project names, makes and opens the folder")

// Recent projects: every folder worked in, newest first, as the rail ranks them; chats and home aren't projects.
{
  const listed = recentProjects([], { [`${HOME}/api`]: "2026-12-01T10:00:00Z", [`${HOME}/mako`]: "2026-12-02T10:00:00Z", "~": "2026-12-03T10:00:00Z", [`${HOME}/Mako/Chats/plan`]: "2026-12-04T10:00:00Z" }, `${HOME}/Mako/Chats`)
  assert.deepEqual(listed.map((each) => [each.name, each.path]), [["mako", `${HOME}/mako`], ["api", `${HOME}/api`]])
}
console.log("PASS: recent projects are the folders worked in, newest first")

// A project from another computer needs a local choice, even if a folder here has the same path.
{
  const before = store.get()
  const original = actions.openTab
  const tabs: Array<string | undefined> = []
  const frames: FrameRequestCallback[] = []
  globalThis.requestAnimationFrame = (run) => frames.push(run)
  const paint = () => {
    while (frames.length) frames.shift()!(0)
  }
  const context: string[] = []
  const chat = "C:/Users/someone/Mako/Chats"
  chatFoldersStore.set({ root: chat })
  actions.openTab = async (_by, options, project) => {
    showTabPlace("draft-" + tabs.length, options?.cwd, project)
    tabs.push(options?.cwd)
    // SAFETY: the opened tab's metadata reduced to its folder.
    store.set({ meta: { cwd: options?.cwd } as never })
    return true
  }
  let picked: string | null = null
  let choices = 0
  Object.assign(globalThis, { window: {
    mako: { unwatchFile() {}, pickFolder: async () => { choices++; return picked } },
    dispatchEvent(event: Event) {
      if (event.type === "mako:attach" || event.type === "mako:add-context") context.push(event.type)
      event.preventDefault()
    },
  } })
  store.set({ platform: "win32", machine: { fileManager: null, chooseFolder: true } })
  const foreign = "/Users/someone/.mako/worktrees/example/simulator"
  const recipe = (root: string) => changeWithAgent({ project: "simulator", root, recipe: {
    kind: "ready", source: "mako", file: "recipe", earlier: 0, versions: [],
    recipe: { values: {}, checks: {}, processes: [], prepare: [], carry: [], oneAtATime: false },
  } })
  const issue = (folder: string) => startThreadFromIssue({
    key: "1", repository: "acme/simulator", number: 1, title: "Example", url: "https://example.com/issues/1",
    state: "open", createdAt: 1, updatedAt: 1, assigned: false, labels: [], comments: 0,
  }, folder)
  for (const start of [recipe, issue]) {
    picked = null
    const count = tabs.length
    await start(foreign)
    paint()
    assert.equal(tabs.length, count, "cancel keeps the current tab")
    picked = "D:/src/simulator"
    await start(foreign)
    paint()
    assert.equal(tabs.at(-1), picked, "the chosen folder gets a blank Thread")
    assert.deepEqual(context, [], "neither cancel nor another checkout takes the original project's context")
  }
  const cwd = "C:/other/simulator"
  const remote = {
    kind: "starting" as const, key: "remote", draftKey: "remote", cwd, harness: "fixture", elsewhere: "Other device",
    settingsTarget: { kind: "new" as const, harness: "fixture", cwd }, blocks: [], queued: [], hiddenUserPrompt: null, createdAt: 1, updatedAt: 1,
  }
  acpStore.set({ conversations: { remote } })
  assert.equal(await actions.newConversationIn(claimOpen(), "c:/other/simulator"), false)
  assert.equal(choices, 4, "a listed project never opens a picker on its own")
  assert.deepEqual(runPlaceStore.get().project?.devices, [], "a device name is not a route")
  const account = cloudAccountStore.get().account
  // SAFETY: account fields used by the new Thread destination choice.
  cloudAccountStore.set({ account: { state: { status: "signed-in", account: { id: "person" }, device: { id: "here" }, connection: "connected" } } as never })
  const source = { account: "person", device: "there", generation: 1, conversation: remote.key, thread: "a", session: "a1" }
  const first = { ...remote, cwd: "/worktrees/a", threadId: "a", sessionId: "a1", rail: { source, project: { folder: foreign } } }
  {
    const { placedAddress } = await import("@mako/host/contracts/placed-view")
    const split = { ...source, session: crypto.randomUUID() }
    const key = placedAddress(split.account, split.device, split, first.harness)
    const row = { ...first, key, sessionId: split.session, rail: { ...first.rail, source: split } }
    acpStore.set({ conversations: { [key]: row } })
    const selected = listedProject(foreign)?.devices[0]
    assert.ok(selected, "a qualified view still identifies the project")
    assert.deepEqual(selected.source, split, "the owner receives the journal identity")
    const state = cloudAccountStore.get().account?.state
    assert.ok(availableProject(selected, acpStore.get(), state))
    acpStore.set({ conversations: { remote: first } })
    assert.equal(availableProject(selected, acpStore.get(), state), false, "a bare journal cannot replace a removed view")
  }
  // Home and a folder without a repository still have an owner. Neither needs a local checkout.
  const beforeOwner = choices
  for (const folder of ["/Users/someone", "/Users/someone/Notes"]) {
    const entry = { ...first, cwd: folder, rail: { source, project: { folder } } }
    acpStore.set({ conversations: { remote: entry } })
    assert.ok(await actions.newConversationIn(claimOpen(), folder, "remote"))
    assert.equal(tabs.at(-1), chat)
    chooseRunPlace(source.device)
    const choice = runPlaceStore.get().project!
    assert.equal(choice.local, undefined)
    assert.equal(choice.devices[0]?.folder, folder)
    assert.ok(availableProject(choice.devices[0]!, acpStore.get(), cloudAccountStore.get().account?.state))
    assert.equal(runPlaceStore.get().device, source.device)
  }
  assert.equal(choices, beforeOwner)
  const second = { ...first, key: "second", cwd: "/worktrees/b", threadId: "b", sessionId: "b1", rail: { ...first.rail, source: { ...source, conversation: "second", thread: "b", session: "b1" } } }
  acpStore.set({ conversations: { remote: first, second } })
  const now = Date.now()
  const week = SYNC_WINDOW_MS
  assert.equal(week, 7 * 86_400_000)
  const listed = (index: number, age: number, folder: string) => ({
    ...first, key: String(index), movedAt: now - age, rail: { project: { folder }, source: { ...source, conversation: String(index) } },
  })
  const rows: AcpState["conversations"] = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [String(i), listed(i, i, "/project/" + (i % 500))]))
  rows.boundary = listed(10001, week, "/boundary")
  rows.old = listed(10002, week + 1, "/old")
  rows.older = listed(10003, week + 1, "/project/0")
  rows.newer = { ...listed(10004, week + 1, "/newer"), activityAt: now }
  // SAFETY: the index reads the listed source and live status without a transcript.
  rows.busy = { ...listed(10005, week + 1, "/busy"), kind: "live", session: { status: "running" } } as never
  const signedIn = cloudAccountStore.get().account!
  let idle: IdleRequestCallback | undefined
  const step = (time: number) => {
    const work = idle
    idle = undefined
    assert.ok(work)
    work({ didTimeout: false, timeRemaining: () => time })
  }
  // Warm locations reuse the prepared device list. A cold lookup still resolves from the current rail.
  const prepared = (path: string) => {
    const cold = listedProject(path)
    assert.ok(cold)
    return cold.devices === listedProject(path)?.devices
  }
  mock.timers.enable({ apis: ["Date", "setTimeout"], now })
  globalThis.requestIdleCallback = work => { idle = work; return 1 }
  globalThis.cancelIdleCallback = () => { idle = undefined }
  let indexReads = 0
  let probes = 0
  Object.assign(window.mako!, {
    projectHints: async (scope: { roots: unknown[] }) => {
      indexReads++
      assert.ok(scope.roots.length < 510, "one hint per project, not one per Session")
      return []
    },
    projectLink: async () => { probes++; return null },
  })
  acpStore.set({ conversations: rows })
  const stopPreparing = prepareRecentProjects()
  assert.equal(listedProject("/project/0")?.devices.length, 1, "foreground choice does not wait for the idle callback")
  step(0)
  assert.equal(prepared("/project/0"), false, "a long rail yields during discovery")
  let elapsed = 0
  while (!prepared("/busy")) {
    const began = performance.now()
    step(0)
    elapsed += performance.now() - began
  }
  console.log("Recent project discovery, 10k rows", elapsed.toFixed(1), "ms")
  assert.equal(prepared("/project/0"), false, "ongoing work comes first even with an old timestamp")
  step(0)
  assert.ok(prepared("/project/0"))
  step(0)
  assert.ok(prepared("/newer"), "a newer owner snapshot outranks an older listing")
  assert.equal(prepared("/project/1"), false)
  while (idle) step(20)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(indexReads, 1)
  assert.equal(probes, 0, "a large unpaired catalog does not contact owners")
  assert.ok(prepared("/project/499"), "all projects within the window are prepared")
  assert.equal(prepared("/old"), false)
  assert.ok(prepared("/boundary"), "exactly seven days is included")
  mock.timers.tick(1)
  assert.equal(prepared("/boundary"), false, "the entry expires without a rail change")
  assert.ok(prepared("/project/0"), "an older Thread cannot age out a recent sibling")
  assert.equal(idle, undefined, "no periodic rescan")
  assert.ok(prepared("/busy"))
  const warmStart = performance.now()
  for (let i = 0; i < 1000; i++) assert.equal(listedProject("/project/0")?.devices.length, 1)
  console.log("Warm 1000 selections", (performance.now() - warmStart).toFixed(1), "ms")
  cloudAccountStore.set({ account })
  assert.equal(listedProject("/project/0")?.devices.length, 0, "withdrawal discards even a prepared project")
  cloudAccountStore.set({ account: signedIn })
  acpStore.set({ conversations: { remote: first, second } })
  assert.equal(listedProject("/project/0"), undefined, "removed projects never survive a queued rebuild")
  assert.ok(idle)
  const home = "D:\\Users\\someone\\.mako\\projects\\simulator"
  const here = { ...recent[0]!.latest!, cwd: home }
  const reads: string[] = []
  let answer = Promise.resolve(home)
  let requirePrepared = true
  Object.assign(window.mako!, {
    projectLink: (request: { folder: string; source: typeof source }, local: string) => {
      assert.equal(request.folder, foreign)
      reads.push(local)
      if (requirePrepared && request.source.conversation !== second.key) return Promise.resolve(null)
      return answer
    },
  })
  threadsStore.set({ threads: [here] })
  const drain = async () => {
    while (idle) step(20)
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  await drain()
  assert.deepEqual(reads, [home], "one comparison for the two remote worktrees")
  assert.equal(projectLinks.get().rows.size, 0)
  // SAFETY: the rail only reads the live Session status and its hydration here.
  const confirmed = { ...second, kind: "live", hydrated: true, session: { status: "ready" } } as never
  // A failed catalog candidate must not be polled as unrelated projects come and go.
  const churn = async () => {
    const count = projectLinks.get().rows.size
    const other = listed(10006, 0, "/project/unmatched")
    for (let i = 0; i < 10; i++) {
      acpStore.set({ conversations: { ...acpStore.get().conversations, [other.key]: other } })
      await drain()
      const rest = { ...acpStore.get().conversations }
      delete rest[other.key]
      acpStore.set({ conversations: rest })
      assert.equal(projectLinks.get().rows.size, count, "unrelated churn cannot transiently split a confirmed group")
      await drain()
    }
  }
  await churn()
  assert.equal(reads.length, 1, "unrelated removals do not replay a refused comparison")
  acpStore.set({ conversations: { remote: first, second: confirmed } })
  await drain()
  assert.equal(projectLinks.get().rows.size, 2, "a live sibling can establish a link after a stale catalog candidate")
  assert.equal(listedProject(home)?.devices[0]?.source.conversation, second.key)
  await churn()
  assert.equal(reads.length, 2, "the verified project stays linked through unrelated removals")
  acpStore.set({ conversations: { second, remote: first } })
  await drain()
  acpStore.set({ conversations: { remote: first, second } })
  await drain()
  assert.equal(reads.length, 2, "a reordering keeps the same eligible representative")
  // A matching confirmation event deliberately overrides the previous answer.
  refreshProjectLinks(second.key)
  await drain()
  assert.equal(projectLinks.get().rows.size, 2, "a new setup event must verify the prepared Session")
  assert.deepEqual(reads, [home, home, home])
  requirePrepared = false
  const joined = listedProject(home)
  assert.equal(joined?.local, home)
  assert.equal(joined?.devices[0]?.folder, foreign)
  assert.equal(joined?.devices.length, 1)
  // The main window can hold a saved page or a refusal while a new window
  // has only the listing. Both must file the same rows under the verified project.
  for (const condition of [{ quietSince: 1 }, { copy: { at: 1, recovering: true } }, { readRefusal: "sharing" }]) {
    // SAFETY: the rail only needs the listed source, status and availability flags.
    const held = { ...first, kind: "live", session: { status: "ready" }, ...condition } as never
    acpStore.set({ conversations: { remote: held, second } })
    await drain()
    assert.equal(projectLinks.get().rows.get(first.key), projectLinks.get().rows.get(second.key))
    assert.equal(listedProject(home)?.devices[0]?.source.conversation, second.key)
    assert.equal(availableProject({ ...joined.devices[0]!, source }, acpStore.get(), signedIn.state), false)
  }
  acpStore.set({ conversations: { remote: first, second } })
  await drain()
  assert.equal(reads.length, 3, "a sibling changing its reading state needs no additional owner query")
  assert.equal(indexReads, 21, "only the initial catalog and the 20 unmatched additions needed receipt hints")
  const key = home.replaceAll("\\", "/").toLowerCase()
  const prefs = prefsStore.get()
  prefsStore.set({ pinnedProjects: [foreign], hiddenProjects: [foreign] })
  assert.deepEqual(combinedOrder([foreign, "/next"], []), [key, "/next"])
  togglePinnedProject(key)
  setProjectHidden(key, false)
  assert.deepEqual(prefsStore.get().pinnedProjects, [])
  assert.deepEqual(prefsStore.get().hiddenProjects, [])
  prefsStore.set(prefs)
  threadsStore.set({ threads: [here, { ...here, cwd: "D:/another/simulator" }] })
  await drain()
  assert.equal(projectLinks.get().rows.size, 0, "ambiguous local copies stay separate")
  const superseded = Promise.withResolvers<string>()
  answer = superseded.promise
  threadsStore.set({ threads: [here] })
  await drain()
  assert.equal(reads.length, 4)
  const delayed = Promise.withResolvers<string>()
  answer = delayed.promise
  const moved = { ...second, rail: { ...second.rail, source: { ...second.rail.source, generation: 2 } } }
  acpStore.set({ conversations: { second: moved } })
  await drain()
  assert.equal(reads.length, 5, "a replacement placement needs its own proof")
  superseded.resolve(home)
  await drain()
  assert.equal(projectLinks.get().rows.size, 0, "the old placement cannot publish while its replacement is pending")
  cloudAccountStore.set({ account })
  delayed.resolve(home)
  await drain()
  assert.equal(projectLinks.get().rows.size, 0, "withdrawn account cannot publish a late link")
  acpStore.set({ conversations: { remote: first, second } })
  const ready = "D:\\Users\\someone\\.mako\\projects\\renamed-2"
  Object.assign(window.mako!, { projectHints: async () => [0] })
  // The remote listing can arrive before the local catalog. Its saved checkout
  // is already verified when this window learns of a Thread at that exact root.
  for (const timing of ["before", "during"]) {
    const initial = Promise.withResolvers<string>()
    answer = initial.promise
    threadsStore.set({ threads: [] })
    cloudAccountStore.set({ account: signedIn })
    await drain()
    const beforeLocal: number = reads.length
    if (timing === "before") {
      initial.resolve(home)
      await drain()
      assert.equal(listedProject(home)?.local, home)
    }
    const different = Promise.withResolvers<string>()
    answer = different.promise
    threadsStore.set({ threads: [here] })
    await drain()
    if (timing === "during") {
      assert.equal(projectLinks.get().rows.size, 0, "a matching folder alone never proves the link")
      initial.resolve(home)
      await drain()
    }
    assert.equal(projectLinks.get().rows.get(first.key), key, "a late local list cannot split an already verified project")
    assert.equal(reads.length, beforeLocal, "the exact checkout needs just one owner read")
    const other = "D:/different/simulator"
    threadsStore.set({ threads: [{ ...here, cwd: other }] })
    await drain()
    assert.equal(projectLinks.get().rows.size, 0, "another checkout of the same name needs independent proof")
    assert.deepEqual(reads.slice(beforeLocal), [other])
    cloudAccountStore.set({ account })
    different.resolve(other)
    await drain()
    assert.equal(projectLinks.get().rows.size, 0)
  }
  answer = Promise.resolve(ready)
  threadsStore.set({ threads: [] })
  cloudAccountStore.set({ account: signedIn })
  await drain()
  assert.equal(reads.at(-1), "", "the host resolves a saved checkout before any local Thread")
  assert.equal(listedProject(ready)?.local, ready)
  assert.ok(await actions.newConversationIn(claimOpen(), ready.replaceAll("\\", "/").toLowerCase(), "rail"))
  assert.equal(tabs.at(-1), ready, "the actual spelling of the confirmed checkout wins")
  assert.equal(runPlaceStore.get().device, undefined)
  assert.equal(runPlaceStore.get().project?.devices[0]?.folder, foreign)
  stopPreparing()
  // A fresh window may not get an idle slice until long after the rail is visible.
  // Neither a slow receipt index nor an unrelated slow owner should block proof.
  {
    const savedScheduler = globalThis.scheduler
    const steps: SchedulerPostTaskCallback[] = []
    Object.assign(globalThis, { scheduler: { postTask: (run: SchedulerPostTaskCallback) => steps.push(run) } })
    const slow = listed(20001, 0, "/work/history")
    const unknown = listed(20002, 0, "/work/unmatched")
    const index = Promise.withResolvers<number[]>()
    const owner = Promise.withResolvers<string | null>()
    const lookups: string[] = []
    const firstProof = Promise.withResolvers<string>()
    let hints = 0
    Object.assign(window.mako!, {
      projectHints: () => { hints++; return index.promise },
      projectLink: ({ folder }: { folder: string }, local: string) => {
        lookups.push(folder)
        if (folder !== foreign) return owner.promise
        assert.equal(local, home)
        return firstProof.promise
      },
    })
    const tasks = async () => {
      while (steps.length) steps.shift()!()
      await new Promise<void>(resolve => setImmediate(resolve))
    }
    const history = "D:/work/history"
    threadsStore.set({ threads: [here, { ...here, cwd: history }] })
    const managed = listed(20004, 0, "/Users/someone/.mako/projects/other")
    const summaries = { [managed.key]: managed, [slow.key]: slow, [unknown.key]: unknown, remote: first, second }
    acpStore.set({ conversations: summaries })
    const close = prepareRecentProjects()
    acpStore.set({ conversations: { ...summaries } })
    assert.equal(steps.length, 1, "synchronous listings share one visible task")
    await tasks()
    assert.deepEqual(lookups, [slow.rail.project.folder, foreign], "two direct comparisons before the managed root")
    assert.equal(projectLinks.get().rows.size, 0, "pending checks cannot group by name")
    firstProof.resolve(home)
    await tasks()
    assert.equal(projectLinks.get().rows.get(first.key), key, "verified rows appear before idle and without waiting for unrelated checks")
    assert.equal(projectLinks.get().rows.size, 2)
    assert.deepEqual(lookups, [slow.rail.project.folder, foreign, managed.rail.project.folder])
    assert.equal(hints, 1)
    const late = listed(20003, 0, foreign)
    acpStore.set({ conversations: { ...summaries, [late.key]: late } })
    await tasks()
    assert.equal(projectLinks.get().rows.get(late.key), key, "a later sibling joins the verified heading")
    assert.equal(lookups.length, 3, "a relist shares both completed and pending comparisons")
    assert.equal(hints, 1, "an unchanged receipt query stays in flight")
    owner.resolve(null)
    index.resolve([])
    await tasks()
    assert.equal(projectLinks.get().rows.size, 3, "a refused unrelated root stays separate")
    // Its owner away (asleep, Mako quit or restarting): what it proved still files its Threads under this heading, and
    // the siblings the list withdrew at the same time leave it.
    acpStore.set({ conversations: { remote: { ...first, quietSince: now } } })
    assert.equal(projectLinks.get().rows.get(first.key), key, "a quiet owner's Thread stays under the heading it was filed under")
    await tasks()
    assert.deepEqual([...projectLinks.get().rows], [[first.key, key]], "only what the list still holds")
    assert.equal(lookups.length, 3, "a quiet owner cannot supply proof")
    acpStore.set({ conversations: {} })
    assert.equal(projectLinks.get().rows.size, 0, "withdrawal revokes the verified group before the next task")
    await tasks()
    acpStore.set({ conversations: summaries })
    close()
    await tasks()
    assert.equal(lookups.length, 3, "a closed window leaves no scheduled reads")
    Object.assign(globalThis, { scheduler: savedScheduler })
    acpStore.set({ conversations: { remote: first, second } })
    threadsStore.set({ threads: [] })
  }
  mock.timers.reset()
  assert.equal(idle, undefined, "leaving the window cancels queued preparation")
  const previous = acp.open
  const opened: string[] = []
  acp.open = (_by, key) => !!opened.push(key)
  openConversation(personNow(), { ...first, status: "ready" })
  openConversation(personNow(), { ...second, status: "ready" })
  acp.open = previous
  assert.deepEqual(opened, ["remote", "second"], "existing worktrees open by conversation, never by project")
  assert.equal(await actions.newConversationIn(claimOpen(), foreign, "remote"), true)
  assert.equal(tabs.at(-1), chat, "a foreign path never goes to the local host")
  assert.equal(runPlaceStore.get().device, undefined, "a missing local checkout never selects another device")
  chooseRunPlace(source.device)
  const selected = runPlaceStore.get().project!.devices[0]!
  assert.equal(availableProject(selected, acpStore.get(), cloudAccountStore.get().account?.state), true)
  acpStore.set({ conversations: { remote: first, second: confirmed } })
  assert.equal(listedProject(foreign)?.devices[0]?.source.conversation, "second", "a live owner answer beats a listing alone")
  assert.equal(runPlaceStore.get().project!.devices[0]!.source.conversation, "remote", "an existing choice stays bound")
  acpStore.set({ conversations: { remote: first, second } })
  const remoteKey = composerDraftKey(chat)
  rememberDraft(remoteKey, "An earlier message")
  cloudAccountStore.set({ account })
  assert.equal(composerDraftKey(chat), "", "a signed-out composer cannot read the device draft")
  assert.equal(await startNewThread(personNow(), "fixture", chat, "signed out", []), false)
  cloudAccountStore.set({ account: signedIn })
  assert.equal(composerDraftKey(chat), remoteKey)
  await actions.newConversationIn(claimOpen(), foreign, "remote")
  assert.notEqual(composerDraftKey(chat), remoteKey)
  assert.equal(draftText(composerDraftKey(chat)), "")
  assert.equal(draftText(remoteKey), "An earlier message")
  chooseRunPlace(source.device)
  const start = acp.startFresh
  const launches: Parameters<typeof acp.startFresh>[] = []
  acp.startFresh = async (...args) => { launches.push(args); return true }
  assert.equal(launches.length, 0)
  assert.equal(await startNewThread(personNow(), "fixture", chat, "start", []), true)
  assert.equal(launches[0]?.[2], foreign)
  assert.deepEqual(launches[0]?.[11], { device: source.device, listedProject: source })
  // A refusal clears the quiet clock. A saved page can also be waiting for its first live answer.
  for (const condition of [{ readRefusal: "sharing" }, { copy: { at: 1, recovering: true } }]) {
    // SAFETY: the draft start reads the listed owner and its availability, without any transcript.
    const held = { ...first, kind: "live", session: { status: "ready" }, ...condition } as never
    acpStore.set({ conversations: { remote: held } })
    assert.equal(await startNewThread(personNow(), "fixture", chat, "keep this draft", []), false)
    assert.equal(launches.length, 1)
  }
  acpStore.set({ conversations: { remote: first } })
  assert.equal(availableProject(selected, acpStore.get(), signedIn.state), true)
  acpStore.set({ conversations: { remote: { ...first, quietSince: 1 } } })
  assert.equal(await startNewThread(personNow(), "fixture", chat, "offline", []), false)
  acpStore.set({ conversations: { remote: { ...first, rail: { ...first.rail, source: { ...source, generation: 2 } } } } })
  assert.equal(await startNewThread(personNow(), "fixture", chat, "changed", []), false)
  const closed = projectTab(remoteKey)!
  assert.notEqual(closed, remoteKey)
  forgetTabPlace(closed)
  assert.equal(projectTab(remoteKey), undefined)
  const reopen = draftsStore.get().drafts.find(draft => draft.key === remoteKey)!.project!
  assert.equal(await actions.resumeProjectDraft(claimOpen(), { ...reopen, account: "different" }), false)
  assert.ok(await actions.resumeProjectDraft(claimOpen(), reopen))
  assert.equal(composerDraftKey(chat), remoteKey)
  assert.equal(draftText(remoteKey), "An earlier message")
  assert.equal(await startNewThread(personNow(), "fixture", chat, "changed after close", []), false)
  const legacy = legacyProjectDraft("listed:" + JSON.stringify([source.account, source.device, foreign]))!
  rememberDraft(legacy.key, "From the older picker")
  assert.ok(await actions.resumeProjectDraft(claimOpen(), legacy))
  assert.equal(composerDraftKey(chat), legacy.key)
  assert.equal(runPlaceStore.get().device, undefined, "an old path alone cannot choose a newer owner")
  assert.equal(await startNewThread(personNow(), "fixture", chat, "legacy", []), false)
  rememberDraft(legacy.key, "")
  const other = { ...second, rail: { ...second.rail, source: { ...second.rail.source, device: "other" } } }
  acpStore.set({ conversations: { remote: first, second: other } })
  await actions.newConversationIn(claimOpen(), foreign, "remote")
  assert.equal(runPlaceStore.get().device, undefined)
  assert.equal(await startNewThread(personNow(), "fixture", chat, "ambiguous", []), false)
  chooseRunPlace("other")
  assert.equal(await startNewThread(personNow(), "fixture", chat, "choice", []), true)
  assert.equal(launches[1]?.[11]?.listedProject, other.rail.source)
  assert.equal(launches.length, 2)
  const chosenTab = runPlaceStore.get().project!.tab
  const localFolder = "C:/local/other"
  await actions.newConversationIn(claimOpen(), localFolder, "rail")
  assert.equal(runPlaceStore.get().device, undefined)
  assert.equal(tabs.at(-1), localFolder)
  showTabPlace(chosenTab)
  assert.equal(runPlaceStore.get().device, "other", "returning to the draft restores its explicit destination")
  acp.startFresh = start
  acpStore.set({ conversations: { remote: first, second } })
  await actions.newConversationIn(claimOpen(), foreign, "remote")
  assert.equal(runPlaceStore.get().project?.devices.length, 1)
  assert.equal(runPlaceStore.get().project?.devices[0]?.folder, foreign)
  assert.equal(choices, 4)
  assert.equal(listedProject(first.cwd)?.devices.length, 0, "a worktree cannot stand in for its project")
  acpStore.set({ conversations: { second: { ...second, quietSince: 1 } } })
  assert.equal(listedProject(foreign)?.devices[0]?.offline, true)
  acpStore.set({ conversations: {} })
  await actions.newConversationIn(claimOpen(), foreign, "remote")
  await actions.newConversationIn(claimOpen(), foreign, "rail")
  assert.equal(choices, 4, "a stale remote + cannot open a system picker even when the last listing disappeared")
  assert.deepEqual(runPlaceStore.get().project?.devices, [])
  acpStore.set({ conversations: { remote: first } })
  cloudAccountStore.set({ account })
  assert.equal(listedProject(foreign)?.devices.length, 0, "a route from a previous account cannot be used")
  acpStore.set({ conversations: { remote } })
  picked = cwd
  assert.equal(await actions.pickWorkspace(claimOpen()), true, "an explicit local choice opens a local draft")
  picked = null
  const local = recent[0]!.latest!
  threadsStore.set({ threads: [{ ...local, cwd }] })
  assert.equal(await actions.newConversationIn(claimOpen(), cwd), true, "a local catalog entry also owns this path")
  assert.equal(await actions.newConversationIn(claimOpen(), cwd, "rail"), true)
  assert.equal(runPlaceStore.get().project?.local, cwd, "a local catalog entry opens directly")
  assert.equal(tabs.at(-1), cwd)
  assert.equal(runPlaceStore.get().device, undefined)
  const localKey = composerDraftKey(cwd)
  rememberDraft(localKey, "One draft")
  await actions.newConversationIn(claimOpen(), cwd, "rail")
  const another = composerDraftKey(cwd)
  rememberDraft(another, "Second draft")
  forgetTabPlace(projectTab(localKey)!)
  assert.ok(await actions.resumeProjectDraft(claimOpen(), draftsStore.get().drafts.find(item => item.key === localKey)!.project!))
  assert.equal(composerDraftKey(cwd), localKey)
  assert.equal(draftText(localKey), "One draft")
  assert.equal(draftText(another), "Second draft")
  assert.equal(draftText(remoteKey), "An earlier message")
  rememberDraft(remoteKey, "")
  threadsStore.set({ threads: [] })
  acpStore.set({ conversations: { remote: { ...remote, cwd: chat } } })
  assert.equal(await actions.newChat(), true)
  assert.equal(tabs.at(-1), chat)
  assert.equal(await actions.newConversationIn(claimOpen(), "/"), true)
  assert.equal(await actions.newConversationIn(claimOpen(), ""), true)
  assert.equal(choices, 5)
  const project = "C:/local/simulator"
  await recipe(project)
  await issue(project)
  await actions.newConversationIn(claimOpen(), "C:/another")
  paint()
  assert.deepEqual(context, [], "a tab switch before the composer mounts cancels both attachments")
  const routed: string[] = []
  const stop = routeWindow({ newThreadIn: (folder) => routed.push(folder), open() {}, newSession: () => false, threadMenu: () => null })
  await issue(foreign)
  await recipe(foreign)
  await actions.newConversationIn(claimOpen(), foreign, "remote")
  paint()
  stop()
  assert.deepEqual(routed, [foreign, foreign, foreign])
  assert.deepEqual(context, [], "a routed window never confirms a local composer")
  await recipe(project)
  paint()
  await issue(project)
  paint()
  assert.deepEqual(context, ["mako:attach", "mako:add-context"], "a local project receives its own recipe and issue")
  chatFoldersStore.set({ root: "" })
  acpStore.set({ conversations: {} })
  actions.openTab = original
  const tabsBefore = tabsStore.get()
  Object.assign(window.mako!, {
    unfollowThread: async () => undefined,
    openTab: async () => ({ id: "here", session: { meta: { cwd: project, sessionId: "fresh" }, messages: [], tree: [] } }),
    gitStatus: async () => undefined,
  })
  store.set({ elsewhere: "remote" })
  const existing = projectDraftKey(project)
  rememberDraft(existing, "An older local draft")
  assert.equal(await actions.startHere(claimOpen(), project), true)
  assert.equal(draftText(composerDraftKey(project)), "", "Start here opens a fresh composer even when that folder has a draft")
  assert.equal(draftText(existing), "An older local draft")
  assert.equal(runPlaceStore.get().project?.local, project)
  assert.equal(store.get().elsewhere, undefined, "a local draft must not refocus the previous device’s workspace")
  assert.equal(store.get().meta?.cwd, project)
  assert.deepEqual(store.get().messages, [])
  tabsStore.set(tabsBefore)
  store.set(before)
}
console.log("PASS: a project choice opens the selected folder, and only the exact destination takes project context")

// The window's side, on a stand-in bridge: what opens a project is recorded rather than run.
const opened: string[] = []
actions.newConversationIn = async (_by, folder: string) => {
  opened.push(folder)
  // SAFETY: the session's meta reduced to the folder a new Thread starts in.
  store.set({ ...store.get(), meta: { ...store.get().meta, cwd: folder } as never })
  return true
}
let hostEvents: ((event: HostEvent) => void) | undefined
const cancelled: string[] = []
const attached: Event[] = []
// The bridge reduced to the calls Open project makes.
Object.assign(globalThis, { window: {
  mako: {
    onEvent: (listener: (event: HostEvent) => void) => {
      hostEvents = listener
      return () => undefined
    },
    cloneProject: async ({ repository, into }: { repository: string; into: string }) => ({ path: `${into}/${repository.split("/").at(-1)}`, already: false }),
    cancelClone: async (id: string) => {
      cancelled.push(id)
    },
    pathForFile: (file: { name: string }) => (file.name === "folder" ? "/Users/you/dropped" : null),
  },
  dispatchEvent: (event: Event) => attached.push(event),
} })
// A toast put away waits a frame (sonner's dismiss).
globalThis.requestAnimationFrame = (run: FrameRequestCallback) => Number(setTimeout(() => run(0), 0))
// SAFETY: a clone's event as the host sends it, its state the one given.
const progress = (id: string, state: Extract<HostEvent, { type: "project-clone" }>["clone"]["state"]) => hostEvents?.({ type: "project-clone", clone: { id, repository: "acme/tidepool", path: `${HOME}/tidepool`, state } } as HostEvent)

// A clone finishing while the palette shows it opens, and the palette closes.
{
  openProjectStore.set({ open: true })
  const id = await startClone(claimOpen(), "acme/tidepool", HOME)
  assert.deepEqual(openProjectStore.get().clones[id]?.state, { kind: "cloning", phase: "Connecting" })
  progress(id, { kind: "cloning", phase: "Receiving objects", percent: 45 })
  assert.deepEqual(openProjectStore.get().clones[id]?.state, { kind: "cloning", phase: "Receiving objects", percent: 45 }, "the row shows Git's progress")
  progress(id, { kind: "done", path: `${HOME}/tidepool` })
  assert.deepEqual(opened, [`${HOME}/tidepool`], "the clone opens")
  assert.equal(openProjectStore.get().open, false, "and the palette closes")
  assert.equal(openProjectStore.get().clones[id], undefined)
}
// Esc cancels: the host is told, and its later word doesn't open it.
{
  openProjectStore.set({ open: true })
  const id = await startClone(claimOpen(), "acme/reef", HOME)
  cancelClone(id)
  assert.deepEqual(cancelled, [id])
  progress(id, { kind: "done", path: `${HOME}/reef` })
  assert.deepEqual(openProjectStore.get().clones[id]?.state, { kind: "cancelled" }, "a cancel the window showed stays cancelled")
  assert.equal(opened.length, 1, "and nothing opened")
}
// Closing the palette moves a clone to the background; finished there, it waits to be opened rather than opening.
{
  openProjectStore.set({ open: true })
  const id = await startClone(claimOpen(), "acme/reef", HOME)
  closeProjectPalette()
  assert.equal(openProjectStore.get().clones[id]?.background, true, "a closed palette's clone goes on in a toast")
  openProjectStore.set({ clones: { ...openProjectStore.get().clones, [id]: { ...openProjectStore.get().clones[id]!, openWhenReady: true } } })
  progress(id, { kind: "done", path: `${HOME}/reef` })
  assert.deepEqual(opened.slice(1), [`${HOME}/reef`], "Open when ready opens it once it's done")
}
console.log("PASS: a clone opens when done, Esc cancels it, a closed palette's clone opens when ready")

// The chip: switching a new Thread's project moves its unsent words with it, and the project it left keeps none.
{
  // SAFETY: the session's meta reduced to the folder a new Thread starts in.
  store.set({ ...store.get(), meta: { ...store.get().meta, cwd: `${HOME}/mako` } as never })
  rememberDraft(projectDraftKey(`${HOME}/mako`), "Draft that moves with the project")
  await moveDraft(() => actions.newConversationIn(claimOpen(), `${HOME}/site`))
  assert.equal(draftText(projectDraftKey(`${HOME}/site`)), "Draft that moves with the project", "the words came along")
  assert.equal(draftText(projectDraftKey(`${HOME}/mako`)), "", "mako keeps none of it")
}
console.log("PASS: a new Thread's project switched, its draft moves with it")

// A folder dropped on the rail opens as a project; files go to the composer.
{
  // SAFETY: a dropped item's file, reduced to what `pathForFile` reads.
  assert.equal(takeDrop([{ file: { name: "folder" } as File, folder: true }]), true)
  assert.equal(opened.at(-1), "/Users/you/dropped", "the dropped folder opens")
  // SAFETY: as above.
  assert.equal(takeDrop([{ file: { name: "notes.md" } as File, folder: false }]), true)
  assert.equal(attached.length, 1, "a file goes to the composer")
  assert.equal(takeDrop([]), false)
}
console.log("PASS: a folder dropped on the rail opens as a project")

// The empty rail's first run: the words, three found checkouts, Open project… and Clone from GitHub….
{
  openProjectStore.set({ found: { ...found, checkouts: [...found.checkouts, checkout("kelp", { touchedAt: 1 })] }, home: HOME })
  const html = renderToStaticMarkup(createElement(FirstProject))
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
  assert.match(text, /Open a project to start/)
  const device = localComputerWords() === "mac" ? "Mac" : "computer"
  assert.ok(text.includes(`Pick a folder you already work in. Mako finds the ones on this ${device}.`))
  assert.match(text, /Open project…/)
  assert.match(text, /Clone from GitHub…/)
  assert.equal(html.match(/data-first-project-found=/g)?.length, 3, "three found checkouts")
}
console.log("PASS: the empty rail offers found checkouts, Open project… and Clone from GitHub…")
