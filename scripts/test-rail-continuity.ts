import assert from "node:assert/strict"
import type { PreferenceValues } from "@mako/host/contracts/preferences"

const writes: Array<[string, unknown]> = []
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
      setPreference: async (name: string, value: unknown) => { writes.push([name, value]) },
    },
  },
})

const { applyPreferences, loadPreferences } = await import("@/state/account-preferences")
const { prefsStore, setPref, setRailNav } = await import("@/state/prefs")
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
const { togglePinned } = await import("@/state/prefs")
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
