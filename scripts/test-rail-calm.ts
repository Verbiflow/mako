import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { repoAvatar } from "@mako/host/git/github"
import { finDisclosure } from "@/components/rail/fin-disclosure"
import { finNeedsYou, moreFoldersWords, purposeWords, RAIL_GROUPING_WORDS, railIssueCount, threadRowTip, titleTone, type ThreadRowTip } from "@/lib/rail-marks"
import { githubOwner } from "@/state/repo-avatars"
import { orderByHand, placeProject, placedByHand, projectOrderStore, UNPLACED } from "@/state/project-order"
import { indexPage } from "@/state/thread-index"
import { archivePicked, offerPick, clearPicked, pickRange, railSelectionStore, togglePicked, type PickedRow } from "@/state/rail-selection"
import { checklistShown, phoneLinked, putSetupChecklistAway, setupSteps, showSetupChecklist, toggleSetupChecklist } from "@/state/setup-checklist"
import { failedAutomationRuns, unreadAutomation } from "@/state/automations"
import { railTopRows } from "@/lib/rail-top-rows"
import { prefsStore, setRailNav, toggleApexOpen } from "@/state/prefs"
import { threadMarkState } from "@/lib/live-mark-state"
import { WORK_STATUS_WORDS } from "@mako/host/contracts/thread-marks"
import { HANDLE_ALPHABET, HANDLE_LENGTH, handleCode, threadCode } from "@mako/host/contracts/thread-handles"
import { codeOfThread, handleOfThread, handleSearchKey } from "@/lib/thread-handle"
import { fuzzy } from "@/lib/fuzzy"
import { JUMP_HINT_MS, jumpHintsStart, jumpRow } from "@/components/rail/rail-keys"
import { applyThreadMarks, loadThreadMarks, splitDone, markedUnread, markThreads, readThreadMark, setWorkStatus, threadMarksStore } from "@/state/thread-marks"

/**
 * The calm rail's rules that hold without a window (project icons are `test-project-icons.ts`'s): a row's title tone, the GitHub owner a
 * project's avatar is asked by (and the host's kept picture, asked of nobody), projects in the person's order with the
 * rest as worked in, rows picked by ⌘ and ⇧, a phone among the account's browsers, and failed automations in the Inbox;
 * the top rows and Customize sidebar, the header's words, a row's mark and tip (its handle, a setup Thread's words),
 * a handle typed after `@`, ⌘1–9, Status, Mark as unread and Done folding, Finish setting up, an Apex's hung Fins, and
 * a dragged order sent to the account.
 */

assert.equal(finDisclosure(true, false, true), "menu", "a project Thread with Fins leaves no leading slot")
assert.equal(finDisclosure(true, false, false), undefined, "a plain Thread has no fold action")
assert.equal(finDisclosure(true, true, true), "mark", "a project Apex keeps its avatar")
assert.equal(finDisclosure(false, false, true), "mark", "top-level rows still fold from the project tile")

// A title's tone: lit, then what needs the person or waits to be read, then Done faded, then quiet.
assert.equal(titleTone(true, { kind: "needs-permission", since: 0 }), "font-medium text-foreground")
assert.equal(titleTone(false, { kind: "needs-permission", since: 0 }), "text-foreground")
assert.equal(titleTone(false, { kind: "review", at: 1, unread: true }), "text-foreground")
assert.equal(titleTone(false, { kind: "idle" }, { unread: true }), "text-foreground", "Mark as unread reads as news")
assert.equal(titleTone(false, { kind: "idle" }, { work: "done" }), "text-muted-foreground")
assert.equal(titleTone(false, { kind: "idle" }, { work: "in-review" }), "text-foreground/80")

// Only a GitHub login leaves the Mac, and only the owner of `owner/name`.
assert.equal(githubOwner("acme/api"), "acme")
assert.equal(githubOwner("a-b/c"), "a-b")
for (const bad of [null, undefined, "", "-acme/x", "acme-/x", "ac--me/x", "../etc/x", "a".repeat(40) + "/x", "ac me/x"]) assert.equal(githubOwner(bad), undefined, String(bad))
const avatars = mkdtempSync(join(tmpdir(), "mako-rail-avatars-"))
try {
  mkdirSync(avatars, { recursive: true })
  writeFileSync(join(avatars, "acme.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  assert.equal(await repoAvatar("acme/api", avatars), "data:image/png;base64,iVBORw==", "a kept picture is read from disk, asked of nobody")
  assert.equal(await repoAvatar("../../etc/passwd", avatars), undefined, "a name that isn't a login is never fetched")
  assert.equal(await repoAvatar("", avatars), undefined)
} finally {
  rmSync(avatars, { recursive: true, force: true })
}

// Projects: each one the person dragged holds the place it was dropped at; the rest fill the other places as worked in.
const folders = ["a", "b", "c", "d"].map((key) => ({ key }))
const keys = (list: readonly { key: string }[]) => list.map((folder) => folder.key)
assert.deepEqual(keys(orderByHand(folders, [])), ["a", "b", "c", "d"])
// A list from before places were kept one project at a time reads as it always did: its projects first, in its order.
assert.deepEqual(keys(orderByHand(folders, ["c", "gone", "a"])), ["c", "a", "b", "d"])
assert.deepEqual([...placedByHand(["c", "gone", "a"])], [], "and names no project the person placed themselves")
projectOrderStore.set({ order: ["a", "b", "c", "d", "gone"] })
assert.deepEqual(placeProject("d", "b", ["a", "b", "c", "d"]), [UNPLACED, "d", UNPLACED], "dropped before b: d holds the second place, and no other project is placed, though the list before placed them all")
assert.deepEqual(keys(orderByHand(folders, projectOrderStore.get().order)), ["a", "d", "b", "c"], "the list reads as it was left")
assert.deepEqual(keys(orderByHand(["c", "b", "a", "d"].map((key) => ({ key })), projectOrderStore.get().order)), ["c", "d", "b", "a"], "and the projects never dragged go on ordering as they are worked in, around it")
assert.deepEqual(placeProject("a", null, ["a", "d", "b", "c"]), ["d", UNPLACED, UNPLACED, "a", UNPLACED], "dropped last: d keeps the place it now shows at, and a takes the fourth")
assert.deepEqual([...placedByHand(projectOrderStore.get().order)].sort(), ["a", "d"])
assert.deepEqual(keys(orderByHand(["c", "b", "a", "d"].map((key) => ({ key })), projectOrderStore.get().order)), ["d", "c", "b", "a"])
assert.deepEqual(keys(orderByHand(["c", "b", "a", "d", "e", "f"].map((key) => ({ key })), projectOrderStore.get().order)), ["d", "c", "b", "a", "e", "f"], "a project worked in for the first time takes a place nobody chose")
// One placed earlier and not shown now keeps a place after the ones shown; a place with no project left to fill it is passed over.
assert.deepEqual(placeProject("c", "d", ["d", "c"]), ["c", "d", "a", UNPLACED])
assert.deepEqual(keys(orderByHand(folders, ["c", "d", "a", UNPLACED])), ["c", "d", "a", "b"])
assert.deepEqual(keys(orderByHand(folders, [UNPLACED, "gone", "c", "c", UNPLACED, UNPLACED, UNPLACED, UNPLACED, "b"])), ["a", "c", "d", "b"], "a project that's gone or named twice takes no place")
projectOrderStore.set({ order: [] })
assert.deepEqual(placeProject("b", "a", ["a", "b"]), ["b", UNPLACED], "the first drag")
projectOrderStore.set({ order: Array.from({ length: 400 }, (_, index) => (index === 399 ? UNPLACED : `p-${index}`)) })
const full = placeProject("new", "p-0", ["p-0"])
assert.deepEqual([full.length, full[0], full.at(-1)], [400, "new", UNPLACED], "never more than the preference holds, and still told from a list from before")
projectOrderStore.set({ order: [] })

// Rows picked: ⌘ toggles one, ⇧ picks from the last picked through the clicked, in the rail's order.
const rows: PickedRow[] = ["r1", "r2", "r3", "r4", "r5"].map((key) => ({ key, thread: `t-${key}`, target: { kind: "live", id: key } }))
togglePicked(rows[1]!)
pickRange(rows[3]!, rows)
assert.deepEqual(railSelectionStore.get().picked.map((row) => row.key), ["r2", "r3", "r4"])
togglePicked(rows[2]!)
assert.deepEqual(railSelectionStore.get().picked.map((row) => row.key), ["r2", "r4"])
pickRange(rows[0]!, rows)
assert.deepEqual(railSelectionStore.get().picked.map((row) => row.key).sort(), ["r1", "r2", "r3", "r4"], "a range up from the last picked")
assert.equal(railSelectionStore.get().picked.at(-1)?.key, "r1", "the row clicked anchors the next range")
clearPicked()
pickRange(rows[2]!, rows)
assert.deepEqual(railSelectionStore.get().picked.map((row) => row.key), ["r3"], "⇧ with nothing picked picks the one")
clearPicked()

const hide = offerPick(rows[0]!)
togglePicked(rows[0]!)
hide()
await Promise.resolve()
togglePicked(rows[1]!)
assert.deepEqual(railSelectionStore.get().picked, [rows[1]], "a folded selection cannot join the next archive")
clearPicked()

// The second row looks idle. Only its owner knows a fired wait is still held.
const inspected: string[] = []
let archiveWrites = 0
const unoffer = rows.slice(0, 2).map(offerPick)
Object.assign(globalThis, { window: { mako: {
  threadControls: async ({ id }: { id: string }) => {
    inspected.push(id)
    return { archiveBlocked: id === "r2" }
  },
  archiveThread: async () => { archiveWrites++ },
} } })
try {
  togglePicked(rows[0]!)
  togglePicked(rows[1]!)
  await archivePicked()
  assert.deepEqual(inspected, ["r1", "r2"])
  assert.equal(archiveWrites, 0)
  assert.deepEqual(railSelectionStore.get().picked, rows.slice(0, 2))
} finally {
  clearPicked()
  unoffer.forEach(remove => remove())
  Reflect.deleteProperty(globalThis, "window")
}

const hits = Array.from({ length: 51 }, (_, index) => ({ thread: String(index) }))
const duplicates = new Set(hits.slice(0, 50).map(hit => hit.thread))
assert.deepEqual(indexPage({ hits: hits.slice(0, 50), total: 51 }, duplicates, 50), { hits: [], more: true })
assert.deepEqual(indexPage({ hits, total: 51 }, duplicates, 100), { hits: [hits[50]], more: false })

// Get Mako on your phone: a browser session on a phone or a tablet.
assert.equal(phoneLinked(undefined), false)
assert.equal(phoneLinked([{ os: "macOS" }, { os: null }]), false)
assert.equal(phoneLinked([{ os: "macOS" }, { os: "iOS" }]), true)
assert.equal(phoneLinked([{ os: "Android" }]), true)

// Failed automations count in the Inbox from when Automations was last opened.
const state = { projects: [{ automations: [{ lastRun: { status: "failed" as const, at: 50 } }, { lastRun: { status: "failed-to-start" as const, at: 150 } }, { lastRun: { status: "failed" as const, at: 20, endedAt: 250 } }, {}] }] }
assert.equal(failedAutomationRuns(state, 0), 3)
assert.equal(failedAutomationRuns(state, 100), 2, "what failed before Automations was opened is read")
assert.equal(failedAutomationRuns(state, 200), 1, "a run counts from when it ended")
assert.equal(failedAutomationRuns(state, 300), 0)

// The top rows: New thread always, New Apex where its form is, then the person's choices, Setup hidden at first; a
// window whose Threads live on another computer shows what it can reach. Customize sidebar shows and hides each.
assert.deepEqual(railTopRows(prefsStore.get().railNav, { routed: false, apexNew: true }), ["session.new", "apex.new", "view.command-palette", "inbox", "pulls", "automations"], "Setup is hidden at first")
assert.deepEqual(railTopRows(prefsStore.get().railNav, { routed: true, apexNew: false }), ["session.new", "view.command-palette", "inbox", "pulls"], "the web desk shows only what it can reach")
setRailNav("setup", true)
setRailNav("pulls", false)
assert.deepEqual(railTopRows(prefsStore.get().railNav, { routed: false, apexNew: true }), ["session.new", "apex.new", "view.command-palette", "inbox", "automations", "setup"], "Setup shown on request, Pull requests hidden")
setRailNav("pulls", true)
assert.ok(railTopRows(prefsStore.get().railNav, { routed: false, apexNew: true }).includes("pulls"), "and shown again")
setRailNav("setup", false)

// The rail's header names how it's organised.
assert.deepEqual([RAIL_GROUPING_WORDS.project, RAIL_GROUPING_WORDS.recent, RAIL_GROUPING_WORDS.archived], ["By project", "Recent", "Archived"])
assert.equal(moreFoldersWords(1, false), "1 more folders", "projects with no row wait behind the line")
assert.equal(moreFoldersWords(1, true), "Fewer folders", "and opened, it folds them again")
assert.equal(railIssueCount(0, 3), 0, "no line, nothing to resolve")
assert.equal(railIssueCount(2, 3), 4, "the MCP line counts each server it names")

// A row's mark says its state, never its place: working, an answer to read, a failure, an ask.
assert.equal(threadMarkState({ kind: "working", since: 0 }), "working")
assert.equal(threadMarkState({ kind: "review", at: 0, unread: true }), "unread", "a finished turn wears the unread answer")
assert.equal(threadMarkState({ kind: "review", at: 0, unread: false }), "idle", "read, it rests")
assert.equal(threadMarkState({ kind: "failed", at: 0 }), "failed")
assert.equal(threadMarkState({ kind: "needs-permission", since: 0 }), "needs")

// A row's tip is its full text: the title first, what the row doesn't draw after it, its handle on a line of its own.
const tipOf = (fields: Partial<ThreadRowTip>) => threadRowTip({ title: "Retry the webhooks", mark: { label: "Working" }, quiet: true, markedUnread: false, statusLabel: "Working", lineage: "Codex", pinned: false, ...fields }).split("\n")
const handled = tipOf({ handle: "mako-a3k9", cwd: "/Users/ana/mako", branch: "fix/retry", pinned: true })
assert.equal(handled[0], "Retry the webhooks", "the title leads")
assert.ok(handled.includes("mako-a3k9"), `its handle on a line of its own: ${JSON.stringify(handled)}`)
assert.ok(handled.indexOf("mako-a3k9") > handled.indexOf("/Users/ana/mako") && handled.indexOf("mako-a3k9") < handled.indexOf("Worktree on fix/retry"), "after its folder, before its worktree")
assert.ok(handled.includes("Pinned"))
assert.ok(!tipOf({}).includes("Working"), "a quiet row says no status")
assert.ok(tipOf({ markedUnread: true }).includes("Marked unread"), "Mark as unread says so")
assert.ok(tipOf({ quiet: false, statusLabel: "Failed" }).includes("Failed"), "a row with news says it")
assert.ok(tipOf({ mark: { fins: "dot", label: "3 Fins working" }, quiet: false }).includes("3 Fins working"), "an Apex's ring says its words")
assert.ok(tipOf({ work: "in-review" }).includes(WORK_STATUS_WORDS["in-review"]), "its Status")
// A Thread a split made says where it came from right under its title, as its header's crumb does.
assert.equal(tipOf({ origin: "Split from Renderer port review" })[1], "Split from Renderer port review")
// A Thread Mako started to set a project up says so in its tip, naming the project the host recorded.
assert.equal(purposeWords("setup", "/Users/ana/api"), "Mako started this Thread to set up api")
assert.equal(purposeWords("setup", undefined), "Mako started this Thread to set this project up")
assert.ok(tipOf({ purpose: purposeWords("setup", "/Users/ana/mako") }).includes("Mako started this Thread to set up mako"))

// A Thread's handle: a word, a hyphen and the first four characters of its Thread's code, as the host works it out;
// typed after `@`, it finds that Thread before any other.
const thread = "0b9c7f1e-4a3d-4c55-9a51-7d2f3e8c1a20"
const other = "1ead1ead-9000-4000-8000-000000000003"
const handle = handleOfThread(thread, "/Users/ana/mako")!
assert.match(handle, new RegExp(`^[a-z0-9]+(?:-[a-z0-9]+)*-[${HANDLE_ALPHABET}]{${HANDLE_LENGTH}}$`), handle)
assert.equal(handle.slice(-HANDLE_LENGTH), threadCode(thread).slice(0, HANDLE_LENGTH), "the start of its Thread's code")
assert.equal(handleOfThread(undefined, "/Users/ana/mako"), undefined, "a row with no Thread yet has none")
assert.ok(codeOfThread(thread).startsWith(handleCode(`@${handle}`)!), "the code typed is its Thread's")
const keyOf = (id: string) => `Retry the webhooks /Users/ana/mako codex ${handleSearchKey(id, "/Users/ana/mako")}`
assert.ok((fuzzy(handle, keyOf(thread))?.score ?? -Infinity) > (fuzzy(handle, keyOf(other))?.score ?? -Infinity), "the Thread its handle names leads the @ list")

// ⌘ held alone shows the keys after 200 ms; ⌘1–9 opens that row; other chords are other things'.
const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) => ({ key: code.startsWith("Digit") ? code.slice(5) : code, code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods })
assert.equal(JUMP_HINT_MS, 200)
assert.equal(jumpHintsStart({ ...key("MetaLeft", { metaKey: true }), key: "Meta" }), true)
assert.equal(jumpHintsStart({ ...key("MetaLeft", { metaKey: true, shiftKey: true }), key: "Meta" }), false, "⌘⇧ is another chord")
assert.equal(jumpRow(key("Digit2", { metaKey: true })), 1, "⌘2 opens the second row")
assert.equal(jumpRow(key("Digit9", { ctrlKey: true })), 8)
assert.equal(jumpRow(key("Digit2", { metaKey: true, shiftKey: true })), undefined, "⌘⇧ digits are the strip's surfaces")
assert.equal(jumpRow(key("Digit2", { metaKey: true, ctrlKey: true })), undefined, "⌃⌘ digits the models")
assert.equal(jumpRow(key("Digit0", { metaKey: true })), undefined)
assert.equal(jumpRow(key("Digit2")), undefined, "a digit alone is typing")

// The Thread menu's Status and Mark as unread, kept in the Thread store and shown at once; opening reads it again;
// the host's word that work started ends a Done; Done immediately folds into "N done".
await setWorkStatus("t-status", "in-review")
assert.equal(threadMarksStore.get().byThread["t-status"]?.status, "in-review", "the row's Status")
await markThreads(["t-unread"], { unread: true })
assert.equal(markedUnread("t-unread"), true, "marked unread")
readThreadMark("t-unread")
await Promise.resolve()
assert.equal(markedUnread("t-unread"), false, "opening it reads it")
const searchRows = ["t-status", "t-done", "t-unread"]
const searchResults = () => splitDone(searchRows, threadMarksStore.get().byThread, id => id)
await setWorkStatus("t-done", "done")
assert.deepEqual(searchResults(), { open: ["t-status", "t-unread"], done: ["t-done"] })
await setWorkStatus("t-done", null)
assert.deepEqual(searchResults(), { open: searchRows, done: [] }, "Reopen restores search order")
applyThreadMarks([{ thread: "t-done", status: "done", statusAt: null, by: "pull", unreadAt: null }])
assert.deepEqual(searchResults().done, ["t-done"], "a synced Done needs no local timestamp")
applyThreadMarks([{ thread: "t-done", status: null, statusAt: null, by: null, unreadAt: null }])
assert.equal(threadMarksStore.get().byThread["t-done"], undefined, "work starting in it brings it back, with no Status")
assert.deepEqual(searchResults().open, searchRows)

// Finish setting up: five steps from real facts, the project's done once one is open; put away, the palette brings it
// back open.
const steps = setupSteps({ agent: false, project: true, github: false, setUp: false, phone: false })
assert.deepEqual(steps.map((step) => `${step.id}:${step.done}`), ["agent:false", "project:true", "github:false", "setup:false", "phone:false"])
assert.deepEqual(steps.map((step) => step.label), ["Sign in to an agent", "Open a project", "Connect GitHub", "Set up this project", "Get Mako on your phone"])
assert.equal(checklistShown(prefsStore.get().setupChecklist.putAway, 4), true)
toggleSetupChecklist()
assert.equal(prefsStore.get().setupChecklist.open, false, "folded")
putSetupChecklistAway()
assert.equal(checklistShown(prefsStore.get().setupChecklist.putAway, 4), false, "put away")
showSetupChecklist()
assert.deepEqual(prefsStore.get().setupChecklist, { open: true, putAway: false }, "the palette's Finish setting up brings it back open")
assert.equal(checklistShown(false, 0), false, "every step done, it's gone")

// An Apex folds by default, and its own dot asks with the Fin's question while folded; which Fins hang open is
// `apexHungFins`, in test-apex-row-fins.ts.
assert.deepEqual(prefsStore.get().openApexes, [], "folded by default")
toggleApexOpen("apex-1")
assert.deepEqual(prefsStore.get().openApexes, ["apex-1"], "→ opens it")
toggleApexOpen("apex-1")
assert.deepEqual(prefsStore.get().openApexes, [], "← folds it again")
assert.equal(finNeedsYou("Which group gets the build?"), "A Fin needs you: Which group gets the build?")

const done = { thread: "boot", status: "done" as const, by: "person" as const, statusAt: 1, unreadAt: null }
const cleared = { ...done, status: null, by: null, statusAt: null }
const writes: Array<ReturnType<typeof Promise.withResolvers<typeof done | typeof cleared>>> = []
Object.assign(globalThis, { window: { mako: {
  threadMarks: async () => [],
  markThread: () => {
    const write = Promise.withResolvers<typeof done | typeof cleared>()
    writes.push(write)
    return write.promise
  },
} } })
try {
  const boot = loadThreadMarks()
  applyThreadMarks([done])
  applyThreadMarks([cleared])
  await boot
  assert.equal(threadMarksStore.get().byThread.boot, undefined, "Done then clear during initial load")
  const first = setWorkStatus("boot", "done")
  const second = setWorkStatus("boot", null)
  writes[1]!.resolve(cleared)
  await second
  writes[0]!.resolve(done)
  await first
  assert.equal(threadMarksStore.get().byThread.boot, undefined, "an older reply cannot restore Done")
  for (const reverse of [false, true]) {
    const offset = writes.length
    const complete = setWorkStatus("boot", "done")
    const reopen = setWorkStatus("boot", null)
    writes[offset + Number(reverse)]!.reject(new Error("refused"))
    await (reverse ? reopen : complete)
    writes[offset + Number(!reverse)]!.reject(new Error("refused"))
    await (reverse ? complete : reopen)
    assert.equal(threadMarksStore.get().byThread.boot, undefined, "two refusals restore the confirmed clear")
  }
  const failed = setWorkStatus("boot", "done")
  applyThreadMarks([{ ...done, status: "in-review" }])
  writes.at(-1)!.reject(new Error("refused"))
  await failed
  assert.equal(threadMarksStore.get().byThread.boot?.status, "in-review", "a late refusal cannot roll back an owner event")
} finally {
  Reflect.deleteProperty(globalThis, "window")
}

// A folder without a stable Session stays local.
const sent: Array<[string, readonly string[]]> = []
// The desktop bridge reduced to the one call a drop makes, with the order it sends.
Object.assign(globalThis, { window: { mako: { setPreference: async (name: string, value: readonly string[]) => { sent.push([name, value]) } } } })
try {
  projectOrderStore.set({ order: [] })
  placeProject("b", "a", ["a", "b", "c"])
  assert.deepEqual(sent, [], "a local folder name stays on the desktop")
} finally {
  Reflect.deleteProperty(globalThis, "window")
  projectOrderStore.set({ order: [] })
}
console.log("Calm rail checks clean: avatars, title tones, GitHub owners, project order, picking rows, phones, failed automations, top rows, tips, handles, ⌘ keys, marks, Finish setting up, Apex Fins")

assert.equal(finDisclosure(false, true, true, true), "fixed", "Show Fins leaves the Apex avatar in place without a fold")
assert.equal(finDisclosure(true, false, true, true), "fixed", "Show Fins never offers a menu fold")
assert.equal(finDisclosure(false, false, false, true), undefined, "Show Fins leaves plain Threads alone")

const finding = { status: "completed", notificationDelivery: "inbox", at: 300, noticeAt: 100, report: { decision: "notify", outcome: "findings", title: "Check the build", summary: "Review it.", at: 300 } } as const
const grouped = { ...finding, report: { ...finding.report, items: ["One", "Two"] } }
assert.equal(failedAutomationRuns({ projects: [{ automations: [{ lastRun: grouped }] }] }, 0), 1)
assert.equal(unreadAutomation({ ...grouped, notificationDelivery: undefined }, 0), undefined)
assert.equal(unreadAutomation({ ...grouped, notificationDelivery: "silent" }, 0), undefined)
assert.equal(unreadAutomation(finding, 100), undefined, "a repeated finding stays read")
assert.deepEqual(unreadAutomation(finding, 0), { kind: "finished", at: 100 })
assert.equal(unreadAutomation({ ...finding, notificationDelivery: "silent", status: "failed" }, 0), undefined)
assert.equal(unreadAutomation({ ...finding, report: { ...finding.report, decision: "silent" } }, 0), undefined)
for (const outcome of ["changed", "no-findings"] as const)
  assert.equal(unreadAutomation({ ...finding, report: { ...finding.report, outcome } }, 0), undefined)
