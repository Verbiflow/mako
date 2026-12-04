import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { ThreadGroup } from "@mako/host/contracts/thread-groups"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { ThreadRef } from "../src/lib/types"

/**
 * Two chats side by side: which Session each pane shows, where focus and the
 * composer go, and what closing a pane leaves. Production stores, no host;
 * the test stands in for a transcript landing by setting what is viewed.
 */

function memoryStorage(saved = new Map<string, string>()) {
  return {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  }
}
const windowStorage = memoryStorage()
Object.assign(globalThis, { localStorage: memoryStorage(), sessionStorage: windowStorage })

const { threadsStore } = await import("../src/state/thread-store")
const { threadGroupsStore } = await import("../src/state/thread-groups")
const { viewer, viewerStore } = await import("../src/state/viewer")
const { closeWorkbenchPane, engageWorkbenchPane, focusWorkbenchPane, openInPane, openTabInPane, takeComposerFocus, watchSessionPanes } = await import("../src/state/session-panes")
const { currentThreadTabs } = await import("../src/state/thread-sessions")

const thread = randomUUID()
const sessions = [randomUUID(), randomUUID(), randomUUID()]
const [first, second, third] = sessions
const refs: ThreadRef[] = sessions.map((sessionId, index) => ({
  harness: index === 1 ? "codex" : "claude",
  nativeId: `n${index}`,
  path: `/native/${index}.jsonl`,
  threadId: thread,
  sessionId,
}))
const group: ThreadGroup = {
  id: ThreadIdSchema.parse(thread),
  sessions: sessions.map((id) => ({ id: SessionIdSchema.parse(id), origin: "imported", started: true })),
}
threadGroupsStore.set({ groups: { [thread]: group }, threadOf: Object.fromEntries(sessions.map((id) => [id, thread])) })
threadsStore.set({ threads: refs })
const stop = watchSessionPanes()

/** The host's transcript for `session` arriving: it is now what the window views. */
function lands(session: string) {
  const ref = refs.find((candidate) => candidate.sessionId === session)
  assert.ok(ref)
  threadsStore.set({ viewing: { ref, entries: [], pageStart: 0, totalEntries: 0, hasEarlier: false }, opening: null })
}

function layout() {
  const state = viewerStore.get()
  return state.panes.map((pane) => ({ id: pane.id, shows: pane.session?.tab ?? "active", focused: pane.id === state.focusedPaneId }))
}

function tab(session: string) {
  const found = currentThreadTabs(thread).find((candidate) => candidate.id === session)
  assert.ok(found, `tab ${session}`)
  return found
}

lands(first)

// The tab on screen dragged right: it moves there with focus, and the pane
// it left shows its neighbour.
assert.equal(openInPane(tab(first), thread, "right"), true)
const secondary = viewerStore.get().panes[1]?.id ?? ""
assert.notEqual(secondary, "primary")
assert.deepEqual(layout(), [
  { id: "primary", shows: second, focused: false },
  { id: secondary, shows: "active", focused: true },
], "the dragged tab takes the new pane and focus")
assert.equal(viewerStore.get().split, "right")

// Pressing in the other pane moves focus there. Until its transcript is the
// active one, it keeps showing it from its binding, and the pane it left
// holds on to what it showed.
focusWorkbenchPane("primary")
assert.deepEqual(layout(), [
  { id: "primary", shows: second, focused: true },
  { id: secondary, shows: first, focused: false },
], "focus moves; both panes keep their Sessions")
lands(second)
assert.deepEqual(layout(), [
  { id: "primary", shows: "active", focused: true },
  { id: secondary, shows: first, focused: false },
], "the binding goes once the active conversation catches up")

// A tab clicked in the focused pane of two opens there.
openTabInPane("primary", thread, tab(third))
assert.deepEqual(layout()[0], { id: "primary", shows: third, focused: true })
lands(third)
assert.deepEqual(layout()[0], { id: "primary", shows: "active", focused: true })

// A press on a resting composer asks for the caret once, for the composer that mounts next.
assert.equal(takeComposerFocus(), false)
engageWorkbenchPane("primary")
assert.equal(takeComposerFocus(), true)
assert.equal(takeComposerFocus(), false, "a later composer doesn't steal the caret")

// A rail click while a switch is still on its way wins over the switch.
focusWorkbenchPane(secondary)
assert.deepEqual(layout()[1], { id: secondary, shows: first, focused: true })
lands(second)
assert.deepEqual(layout()[1], { id: secondary, shows: "active", focused: true }, "you went elsewhere: the focused pane follows")

// With two panes, dropping on one shows the tab there. Dropping the Session
// the other pane shows swaps them.
viewer.bindPanes({ primary: { thread, tab: third } }, secondary)
openInPane(tab(second), thread, "left")
assert.deepEqual(layout(), [
  { id: "primary", shows: "active", focused: true },
  { id: secondary, shows: third, focused: false },
], "dropping the other pane's Session swaps the two; it is already the active one")

// Closing the focused pane leaves the other showing what it showed.
closeWorkbenchPane("primary")
assert.deepEqual(layout(), [{ id: secondary, shows: third, focused: true }])
lands(third)
assert.deepEqual(layout(), [{ id: secondary, shows: "active", focused: true }], "one pane again, following the rail")

// A lone Session can't be split beside itself.
const lone = randomUUID()
const loneThread = randomUUID()
refs.push({ harness: "grok", nativeId: "lone", path: "/native/lone.jsonl", threadId: loneThread, sessionId: lone })
threadsStore.set({ threads: [...refs] })
assert.equal(threadGroupsStore.get().groups[loneThread], undefined, "a Thread of one Session has no group")
lands(lone)
const loneTab = currentThreadTabs(loneThread).find((candidate) => candidate.id === lone)
assert.ok(loneTab)
assert.equal(openInPane(loneTab, loneThread, "right"), false, "nothing to leave behind")
assert.equal(viewerStore.get().panes.length, 1)

// A sidebar row opens its Thread on press; dragged to an edge, it opens
// beside what the chat showed before the press, and keeps focus.
const beforePress = { thread: loneThread, tab: lone }
lands(first)
assert.equal(openInPane(tab(first), thread, "right", beforePress), true)
assert.deepEqual(layout().map(({ shows, focused }) => ({ shows, focused })), [
  { shows: lone, focused: false },
  { shows: "active", focused: true },
], "the dragged Thread beside the one that was there")

// The split survives a reload of the window.
assert.deepEqual(JSON.parse(windowStorage.getItem("mako:chat-panes") ?? "null"), {
  focused: { thread, tab: first },
  resting: { split: "right", first: true, session: beforePress },
})
stop()
const [resting] = viewerStore.get().panes
assert.ok(resting)
viewer.closePane(resting.id)
assert.equal(viewerStore.get().panes.length, 1)
const restarted = watchSessionPanes()
assert.deepEqual(layout().map(({ shows, focused }) => ({ shows, focused })), [
  { shows: lone, focused: false },
  { shows: "active", focused: true },
], "the pane without focus comes back on its side")

// Switching project closes files, not chats: moving focus between Threads
// from two projects switches the project each time.
const before = layout()
viewer.close()
assert.deepEqual(layout(), before, "both chats and their Sessions outlive a project switch")

// Back to one pane, only the Thread on screen is kept.
closeWorkbenchPane(viewerStore.get().panes[0]?.id ?? "")
assert.equal(JSON.parse(windowStorage.getItem("mako:chat-panes") ?? "{}").resting, undefined)

restarted()

// A pane whose Session never comes back (a Thread nothing lists or groups) is let go once the list has loaded and its
// wait is over, and the window's layout is saved again from then on. It used to wait for the window's life, and
// nothing the person opened meanwhile was saved for the next reload.
const unknown = { thread: randomUUID(), tab: randomUUID() }
windowStorage.setItem("mako:chat-panes", JSON.stringify({ resting: { split: "right", first: false, session: unknown } }))
threadsStore.set({ loaded: true })
const waiting = watchSessionPanes(50)
lands(second)
assert.equal(viewerStore.get().panes.length, 1, "nothing to put beside it")
assert.equal(JSON.parse(windowStorage.getItem("mako:chat-panes") ?? "{}").resting?.session.tab, unknown.tab, "while it may still come, the saved layout stands")
await new Promise((resolve) => setTimeout(resolve, 150))
assert.deepEqual(JSON.parse(windowStorage.getItem("mako:chat-panes") ?? "null"), { focused: { thread, tab: second } }, "let go: what's on screen is saved")
lands(third)
assert.deepEqual(JSON.parse(windowStorage.getItem("mako:chat-panes") ?? "null"), { focused: { thread, tab: third } }, "and goes on being saved")
assert.equal(viewerStore.get().panes.length, 1, "the pane it named never opens")
waiting()
console.log("session panes: drag out, focus, caret, catch-up, rail click, swap, close, lone session, sidebar drag, reload, a pane that never comes back")
