import assert from "node:assert/strict"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"

/**
 * A worktree made outside Mako, known from the checkout heads alone: its
 * folders file under the project it came from, it carries its branch, and
 * the composer says the Thread is on it.
 */

const saved = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  },
})

const { renderToStaticMarkup } = await import("react-dom/server")
const { applyCheckoutHeads } = await import("@/state/checkout-heads")
const { workingFolder, worktreeAt, worktreesStore } = await import("@/state/worktrees")
const { threadsStore } = await import("@/state/threads")
const { CheckoutChip } = await import("@/components/stage/checkout-chip")
const { store } = await import("@/state/session")
const { WorkspaceFocusContext } = await import("@/components/stage/workspace-focus-context")
const { WorkspaceChoice } = await import("@/components/composer/workspace-choice")

const linked = { path: "/Users/you/.codex/worktrees/a1b2/app", repoRoot: "/Users/you/app" }
let sets = 0
worktreesStore.subscribe(() => {
  sets += 1
})

assert.equal(worktreesStore.get().folderMap(`${linked.path}/web`), undefined, "unknown until a head says so")

applyCheckoutHeads({ [`${linked.path}/web`]: { kind: "branch", name: "agent/fix-login", linked } })
const state = worktreesStore.get()
assert.equal(state.folderMap(`${linked.path}/web`), "/Users/you/app/web", "a folder inside it files under its project")
assert.equal(state.folderMap(linked.path), "/Users/you/app")
assert.equal(worktreeAt(state.outside, `${linked.path}/web`)?.worktree.branch, "agent/fix-login")
assert.equal(sets, 1)

applyCheckoutHeads({ [linked.path]: { kind: "branch", name: "agent/fix-login", linked } })
assert.equal(sets, 1, "a second folder of the same worktree changes nothing")

const thread = "00000000-0000-4000-8000-000000000002"
const ref = { harness: "codex", nativeId: "cx-9", path: "/Users/you/.codex/sessions/cx-9.jsonl", cwd: `${linked.path}/web`, threadId: thread, title: "Fix the login redirect" }
threadsStore.set({ ...threadsStore.get(), opening: { kind: "loading", ref } })
const showGit = (cwd: string, root: string, branch: string) => store.set({ git: { cwd, root, branch, ahead: 0, behind: 0, files: [] } })
showGit(ref.cwd, linked.path, "agent/fix-login")
const composer = renderToStaticMarkup(<WorkspaceChoice />)
assert.match(composer, /data-workspace="own-branch"/, "the composer shows the Thread on its own branch")
assert.match(composer, /data-worktree-origin="outside"/)
assert.match(composer, /aria-label="app · Worktree made outside Mako · agent\/fix-login"/)
assert.match(composer, />agent\/fix-login</)
threadsStore.set({ ...threadsStore.get(), opening: { kind: "loading", ref: { ...ref, cwd: "/Users/you/app" } } })
applyCheckoutHeads({ "/Users/you/app": { kind: "branch", name: "main" }, "/Users/you/app/api": { kind: "branch", name: "main" } })
showGit("/Users/you/app", "/Users/you/app", "main")
assert.match(renderToStaticMarkup(<WorkspaceChoice />), /data-workspace="project-folder"/, "the main checkout is still the project folder")

// A harness that records the folder of its latest turn (Claude, Codex): a move into a worktree moves the Session; a cd doesn't.
const places = worktreesStore.get()
assert.equal(workingFolder(places, { cwd: "/Users/you/app", currentCwd: `${linked.path}/web` }), `${linked.path}/web`, "EnterWorktree, or a Codex turn in a worktree")
assert.equal(workingFolder(places, { cwd: "/Users/you/app", currentCwd: "/Users/you/app/api" }), "/Users/you/app", "the shell changing into a subfolder")
assert.equal(workingFolder(places, { cwd: "/Users/you", currentCwd: "/Users/you/other-repo" }), "/Users/you", "the shell changing into another repository")
assert.equal(workingFolder(places, { cwd: linked.path, currentCwd: `${linked.path}/web` }), linked.path, "a cd inside the worktree it started in")
assert.equal(workingFolder(places, { cwd: `${linked.path}/web`, currentCwd: "/Users/you/app/web" }), "/Users/you/app/web", "ExitWorktree after claude -w, or a Codex turn back in the project")
assert.equal(workingFolder(places, { cwd: "/Users/you/other", currentCwd: `${linked.path}/web` }), "/Users/you/other", "a cd into another repository's worktree")
assert.equal(workingFolder(places, { cwd: linked.path, currentCwd: "/Users/you/elsewhere" }), linked.path, "a cd out of its worktree to somewhere unrelated")
const scratch = { path: "/Users/you/.codex/worktrees/103b/app", repoRoot: "/tmp/e2e/app" }
applyCheckoutHeads({ [scratch.path]: { kind: "detached", commit: "0123456789abcdef0123456789abcdef01234567", linked: scratch } })
assert.equal(workingFolder(worktreesStore.get(), { cwd: scratch.path, currentCwd: "/private/tmp/e2e/app" }), "/private/tmp/e2e/app", "back in the project, spelled through /private")
assert.equal(worktreeAt(worktreesStore.get().outside, "/private/Users/nothing"), undefined)
assert.equal(worktreesStore.get().folderMap(`${scratch.path}/web`), "/tmp/e2e/app/web")
applyCheckoutHeads({ [scratch.path]: null })
assert.equal(workingFolder(places, { cwd: "/Users/you/app" }), "/Users/you/app")
threadsStore.set({ ...threadsStore.get(), opening: { kind: "loading", ref: { ...ref, cwd: "/Users/you/app", currentCwd: `${linked.path}/web` } } })
showGit(ref.cwd, linked.path, "agent/fix-login")
assert.match(renderToStaticMarkup(<WorkspaceChoice />), /data-workspace="own-branch"[^>]*data-worktree-origin="outside"/, "a Session its harness moved into a worktree shows that branch")
threadsStore.set({ ...threadsStore.get(), opening: { kind: "loading", ref: { ...ref, cwd: "/Users/you/app", currentCwd: "/Users/you/app/api" } } })
showGit("/Users/you/app", "/Users/you/app", "main")
assert.match(renderToStaticMarkup(<WorkspaceChoice />), /data-workspace="project-folder"/, "a cd leaves it in the project folder")
// Codex on Windows reports its folder in the extended spelling (`\\?\C:\…`); the host reads Git in the plain one.
const extended = { ...ref, cwd: "\\\\?\\C:\\Users\\someone\\app" }
threadsStore.set({ ...threadsStore.get(), opening: { kind: "loading", ref: extended } })
showGit("C:\\Users\\someone\\app", "C:\\Users\\someone\\app", "main")
const extendedComposer = renderToStaticMarkup(<WorkspaceChoice />)
assert.doesNotMatch(extendedComposer, /Git unavailable|Reading Git/, "a folder in its extended spelling is the same checkout")
assert.match(extendedComposer, />main</)
const { currentOnScreen } = await import("@/state/thread-sessions")
assert.equal(currentOnScreen().cwd, "C:\\Users\\someone\\app", "what's on screen, the move hold and the strip's checkout use the plain spelling")
threadsStore.set({ ...threadsStore.get(), opening: null })

// The owner's folder can have the exact same path as a worktree here.
const { acpStore } = await import("@/state/acp-state")
const { applyLiveSnapshot, unlistLive } = await import("@/state/live-recovery")
const { apexSnapshot } = await import("@/dev/mock-apex-thread")
const snapshot = apexSnapshot()
const session = { ...snapshot.session, cwd: linked.path }
applyLiveSnapshot({ ...snapshot, session, elsewhere: "Studio" })
acpStore.set({ activeKey: session.id })
assert.doesNotMatch(renderToStaticMarkup(<WorkspaceChoice />), /data-workspace|agent\/fix-login|main/, "a remote Thread cannot move a local checkout")
unlistLive([session.id])
acpStore.set({ activeKey: null })

applyCheckoutHeads({ [linked.path]: { kind: "detached", commit: "0123456789abcdef0123456789abcdef01234567", linked } })
applyCheckoutHeads({ [`${linked.path}/web`]: { kind: "detached", commit: "0123456789abcdef0123456789abcdef01234567", linked } })
assert.equal(worktreeAt(worktreesStore.get().outside, linked.path)?.worktree.branch, undefined, "detached, it has no branch to show")

applyCheckoutHeads({ [linked.path]: null, [`${linked.path}/web`]: null })
assert.equal(worktreesStore.get().outside.length, 0, "removed, it's gone")
assert.equal(worktreesStore.get().folderMap(linked.path), undefined)

const made = { thread: ThreadIdSchema.parse("00000000-0000-4000-8000-000000000001"), path: linked.path, repoRoot: linked.repoRoot, project: linked.repoRoot, branch: "mako/fix-login", base: "0".repeat(40), createdAt: 0 }
worktreesStore.set({ ...worktreesStore.get(), worktrees: [made] })
applyCheckoutHeads({ [linked.path]: { kind: "branch", name: "mako/fix-login", linked } })
assert.equal(worktreeAt(worktreesStore.get().outside, linked.path), undefined, "a worktree Mako made isn't also an outside one")

// The host names each session's worktree on the ref itself: grouping needs no head, in any view.
const project = "/Users/you/shop"
const claudeTree = { path: `${project}/.claude/worktrees/fix-cart`, repoRoot: project }
const codexTree = { path: "/Users/you/.codex/worktrees/77aa/shop", repoRoot: project }
const goneTree = { path: "/Users/you/.codex/worktrees/0dd0/shop", repoRoot: project }
const listed = [
  { harness: "claude", nativeId: "c-1", path: "/p/c-1.jsonl", cwd: claudeTree.path, worktrees: [claudeTree], updatedAt: "2026-09-28T09:00:03Z" },
  { harness: "codex", nativeId: "x-1", path: "/p/x-1.jsonl", cwd: codexTree.path, worktrees: [codexTree], updatedAt: "2026-09-28T09:00:02Z" },
  { harness: "codex", nativeId: "x-2", path: "/p/x-2.jsonl", cwd: goneTree.path, worktrees: [goneTree], updatedAt: "2026-09-28T09:00:01Z" },
  { harness: "cursor", nativeId: "u-1", path: "/p/u-1", cwd: project, updatedAt: "2026-09-28T09:00:00Z" },
  { harness: "claude", nativeId: "c-2", path: "/p/c-2.jsonl", cwd: project, currentCwd: `${claudeTree.path}/api`, worktrees: [claudeTree], updatedAt: "2026-09-28T08:59:00Z" },
]
const { groupThreadFolders, threadBelongsToWorkspace, threadFolderKey } = await import("@/lib/thread-folders")
const { applyThreads } = await import("@/state/threads")
const grouped = groupThreadFolders({ refs: listed, pinnedThreads: [], pinnedFolders: [], sortBy: "recent" })
assert.deepEqual(grouped.map((folder) => [folder.key, folder.rows.map((entry) => entry.nativeId)]), [[project, ["c-1", "x-1", "x-2", "u-1", "c-2"]]],
  "Claude's, Codex's (one whose worktree is gone) and the project's own sessions share one project, before any head is read")
assert.equal(threadFolderKey({ cwd: `${codexTree.path}/web`, worktrees: [codexTree] }), threadFolderKey({ cwd: `${project}/web` }),
  "a worktree's subfolder files where the project's same subfolder does")
assert.ok(listed.every((entry) => threadBelongsToWorkspace(entry, project)), "each belongs to the project when the rail shows only it")
assert.ok(!threadBelongsToWorkspace(listed[0] ?? ref, "/Users/you/other"))
applyThreads(listed)
const known = worktreesStore.get()
assert.deepEqual(known.outside.filter((entry) => entry.repoRoot === project).map((entry) => [entry.path, entry.branch]),
  [[claudeTree.path, undefined], [codexTree.path, undefined], [goneTree.path, undefined]], "the window knows each worktree from the list, its branch not yet")
assert.equal(known.folderMap(codexTree.path), project, "so a live conversation there files under the project too")
assert.equal(workingFolder(known, listed[4] ?? ref), `${claudeTree.path}/api`, "EnterWorktree moves the Session at once, without waiting for a head")
applyCheckoutHeads({ [claudeTree.path]: { kind: "branch", name: "worktree-fix-cart", linked: claudeTree } })
assert.equal(worktreeAt(worktreesStore.get().outside, claudeTree.path)?.worktree.branch, "worktree-fix-cart", "the branch arrives with its head")
assert.equal(worktreesStore.get().outside.filter((entry) => entry.path === claudeTree.path).length, 1, "one entry per worktree, from the list and the head")
const setsBefore = sets
applyThreads([...listed])
assert.equal(sets, setsBefore, "a new list naming the same worktrees changes nothing")

// A Thread's checkout of a project folder holding several repositories: a worktree of each inside the folder mirroring it.
const suite = "/Users/you/suite"
const mirror = "/Users/you/.mako/worktrees/suite-1/rename"
const suiteThread = ThreadIdSchema.parse("00000000-0000-4000-8000-000000000003")
const member = (name: string) => ({ thread: suiteThread, path: `${mirror}/${name}`, repoRoot: `${suite}/${name}`, project: suite, branch: "mako/rename", base: "0".repeat(40), createdAt: 0 })
worktreesStore.set({ ...worktreesStore.get(), worktrees: [made, member("api"), member("app")] })
// Any change the folder map follows rebuilds it over the worktrees now listed, as a list from the host does.
const { chatFoldersStore } = await import("@/state/chat-folders")
chatFoldersStore.set({ ...chatFoldersStore.get(), projects: new Set(chatFoldersStore.get().projects) })
const ofSuite = worktreesStore.get()
assert.equal(worktreeAt(ofSuite.worktrees, `${mirror}/app/web`)?.worktree.repoRoot, `${suite}/app`, "a folder in one repository finds that repository's worktree")
assert.deepEqual(worktreeAt(ofSuite.worktrees, mirror)?.worktree.branch, "mako/rename", "the checkout itself finds the Thread's branch")
assert.equal(ofSuite.folderMap(`${mirror}/app/web`), `${suite}/app/web`)
assert.equal(ofSuite.folderMap(mirror), suite, "and files under the project folder")
assert.equal(ofSuite.folderMap(`${mirror}/notes`), `${suite}/notes`)
// A project checkout has one creation name, but each member can change branches independently.
const api = member("api")
const app = member("app")
applyCheckoutHeads({ [api.path]: { kind: "branch", name: "api/old" }, [app.path]: { kind: "branch", name: "app/old" } })
const repositories = [{ label: "api", root: api.path, branch: "api/feature" }, { label: "app", root: app.path, branch: "app/old" }]
const git = { cwd: mirror, repositories, root: app.path, branch: "fix/checkout-history", head: "a".repeat(40), upstream: "origin/fix/checkout-history", ahead: 0, behind: 0, files: [] }
threadsStore.set({ opening: { kind: "loading", ref: { ...ref, threadId: suiteThread, cwd: mirror } } })
store.set({ git })
const renderCheckout = (elsewhere?: string, ready = true, off?: string) => renderToStaticMarkup(<WorkspaceFocusContext.Provider value={{ identity: "thread:example", cwd: mirror, ready, elsewhere, device: elsewhere ? "Studio" : undefined, off, peer: !!elsewhere, remoteWorktree: !!elsewhere }}>
  <CheckoutChip cwd={mirror} device={elsewhere ? "Studio" : undefined} />
  <WorkspaceChoice />
</WorkspaceFocusContext.Provider>)
const current = renderCheckout()
assert.doesNotMatch(current, /mako\/rename|api\/old|app\/old/, "neither the creation name nor another member's checkout belongs here")
assert.equal(current.match(/>fix\/checkout-history</g)?.length, 2)
assert.equal(current.match(/>app</g)?.length, 2)
assert.equal(current.match(/title="app · Worktree · fix\/checkout-history/g)?.length, 2)
assert.doesNotMatch(current, /data-checkout-counts|to push/)
const dirty = { path: "index.ts", status: "modified" as const, staged: false, binary: false, insertions: 1, deletions: 0 }
store.set({ git: { ...git, root: api.path, branch: "api/feature", files: [dirty], ahead: 2 } })
assert.equal(renderCheckout().match(/>api\/feature</g)?.length, 2)
assert.match(renderCheckout(), /1 uncommitted file · 2 commits to push/)
store.set({ git: { ...git, branch: "mako/renamed", upstream: undefined, ahead: 239 } })
assert.equal(renderCheckout().match(/>mako\/renamed</g)?.length, 2, "a rename on the same commit keeps its prefix")
assert.doesNotMatch(renderCheckout(), /239|to push/)
store.set({ git: { ...git, branch: undefined } })
assert.equal(renderCheckout().match(/>Detached at aaaaaaa</g)?.length, 2)
assert.doesNotMatch(renderCheckout(), /app\/old|fix\/checkout-history|mako\/rename/)
store.set({ git: { ...git, repositories: repositories.map(entry => ({ ...entry, unavailable: true })) } })
assert.match(renderCheckout(), /Git unavailable/)
store.set({ git: { cwd: mirror, ahead: 0, behind: 0, files: [] } })
assert.equal(renderCheckout(), "", "a folder outside Git has no checkout control")
store.set({ git: undefined })
assert.equal(renderCheckout(), "", "an unresolved checkout does not advertise a read")
store.set({ git: { ...git, root: mirror, repositories: undefined } })
assert.doesNotMatch(renderCheckout(), /data-workspace="own-branch"/, "a project mirror never borrows its first member’s worktree actions")
store.set({ git: { ...git, cwd: suite } })
assert.doesNotMatch(renderCheckout(), /data-checkout-chip|data-workspace/)
threadsStore.set({ opening: null })
const paired = { ...snapshot, session: { ...session, cwd: mirror }, elsewhere: "Studio" }
applyLiveSnapshot(paired)
acpStore.set({ activeKey: session.id })
store.set({ git, elsewhere: session.id })
const remote = renderCheckout(session.id)
assert.equal(remote.match(/>fix\/checkout-history</g)?.length, 2, "the owner supplies both branch labels")
assert.match(remote, /Studio · app · Worktree/)
assert.doesNotMatch(remote, /data-workspace|api\/old|mako\/rename/)
store.set({ git: { ...git, root: api.path, branch: "api/feature" } })
assert.equal(renderCheckout(session.id).match(/>api\/feature</g)?.length, 2)
for (const stale of [renderCheckout("other"), renderCheckout(session.id, false), renderCheckout(session.id, true, "Studio")]) {
  assert.doesNotMatch(stale, /data-checkout-chip|api\/feature|api\/old|mako\/rename/)
}
unlistLive([session.id])
acpStore.set({ activeKey: null })
store.set({ elsewhere: undefined, git })
const draft = renderToStaticMarkup(<WorkspaceChoice />)
assert.match(draft, /data-workspace-scope="new"/)
assert.doesNotMatch(draft, /fix\/checkout-history|worktree-origin/, "a draft still describes the choice for its first send")
store.set({ git: undefined })
const mirrored = { harness: "codex", nativeId: "x-9", path: "/p/x-9.jsonl", cwd: mirror, worktrees: [{ path: mirror, repoRoot: suite, mirrors: true as const }], updatedAt: "2026-09-28T09:00:04Z" }
applyThreads([...listed, mirrored])
assert.equal(worktreesStore.get().outside.some((entry) => entry.path === mirror), false, "the checkout is no worktree made outside Mako")
assert.equal(threadFolderKey(mirrored), threadFolderKey({ cwd: suite }), "its sessions file under the project, the checkout removed or not")
worktreesStore.set({ ...worktreesStore.get(), worktrees: [made] })
chatFoldersStore.set({ ...chatFoldersStore.get(), projects: new Set(chatFoldersStore.get().projects) })
const removed = worktreesStore.get()
assert.equal(removed.folderMap(mirror), suite, "a live conversation left in the checkout after its removal files under the project")
assert.equal(removed.folderMap(`${mirror}/app/web`), `${suite}/app/web`, "so does one in a folder inside it")
assert.equal(removed.folderMap(`/private${mirror}/app`), `${suite}/app`, "spelled through /private")
assert.equal(removed.folderMap(`${mirror}-other`), undefined, "a folder whose name only starts the same is not inside it")
const secondMirror = "/Users/you/.mako/worktrees/suite-1/second"
const secondMirrored = { ...mirrored, nativeId: "x-10", path: "/p/x-10.jsonl", cwd: secondMirror, worktrees: [{ path: secondMirror, repoRoot: suite, mirrors: true as const }] }
applyThreads([...listed, mirrored, secondMirrored])
const both = worktreesStore.get()
assert.equal(both.folderMap(secondMirror), suite)
applyThreads([...listed, secondMirrored, mirrored])
assert.equal(worktreesStore.get(), both, "a list in another order naming the same checkouts changes nothing")
assert.equal(groupThreadFolders({ refs: [mirrored], live: [{ key: "k", harness: "cursor", cwd: mirror, createdAt: 0, status: "failed" }], pinnedThreads: [], pinnedFolders: [], sortBy: "recent", folderMap: removed.folderMap }).length, 1,
  "and makes no project of its own")

console.log("outside worktrees: unknown until read, regroups, branch, one per worktree, composer on its branch, moved by its harness vs a cd, detached, removed, Mako's own excluded; named by the host: one project before any head, project filter, live folder, harness move, branch from head, quiet relist; a project checkout of several repositories, removed with a live conversation left in it")
