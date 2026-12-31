/** @jsxRuntime automatic */
/**
 * Gateways and local models (Settings › Accounts) and Add a connection, with no window: the list's rows on
 * the mock bridge's connections, the dialog's four groups and its search, what each provider's row says of its state, a
 * subscription served through OpenCode signing in with OpenCode's own login, a gateway's key checked, refused, kept and
 * added, and a row tested, turned off and on, and removed after one question (`model-connection-rows.ts`).
 */
import assert from "node:assert/strict"
import type { ReactNode } from "react"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"

const bridge: Partial<MakoBridge> = {}
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
const { renderToStaticMarkup: render } = await import("react-dom/server")
const { TooltipProvider } = await import("../src/components/ui/tooltip")
const renderToStaticMarkup = (node: ReactNode) => render(<TooltipProvider>{node}</TooltipProvider>)
const { MODEL_CONNECTION_PROVIDERS } = await import("@mako/host/contracts/model-connections")
const { mockModelConnections } = await import("../src/dev/mock-model-connections")
const { ModelsSection } = await import("../src/components/settings/models-section")
const { ProviderAccounts } = await import("../src/components/settings/provider-accounts")
const { providerStore, providerProfileKey, providers } = await import("../src/state/providers")
const { applyModelOrder } = await import("../src/state/model-order")
const { prefsStore } = await import("../src/state/prefs")
const { ModelConnections } = await import("../src/components/settings/model-connection-list")
const { ProviderRow, SubscriptionDetail } = await import("../src/components/settings/add-connection")
const { Dialog } = await import("../src/components/ui/dialog")
const { modelConnections, modelConnectionsStore } = await import("../src/state/model-connections")
const { accounts, accountsStore } = await import("../src/state/accounts")
const { threadsStore } = await import("../src/state/thread-store")
const { fixtureHarnesses } = await import("../src/dev/harness-fixtures")
const { connectionGroups, connectionLine, connectionSubmit, connectionTestWords, keepAllStep, keptWords, providerRowStatus, removeQuestion } = await import("../src/lib/model-connection-rows")

const fixture = mockModelConnections()
Object.assign(bridge, fixture)
const refreshes: string[] = []
bridge.harnessTuning = async (id) => {
  refreshes.push(id)
  const snapshot = await fixture.modelConnections()
  return {
    id, label: id, available: true, transport: "acp",
    models: snapshot.connections.filter((entry) => entry.serves.some(({ harness }) => harness === id))
      .flatMap((entry) => entry.models.map((model) => ({ id: entry.id + "/" + model.id, label: model.name ?? model.id, options: [] }))),
  }
}
threadsStore.set({ descriptors: fixtureHarnesses })
accountsStore.set({
  loadedAt: Date.now(),
  providers: [
    { provider: "claude", label: "Claude Code", mode: "selectable", loginCommand: "claude auth login", nativeLogin: true },
    { provider: "opencode", label: "OpenCode", mode: "observed", loginCommand: "opencode auth login" },
  ],
  accounts: [
    { harness: "claude", name: "work", email: "work@example.com", active: true, source: "mako" },
    { harness: "claude", name: "personal", email: "me@example.com", active: false, source: "mako" },
  ],
})

function text(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([,.;:])/g, "$1").trim()
}
const list = () => text(renderToStaticMarkup(<ModelConnections />))
const provider = (id: string) => MODEL_CONNECTION_PROVIDERS.find((entry) => entry.id === id)!

// The list: what the person kept, each saying what it serves; a plan's sign-ins are its agent's own row, never here.
await modelConnections.load()
{
  const words = list()
  assert.match(renderToStaticMarkup(<ModelConnections />), /View OpenRouter models/)
  assert.match(text(renderToStaticMarkup(<ProviderAccounts providerId="opencode" hint />)), /Add provider/)
  assert.doesNotMatch(text(renderToStaticMarkup(<ProviderAccounts providerId="claude" hint />)), /Add provider/)
  assert.ok(words.includes("Serves OpenCode: 42 models · openrouter.ai"), words)
  assert.ok(words.includes("Serves OpenCode: 3 models · localhost:11434"), words)
  assert.equal(/Serves Claude Code · /.test(words), false, "no subscription rows: Claude's accounts are its own row's")
  assert.equal(words.includes("GitHub Copilot"), false, "a subscription nobody signed in to has no row")
}

// The dialog: one searchable list in four groups, in order.
assert.deepEqual(connectionGroups("").map((group) => group.title), ["Subscriptions", "Gateways", "Local", "Custom endpoint"])
assert.deepEqual(connectionGroups("deep").map((group) => [group.title, group.rows.map((row) => row.name)]), [["Gateways", ["DeepInfra"]]], "search narrows to one row")
assert.deepEqual(connectionGroups("  DEEP ").flatMap((group) => group.rows.map((row) => row.id)), ["deepinfra"], "a search's case and spaces don't count")
assert.deepEqual(connectionGroups("nothing like it"), [], "nothing matches: the dialog says so")
assert.ok(connectionGroups("local").some((group) => group.title === "Local"), "a group's kind finds its rows")

// Each row's word on its state. Local servers found on their ports, a connected gateway, a plan's sign-ins.
await modelConnections.detectLocal()
{
  const row = (id: string) => text(renderToStaticMarkup(<ProviderRow provider={provider(id)} onPick={() => {}} />))
  assert.ok(row("ollama").includes("Connected"), row("ollama"))
  assert.ok(row("lmstudio").includes("Not running"), row("lmstudio"))
  assert.match(renderToStaticMarkup(<ProviderRow provider={provider("openrouter")} onPick={() => {}} />), /<button[^>]*disabled=""/, "a connected gateway can't be added twice")
  assert.ok(row("openrouter").includes("Connected"))
  assert.equal(row("claude"), "Claude Pro or Max, through Claude Code's own sign-in 2 accounts Add another")
  assert.deepEqual(providerRowStatus({ kind: "subscription" }, { signedIn: 0, addable: true, connected: false }), { status: undefined, action: "Sign in" })
  assert.deepEqual(providerRowStatus({ kind: "subscription" }, { signedIn: 1, addable: false, connected: false }), { status: "Signed in", action: undefined }, "a plan its harness signs in outside Mako offers no button")
  assert.deepEqual(providerRowStatus({ kind: "local" }, { signedIn: 0, addable: false, connected: false, local: { running: true, models: [1] } }), { action: undefined, status: "Running · 1 model" })
  assert.deepEqual(providerRowStatus({ kind: "gateway" }, { signedIn: 0, addable: false, connected: false }), { action: undefined, status: undefined })
}

// A subscription served through OpenCode signs in with OpenCode's own login.
{
  const copilot = text(renderToStaticMarkup(<Dialog open><SubscriptionDetail provider={provider("github-copilot")} onBack={() => {}} onClose={() => {}} /></Dialog>))
  assert.ok(copilot.includes("opencode auth login"), copilot)
  assert.ok(copilot.includes("GitHub Copilot signs in through OpenCode's own login"), copilot)
}

// A gateway: Check access waits for a key; a refused key says why; a check lists what it serves, all kept; Keep none
// leaves nothing to add; Keep all and Add puts its row in the list.
{
  const together = provider("together")
  const form = { checking: false, adding: false, check: null, kept: 0, needsKey: together.key === "required", hasKey: false, editableUrl: false, baseUrl: together.baseUrl ?? "" }
  assert.deepEqual(connectionSubmit(form), { label: "Check access", disabled: true }, "Check access waits for a key")
  assert.deepEqual(connectionSubmit({ ...form, hasKey: true }), { label: "Check access", disabled: false })
  assert.deepEqual(connectionSubmit({ ...form, hasKey: true, checking: true }), { label: "Checking access…", disabled: true })
  assert.deepEqual(connectionSubmit({ ...form, needsKey: false, editableUrl: true, baseUrl: " " }), { label: "Check access", disabled: true }, "a URL asked for waits too")
  await assert.rejects(modelConnections.check({ provider: "together", apiKey: "tgp-fake-refused" }), /The endpoint refused this key\./)
  const check = await modelConnections.check({ provider: "together", apiKey: "tgp-fake-key" })
  const ids = check.models.map((model) => model.id)
  let kept: Set<string> = new Set(ids)
  assert.deepEqual(keptWords(check, kept, ids, false), { count: "Keeps 8 of 8 models", toggle: "Keep none" })
  kept = keepAllStep(kept, ids)
  assert.deepEqual(keptWords(check, kept, ids, false), { count: "Keeps 0 of 8 models", toggle: "Keep all" })
  assert.deepEqual(connectionSubmit({ ...form, hasKey: true, check, kept: kept.size }), { label: "Add 0 models", disabled: true }, "nothing kept, nothing to add")
  kept = keepAllStep(kept, ids)
  assert.deepEqual(connectionSubmit({ ...form, hasKey: true, check, kept: kept.size }), { label: "Add 8 models", disabled: false })
  assert.deepEqual(connectionSubmit({ ...form, hasKey: true, check, kept: 1 }), { label: "Add 1 model", disabled: false })
  assert.equal(keptWords(check, kept, ids.slice(0, 2), true).toggle, "Keep none shown", "a filtered list's toggle is for what it shows")
  assert.deepEqual([...keepAllStep(new Set(ids.slice(0, 1)), ids.slice(0, 2))], ids.slice(0, 2), "Keep all shown adds what's shown")
  await providers.load("opencode", false, "project")
  refreshes.length = 0
  await modelConnections.add({ provider: "together", apiKey: "tgp-fake-key", models: check.models.filter((model) => kept.has(model.id)) })
  assert.deepEqual(refreshes, ["opencode"])
  const catalog = providerStore.get().contexts[providerProfileKey("opencode", "project")]
  assert.ok(catalog?.models.some(({ id }) => id.startsWith("together/")), "the composer gets the added models")
  assert.ok(list().includes("Serves OpenCode: 8 models · api.together.xyz"), list())
}

// A row: Test says what it reached, Turn off reads Off, Remove asks first and the row goes, Turn on serves again.
{
  await modelConnections.test("openrouter")
  const test = modelConnectionsStore.get().tests.openrouter!
  assert.ok(connectionTestWords(test).startsWith("Reachable: it lists 341 models."), connectionTestWords(test))
  assert.ok(list().includes(connectionTestWords(test)), "the row says it")
  assert.equal(connectionTestWords({ result: { listed: 3, missing: [] } }), "Reachable: it lists 3 models, every one you kept among them.")
  assert.equal(connectionTestWords({ result: { listed: 9, missing: ["a", "b"] } }), "Reachable: it lists 9 models. 2 models you kept are no longer listed.")
  assert.equal(connectionTestWords({ error: "That connection is gone." }), "That connection is gone.")
  await modelConnections.setEnabled("ollama", false)
  assert.ok(list().includes("Off · localhost:11434"), list())
  assert.match(renderToStaticMarkup(<ModelConnections />), /role="switch" aria-checked="false"[^>]*aria-label="Turn on Ollama"|aria-label="Turn on Ollama"[^>]*aria-checked="false"/)
  const together = modelConnectionsStore.get().snapshot!.connections.find((connection) => connection.id === "together")!
  assert.equal(removeQuestion(together), "Remove this connection and its key from this Mac?")
  assert.equal(removeQuestion({ credential: null }), "Remove this connection?", "with no key kept, there's none to name")
  await modelConnections.remove("together")
  assert.equal(list().includes("api.together.xyz"), false, "the removed row goes")
  await modelConnections.setEnabled("ollama", true)
  assert.ok(list().includes("Serves OpenCode: 3 models · localhost:11434"))
  modelConnections.dismissTest("openrouter")
  assert.equal(list().includes("Reachable"), false, "Dismiss takes the test's word away")
  assert.equal(connectionLine({ enabled: true, serves: [], baseUrl: "https://example.com" }, String), "No agents using this connection · example.com")
  assert.equal(connectionLine({ enabled: false, serves: [], baseUrl: "not a url" }, (harness) => harness), "Off · not a url")
}

assert.deepEqual(refreshes, Array(4).fill("opencode"), "add, disable, remove and enable each retire the old catalog")
assert.ok(!providerStore.get().profiles.opencode?.models.some(({ id }) => id.startsWith("together/")))

const current = await fixture.modelConnections()
const slow = Promise.withResolvers<typeof current>()
bridge.modelConnections = () => slow.promise
const earlier = modelConnections.load()
bridge.modelConnections = fixture.modelConnections
await modelConnections.load()
slow.resolve({ ...current, connections: [] })
await earlier
assert.equal(modelConnectionsStore.get().snapshot?.connections.length, 2, "a late empty read cannot replace the latest connections")

threadsStore.set({ descriptors: fixtureHarnesses.filter((entry) => entry.provider === "opencode") })
const profile = providerStore.get().profiles.opencode!
const models = () => text(renderToStaticMarkup(<ModelsSection />))
providerStore.set({ profiles: { opencode: { ...profile, available: false, models: [] } } })
assert.match(models(), /Sign in to an agent/)
providerStore.set({ profiles: { opencode: profile } })
applyModelOrder([{ harness: "opencode", model: "retired" }, { harness: "opencode" }])
assert.match(models(), /Automatic default/)
assert.match(models(), /No longer offered/)
prefsStore.set({ providerSettings: { opencode: { source: "saved", settings: { model: profile.models[0]!.id, options: {} } } } })
assert.match(models(), /Your default/)
assert.match(models(), /Pinned/)
providerStore.set({ profiles: { opencode: { ...profile, available: false, listingFailed: true, models: [] } } })
assert.match(models(), /Try again/)

// A provider with only named methods never offers the generic login. A late page cannot take over a retry.
{
  const kind = { id: "openai", fields: {} }
  accountsStore.set({ providers: [{ provider: "opencode", label: "OpenCode", mode: "selectable", loginCommand: "opencode auth login",
    kinds: [{ ...kind, action: "Sign in with ChatGPT", label: "ChatGPT", browser: true, fields: [] }] }] })
  const row = (id: string) => text(renderToStaticMarkup(<ProviderRow provider={provider(id)} onPick={() => {}} />))
  assert.match(row("chatgpt"), /Sign in$/)
  assert.match(row("github-copilot"), /Terminal$/)
  const first = Promise.withResolvers<Awaited<ReturnType<MakoBridge["startAccountKindLogin"]>>>()
  const retry = Promise.withResolvers<Awaited<ReturnType<MakoBridge["startAccountKindLogin"]>>>()
  const cancelled: string[] = []
  bridge.cancelAccountLogin = async id => { cancelled.push(id) }
  bridge.startAccountKindLogin = () => first.promise
  const before = accounts.signIn("opencode", undefined, kind)
  accounts.cancelSignIn()
  bridge.startAccountKindLogin = () => retry.promise
  const after = accounts.signIn("opencode", undefined, kind)
  first.resolve({ harness: "opencode", id: "old", openPage: false })
  await before
  assert.deepEqual(cancelled, ["old"])
  assert.equal(accountsStore.get().signIn?.phase, "starting")
  retry.reject(new Error("Access denied"))
  await after
  assert.equal(accountsStore.get().signIn?.phase, "failed")
  accounts.cancelSignIn()
}

console.log("Model connection rows, provider search, gateway changes, named sign-in and cancelled retries passed")
