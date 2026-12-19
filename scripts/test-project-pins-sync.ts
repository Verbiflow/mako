import assert from "node:assert/strict"
import type { PreferenceName, PreferenceSnapshot, PreferenceValue } from "@mako/host/contracts/preferences"
import { portableProjectName } from "@mako/host/contracts/project-identity"

/**
 * A project's pin, hide and place follow the person between devices by the project's repository (`project-names.ts`,
 * `@mako/host/contracts/project-identity`), whatever folder it was cloned into and however few Threads it has; a project with no such
 * name stays on the device and the person is told. A host's refusal of a setting's save puts back what the host holds
 * and says why (`account-preferences.ts`).
 */

const writes: Array<[PreferenceName, PreferenceValue<PreferenceName>]> = []
const remotes = new Map<string, string | null>()
let snapshot: PreferenceSnapshot = {}
let refuse: string | undefined
const saved = new Map<string, string>()
const warnings: string[] = []
const warn = console.warn
console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "))
Object.assign(globalThis, {
  localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) },
  window: {
    location: { search: "" },
    addEventListener() {},
    removeEventListener() {},
    mako: {
      preferences: async () => snapshot,
      setPreference: async (name: PreferenceName, value: PreferenceValue<PreferenceName>) => {
        if (refuse) throw new Error(`Error invoking remote method 'mako:preference-set': Error: ${name} wasn't saved: ${refuse}.`)
        writes.push([name, value])
        snapshot = { ...snapshot, [name]: value }
      },
      folderRemote: async (folder: string) => remotes.get(folder) ?? null,
      // As the host answers (`ProjectIdentities`): a repository's folder by its remote.
      projectIdentities: async (folders: string[]) => Object.fromEntries(folders.map((folder) => [folder, portableProjectName(remotes.get(folder) ?? "") ?? null])),
    },
  },
})

const { projectNameToken } = await import("@mako/host/contracts/rail-choices")
const { readPreference } = await import("@mako/host/contracts/preferences")
const { applyPreferences, loadPreferences } = await import("@/state/account-preferences")
const { prefsStore, setPref } = await import("@/state/prefs")
const { threadsStore } = await import("@/state/thread-store")
const { learnProjectNames, projectNamesStore } = await import("@/state/project-names")
const { currentProjects, setProjectHidden, togglePinnedProject } = await import("@/state/rail-projects")

// A repository's name is the same however each device's remote spells it; one only this device reaches has none.
for (const remote of ["git@github.com:Acme/Shop.git", "https://github.com/acme/shop", "ssh://git@github.com:22/acme/shop.git"]) {
  assert.equal(portableProjectName(remote), "github.com/acme/shop", remote)
}
assert.equal(portableProjectName("https://gitlab.example.com/group/sub/app.git"), "gitlab.example.com/group/sub/app")
assert.equal(portableProjectName("https://someone@example.com/Acme/Shop.git/"), "example.com/acme/shop", "the sign-in in a remote is no part of its name")
for (const remote of ["/Users/someone/repos/shop.git", "C:\\repos\\shop", "file:///srv/shop.git", "http://127.0.0.1:9418/shop", "http://localhost/shop", "", "C:/repos/shop"]) {
  assert.equal(portableProjectName(remote), undefined, remote)
}
const token = await projectNameToken("github.com/acme/shop")
assert.equal(token, await projectNameToken("github.com/acme/shop"), "the same on every device")
assert.notEqual(token, await projectNameToken("github.com/acme/api"))
assert.deepEqual(readPreference("rail.projectPins", [token]), [token], "a list every build reads, the ones before this too")

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
/** One Thread, as a new project has: too few to know the project by its Threads. */
const device = (folder: string, n: number) => [{ harness: "codex", nativeId: String(n), path: `${folder}/.sessions/${n}`, cwd: folder, threadId: uuid(n), sessionId: uuid(n + 100) }]
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

// The first device: a clone of acme/shop, and a folder with no remote.
const mac = "/Users/someone/code/shop"
const scratchFolder = "/Users/someone/scratch"
remotes.set(mac, "git@github.com:acme/shop.git")
await loadPreferences()
applyPreferences({ localScope: "account" })
threadsStore.set({ threads: [...device(mac, 1), ...device(scratchFolder, 2)] })
learnProjectNames([mac, scratchFolder])
await settle()
assert.equal(projectNamesStore.get().tokens.get(mac), token)

togglePinnedProject(mac)
setProjectHidden(mac, true)
await Promise.resolve()
assert.deepEqual(Object.fromEntries(writes), { "rail.projectPins": [token], "rail.hiddenProjects": [token] }, "the account keeps the project by its repository, never a path")
assert.deepEqual(prefsStore.get().pinnedProjects, [], "nothing kept on this device only")

// A folder with no remote stays on this device, and says so.
writes.length = 0
togglePinnedProject(scratchFolder)
await Promise.resolve()
assert.deepEqual(writes, [])
assert.deepEqual(prefsStore.get().pinnedProjects, [scratchFolder])
assert.ok(warnings.some((line) => line.includes("a project choice stays on this device") && line.includes("no Git remote")), "said, not silent")

// The second device: the same repository cloned elsewhere, with Threads of its own.
const windows = "D:/work/shop"
remotes.set(windows, "https://github.com/acme/shop")
threadsStore.set({ threads: device(windows, 7) })
applyPreferences({ localScope: "account", "rail.projectPins": [token], "rail.hiddenProjects": [token] })
learnProjectNames([windows])
await settle()
const projects = currentProjects()
assert.deepEqual(projects.paths(prefsStore.get().railProjectPins, []), [windows], "pinned here too")
assert.deepEqual(projects.paths(prefsStore.get().railHiddenProjects, []), [windows], "and hidden")

// A pin kept on a device only before its name was known moves to the account once it is.
const later = "/Users/someone/code/api"
writes.length = 0
threadsStore.set({ threads: device(later, 9) })
setPref("pinnedProjects", [later])
remotes.set(later, "git@github.com:acme/api.git")
learnProjectNames([later])
await settle()
assert.deepEqual(prefsStore.get().pinnedProjects, [], "no longer this device's only")
assert.deepEqual(writes.at(-1), ["rail.projectPins", [await projectNameToken("github.com/acme/api"), token]])

// A save the host refuses goes back to what the host holds, and the person hears why.
writes.length = 0
snapshot = { ...snapshot, localScope: "account", keybindings: { "palette.open": "mod+k" } }
applyPreferences(snapshot)
refuse = "It's 17.2 KB, and one setting holds at most 16 KB"
setPref("keybindings", { "palette.open": "mod+p" })
await settle()
assert.deepEqual(prefsStore.get().keybindings, { "palette.open": "mod+k" }, "the refused value doesn't stay on screen")
assert.ok(warnings.some((line) => line.includes("a preference wasn't saved") && line.includes("keybindings")))
refuse = undefined
setPref("keybindings", { "palette.open": "mod+j" })
await settle()
assert.deepEqual(writes.at(-1), ["keybindings", { "palette.open": "mod+j" }], "the next edit is sent as usual")

console.warn = warn
console.log("Project pins and hides follow the repository between devices, a folder without one says it stays here, and a refused save is put back")
