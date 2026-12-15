import assert from "node:assert/strict"
import type { PreferenceName, PreferenceValue, PreferenceValues } from "@mako/host/contracts/preferences"

const writes: Array<[PreferenceName, PreferenceValue<PreferenceName>]> = []
const saved = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  },
  window: {
    location: { search: "" },
    addEventListener() {},
    removeEventListener() {},
    mako: {
      preferences: async () => ({}),
      setPreference: async (name: PreferenceName, value: PreferenceValue<PreferenceName>) => { writes.push([name, value]) },
    },
  },
})

const { applyPreferences, loadPreferences } = await import("@/state/account-preferences")
const { prefsStore, setPref, setRailNav, togglePinned } = await import("@/state/prefs")
const { readPreference } = await import("@mako/host/contracts/preferences")
await loadPreferences()
setPref("railGrouping", "project")
setPref("railDensity", "compact")
setPref("railScope", "workspace")
setPref("railSortBy", "created")
setPref("agentHarnessFilter", ["codex"])
setRailNav("inbox", false)
setPref("railWidth", 319)
const nav = { search: true, inbox: false, pulls: true, automations: true, setup: false }
const choices: PreferenceValues = {
  "rail.grouping": "project",
  "rail.density": "compact",
  "rail.scope": "workspace",
  "rail.sortBy": "created",
  "rail.harnesses": ["codex"],
  "rail.nav": nav,
}
assert.deepEqual(Object.fromEntries(writes), choices, "only intentional rail edits follow the account")
assert.equal(readPreference("rail.grouping", "future"), undefined)
assert.equal(readPreference("rail.harnesses", ["/private/path"]), undefined)
await Promise.resolve()
assert.equal(JSON.parse(saved.get("mako.prefs.v2")!).railGrouping, "apexes", "the next account cannot inherit an unowned grouping")
writes.length = 0
const stale = Promise.withResolvers<PreferenceValues>()
Object.assign(window.mako!, { preferences: () => stale.promise })
const pending = loadPreferences()
applyPreferences({})
stale.resolve(choices)
await pending
const view = () => {
  const { railGrouping, railDensity, railSortBy, railScope, agentHarnessFilter, railNav, railWidth } = prefsStore.get()
  return [railGrouping, railDensity, railSortBy, railScope, agentHarnessFilter, railNav.inbox, railWidth]
}
assert.deepEqual(view(), ["apexes", "detailed", "recent", "all", [], true, 319])
applyPreferences(choices)
assert.deepEqual(view(), ["project", "compact", "created", "workspace", ["codex"], false, 319])
assert.deepEqual(writes, [], "switching accounts and reconnecting never sends a reset or echo")
console.log("Rail choices and account isolation verified")

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const { projectRoots } = await import("@/state/project-settings")
const desktop = (root: string) => ["one/shop", "two/shop", "docs"].map((folder, n) => ({
  harness: "codex", nativeId: String(n), path: `${root}/sessions/${n}`, cwd: `${root}/${folder}`, threadId: uuid(n), sessionId: uuid(n + 100),
}))
const mac = desktop("/Users/someone")
const windows = desktop("D:/work").reverse()
assert.equal(projectRoots(windows, () => undefined).length, 3, "drive-letter projects appear in Settings")
togglePinned(mac[0]!.path, mac[0]!.threadId)
assert.deepEqual(writes, [["rail.pins", [uuid(0)]]], "a Thread pin carries only its ID")
const { pinnedRowKeys } = await import("@/state/rail-pins")
assert.deepEqual(pinnedRowKeys(windows, [], {}, prefsStore.get().railPins, []), ["D:/work/sessions/0"])
assert.deepEqual(pinnedRowKeys([], [{ key: "remote", threadId: uuid(0), harness: "codex", cwd: "D:/work/one/shop", createdAt: 1, status: "ready" }], {}, prefsStore.get().railPins, []), ["remote"])
applyPreferences({ "rail.pins": [uuid(2), uuid(0)] })
togglePinned(mac[0]!.path, mac[0]!.threadId)
assert.deepEqual(writes.at(-1), ["rail.pins", [uuid(2)]], "unpin keeps missing Threads")
applyPreferences({})
assert.deepEqual(prefsStore.get().railPins, [])
assert.equal(writes.length, 2)

const { threadsStore } = await import("@/state/thread-store")
const { placeProject, orderByHand, projectOrderStore } = await import("@/state/project-order")
applyPreferences({ "rail.projectOrder": [mac[1]!.cwd, ":"] })
assert.deepEqual(projectOrderStore.get().order, [mac[1]!.cwd, ":"], "older placements are still read")
applyPreferences({})
assert.deepEqual(projectOrderStore.get().order, [])
const siblings = (rows: typeof mac) => rows.flatMap((row) => [0, 10, 20, 30].map((offset) => ({
  ...row, threadId: uuid(Number(row.nativeId) + offset), sessionId: uuid(Number(row.nativeId) + 100 + offset), path: row.path + offset,
})))
const evidence = (n: number) => [0, 10, 20, 30].map((offset) => uuid(n + offset)).join(".")
threadsStore.set({ threads: siblings(mac) })
const paths = mac.map((ref) => ref.cwd)
writes.length = 0
placeProject(paths[1]!, paths[0]!, paths)
assert.deepEqual(writes, [["rail.projectSlots", [evidence(1), ":"]]], "a drag never sends a path")
const { togglePinnedProject, setProjectHidden, projectThreads, revealWorkedProject } = await import("@/state/rail-projects")
togglePinnedProject(paths[0]!)
setProjectHidden(paths[2]!, true)
const stored: PreferenceValues = Object.fromEntries(writes)
assert.deepEqual(stored, { "rail.projectSlots": [evidence(1), ":"], "rail.projectPins": [evidence(0)], "rail.hiddenProjects": [evidence(2)] })
assert.equal(readPreference("rail.projectSlots", [paths[0]!]), undefined)
assert.equal(readPreference("rail.pins", [mac[0]!.path]), undefined)
const folderMap = () => undefined
const remote = { ...windows[1]!, elsewhere: "PC", workspace: "D:\\work\\two\\shop" }
assert.equal(projectThreads([], siblings([remote]), () => "/unrelated").folder(evidence(1)), "d:/work/two/shop")
const other = projectThreads(siblings(windows), [], folderMap)
const painted = (values: PreferenceValues) => {
  const folders = windows.map((ref) => ({ key: other.folder(evidence(Number(ref.nativeId)))! }))
  return orderByHand(folders, other.order(values["rail.projectSlots"] ?? [])).map((folder) => folder.key)
}
assert.deepEqual(painted(stored), ["d:/work/two/shop", "d:/work/docs", "d:/work/one/shop"])
assert.deepEqual(other.paths(stored["rail.projectPins"]!, []), ["d:/work/one/shop"])
assert.deepEqual(other.paths(stored["rail.hiddenProjects"]!, []), ["d:/work/docs"])
assert.equal(projectThreads([mac[1]!, windows[1]!], [], folderMap).folder(evidence(1)), undefined, "conflicting locations never guess")
const one = siblings([windows[2]!])
const moved = (count: number) => one.map((row, index) => index < count ? { ...row, cwd: windows[1]!.cwd } : row)
const chosen = (rows: typeof mac) => projectThreads(rows, [], folderMap).paths(stored["rail.projectPins"]!, [])
assert.deepEqual(chosen(moved(1)), ["d:/work/one/shop"], "moving one Session cannot carry a project pin")
assert.deepEqual(chosen(moved(2)), [], "two competing projects are ambiguous")
assert.deepEqual(chosen(one.slice(1)), ["d:/work/one/shop"], "expiry of an older Session leaves corroboration")
assert.deepEqual(chosen(moved(1).slice(0, 1)), [], "a sole moved Session proves nothing")
assert.deepEqual(chosen([one[0]!, one[0]!]), [], "duplicate rows do not corroborate")
assert.deepEqual(chosen([one[0]!, one[1]!, ...moved(1).slice(0, 1)]), [], "a Thread filed under both folders does not count")
assert.deepEqual(chosen(one.map((row) => ({ ...row, cwd: "/checkout" }))), ["/checkout"])
assert.equal(projectThreads(one, [], () => "/main").folder(evidence(0)), "/main")
assert.equal(readPreference("rail.projectPins", [uuid(0)]), undefined)
assert.equal(readPreference("rail.hiddenProjects", [uuid(0) + "." + uuid(0)]), undefined)
assert.equal(readPreference("rail.projectSlots", Array(120).fill(evidence(0))), undefined)
writes.length = 0
applyPreferences(stored)
threadsStore.set({ threads: siblings([windows[0]!, windows[2]!]) })
assert.deepEqual(writes, [], "a partial list never rewrites the account")
placeProject("d:/work/one/shop", "d:/work/docs", ["d:/work/docs", "d:/work/one/shop"])
assert.deepEqual(writes, [["rail.projectSlots", [evidence(1), evidence(0), ":"]]], "a filtered drag preserves the unseen slot")
threadsStore.set({ threads: siblings(windows) })
assert.deepEqual(painted({ "rail.projectSlots": prefsStore.get().railProjectSlots }), ["d:/work/two/shop", "d:/work/one/shop", "d:/work/docs"])
revealWorkedProject("D:\\work\\docs")
assert.deepEqual(writes.at(-1), ["rail.hiddenProjects", []])
applyPreferences({})
assert.deepEqual([prefsStore.get().railProjectSlots, prefsStore.get().railHiddenProjects, prefsStore.get().railProjectPins], [[], [], []])
assert.equal(writes.length, 2)
const many = Array.from({ length: 5400 }, (_, i) => ({
  ...mac[0]!, sessionId: uuid(i), threadId: uuid(i + 6000), cwd: "/workspace/group-" + (i % 60),
}))
const keys = projectThreads(many, [], folderMap)
const sample = [6005, 6065, 6125, 6185, 6245].map(uuid).join(".")
assert.equal(keys.evidence("/workspace/group-5"), sample)
assert.equal(projectThreads(many.toReversed(), [], folderMap).evidence("/workspace/group-5"), sample)
assert.equal(writes.length, 2, "resolving the list makes no preference writes")
applyPreferences({ "rail.projectSlots": [], "rail.projectOrder": [paths[1]!, ":"] })
assert.deepEqual(projectOrderStore.get().order, [], "an empty portable order supersedes the old path list")
console.log("Two desktops with distinct roots, same-named projects and partial lists verified")
