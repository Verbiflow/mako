/** @jsxRuntime automatic */
/**
 * Settings › Accounts without a window: what each account row says and offers at its end (out until its reset, the
 * one in use's reset, another with room offered loudly once the one in use runs short, signed out, chosen and gone),
 * each harness's header state, the steps Set up all goes through, ↑↓ and Return along the rows, a key's models listed
 * before it's kept (and Anthropic's own header for its key), and the browser's and phone's rows from what a Mac says.
 */
import assert from "node:assert/strict"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { HarnessAccount } from "@mako/host/contracts/accounts"

const bridge: Partial<MakoBridge> = {}
Object.defineProperty(globalThis, "window", { value: { mako: bridge, dispatchEvent: () => true }, configurable: true })
const { renderToStaticMarkup } = await import("react-dom/server")
const { AccountRows } = await import("../src/components/settings/account-rows")
const { accountRowKeys, checkedModelsWords, harnessSlot, meterName, rowEnd, setUpSteps, webRowEnd } = await import("../src/lib/account-rows")
const { accounts, accountsStore } = await import("../src/state/accounts")
const { accountHealth } = await import("../src/lib/account-health")
const { listConnectionModels } = await import("@mako/host/harnesses/model-connections")

const now = Date.UTC(2026, 11, 8, 18, 0)
const hour = 3_600_000
const account = (name: string, extra: Partial<HarnessAccount> = {}) => ({ harness: "codex", name, email: `${name}@example.com`, active: false, source: "mako" as const, ...extra })
const base = { renewable: true, several: true, inUseShort: false, switching: false, renewing: false, now }

// The end of a row: one thing said or offered, from the account's health and whether it's the one new Threads use.
{
  const inUse = account("personal", { active: true })
  const out = accountHealth({ account: inUse, cooldowns: [{ reading: { state: "out", until: now + 3 * hour } }], now })
  assert.deepEqual(rowEnd({ ...base, account: inUse, health: out, usage: undefined }), { kind: "out", until: now + 3 * hour }, "out says until when, and offers nothing")
  const room = { status: "ok" as const, windows: [{ usedPercent: 20, windowMinutes: 300, resetsAt: now + 2 * hour }] }
  assert.deepEqual(rowEnd({ ...base, account: account("team"), health: { kind: "connected" }, usage: room, inUseShort: true }), { kind: "use", loud: true }, "another with room, while the one in use is out: the press worth making")
  assert.deepEqual(rowEnd({ ...base, account: account("team"), health: { kind: "connected" }, usage: room }), { kind: "use", loud: false }, "otherwise it waits for the pointer or the row's focus")
  assert.deepEqual(rowEnd({ ...base, account: account("personal", { active: true }), health: { kind: "connected" }, usage: room }), { kind: "resets", at: now + 2 * hour }, "the one in use says its tightest reset")
  assert.deepEqual(rowEnd({ ...base, account: account("work", { signedOut: true }), health: { kind: "signed-out" }, usage: undefined }), { kind: "sign-in-again" })
  assert.deepEqual(rowEnd({ ...base, renewable: false, account: account("work", { signedOut: true }), health: { kind: "signed-out" }, usage: undefined }), { kind: "signed-out" }, "a login Mako can't sign in again is only said")
  assert.deepEqual(rowEnd({ ...base, account: account("old", { active: true, missing: true }), health: { kind: "off" }, usage: undefined }), { kind: "choose" })
  assert.deepEqual(rowEnd({ ...base, several: false, account: account("only"), health: { kind: "connected" }, usage: undefined }), { kind: "quiet" }, "one account has nothing to switch to")
}

// Drawn: Codex out on the account in use, the other offered loudly; nothing switches until it's pressed.
{
  const selects: Array<[string, string | null]> = []
  bridge.selectAccount = async (harness, name) => void selects.push([harness, name])
  accountsStore.set({
    loadedAt: now,
    providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", nativeLogin: true }],
    accounts: [account("personal", { active: true }), account("team")],
    usage: { "codex:team": { status: "ok", plan: "business", windows: [{ usedPercent: 26, windowMinutes: 300, resetsAt: Date.now() + 2 * hour }] } },
    cooldowns: { "codex:personal": [{ reading: { state: "out", until: Date.now() + 3 * hour } }] },
  })
  const provider = accountsStore.get().providers[0]!
  const markup = renderToStaticMarkup(<AccountRows provider={provider} accounts={accountsStore.get().accounts} renewable />)
  assert.match(markup, /data-account-end="out"[\s\S]*Out until/, markup)
  assert.match(markup, /data-account-end="use"[\s\S]*bg-primary[^>]*>Use for new Threads</, "the account with room is the page's one filled button")
  assert.match(markup, /5h: 74% left/, "its meter says what's left, as every meter does")
  accountsStore.set({ usage: { "codex:team": { status: "missing-credentials" } } })
  const expired = renderToStaticMarkup(<AccountRows provider={provider} accounts={accountsStore.get().accounts} renewable />)
  assert.match(expired, /team@example.com[\s\S]*Sign in again/)
  assert.equal(expired.match(/data-account-end="sign-in-again"/g)?.length, 1)
  const check = renderToStaticMarkup(<AccountRows provider={provider} accounts={accountsStore.get().accounts} renewable={false} />)
  assert.match(check, /team@example.com[^]*Check sign-in here/)
  assert.doesNotMatch(check, />Signed out</)
  assert.deepEqual(selects, [], "nothing switches by itself")
}

// The header's one state or action, in the order that matters.
{
  const slot = (over: Partial<Parameters<typeof harnessSlot>[0]>) => harnessSlot({ notInstalled: false, signingIn: false, selectedMissing: false, needsSignIn: false, signedIn: true, ...over }).kind
  assert.equal(slot({ notInstalled: true, needsSignIn: true }), "none", "installing comes before signing in")
  assert.equal(slot({ signingIn: true, selectedMissing: true }), "signing-in")
  assert.equal(slot({ selectedMissing: true }), "choose")
  assert.equal(slot({ needsSignIn: true, signedIn: false }), "sign-in")
  assert.equal(slot({}), "ready")
}

// Set up all: each harness missing that Mako installs, and each with no account whose own sign-in Mako runs.
{
  const steps = setUpSteps({
    harnesses: ["claude", "codex", "devin", "opencode"],
    availability: { claude: true, codex: true, devin: false, opencode: true },
    updates: { devin: { provider: "devin", checkedAt: now, install: { label: "Install", command: "/bin/bash", args: [] } } },
    providers: [
      { provider: "claude", label: "Claude Code", mode: "selectable", loginCommand: "claude auth login", nativeLogin: true },
      { provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login", nativeLogin: true },
      { provider: "devin", label: "Devin", mode: "selectable", loginCommand: "devin auth login", nativeLogin: true },
      { provider: "opencode", label: "OpenCode", mode: "observed", loginCommand: "opencode auth login" },
    ],
    accounts: [{ harness: "claude", name: "default", active: true }],
  })
  assert.deepEqual(steps, [{ harness: "codex", install: false, signIn: true }, { harness: "devin", install: true, signIn: true }], "Claude is signed in and OpenCode signs in its own way")
}

// ↑ and ↓ move along every row of the page, Return uses the focused one, and nothing else is taken.
{
  const focused: string[] = []
  const rows = ["a", "b", "c"].map((id) => ({ id, focus: () => void focused.push(id), closest: () => root }))
  const root = { querySelectorAll: () => rows }
  const press = (row: (typeof rows)[number], key: string, use?: () => void) => {
    let prevented = false
    // SAFETY: accountRowKeys reads only these fields of the event and these methods of its rows and their root.
    accountRowKeys({ key, target: row, currentTarget: row, altKey: false, metaKey: false, ctrlKey: false, preventDefault: () => (prevented = true) } as never, use)
    return prevented
  }
  assert.equal(press(rows[0]!, "ArrowDown"), true)
  press(rows[2]!, "ArrowDown")
  press(rows[1]!, "ArrowUp")
  press(rows[1]!, "End")
  assert.deepEqual(focused, ["b", "c", "a", "c"], "down, held at the last, up, the end")
  let used = 0
  assert.equal(press(rows[1]!, "Enter", () => used++), true)
  assert.equal(press(rows[1]!, "Enter"), false, "a row with nothing to use lets Return go")
  assert.equal(press(rows[1]!, "x"), false)
  assert.equal(used, 1)
}

// Check access for a pasted key: the models it reaches, sent as its provider asks; nothing kept.
{
  const asked: Array<{ url: string; headers: Headers }> = []
  // SAFETY: listConnectionModels calls its request with a string URL and an init, and reads only the response's status and body.
  const request = (async (url: string, init: RequestInit) => {
    asked.push({ url, headers: new Headers(init.headers) })
    return new Response(JSON.stringify({ data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5" }, { id: "claude-haiku-5" }] }))
  }) as typeof fetch
  const listed = await listConnectionModels(request, "https://api.anthropic.com/v1", "sk-ant-fixture", undefined, "anthropic")
  assert.deepEqual(listed.models.map((model) => model.name ?? model.id), ["Claude Opus 5.5", "claude-haiku-5"])
  assert.equal(asked[0]!.url, "https://api.anthropic.com/v1/models")
  assert.deepEqual([asked[0]!.headers.get("x-api-key"), asked[0]!.headers.get("anthropic-version"), asked[0]!.headers.get("authorization")], ["sk-ant-fixture", "2023-06-01", null], "Anthropic's key in its own header, never as a bearer")
  await listConnectionModels(request, "https://api.x.ai/v1", "xai-fixture")
  assert.equal(asked[1]!.headers.get("authorization"), "Bearer xai-fixture")
  assert.equal(checkedModelsWords(listed.models, false), "Reaches 2 models: Claude Opus 5.5, claude-haiku-5")
  assert.equal(checkedModelsWords(Array.from({ length: 5 }, (_, at) => ({ id: `m-${at}` })), true), "Reaches 5+ models: m-0, m-1, m-2 and 2 more")
  assert.match(checkedModelsWords([], false), /reaches no models/)
}

// The target's catalog determines the available actions even when several labels are identical.
{
  const row = { name: "team", label: "team@example.com", active: true }
  assert.deepEqual(webRowEnd(row, true), { kind: "quiet" })
  assert.deepEqual(webRowEnd({ ...row, active: false }, true), { kind: "use" })
  assert.deepEqual(webRowEnd({ ...row, active: false }, false), { kind: "quiet" })
  assert.deepEqual(webRowEnd({ ...row, active: false, signedOut: true }, true), { kind: "signed-out" })
  assert.deepEqual([meterName({ windowMinutes: 300 }), meterName({ windowMinutes: 10_080 }), meterName({ windowMinutes: 10_080, scope: "Opus" })], ["5h", "Week", "Opus"])
}

// A focus read can arrive after a switch. A live meter can also beat its own earlier probe.
{
  const catalog = (name: string) => ({ providers: [], accounts: [{ ...account(name), active: true, dir: "" }] })
  const late = Promise.withResolvers<ReturnType<typeof catalog>>()
  const meter = Promise.withResolvers<Awaited<ReturnType<MakoBridge["accountUsage"]>>>()
  const cooldown = Promise.withResolvers<Awaited<ReturnType<MakoBridge["accountCooldowns"]>>>()
  bridge.accounts = () => late.promise
  bridge.accountUsage = () => meter.promise
  bridge.accountCooldowns = () => cooldown.promise
  const first = accounts.reload()
  bridge.accounts = async () => catalog("team")
  await accounts.reload()
  bridge.accountUsage = async () => ({ status: "unavailable" })
  bridge.accountCooldowns = async () => []
  await accounts.reload()
  accounts.observed("codex", "team", { status: "ok", windows: [] })
  late.resolve(catalog("personal"))
  meter.resolve({ status: "missing-credentials" })
  cooldown.resolve([{ reading: { state: "out", until: now + hour } }])
  await first
  assert.equal(accountsStore.get().accounts[0]?.name, "team")
  assert.equal(accountsStore.get().usage["codex:team"]?.status, "ok")
  assert.deepEqual(accountsStore.get().cooldowns["codex:team"], [])
}

// The spend event names only the harness. Its turn can have run on any pin.
{
  const listed = [account("personal", { active: true }), account("team")]
  const read: string[] = []
  bridge.accounts = async () => ({ providers: [], accounts: listed.map(entry => ({ ...entry, dir: "" })) })
  bridge.accountUsage = async (_, name) => {
    read.push(name)
    return { status: "ok", windows: [], readAt: 2 }
  }
  await accounts.reload()
  read.length = 0
  accounts.spent("codex")
  assert.deepEqual(read, ["personal", "team"])
  await Promise.resolve()
  accounts.observed("codex", "team", { status: "ok", windows: [], readAt: 1 })
  assert.deepEqual(accountsStore.get().usage["codex:team"], { status: "ok", windows: [], readAt: 2 }, "delayed live events cannot rewind the reading")
  bridge.accountUsage = async () => ({ status: "ok", windows: [], readAt: 3 })
  accounts.spent("codex", "team")
  accounts.observed("codex", "team", { status: "ok", windows: [], readAt: 1 })
  await Promise.resolve()
  assert.deepEqual(accountsStore.get().usage["codex:team"], { status: "ok", windows: [], readAt: 3 }, "rejecting an obsolete event must not cancel a newer probe")
  listed.pop()
  await accounts.reload()
  assert.equal(accountsStore.get().usage["codex:team"], undefined, "a withdrawn login leaves no reading for a later import")
  assert.equal(accountsStore.get().cooldowns["codex:team"], undefined)
  const expired = [{ state: "out", until: now }, { state: "checking", next: now }, { state: "throttled", next: now }] as const
  for (const reading of expired)
    assert.equal(accountHealth({ account: account("team"), cooldowns: [{ reading }], now }).kind, "connected")
}

console.log("Accounts page: each row's one end, the header's state, Set up all's steps, ↑↓ and Return, a key's models before it's kept, the web's rows")

// The named event and a peer login update touch only the affected row, even when a full list is late.
{
  const team = { ...account("team"), dir: "" }
  const other = { ...account("default", { active: true }), dir: "" }
  const peer = { ...other, harness: "grok" }
  const reads: string[] = []
  bridge.accounts = async () => ({ providers: [], accounts: [team, other, peer] })
  bridge.accountUsage = async (harness, name) => {
    reads.push(harness + ":" + name)
    return { status: "ok", windows: [], readAt: 10 }
  }
  await accounts.reload()
  reads.length = 0
  accounts.spent("codex", "team")
  assert.deepEqual(reads, ["codex:team"])
  await Promise.resolve()
  const before = performance.now()
  bridge.accountCooldowns = async () => [{ reading: { state: "out", until: Date.now() + hour } }]
  accounts.cooldownChanged("codex", "team")
  await Promise.resolve()
  assert.equal(accountsStore.get().cooldowns["codex:team"]?.[0]?.reading.state, "out")
  bridge.accountCooldowns = async () => []
  accounts.cooldownChanged("codex", "team")
  await Promise.resolve()
  assert.deepEqual(accountsStore.get().cooldowns["codex:team"], [])
  assert.equal(reads.length, 1)
  console.log("Refusal and room restored in ms", performance.now() - before, "without provider probes")
  const lagging = Promise.withResolvers<Awaited<ReturnType<MakoBridge["accounts"]>>>()
  bridge.accounts = () => lagging.promise
  const pending = accounts.reload()
  bridge.accounts = async (harness) => {
    assert.equal(harness, "codex")
    return { providers: [], accounts: [other, { ...team, identity: "replacement" }] }
  }
  reads.length = 0
  accounts.changed("codex", "team")
  assert.equal(accountsStore.get().usage["codex:team"], undefined)
  lagging.resolve({ providers: [], accounts: [team, other, peer] })
  await pending
  assert.equal(accountsStore.get().accounts.find(entry => entry.name === "team")?.identity, "replacement")
  assert.deepEqual(reads.sort(), ["codex:team", "grok:default"])
}

// A shared label doesn't make two logins interchangeable. A late read must not undo a withdrawal.
{
  const first = { ...account("team"), dir: "", portableIdentity: "first" }
  const second = { ...first, name: "other", portableIdentity: "second" }
  const good = { status: "ok" as const, windows: [], readAt: 42 }
  const late = Promise.withResolvers<typeof good>()
  bridge.accounts = async () => ({ providers: [], accounts: [first, second] })
  bridge.accountUsage = async (_, name) => name === first.name ? late.promise : good
  await accounts.reload()
  accounts.observed("codex", "team", good)
  accounts.spent("codex", "team")
  bridge.accounts = async () => ({ providers: [], accounts: [{ ...first, signedOut: true }, second] })
  const reads: string[] = []
  bridge.accountUsage = async (_, name) => {
    reads.push(name)
    return good
  }
  await accounts.reload()
  late.resolve(good)
  await late.promise
  accounts.observed("codex", "team", good)
  accounts.spent("codex", "team")
  assert.deepEqual(reads, ["other"])
  assert.equal(accountsStore.get().usage["codex:team"], undefined)
  assert.deepEqual(accountsStore.get().usage["codex:other"], good)
  bridge.accounts = async () => ({ providers: [], accounts: [{ ...second, portableIdentity: "third" }] })
  const published: unknown[] = []
  const stop = accountsStore.subscribe(() => {
    const state = accountsStore.get()
    if (state.accounts.some(entry => entry.portableIdentity === "third")) published.push(state.usage["codex:other"])
  })
  bridge.accountUsage = async () => { throw new Error("offline") }
  await accounts.reload()
  await Promise.resolve()
  stop()
  assert.equal(published[0], undefined, "the new login was never published with the old login's usage")
  assert.deepEqual(accountsStore.get().usage["codex:other"], { status: "error" })
}
