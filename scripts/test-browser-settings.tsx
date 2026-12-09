/** @jsxRuntime automatic */
/**
 * Browser use and Computer use in Settings › Tools, with no window: only Chromium browsers reached through the
 * extension are offered (not Mako's own desk, not a direct connection), each by its product and profile; a choice
 * saves without connecting; Set up prepares the extension's folder; enabling, turning off and its states each in one
 * line; and a Linux desktop's own asks under Computer use, each saying one thing with its one action.
 */
import assert from "node:assert/strict"
import type { BrowserControlStatus, MakoComputerPermissions } from "@/lib/types"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"

const bridge: Partial<MakoBridge> = {}
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
const { renderToStaticMarkup } = await import("react-dom/server")
const { BrowserConnections } = await import("../src/components/settings/browser-connections")
const { ComputerUse } = await import("../src/components/settings/mcp-section")
const { mcp, mcpStore } = await import("../src/state/mcp")

function text(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([,.;:])/g, "$1").trim()
}
const browsers = () => renderToStaticMarkup(<BrowserConnections />)
const status = (markup: string) => text(markup.match(/role="status"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "")
const radios = (markup: string) => [...markup.matchAll(/<input type="radio"[^>]*>/g)].map(([input]) => ({ value: input.match(/value="([^"]+)"/)?.[1], checked: input.includes('checked=""') }))
const checked = (markup: string) => radios(markup).filter((radio) => radio.checked).map((radio) => radio.value)

const profiles: BrowserControlStatus[] = [
  { id: "mako", name: "Mako (this app)", kind: "desk", connection: { status: "disconnected" } },
  { id: "aside", name: "Aside · Work", product: "Aside", profileName: "Work", kind: "chromium", transport: "extension", preferred: true, guidance: "Aside selection popup", connection: { status: "connected", generation: "fixture" } },
  { id: "chrome", name: "Chrome · Ana", product: "Chrome", kind: "chromium", transport: "extension", connection: { status: "setup-required" } },
  { id: "direct", name: "Aside — direct connection", product: "Aside", kind: "chromium", transport: "direct", connection: { status: "disconnected" } },
]
let held = profiles
const connects: string[] = []
Object.assign(bridge, {
  preferBrowser: async (id: string | null) => (held = held.map((browser) => ({ ...browser, preferred: browser.id === id }))),
  connectBrowser: async (id: string) => {
    connects.push(`connect:${id}`)
    return (held = held.map((browser) => (browser.id === id ? { ...browser, connection: { status: "connected" as const, generation: "fixture" } } : browser)))
  },
  disconnectBrowser: async (id: string) => {
    connects.push(`disconnect:${id}`)
    return (held = held.map((browser) => (browser.id === id ? { ...browser, connection: { status: "disconnected" as const } } : browser)))
  },
  prepareBrowserExtension: async () => ({ directory: "/Users/example/.mako/browser-extension-package", extensionId: "fixture" }),
})
mcpStore.set({ browsers: profiles, status: "ready", permissions: { supported: true, persistentAcrossUpdates: false, accessibility: true, screenRecording: "granted" } })

// What's offered: the extension's Chromium browsers alone, the chosen one checked, named by product and profile.
{
  const markup = browsers()
  assert.deepEqual(radios(markup).map((radio) => radio.value), ["aside", "chrome"], "not Mako's own desk, not a direct connection")
  assert.deepEqual(checked(markup), ["aside"])
  const words = text(markup)
  assert.ok(words.includes("Work"), "the profile is named")
  assert.equal(words.includes("Unnamed profile"), false)
  assert.equal(words.includes("unsigned build"), false)
  assert.equal(status(markup), "Ready for browser tasks")
  assert.equal(markup.includes("activity-orb"), false, "nothing turns while it's ready")
  assert.match(markup, /aria-expanded="false"[^>]*aria-controls/, "Aside's setup instructions are folded away")
  assert.ok(words.includes("Turn off access"))
  assert.ok(text(renderToStaticMarkup(<ComputerUse />)).includes("Mako can read the screen"))
}

// An older saved name carries the generated profile suffix: the row names the product alone.
{
  mcpStore.set({ browsers: [{ id: "old", name: "Chrome profile 3de14b", kind: "chromium", transport: "extension", preferred: true, connection: { status: "disconnected" } }] })
  const words = text(browsers())
  assert.equal(words.includes("3de14b"), false, words)
  assert.ok(words.includes("Chrome"))
  mcpStore.set({ browsers: profiles })
}

// Getting ready: the mark turns beside it.
{
  mcpStore.set({ browsers: profiles.map((browser) => (browser.id === "aside" ? { ...browser, connection: { status: "connecting" } } : browser)) })
  const markup = browsers()
  assert.ok(markup.includes("activity-orb"), "the mark shows while it gets ready")
  assert.equal(status(markup), "Getting ready…")
  assert.ok(text(markup).includes("Cancel"))
  mcpStore.set({ browsers: profiles })
}

// Choosing Chrome saves the choice and connects nothing; its line says what to open, and Set up prepares the folder.
{
  await mcp.preferBrowser("chrome")
  assert.deepEqual(connects, [], "a preference doesn't connect")
  let markup = browsers()
  assert.deepEqual(checked(markup), ["chrome"])
  assert.equal(status(markup), "Open Chrome with the Mako Browser extension enabled.")
  assert.ok(text(markup).includes("Set up"))
  await mcp.prepareBrowser()
  markup = browsers()
  assert.match(markup, /aria-label="Browser extension folder"[^>]*value="\/Users\/example\/\.mako\/browser-extension-package"/)
  assert.ok(text(markup).includes("Add the Mako Browser extension in Chrome"))
  assert.equal(status(markup), "Open Chrome with the Mako Browser extension enabled.", "still not connected")
}

// Chrome, set up but off: Enable browser use connects it, Turn off access takes it away again.
{
  held = held.map((browser) => (browser.id === "chrome" ? { ...browser, profileName: "Ana", connection: { status: "disconnected" } } : browser))
  mcpStore.set({ browserSetup: undefined, browsers: held })
  assert.ok(text(browsers()).includes("Enable browser use"))
  await mcp.connectBrowser("chrome")
  assert.equal(status(browsers()), "Ready for browser tasks")
  assert.ok(text(browsers()).includes("Turn off access"))
  await mcp.disconnectBrowser("chrome")
  assert.equal(status(browsers()), "Not connected")
  assert.deepEqual(connects, ["connect:chrome", "disconnect:chrome"])
}

// No choice: none checked, and the line asks for one. No browser at all: what to do.
{
  await mcp.preferBrowser(null)
  assert.deepEqual(checked(browsers()), [])
  assert.equal(status(browsers()), "Choose a browser for new tasks.")
  mcpStore.set({ browsers: [] })
  assert.ok(text(browsers()).includes("No Chromium browsers found. Install a Chromium browser, then refresh."))
}

// A Linux desktop's own asks under Computer use: each state says one thing and offers its one action.
{
  type Desktop = NonNullable<MakoComputerPermissions["desktop"]>
  const linux = (desktop: Desktop, pending: boolean): MakoComputerPermissions => ({ supported: true, persistentAcrossUpdates: true, accessibility: true, screenRecording: pending ? "not-determined" : "granted", desktop })
  const rows = () => [...renderToStaticMarkup(<ComputerUse />).matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map(([, row]) => ({
    title: text(row!.match(/<h4[^>]*>([\s\S]*?)<\/h4>/)?.[1] ?? ""),
    text: text(row!.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""),
    buttons: [...row!.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map(([, label]) => text(label!)),
    status: [...row!.matchAll(/<span[^>]*>([^<]+)<\/span>/g)].map(([, label]) => label!),
  }))
  const section = () => renderToStaticMarkup(<ComputerUse />).match(/<section aria-label="Computer use"[\s\S]*?<\/section>/)?.[0] ?? ""

  assert.equal(renderToStaticMarkup(<ComputerUse />).includes('aria-label="This desktop"'), false, "no desktop rows where the desktop asks for nothing")
  // KDE: allow window capture, then take it away again.
  const asked: string[] = []
  bridge.requestComputerPermissions = async () => (asked.push("allow"), linux([{ id: "kwin-window-capture", state: "granted" }], false))
  bridge.revokeComputerPermissions = async () => (asked.push("remove"), linux([{ id: "kwin-window-capture", state: "needed" }], true))
  mcpStore.set({ permissions: linux([{ id: "kwin-window-capture", state: "needed" }], true) })
  assert.deepEqual(rows(), [{ title: "Window capture", text: "Lets Mako capture the windows it controls, through KWin.", buttons: ["Allow window capture"], status: [] }])
  assert.ok(text(section()).includes("This desktop needs one step from you."))
  assert.equal(section().includes("<button"), false, "the row holds the one action")
  await mcp.requestComputerPermissions()
  assert.deepEqual(rows(), [{ title: "Window capture", text: "Mako captures the windows it controls, through KWin.", buttons: ["Remove"], status: ["Allowed"] }])
  assert.ok(text(section()).includes("Mako can read the screen"))
  await mcp.revokeComputerPermissions()
  assert.deepEqual(rows()[0]?.buttons, ["Allow window capture"])
  assert.deepEqual(asked, ["allow", "remove"])
  // Plasma 5 has nothing to grant for input: the row says what changes it, with no button.
  mcpStore.set({ permissions: linux([{ id: "kwin-window-capture", state: "granted" }, { id: "pointer-input", state: "unavailable" }], false) })
  assert.deepEqual(rows()[1], { title: "Clicks and typing", text: "Upgrade to KDE Plasma 6.1 or later for these. Mako can still read windows and use app actions.", buttons: [], status: [] })
  // GNOME: install the helper, log out and back in, installed.
  bridge.requestComputerPermissions = async () => linux([{ id: "gnome-shell-helper", state: "restart" }], true)
  mcpStore.set({ permissions: linux([{ id: "gnome-shell-helper", state: "needed" }], true) })
  assert.deepEqual(rows(), [{ title: "Shell helper", text: "GNOME needs Mako's Shell helper: an extension that lets Mako list your windows, bring one to the front, take its picture and show Mako's pointer. It answers only Mako.", buttons: ["Install helper"], status: [] }])
  await mcp.requestComputerPermissions()
  assert.deepEqual(rows(), [{ title: "Shell helper", text: "Log out and back in once to finish.", buttons: ["Uninstall"], status: [] }])
  mcpStore.set({ permissions: linux([{ id: "gnome-shell-helper", state: "granted" }], false) })
  assert.deepEqual(rows(), [{ title: "Shell helper", text: "An extension that lets Mako list your windows, bring one to the front, take its picture and show Mako's pointer. It answers only Mako.", buttons: ["Uninstall"], status: ["Installed"] }])
  // GNOME with user extensions turned off: its own step, with its one action; and what Mako won't do, with why.
  mcpStore.set({ permissions: linux([{ id: "gnome-shell-helper", state: "extensions-off" }], true) })
  assert.deepEqual(rows(), [{ title: "Shell helper", text: "GNOME has user extensions turned off.", buttons: ["Turn on user extensions"], status: [] }])
  await mcp.requestComputerPermissions()
  assert.equal(rows()[0]?.text, "Log out and back in once to finish.")
  mcpStore.set({ permissions: linux([{ id: "kwin-window-capture", state: "blocked", reason: "driver-path" }], true) })
  assert.deepEqual(rows(), [{ title: "Window capture", text: "Mako's driver is at a path with a space or an unusual character, which this can't be made out to. Reinstall Mako at a plain path.", buttons: [], status: [] }])
  mcpStore.set({ permissions: linux([{ id: "gnome-shell-helper", state: "blocked", reason: "extension-list" }], true) })
  assert.deepEqual(rows(), [{ title: "Shell helper", text: "GNOME's extension list holds an entry Mako won't rewrite. Install GNOME's gnome-extensions tool, then install the helper.", buttons: ["Install helper"], status: [] }])
}

console.log("Browser settings: the extension's Chromium browsers, a choice that connects nothing, setup, on and off, and a Linux desktop's asks")
