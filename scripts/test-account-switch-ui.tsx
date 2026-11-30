import assert from "node:assert/strict"
import { LimitContinueLine } from "../src/web-client/limit-wait"
import { renderToStaticMarkup } from "react-dom/server"
import { useAccountLimitNotice, useAccountSwitchNotice, limitContinueNotice } from "../src/components/composer/account-notice"
import { ProducedNotice } from "../src/components/composer/composer-notices"
import { accountReading, stopSwitches, waitText } from "../src/lib/account-switch"
import type { FinChoicesReading, RunOut } from "@mako/host/contracts/fin-tuning"
import { finDefaultsStore } from "@/state/fin-defaults"
import { accountsStore, type ProviderAccount } from "../src/state/accounts"
import { acpStore, type LiveAcpConversation } from "../src/state/acp-state"
import type { ExecutionContext } from "@mako/host/contracts/execution-context"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"

/**
 * Accounts switch globally and never stick to a session: what the line above
 * the composer says for each state, rendered from fixture stores.
 */

const accounts: ProviderAccount[] = [
  { harness: "codex", name: "default", email: "codex@example.com", active: false },
  { harness: "codex", name: "personal", email: "personal@work.dev", active: true, source: "mako" },
]

function context(name: string, principal: string, confirmation?: ExecutionContext["confirmation"]): ExecutionContext {
  return {
    transport: "fixture",
    runtime: { kind: "unavailable", reason: "fixture" },
    account: { kind: "configured", name, managed: name !== "default" },
    identity: { kind: "reported", principal, backend: "subscription", via: "fixture" },
    credential: { kind: "unavailable", reason: "fixture" },
    confirmation,
    service: { kind: "unavailable", reason: "fixture" },
    store: { kind: "unavailable", reason: "fixture" },
  }
}

function session(executionContext: ExecutionContext, change: Partial<LiveSessionState> = {}): LiveSessionState {
  return {
    id: "conversation", harness: "codex", cwd: "/repo", status: "ready", connection: "connected",
    modes: [], currentMode: null, configOptions: [], executionContext, ...change,
  }
}

function live(state: LiveSessionState, requests: LiveRequest[] = []): LiveAcpConversation {
  return {
    kind: "live", key: "conversation", draftKey: "conversation", harness: "codex", cwd: "/repo",
    session: state, requests, permission: null, sending: false, canceling: false,
    blocks: [], queued: [], hiddenUserPrompt: null, createdAt: 0, updatedAt: 0,
  }
}

const onDefault = context("default", "codex@example.com", { kind: "matches", principal: "codex@example.com" })
const onPersonal = context("personal", "personal@work.dev", { kind: "matches", principal: "personal@work.dev" })

assert.equal(accountReading(live(session(onPersonal)), accounts), null, "silent when the session runs as the selected account")
assert.deepEqual(accountReading(live(session(onDefault)), accounts), {
  kind: "pending", running: "codex@example.com", selected: "personal@work.dev",
}, "a session on the old account says the next message switches it")
assert.equal(accountReading(live(session(onDefault, { status: "closed" })), accounts), null)

const waiting: LiveRequest = {
  id: "held", text: "summarize", attachments: [], status: "queued",
  accountSwitch: { reason: "selection", waitingFor: "background" },
}
assert.deepEqual(accountReading(live(session(onDefault, { backgroundTasks: 1 }), [waiting]), accounts), {
  kind: "waiting", selected: "personal@work.dev", waitingFor: "background",
})
assert.equal(waitText("background"), "its background work finishes")
assert.ok(stopSwitches("background") && stopSwitches("subagents") && stopSwitches("turn"))
assert.ok(!stopSwitches("approval") && !stopSwitches("operation"), "Stop is offered only where it frees the session")

const wrong = context("personal", "someone@example.com", { kind: "differs", principal: "someone@example.com", expected: "personal@work.dev" })
assert.deepEqual(accountReading(live(session(wrong)), accounts), {
  kind: "differs", principal: "someone@example.com", expected: "personal@work.dev",
})
assert.equal(accountReading(live(session(wrong, { connection: "hibernated" })), accounts), null,
  "a retired session doesn't keep warning; its next launch is confirmed again")

const unverified = { ...onDefault, identity: { kind: "unavailable" as const, reason: "fixture" }, confirmation: { kind: "unavailable" as const, reason: "fixture" } }
assert.deepEqual(accountReading(live(session(unverified)), accounts), {
  kind: "pending", running: "codex@example.com", selected: "personal@work.dev",
}, "an unverifiable harness still names the account it launched with")

accountsStore.set({
  providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login" }],
  accounts,
  loadedAt: Date.now(),
})
function render(conversation: LiveAcpConversation): string {
  acpStore.set({ activeKey: conversation.key, conversations: { [conversation.key]: conversation } })
  return renderToStaticMarkup(<ProducedNotice use={useAccountSwitchNotice} />)
}
assert.equal(render(live(session(onPersonal))), "")
assert.match(render(live(session(onDefault))), /This session runs as codex@example\.com · your next message switches it to personal@work\.dev/)
assert.match(render(live(session(onDefault, { status: "running" }))), /This turn runs as codex@example\.com · the next message switches to personal@work\.dev/)
const held = render(live(session(onDefault, { backgroundTasks: 1 }), [waiting]))
assert.match(held, /Switches to personal@work\.dev when its background work finishes · your message is waiting/)
assert.match(held, />Stop and switch</)
assert.match(render(live(session(onDefault, { backgroundTasks: 1 }))),
  /Background work runs as codex@example\.com · a new message waits for it, then switches to personal@work\.dev/,
  "background work holds the old account until it finishes, so the line doesn't promise the next message switches")

// The session's account is being removed: the line says when it goes.
accountsStore.set({
  providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login" }],
  accounts: [
    { harness: "codex", name: "default", email: "codex@example.com", active: true },
    { harness: "codex", name: "personal", email: "personal@work.dev", active: false, source: "mako", removing: true },
  ],
  loadedAt: Date.now(),
})
assert.match(render(live(session(onPersonal, { status: "running" }))),
  /This turn runs as personal@work\.dev · Mako removes it when the turn ends; the next message uses codex@example\.com/)
assert.match(render(live(session(onPersonal, { backgroundTasks: 2 }))),
  /Background work runs as personal@work\.dev · Mako removes it when it finishes; a new message waits for it, then uses codex@example\.com/)
assert.match(render(live(session(onPersonal))), /This session runs as personal@work\.dev · your next message switches it to codex@example\.com/)

const mismatch = render(live(session(wrong)))
assert.match(mismatch, /Codex is signed in as someone@example\.com, not personal@work\.dev · messages won’t send until that’s fixed/)
assert.match(mismatch, />Settings</)
assert.match(mismatch, /data-notice-tone="caution"/)

// At a plan limit the host offers another account; the line names both limits and switches only on a click.
{
  const resetsAt = Date.now() + 3_600_000
  const weekly = (usedPercent: number) => ({ usedPercent, windowMinutes: 7 * 24 * 60, resetsAt })
  accountsStore.set({
    providers: [{ provider: "codex", label: "Codex", mode: "selectable", loginCommand: "codex login" }],
    accounts: [
      { harness: "codex", name: "default", email: "codex@example.com", active: true },
      { harness: "codex", name: "personal", email: "personal@work.dev", active: false, source: "mako" },
    ],
    loadedAt: Date.now(),
    limitOffers: { codex: { harness: "codex", because: "near-limit", from: { name: "default", email: "codex@example.com", window: weekly(96) }, to: { name: "personal", email: "personal@work.dev", window: weekly(12) } } },
  })
  const limit = (conversation: LiveAcpConversation) => {
    acpStore.set({ activeKey: conversation.key, conversations: { [conversation.key]: conversation } })
    return renderToStaticMarkup(<ProducedNotice use={useAccountLimitNotice} />)
  }
  const near = limit(live(session(onDefault)))
  assert.match(near, /data-account-limit="near-limit"/)
  assert.match(near, /codex@example\.com is at 96% of its weekly limit · personal@work\.dev is at 12%/)
  assert.match(near, /title="Every Codex session switches to personal@work\.dev"[^>]*>Switch to personal@work\.dev</)
  assert.match(near, />Not now</)
  // One account near its limit: warned, with nothing to press but Not now.
  const offered = accountsStore.get().limitOffers.codex!
  const { to: _to, ...sole } = offered
  accountsStore.set({ limitOffers: { codex: sole } })
  const switched = (onRunOut: RunOut | undefined) => {
    // SAFETY: the notice reads `onRunOut` alone of the reading.
    finDefaultsStore.set({ reading: onRunOut === undefined ? undefined : ({ onRunOut } as FinChoicesReading) })
    return limit(live(session(onDefault)))
  }
  const alone = switched("continue")
  assert.match(alone, /codex@example\.com is at 96% of its weekly limit · When it runs out, work goes on with your next harness/)
  assert.match(switched("wait"), /codex@example\.com is at 96% of its weekly limit · When it runs out, work waits until it resets/, "wait: it doesn't go on")
  assert.match(switched("ask"), /When it runs out, Mako asks you/, "ask: the person decides")
  assert.doesNotMatch(switched(undefined), /When it runs out/, "the switch unread: it says neither")
  // The warning ends with its limit: once the account's window resets or its reading has room, it goes by itself.
  accountsStore.set({ usage: { "codex:default": { status: "ok", windows: [weekly(96)] } } })
  assert.match(switched("continue"), /is at 96% of its weekly limit/, "a reading still near the limit keeps it")
  accountsStore.set({ usage: { "codex:default": { status: "ok", windows: [{ ...weekly(96), resetsAt: Date.now() - 1_000 }] } } })
  assert.equal(switched("continue"), "", "the window reset: gone without Not now")
  accountsStore.set({ usage: { "codex:default": { status: "ok", windows: [weekly(40)] } } })
  assert.equal(switched("continue"), "", "a fresher reading under the near line: gone")
  accountsStore.set({ usage: {}, limitOffers: { codex: { ...sole, from: { ...sole.from, window: { ...weekly(96), resetsAt: Date.now() - 1_000 } } } } })
  assert.equal(switched("continue"), "", "with no reading, the offer's own window's reset ends it")
  accountsStore.set({ limitOffers: { codex: sole } })
  const at = Date.now() + 3_600_000
  const card = limitContinueNotice({ harness: "claude", to: "Codex", at, resets: true, busy: false, go: () => {} })
  assert.match(card.title, /^Sends at /, "the status names the automatic reset send")
  assert.deepEqual(card.actions?.map((action) => [action.label, action.primary]), [["Use Codex now", true]], "one optional action, not another Resume or dismissal")
  const aloneWait = limitContinueNotice({ harness: "claude", at, resets: true, busy: false, go: () => {} })
  assert.equal(aloneWait.title, card.title)
  assert.deepEqual(aloneWait.actions, [], "no invented alternative when every step is at its limit")
  const phone = renderToStaticMarkup(<LimitContinueLine offer={{ harness: "claude", to: "Codex", at, resets: true, busy: false, go: () => {} }} />)
  assert.match(phone, /Sends at /)
  assert.match(phone, /Use Codex now/)
  assert.equal((phone.match(/<button/g) ?? []).length, 1)
  assert.doesNotMatch(phone, /Resume|Not now|can take this|web-ask/)
  const noOther = renderToStaticMarkup(<LimitContinueLine offer={{ harness: "claude", at, resets: true, busy: false, go: () => {} }} />)
  assert.doesNotMatch(noOther, /<button|undefined|Use /)
  const unknownReset = limitContinueNotice({ harness: "claude", at, resets: false, busy: false, go: () => {} })
  assert.match(unknownReset.title, /^Tries again at /, "an unknown reset is a retry time, not a promise that quota lifts")
  assert.doesNotMatch(alone, /Switch to/)
  accountsStore.set({ limitOffers: { codex: offered } })
  accountsStore.set((state) => ({ limitOffers: { codex: { ...state.limitOffers.codex!, because: "refused" } } }))
  assert.match(limit(live(session(onDefault))), /Codex stopped the last turn on codex@example\.com&#x27;s limits · personal@work\.dev is at 12%/)
  accountsStore.set({ usage: { "codex:default": { status: "ok", windows: [weekly(40)] } } })
  assert.match(limit(live(session(onDefault))), /Codex stopped the last turn/, "a refusal stands whatever the reading says")
  accountsStore.set({ usage: {} })
  accountsStore.set((state) => ({ accounts: state.accounts.map((account) => ({ ...account, active: account.name === "personal" })) }))
  assert.equal(limit(live(session(onDefault))), "", "gone once the account in use isn't the one the offer is about")
  accountsStore.set({ limitOffers: {} })
}

console.log("Account switching: silent when matched; pending, background-held, being-removed, waiting (Stop only where it frees the session) and wrong-identity lines render; retired sessions stop warning; an account with room is offered at a limit and the offer goes once switched")
