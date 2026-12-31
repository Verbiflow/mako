/** @jsxRuntime automatic */
/**
 * Settings › Accounts, rendered from fixture stores with no window: each harness's row (one list, its
 * installation's version and update beside its sign-in, a path only under Details), a missing harness installed from
 * its row or from the line above the composer (the version Mako tested, the command it runs, a failure with Try again,
 * then its sign-in), a key refused in place, a browser sign-in, a version that couldn't be read, and Antigravity's other
 * kinds of account (Gemini Enterprise at one click, Agent Platform's own fields, its credentials checked with no page).
 */
import assert from "node:assert/strict"
import type { HarnessUpdateInfo, HarnessUpdates } from "@mako/host/contracts/harness-updates"
import type { AccountKindInfo } from "@mako/host/contracts/accounts"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"

const settingsAsked: string[] = []
const bridge: Partial<MakoBridge> = {}
Object.defineProperty(globalThis, "window", {
  value: { mako: bridge, dispatchEvent: (event: CustomEvent<string>) => (settingsAsked.push(event.detail), true) },
  configurable: true,
})
const { renderToStaticMarkup } = await import("react-dom/server")
const { ProviderTable } = await import("../src/components/settings/provider-table")
const { InstallRow } = await import("../src/components/settings/harness-updates")
const { SignInCard } = await import("../src/components/settings/provider-accounts")
const { ProducedNotice } = await import("../src/components/composer/composer-notices")
const { useHarnessInstallNotice } = await import("../src/components/composer/harness-install-notice")
const { installHarness, installPicked } = await import("../src/state/harness-install")
const { missingHarness, pickerInstallWord } = await import("../src/lib/harness-install")
const { providerStore, providers } = await import("../src/state/providers")
const { accountsStore, accounts } = await import("../src/state/accounts")
const { providerConnectionsStore, providerConnections } = await import("../src/state/provider-connections")
const { threadsStore } = await import("../src/state/thread-store")
const { openAccountRow, accountRowOpened } = await import("../src/state/account-row")
const { fixtureHarnesses } = await import("../src/dev/harness-fixtures")
const { kindFieldLabel, kindMissing, kindStartValues } = await import("../src/lib/account-kind-form")
const { ANTIGRAVITY_KINDS } = await import("@mako/host/harnesses/antigravity/account-kinds")

threadsStore.set({ descriptors: fixtureHarnesses })
// Reading again is the host's: here the stores hold what it said.
providers.loadAll = async () => {}
providers.loadStatus = async () => {}
providers.refreshAccount = async () => {}
accounts.reload = async () => {}
providerConnections.reload = async () => {}

/** The text a reader gets: tags gone, entities read, spaces folded. */
function text(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([,.;:])/g, "$1").trim()
}

/** One harness's block of the list, its markup alone: up to the next harness's block. */
function row(markup: string, name: string): string {
  const start = markup.indexOf(`role="listitem" aria-label="${name}" id="account-`)
  assert.ok(start >= 0, `${name} has a block`)
  const next = markup.indexOf('id="account-', start + `role="listitem" aria-label="${name}" id="account-`.length)
  return markup.slice(start, next < 0 ? undefined : next)
}

const DEVIN_INSTALL = { label: "Install", command: "/bin/bash", args: ["-o", "pipefail", "-c", "curl -fsSL https://static.devin.ai/cli/3000.14.30821/setup.sh | bash"] }
const claudeReading: HarnessUpdateInfo = { installed: "2.1.266", latest: "2.1.266", binary: "/Users/developer/.local/bin/claude", channel: "self" }
const versions: HarnessUpdates = {
  claude: claudeReading,
  codex: { installed: "0.154.0", latest: "0.155.0", binary: "/Users/developer/.bun/bin/codex", channel: "bun", update: { label: "Update with bun", command: "bun", args: ["add", "-g", "@openai/codex@latest"] } },
  grok: { installed: "1.0.34", latest: "1.0.41", binary: "/Users/developer/.grok/bin/grok", channel: "self", update: { label: "Update Grok", command: "grok", args: ["update"] } },
  cursor: { installed: "2026.09.12-fd3934a", binary: "/Applications/Cursor.app/Contents/Resources/cursor-agent", channel: "app", managedBy: "Cursor.app" },
  opencode: { provider: "opencode", label: "OpenCode", primary: true, installed: "2.0.1", latest: "2.0.2", binary: "/Users/developer/.opencode/bin/opencode", channel: "self", update: { label: "Update", command: "/Users/developer/.opencode/bin/opencode", args: ["upgrade", "2.0.2"] } },
  devin: { provider: "devin", checkedAt: Date.now(), install: DEVIN_INSTALL, installs: "3000.14.30821" },
}
providerStore.set({ availability: { claude: true, codex: true, cursor: true, opencode: true, grok: true, devin: false }, runtimeUpdates: versions })
accountsStore.set({
  loadedAt: Date.now(),
  providers: [
    { provider: "claude", label: "Claude Code", mode: "selectable", loginCommand: "claude auth login", nativeLogin: true },
    { provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", nativeLogin: true },
    { provider: "opencode", label: "OpenCode", mode: "observed", loginCommand: "opencode auth login" },
    { provider: "devin", label: "Devin", mode: "selectable", loginCommand: "devin auth login", nativeLogin: true },
  ],
  accounts: [
    { harness: "claude", name: "work", email: "developer@example.com", active: true },
    { harness: "codex", name: "default", email: "developer@example.com", active: true },
    { harness: "opencode", name: "anthropic", providerId: "anthropic", authType: "api", source: "model-provider", active: false },
    { harness: "opencode", name: "openai", email: "developer@example.com", providerId: "openai", authType: "oauth", source: "model-provider", active: false },
  ],
})
const cursor = { provider: "cursor", label: "Cursor", description: "Sign in to run Cursor agents in Mako.", state: { status: "signed-out" as const }, secureStorage: true, keyUrl: "https://cursor.com/dashboard" }
const grok = { provider: "grok", label: "Grok", description: "Sign in with Grok in your browser.", state: { status: "signed-out" as const }, secureStorage: false, actions: ["sign-in-browser" as const, "sign-out" as const] }
providerConnectionsStore.set({ loadedAt: Date.now(), connections: [cursor, grok] })

const AGENTS = [
  { id: "claude", name: "Claude Code", how: "CLI" },
  { id: "codex", name: "Codex", how: "CLI" },
  { id: "cursor", name: "Cursor", how: "SDK" },
  { id: "opencode", name: "OpenCode", how: "CLI" },
  { id: "grok", name: "Grok", how: "CLI" },
  { id: "devin", name: "Devin", how: "CLI" },
]
const table = () => renderToStaticMarkup(<ProviderTable harnesses={AGENTS} availability={providerStore.get().availability} />)
/** The list with `harness`'s row asked open, as Usage's meters and Your models open it. */
function opened(harness: string): string {
  openAccountRow(harness)
  try {
    return table()
  } finally {
    accountRowOpened()
  }
}

// The list: one, every harness a row, its installation's version beside it; no separate versions table.
{
  const markup = table()
  assert.equal(markup.match(/role="list" aria-label="Agent connections"/g)?.length, 1, "one list of agents")
  const words = text(markup)
  assert.ok(words.includes("2.0.1"), "OpenCode's version is on its row")
  assert.equal(words.includes("Runtime versions"), false, "no versions table apart from the rows")
  assert.equal(words.includes("1.18.31"), false)
  assert.equal(words.includes("supports OpenCode v2 only"), false)
  assert.match(row(markup, "OpenCode"), /aria-label="Update OpenCode"/, "the update beside OpenCode is OpenCode's own")
}

// OpenCode's row opens on its logins: the CLI's command, nothing of the installation's paths.
{
  const opencode = text(row(opened("opencode"), "OpenCode"))
  assert.ok(opencode.includes("opencode auth login"), opencode)
  assert.equal(opencode.includes("/Users/developer/.opencode/bin/opencode"), false, "a path is a detail")
  assert.equal(opencode.includes("Other installations"), false)
}

// Updating OpenCode asks for its installation alone; a failure says why and keeps the version it has.
{
  const asked: string[] = []
  bridge.runHarnessUpdate = async (id) => {
    asked.push(id)
    return { ...providerStore.get().runtimeUpdates![id]!, result: { at: Date.now(), outcome: "failed", message: "Download interrupted. Retry when connected." } }
  }
  await providers.runRuntimeUpdate("opencode")
  assert.deepEqual(asked, ["opencode"])
  const opencode = text(row(table(), "OpenCode"))
  assert.ok(opencode.includes("Download interrupted"), opencode)
  assert.ok(opencode.includes("2.0.1"), "the version it has stays")
  assert.ok(opencode.includes("Retry"), "and its button tries again")
}

// Cursor: a key refused says so in place, beside the field it was typed in.
{
  bridge.providerConnectionAction = async (_provider, action) => {
    if (action.kind === "sign-in-key") throw new Error("This key was refused. Check the key and try again.")
    return cursor
  }
  assert.equal(await providerConnections.act("cursor", { kind: "sign-in-key", apiKey: "fixture-key" }), false)
  assert.deepEqual(providerConnectionsStore.get().failures.cursor, { action: "sign-in-key", message: "This key was refused. Check the key and try again." })
  const cursorRow = row(opened("cursor"), "Cursor")
  assert.match(cursorRow, /role="alert"[^>]*>[^<]*This key was refused/, "the refusal is said in the row")
  providerConnections.dismissFailure("cursor")
}

// Grok signs in only in the browser: its row offers that alone, says it's waiting, then names the CLI's login.
{
  const before = row(table(), "Grok")
  assert.match(text(before), /Sign in/, "a browser-only connection offers Sign in on its row")
  let land: (() => void) | undefined
  bridge.providerConnectionAction = (provider) => new Promise((resolve) => {
    land = () => resolve({ ...grok, provider, state: { status: "signed-in", source: "cli" } })
  })
  const signing = providerConnections.act("grok", { kind: "sign-in-browser" })
  const waiting = text(row(opened("grok"), "Grok"))
  assert.ok(waiting.includes("Complete sign-in in your browser"), waiting)
  land!()
  assert.equal(await signing, true)
  const signedIn = text(row(opened("grok"), "Grok"))
  assert.ok(signedIn.includes("using Grok’s CLI login"), signedIn)
  assert.equal(signedIn.includes("Paste API key"), false, "no key where the connection takes none")
  assert.equal(signedIn.includes("system key store is unavailable"), false, "nor a warning about storing one")
}

// Devin isn't installed: its row installs the version Mako tested, with the command shown first, and no sign-in yet.
{
  const devin = text(row(table(), "Devin"))
  assert.ok(devin.includes("Not installed"), devin)
  assert.equal(/>Sign in</.test(row(table(), "Devin")), false, "signing in waits until it's installed")
  assert.ok(devin.includes("Installs 3000.14.30821, the version Mako is tested with"), devin)
  assert.ok(devin.includes("curl -fsSL https://static.devin.ai/cli/3000.14.30821/setup.sh | bash"), devin)
  // The row says what the host's reading says, wherever the install was started.
  const installing = renderToStaticMarkup(<InstallRow runtimeId="devin" name="Devin" info={{ ...versions.devin!, phase: "installing" }} onInstalled={() => {}} />)
  assert.match(installing, /aria-label="Devin installation" aria-busy="true"/)
  const failed = text(renderToStaticMarkup(<InstallRow runtimeId="devin" name="Devin" info={{ ...versions.devin!, result: { at: Date.now(), outcome: "failed", message: "The download didn't get through. Check the connection." } }} onInstalled={() => {}} />))
  assert.ok(failed.includes("The install didn't finish: The download didn't get through. Check the connection."), failed)
  assert.ok(failed.includes("Retry"))
}

// The line above the composer on a harness not installed: Install, working from the press, a failure with Try again,
// then the harness's sign-in, which opens its row in Settings.
{
  const line = () => renderToStaticMarkup(<ProducedNotice use={useHarnessInstallNotice} />)
  const step = (markup: string) => markup.match(/data-harness-install-step="([^"]+)"/)?.[1]
  assert.equal(step(line()), undefined, "nothing is said while the composer's harness is installed")
  threadsStore.set({ composerHarness: "devin" })
  assert.equal(step(line()), "install")
  assert.equal(text(line()), "Devin isn't installed · installs 3000.14.30821, the version Mako is tested with Install")
  providerStore.set({ runtimeUpdates: { ...versions, devin: { ...versions.devin!, download: "removed" } } })
  assert.match(text(line()), /Reinstall$/)
  assert.match(text(row(table(), "Devin")), /Reinstall/)
  assert.equal(pickerInstallWord(missingHarness(providerStore.get().runtimeUpdates, "devin")!), "Reinstall")
  providerStore.set({ runtimeUpdates: versions })
  const runs: string[] = []
  let answer: ((info: HarnessUpdateInfo) => void) | undefined
  bridge.runHarnessInstall = (id) => {
    runs.push(id)
    return new Promise((resolve) => { answer = resolve })
  }
  // The harness picker's row: Install, one click picks Devin and installs it, the pick standing while it installs.
  assert.equal(pickerInstallWord(missingHarness(providerStore.get().runtimeUpdates, "devin")!), "Install")
  threadsStore.set({ composerHarness: "claude" })
  const first = installPicked("devin")
  assert.equal(threadsStore.get().composerHarness, "devin", "the picker's pick stands while its harness installs")
  assert.equal(pickerInstallWord(missingHarness(providerStore.get().runtimeUpdates, "devin")!), "Installing…")
  assert.equal(step(line()), "installing", "the line shows the install working from the press, before the host says so")
  assert.equal(text(line()), "Installing Devin… · 3000.14.30821")
  assert.match(text(row(table(), "Devin")), /Installing Devin…/, "and so does its Settings row")
  answer!({ ...versions.devin!, result: { at: Date.now(), outcome: "failed", message: "The download didn't get through. Check the connection." } })
  await first
  assert.equal(pickerInstallWord(missingHarness(providerStore.get().runtimeUpdates, "devin")!), "Retry install")
  assert.equal(step(line()), "failed")
  assert.equal(text(line()), "Devin wasn't installed · The download didn't get through. Check the connection. Try again")
  const devinFailed = text(row(table(), "Devin"))
  assert.ok(devinFailed.includes("The install didn't finish: The download didn't get through. Check the connection."), devinFailed)
  // Try again lands it: the row reads it installed, and the line's next step is signing in, in Mako.
  const again = installHarness("devin")
  answer!({ provider: "devin", binary: "/Users/developer/.local/bin/devin", installed: "3000.14.30821", channel: "self", checkedAt: Date.now(), result: { at: Date.now(), outcome: "installed", to: "3000.14.30821" } })
  providerStore.set({ availability: { ...providerStore.get().availability, devin: true } })
  assert.equal((await again).result?.outcome, "installed")
  assert.deepEqual(runs, ["devin", "devin"])
  assert.equal(step(line()), "sign-in")
  assert.equal(text(line()), "Devin is installed · sign in to use it Sign in")
  const installed = row(opened("devin"), "Devin")
  assert.ok(text(installed).includes("3000.14.30821"), text(installed))
  assert.equal(text(installed).includes("The install didn't finish"), false)
  assert.ok(text(installed).includes("Not signed in"), "installed, its header says it isn't signed in")
  assert.match(installed, /data-harness-slot="sign-in"[^>]*>Sign in</, "and offers its sign-in where its state goes")
}

// A version that couldn't be read says so plainly, the executable's words left in the host log; reading again shows
// it working, and the path waits under Details.
{
  providerStore.set({ runtimeUpdates: { ...providerStore.get().runtimeUpdates, claude: { binary: claudeReading.binary, channel: claudeReading.channel, checkedAt: Date.now(), error: "claude --version exited with 1" } } })
  const unread = text(row(table(), "Claude Code"))
  assert.ok(unread.includes("Couldn’t read the installed version"), unread)
  assert.equal(unread.includes("exited with"), false, "the executable's words stay in the host log")
  assert.match(row(table(), "Claude Code"), /aria-label="Check again Claude Code"/)
  providerStore.set({ runtimeUpdates: { ...providerStore.get().runtimeUpdates, claude: { ...providerStore.get().runtimeUpdates!.claude!, phase: "checking" } } })
  assert.ok(text(row(table(), "Claude Code")).includes("Checking…"))
  providerStore.set({ runtimeUpdates: { ...providerStore.get().runtimeUpdates, claude: { ...claudeReading, checkedAt: Date.now() } } })
  const read = text(row(table(), "Claude Code"))
  assert.match(row(table(), "Claude Code"), /aria-label="Claude Code version">2\.1\.266</, read)
  assert.equal(read.includes("Couldn’t read"), false)
  const claudeOpen = row(opened("claude"), "Claude Code")
  assert.equal(text(claudeOpen).includes("/Users/developer/.local/bin/claude"), false, "the path waits under Details")
  assert.equal(claudeOpen.includes('aria-label="Loading usage"'), false, "usage not read yet draws no placeholder")
  assert.match(claudeOpen, /aria-label="Show Claude Code details"/, "the installation's details are a press away")
}

// Antigravity's other kinds of account: each way in sits beside its Google sign-in and an API key; Agent Platform asks
// only for its own fields, its location starting at global, Sign in held until the project is typed.
{
  const enterprise = ANTIGRAVITY_KINDS.find((kind) => kind.id === "enterprise")!
  const platform = ANTIGRAVITY_KINDS.find((kind) => kind.id === "agent-platform")!
  accountsStore.set({
    providers: [...accountsStore.get().providers, { provider: "antigravity", label: "Antigravity", mode: "selectable", loginCommand: "agy acp --login", apiKey: true, nativeLogin: true, kinds: ANTIGRAVITY_KINDS }],
  })
  // Every way in is in view on the block, nothing to open first: its own sign-in in the header, the rest under it.
  const open = text(renderToStaticMarkup(<ProviderTable harnesses={[{ id: "antigravity", name: "Antigravity", how: "ACP" }]} availability={{ antigravity: true }} />))
  for (const way of ["Sign in", "Sign in with Gemini Enterprise", "Use Agent Platform", "Use an API key"]) assert.ok(open.includes(way), `${way}: ${open}`)
  assert.deepEqual(enterprise.fields, [], "Gemini Enterprise asks nothing: one click")
  assert.deepEqual(platform.fields.map(kindFieldLabel), ["Google Cloud project ID", "Location", "Service account key (optional)"])
  const start = kindStartValues(platform)
  assert.equal(start.location, "global", "the location starts at global")
  assert.equal(kindMissing(platform, start), true, "nothing to sign in with yet")
  assert.equal(kindMissing(platform, { ...start, project: "my-project" }), false, "Sign in is offered once the project is typed")
  assert.equal(kindMissing(platform, { ...start, project: "  " }), true, "spaces aren't a project")
}

// Its sign-in card: Agent Platform checks the credentials with no page to open, adding or signing in again, and names
// the account; Gemini Enterprise offers Google's page.
{
  const platform: AccountKindInfo = ANTIGRAVITY_KINDS.find((kind) => kind.id === "agent-platform")!
  const enterprise: AccountKindInfo = ANTIGRAVITY_KINDS.find((kind) => kind.id === "enterprise")!
  const adding = text(renderToStaticMarkup(<SignInCard signIn={{ harness: "antigravity", phase: "starting", kind: { id: "agent-platform", fields: { project: "my-project", location: "global" } } }} label="Antigravity" kind={platform} />))
  assert.ok(adding.includes("Checking your Agent Platform credentials"), adding)
  assert.equal(adding.includes("Open sign-in page"), false, "no page to open")
  const again = text(renderToStaticMarkup(<SignInCard signIn={{ harness: "antigravity", phase: "starting", renew: "account-1" }} label="Antigravity" who="my-project · global" kind={platform} />))
  assert.ok(again.includes("Checking your Agent Platform credentials"), "signing it in again checks its credentials")
  assert.equal(again.includes("Continue in your browser"), false, "no browser to continue in")
  assert.equal(again.includes("Open sign-in page"), false, "and no page to open")
  assert.ok(again.includes("signing my-project · global in with them again"), again)
  const google = text(renderToStaticMarkup(<SignInCard signIn={{ harness: "antigravity", phase: "waiting", codeSent: false, kind: { id: "enterprise", fields: {} }, login: { id: "l-1", harness: "antigravity", url: "https://accounts.google.com/o/oauth2/auth", openPage: false } }} label="Antigravity" kind={enterprise} />))
  assert.ok(google.includes("Open sign-in page"), google)
  assert.ok(google.includes("Continue in your browser"), google)
}

assert.deepEqual(settingsAsked.filter((at) => !at.startsWith("agents#")), [], "every row asked for opened in Accounts")
console.log("Agent settings: one list, installs from a row or the composer's line through to sign-in, a key refused in place, Antigravity's kinds")
