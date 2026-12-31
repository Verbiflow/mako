import { HostFailureError } from "@mako/host/contracts/provider-failure"
import { heldTuning } from "@mako/host/conversations/limit-moves"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import "./test-approved-accounts.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resetWords, spentWindowName } from "@mako/host/contracts/account-usage"
import { hitWords, limitWindowName } from "@mako/host/contracts/limit-window"
import { episodeId, fallbackOrder, limitNoticeId, limitNoticeLine, limitNoticeWords, modelFamily, movedLine, sameReset, stepKey, type FallbackInput } from "@mako/host/contracts/fin-fallback"
import { FROM_AGENTS } from "@mako/host/conversations/agent-wakes"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { AccessTier } from "@mako/host/contracts/access"
import type { AgentCaller } from "@mako/host/contracts/agents"
import { AgentsWorld, type Script, type ScriptedEnd, type WorldAccount, type WorldOptions } from "./lib/agents-world.ts"

/**
 * When a Fin's harness account reaches its limit, the Fin goes on at the next
 * step of an order built from the person's own setup (`npm run
 * test:fin-fallback`): their other accounts of that harness, then the model
 * connections the harness's routes take for its model's family, then their
 * next harness, never above its access, never back to a place its turn ran
 * on. Covered: the order on a matrix of accounts, connections, harnesses,
 * access and the switch; and an engine run whose stub harness reports its
 * limit at a Fin's start and mid-turn, resumes the same session on the next
 * account, then hands off to the next harness, with the switch off leaving
 * today's behaviour. The engine's clock is fixed to a known instant and
 * advances only with the run, so every reset reads the same words.
 */

const label = (harness: string) => harness[0]!.toUpperCase() + harness.slice(1)
type Harness = FallbackInput["harnesses"][number]
/** One of the person's harnesses: fitting the Fin's access, signed in and with room unless `patch` says otherwise. */
function harness(name: string, patch: Partial<Harness> = {}): Harness {
  return { harness: name, fits: true, signedIn: true, spent: false, ...patch }
}

// ── The order, pure.
{
  const base: FallbackInput = {
    from: { harness: "claude", account: "personal", model: "claude-opus-5-5" },
    when: "start",
    on: true,
    accounts: [
      { name: "personal", label: "personal", active: true, spent: { until: 1 } },
      { name: "spent", label: "spent", active: false, spent: { until: null } },
      { name: "unread", label: "unread", active: false, unread: true },
      { name: "gone", label: "gone", active: false, unusable: true },
      { name: "work", label: "work", active: false },
      { name: "side", label: "side", active: false },
    ],
    connections: [
      { id: "router", name: "Router", enabled: true, accepted: true, models: [{ id: "openai/gpt-6", harnessModel: "mako-router/openai/gpt-6" }, { id: "anthropic/claude-opus-5", harnessModel: "mako-router/anthropic/claude-opus-5" }] },
      { id: "off", name: "Off", enabled: false, accepted: true, models: [{ id: "claude-opus-5", harnessModel: "mako-off/claude-opus-5" }] },
      { id: "elsewhere", name: "Elsewhere", enabled: true, accepted: false, models: [{ id: "claude-opus-5", harnessModel: "mako-elsewhere/claude-opus-5" }] },
    ],
    continuation: { kind: "resumes", via: "test" },
    harnesses: [harness("claude"), harness("cursor", { fits: false }), harness("grok", { spent: true }), harness("devin", { signedIn: false }), harness("codex"), harness("opencode")],
  }
  const keys = (input: FallbackInput) => fallbackOrder(input).map(stepKey)
  assert.deepEqual(keys(base), ["claude:work", "claude:side", "claude@router", "codex", "opencode"],
    "accounts with room in the person's order, then the connection that serves the family, then harnesses that fit, are signed in and have room")
  assert.deepEqual(fallbackOrder(base)[2], { why: "connection", harness: "claude", connection: "router", connectionName: "Router", model: "mako-router/anthropic/claude-opus-5" }, "a connection step names the model as the harness lists it")
  assert.deepEqual(keys({ ...base, from: { harness: "claude", account: "personal" } }), ["claude:work", "claude:side", "codex", "opencode"], "without a model, no connection serves its family")
  assert.deepEqual(keys({ ...base, from: { ...base.from, model: "gpt-6" } }), ["claude:work", "claude:side", "claude@router", "codex", "opencode"], "a gpt model's family on the connection")
  assert.deepEqual(keys({ ...base, from: { harness: "claude", model: "claude-opus-5-5" } }), ["claude:work", "claude:side", "claude@router", "codex", "opencode"], "the account in use is the active one when none is named")
  assert.deepEqual(keys({ ...base, when: "mid-run" }), keys(base), "mid-run on a harness that resumes under another account: the same order")
  assert.deepEqual(keys({ ...base, when: "mid-run", continuation: { kind: "handoff", reason: "test" } }), keys(base), "mid-run on one that hands the conversation to another account's session: its other accounts all the same")
  assert.deepEqual(keys({ ...base, when: "mid-run", continuation: undefined }), keys(base), "a harness that declares nothing is handed over too")
  assert.deepEqual(keys({ ...base, continuation: { kind: "unsupported", reason: "test" } }), ["claude@router", "codex", "opencode"], "a harness with no other account to go to: none of it is offered")
  assert.deepEqual(keys({ ...base, visited: ["claude:work", "codex"] }), ["claude:side", "claude@router", "opencode"], "never back to a place the turn ran on")
  assert.deepEqual(keys({ ...base, harnesses: base.harnesses.map((each) => ({ ...each, fits: each.harness === "claude" })) }), ["claude:work", "claude:side", "claude@router"], "no harness above the Fin's access")
  assert.deepEqual(keys({ ...base, on: false }), ["codex", "opencode"], "switch off at a start: today's next harness alone")
  assert.deepEqual(keys({ ...base, on: false, when: "mid-run" }), [], "switch off mid-run: nothing moves")
  assert.deepEqual(keys({ ...base, accounts: [], connections: [], harnesses: [harness("claude")] }), [], "nowhere to go")

  assert.equal(modelFamily("claude-opus-5-5"), "claude")
  assert.equal(modelFamily("anthropic/claude-sonnet-5"), "claude")
  assert.equal(modelFamily("sonnet"), "claude")
  assert.equal(modelFamily("gpt-6.1-sol"), "gpt")
  assert.equal(modelFamily("openai/o4-mini"), "gpt")
  assert.equal(modelFamily("grok-4.7-build"), "grok")
  assert.equal(modelFamily("composer-2.5"), undefined)

  const now = Date.UTC(2026, 10, 4, 20)
  const until = now + 2 * 3_600_000
  const at = resetWords(until, now)
  assert.equal(movedLine({ step: { why: "account", harness: "claude", account: "work", label: "work" }, from: { harness: "claude", account: "personal" }, until }, label, now), `Continued on work: you chose it when personal ran out, until ${at}`, "another account of the harness by the account alone, and who chose it")
  assert.equal(movedLine({ step: { why: "account", harness: "claude", account: "work", label: "work" }, from: { harness: "claude", account: "personal" }, until, window: "5-hour limit" }, label, now), "Continued on work: you chose it when personal hit its 5-hour limit", "the window, where its reading named it")
  assert.equal(movedLine({ step: { why: "connection", harness: "opencode", connection: "router", connectionName: "Router", model: "m" }, from: { harness: "opencode" } }, label, now), "Continued on Router on Opencode: you chose it when Opencode's account ran out")
  assert.equal(movedLine({ step: { why: "harness", harness: "codex" }, from: { harness: "claude", account: "work" }, until }, label, now), `Continued on Codex: you chose it when Claude (work) ran out, until ${at}`)
  // The window's name, the same on every surface: the composer's line says `hitWords` too.
  assert.deepEqual([300, 10_080, 1_440, 43_200].map((windowMinutes) => limitWindowName({ windowMinutes })), ["5-hour limit", "weekly limit", "daily limit", "monthly limit"])
  assert.equal(limitWindowName({ windowMinutes: 10_080, scope: "Opus" }), "Opus limit", "a model's own cap by its model")
  assert.equal(hitWords("personal", "weekly limit"), "personal hit its weekly limit")
  // The tree's notice reads as its row does: the account, until when, the window it hit, and what that did.
  const notice = (facts: Partial<Parameters<typeof limitNoticeWords>[0]>) => limitNoticeLine(limitNoticeWords({ harness: "claude", moved: [], stopped: 0, waiting: 0, ...facts }, label, now))
  assert.equal(notice({ account: "personal", until, window: "5-hour limit", paused: 3 }), `personal is out until ${at} · it hit its 5-hour limit · 3 Fins wait`)
  assert.equal(notice({ account: "personal", until, paused: 1 }), `personal is out until ${at} · 1 Fin waits`, "no window named, none said")
  assert.equal(notice({ until, window: "weekly limit", apex: "Codex", moved: ["Codex", "Codex", "Claude Code"], stopped: 1, waiting: 7 }), `Claude is out until ${at} · it hit its weekly limit · you continued this Thread and 2 Fins on Codex · you continued 1 Fin on Claude Code · 1 Fin has nowhere to go · 7 reports wait for the Threads that started them`, "a harness with no account by its own name")
  assert.equal(notice({ account: "personal" }), "personal is out", "no reset named")
  assert.equal(movedLine({ step: { why: "account", harness: "claude", account: "work", label: "work" }, from: { harness: "claude", account: "personal" }, until, window: "weekly limit" }, label, now), "Continued on work: you chose it when personal hit its weekly limit")
  assert.equal(movedLine({ step: { why: "harness", harness: "codex" }, from: { harness: "claude", account: "work" }, until, window: "Opus limit" }, label, now), "Continued on Codex: you chose it when Claude (work) hit its Opus limit")
  // Which window a reading names: the one whose reset is the wait's, else the account's own that frees it last; a
  // model's own cap only for that model.
  const reading = { status: "ok" as const, windows: [
    { usedPercent: 100, windowMinutes: 300, resetsAt: now + 3_600_000 },
    { usedPercent: 100, windowMinutes: 10_080, resetsAt: now + 3 * 86_400_000 },
    { usedPercent: 100, windowMinutes: 10_080, resetsAt: now + 86_400_000, scope: "Opus" },
  ] }
  assert.equal(spentWindowName(reading, now, now + 3_600_000), "5-hour limit", "the window whose reset the wait names")
  assert.equal(spentWindowName(reading, now), "weekly limit", "else the account's own that frees it last")
  assert.equal(spentWindowName(reading, now, now + 86_400_000, "claude-opus-5-5"), "Opus limit", "a model's cap for that model")
  assert.equal(spentWindowName({ status: "ok", windows: [reading.windows[2]!] }, now), undefined, "a model's cap stops no other model")
  assert.equal(spentWindowName({ status: "ok", windows: [{ ...reading.windows[0]!, usedPercent: 99 }] }, now), undefined, "nothing spent, nothing named")
  assert.equal(spentWindowName({ status: "ok", windows: [reading.windows[0]!] }, now + 3_600_000), undefined, "a window past its reset has room")
  console.log("order: accounts, connections, harnesses, access, visits and the switch")
}

// ── The engine, on a stub harness that reports its limit.
const root = mkdtempSync(join(tmpdir(), "mako-fin-fallback-"))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, done: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(10)
  }
}
const NOW = Date.now()
const began = performance.now()
// What the next reads of the clock say, ahead of the time itself.
const clockSays: number[] = []
const clock = () => clockSays.shift() ?? NOW + Math.round(performance.now() - began)
const RESET = NOW + 3 * 3_600_000
const LIMIT = "You've hit your usage limit"
/** Claude Code's own words on 2026-11-30, as its Fins stopped on them. */
const WEEKLY = "You've hit your weekly limit · resets Dec 1 at 1pm (America/Los_Angeles)"
/** Every harness signed in: its catalog lists a model. */
const CATALOGS = Object.fromEntries(["claude", "codex", "cursor", "grok", "opencode", "devin"].map((harness) => [harness, [{ id: `${harness}-model`, label: `${harness} model`, options: [] }]]))

interface Run {
  world: AgentsWorld
  apex: { conversation: string }
  caller: AgentCaller
  wakes: string[]
  fin: () => string
  finTurns: () => { harness: string; text: string }[]
}

/** An Apex on Claude with one Fin, "labels"; `fin` scripts the Fin's turns by their number. */
/** A Fin's scripted turn: its reply, after `end` says how a limit refused it, if one did. */
type FinScript = (turn: number, end: (how: ScriptedEnd) => void) => string | Promise<string>

/**
 * The person at the tree's notice: whenever it stands with Fins waiting, they press "Continue on" its first place for
 * all of them, as Settings' continue once did by itself. Mako moves nothing on its own (`docs/multiple-accounts.md`).
 */
function presser(world: AgentsWorld, apex: string): () => void {
  let on = true
  const pressed = new Set<string>()
  void (async () => {
    while (on) {
      await pause(25)
      if (!on) return
      try {
        const tree = world.store.journalPlacement(apex)?.thread
        const notice = tree ? world.store.limitNotice(tree) : undefined
        if (!notice) continue
        const places = await world.agents.limitMoves.limitPlaces(apex, notice.id)
        const waits = places?.waits?.filter((wait) => !pressed.has(wait.request)) ?? []
        const place = places?.places[0]?.place
        if (!on || !place || !waits.length) continue
        for (const wait of waits) pressed.add(wait.request)
        await world.agents.limitMoves.continueNext(apex, randomUUID(), { notice: notice.id, place, waits: waits.map(({ thread, request }) => ({ thread, request })) })
      } catch {
        // A world closing or restarting under the press: the next look reads it again.
      }
    }
  })()
  return () => { on = false }
}

async function run(name: string, options: Partial<WorldOptions> & { fin: FinScript; start?: { harness?: string; model?: string; account?: string }; apexOn?: string; apexAccess?: AccessTier; person?: false }): Promise<Run | { refused: string }> {
  const wakes: string[] = []
  let finConversation = ""
  let turns = 0
  const script: Script = (turn) => {
    if (turn.conversation === finConversation || turn.text.includes("You're fin:")) {
      turns += 1
      return options.fin(turns, (how) => turn.world.endWith(turn.conversation, how))
    }
    // An Apex that went with its tree hears them with the conversation handed over above them.
    if (turn.text.includes(FROM_AGENTS)) wakes.push(turn.text)
    return "ok"
  }
  const world = new AgentsWorld({ root: join(root, name), script, now: clock, catalogs: CATALOGS, order: ["claude", "cursor", "codex", "grok", "opencode", "devin"], ladders: { cursor: [{ id: "full", name: "Full", access: "full" }] }, ...options })
  const apex = await world.apex(options.apexOn ?? "claude", options.apexAccess ?? "auto")
  const started = await world.agents.start(apex.caller, { brief: { objective: "Label the snippets" }, name: "labels", clientKey: "labels", cwd: world.root, ...options.start })
  if ("refused" in started) {
    await world.close()
    return { refused: started.why }
  }
  finConversation = started.conversation!
  // Under wait the notice is quiet: nobody presses unless a section does.
  if (options.person !== false && options.runOut === undefined) {
    const stop = presser(world, apex.conversation)
    const close = world.close.bind(world)
    world.close = async () => { stop(); await close() }
  }
  return {
    world,
    apex,
    caller: apex.caller,
    wakes,
    fin: () => finConversation,
    finTurns: () => world.prompts.filter((prompt) => prompt.conversation === finConversation).map((prompt) => ({ harness: prompt.harness, text: prompt.text })),
  }
}

/** The person's accounts of a harness, in their order, each with room until a test spends it. */
const named = (...names: string[]): WorldAccount[] => names.map((name) => ({ name }))
const accounts = () => ({
  claude: named("personal", "work"),
  codex: named("default"),
  grok: named("default"),
  opencode: named("default"),
  devin: named("default"),
  cursor: named("default"),
})
const edgeOf = (r: Run) => r.world.store.edges().of(ThreadIdSchema.parse(r.world.agents.roster(r.apex.conversation)[0]!.child!.thread))!
const noted = (r: Run, label: string) => (r.world.live.snapshot(r.fin())?.blocks ?? []).some((block) => block.type === "event" && block.label === label)

{
  const refused: LiveRequest = { id: randomUUID(), status: "failed", text: "Work", attachments: [], tuning: { model: "A" } }
  const wait: LiveRequest = { ...refused, id: randomUUID(), status: "held", continues: { requestId: refused.id, auto: true, reason: "connection-lost" } }
  const canceled: LiveRequest = { ...refused, id: randomUUID(), status: "canceled", tuning: { model: "B" } }
  const requests = [refused, wait, canceled]
  assert.equal(heldTuning(requests, wait, "active")?.model, "A", "canceling B cannot grant A permission for B’s itinerary")
  assert.equal(heldTuning(requests, { ...wait, tuning: canceled.tuning }, "active"), undefined)
  assert.equal(heldTuning([wait, canceled], wait, "active"), undefined)
  assert.equal(heldTuning(requests, { ...wait, tuning: undefined }, "active")?.model, "A")
  assert.equal(heldTuning(requests, { ...wait, targetBindingId: "old" }, "active"), undefined)
}

function approvedLogins(held: ReturnType<typeof accounts>) {
  return [held.claude[0]!, held.claude[1]!, held.codex[0]!].map((row, index) => {
    row.portableIdentity = "abc"[index]!.repeat(64)
    const harness = index === 2 ? "codex" : "claude"
    return { harness, login: "login:" + row.portableIdentity, model: harness + "-model" }
  })
}

try {
  {
    const held = accounts()
    const [, replacement] = approvedLogins(held)
    let signedOut = true
    let enabled = false
    const r = await run("lost-login", {
      accounts: held, selected: { claude: "personal" }, person: false,
      start: { harness: "claude", account: "personal", model: "claude-model" },
      approval: () => ({ revision: "kept", accountRouting: enabled, interchangeable: [], fins: [] }),
      refusePromptWith: () => signedOut ? new HostFailureError("auth", "Signed out") : undefined,
      fin: () => "Done",
    })
    assert.ok(!("refused" in r))
    const hold = () => r.world.live.snapshot(r.fin())?.requests.find(row => row.signIn)?.signIn
    await until("a sign-in hold", () => !!hold())
    held.claude.shift()
    signedOut = false
    const recovery = { ...replacement!, hold: hold()!.id, at: hold()!.at }
    const move = (choice = recovery) => r.world.agents.limitMoves.switchAccount(r.fin(), randomUUID(), "work", choice)
    assert.equal(await move(), false, "off disables the shortcut")
    enabled = true
    assert.equal(await move({ ...recovery, model: "other" }), false)
    assert.equal(await move({ ...recovery, at: recovery.at - 1 }), false)
    assert.equal(await move({ ...recovery, login: "login:" + "d".repeat(64) }), false)
    assert.equal(r.finTurns().length, 0)
    assert.ok(await move())
    await until("the unsent message on the replacement", () => r.finTurns().length === 1)
    assert.equal(await move(), false, "a stale click cannot release the work twice")
    assert.equal(r.world.live.pinnedAccount(r.fin(), "claude"), "work")
    assert.equal(r.world.prompts.find(prompt => prompt.conversation === r.fin())?.settings?.model, "claude-model")
    assert.equal(hold(), undefined)
    await r.world.close()
    console.log("lost login: one explicit click sends the unsent message on the same model")
  }
  {
    const held = accounts()
    const choices = approvedLogins(held)
    const r = await run("model-routing-off", {
      accounts: held, selected: { claude: "personal" }, person: false,
      start: { harness: "claude", model: "claude-model" },
      approval: () => ({ revision: "paused", interchangeable: choices.slice(0, 2), fins: choices.slice(1), modelRouting: false }),
      fin: (turn, end) => {
        held.claude[turn - 1]!.spentUntil = RESET
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return ""
      },
    })
    assert.ok(!("refused" in r))
    await until("the second login to reach its limit", () => r.finTurns().length === 2 && !!r.world.live.held(r.fin())?.requests.some(row => row.status === "held"))
    await r.world.settle(200, 20_000, "ignore")
    assert.deepEqual(r.world.launches.filter(item => item.conversation === r.fin()).map(item => item.account), ["personal", "work"])
    await r.world.close()
  }
  // The account that ran out was removed. The selected login is still a different place to go.
  {
    const held = accounts()
    const r = await run("withdrawn", {
      accounts: held, selected: { claude: "work" }, person: false,
      start: { harness: "claude", account: "personal" },
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
        }
        return "Labels"
      },
    })
    assert.ok(!("refused" in r))
    const tree = r.world.store.journalPlacement(r.apex.conversation)!.thread
    await until("the pinned Fin’s notice", () => !!r.world.store.limitNotice(tree))
    const notice = r.world.store.limitNotice(tree)!.id
    held.claude.shift()
    const moves = r.world.agents.limitMoves
    const places = await moves.limitPlaces(r.apex.conversation, notice)
    assert.equal(places?.places[0]?.place, "claude:work")
    assert.equal(r.finTurns().length, 1)
    assert.ok(await moves.continueNext(r.apex.conversation, randomUUID(), { notice, place: "claude:work", waits: places!.waits! }))
    await until("the requested continuation", () => r.finTurns().length === 2)
    assert.deepEqual(r.world.launches.filter(launch => launch.conversation === r.fin()).map(launch => launch.account), ["personal", "work"])
    await r.world.close()
  }
  {
    const held = accounts()
    const choices = approvedLogins(held)
    const r = await run("approved", {
      accounts: held, selected: { claude: "personal" }, person: false,
      start: { harness: "claude", model: "claude-model" },
      approval: () => ({ revision: "approved", interchangeable: choices.slice(0, 2), fins: choices.slice(1) }),
      fin: (turn, end) => {
        if (turn <= 2) {
          held.claude[turn - 1]!.spentUntil = RESET
          if (turn === 2) delete held.claude[0]!.spentUntil
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
          return turn === 1 ? "" : "Partly done."
        }
        return "Complete."
      },
    })
    assert.ok(!("refused" in r))
    await until("approved continuation", () => r.finTurns().length === 3)
    assert.deepEqual(r.world.launches.filter(item => item.conversation === r.fin()).map(item => [item.harness, item.account]),
      [["claude", "personal"], ["claude", "work"], ["codex", "default"]])
    assert.equal(r.world.starts.filter(item => item.conversation === r.fin()).at(-1)?.tuning?.model, "codex-model")
    await r.world.settle(200, 20_000, "ignore")
    await r.world.restart()
    const control = r.world.live.snapshot(r.fin())?.control
    assert.equal(control?.bindings.find(binding => binding.id === control.activeBindingId)?.approvedLogin, choices[2]!.login)
    held.codex[0]!.portableIdentity = "d".repeat(64)
    r.world.live.submit(r.fin(), randomUUID(), "Check again.", [])
    await r.world.settle(200, 20_000, "ignore")
    assert.equal(r.finTurns().length, 3, "a replacement login gets no prompt after restart")
    await r.world.close()
    console.log("approved logins keep the exact model, then an unattended Fin goes forward once")
  }
  {
    const held = accounts()
    const choices = approvedLogins(held)
    const resolving = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const r = await run("replaced", {
      accounts: held, selected: { claude: "personal" }, person: false,
      start: { harness: "claude", model: "claude-model" },
      approval: () => ({ revision: "approved", interchangeable: [], fins: [choices[0]!, choices[2]!] }),
      resolvingLaunch: async (provider, account) => {
        if (provider !== "codex" || account !== "default") return
        resolving.resolve()
        await resume.promise
      },
      fin: (_, end) => {
        held.claude[0]!.spentUntil = RESET
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return ""
      },
    })
    assert.ok(!("refused" in r))
    await resolving.promise
    held.codex[0]!.portableIdentity = "d".repeat(64)
    resume.resolve()
    await r.world.settle(200, 20_000, "ignore")
    assert.equal(r.finTurns().length, 1)
    assert.equal(r.world.live.session(r.fin())?.harness, "claude")
    assert.ok(r.world.live.snapshot(r.fin())?.requests.some(row => row.status === "held"))
    await r.world.close()
    console.log("a CLI login replaced during model resolution keeps the original wait")
  }
  for (const scenario of ["approved", "account routing off", "target only", "ambiguous login", "revoked", "stop", "different model", "unsupported"] as const) {
    const held = accounts()
    const choices = approvedLogins(held)
    const interchangeable = choices.slice(scenario === "target only" ? 1 : 0, 2)
    if (scenario === "ambiguous login") held.claude.push({ ...held.claude[1]!, name: "duplicate" })
    let revision = "approved"
    let limited = false
    const world = new AgentsWorld({
      root: join(root, "top-" + scenario), now: clock, catalogs: CATALOGS, accounts: held, selected: { claude: "personal" },
      approval: () => ({ revision, accountRouting: scenario !== "account routing off", interchangeable, fins: choices.slice(0, 1).concat(choices.slice(2)) }),
      ...(scenario === "unsupported" && { continuation: { claude: { kind: "unsupported", reason: "fixture" } } }),
      readingAccounts: async (_harness, all) => {
        if (!all || !limited) return
        if (scenario === "revoked") revision = "revoked"
        if (scenario === "stop") world.live.stopHolds(apex.conversation)
      },
      script: turn => {
        if (limited) return "Finished."
        limited = true
        held.claude[0]!.spentUntil = RESET
        turn.world.endWith(turn.conversation, { limit: { resetsAt: RESET }, fail: LIMIT })
        return "Partial."
      },
    })
    const apex = await world.apex("claude", "auto", { model: scenario === "different model" ? "claude-similar" : "claude-model" })
    world.live.submit(apex.conversation, randomUUID(), "Label these.", [], { model: scenario === "different model" ? "claude-similar" : "claude-model" })
    await until("the first turn", () => limited)
    if (scenario === "approved") await until("the top-level Thread to continue", () => world.prompts.length === 2)
    await world.settle(200, 20_000, "ignore")
    assert.deepEqual(world.launches.map(launch => launch.account), scenario === "approved" ? ["personal", "work"] : ["personal"], scenario)
    assert.equal(world.prompts.length, scenario === "approved" ? 2 : 1, scenario)
    await world.close()
  }
  console.log("top-level moves require both logins, exact model, live approval and an unchanged wait")
  // At its start: the selected account is at its limit, so the Fin starts there anyway and waits, named or not, with a
  // model or not: Mako picks no other account or harness for it. Its tree's notice offers the person's click.
  for (const start of [{}, { harness: "claude" }, { harness: "claude", model: "claude-model" }]) {
    const held = accounts()
    held.claude[0]!.spentUntil = RESET
    const r = await run(`start-${Object.values(start).join("-") || "unnamed"}`, { accounts: held, selected: { claude: "personal" }, start, person: false, fin: (_turn, end) => {
      end({ limit: { resetsAt: RESET }, fail: LIMIT })
      return ""
    } })
    assert.ok(!("refused" in r), "refused" in r ? r.refused : "")
    await until("its reset wait", () => r.world.live.snapshot(r.fin())?.requests.some((request) => request.status === "held" && request.retry?.until === RESET) === true)
    assert.deepEqual(r.world.launches.filter((launch) => launch.conversation === r.fin()).map((launch) => [launch.harness, launch.account]), [["claude", "personal"]], "it starts where it was asked")
    assert.equal(edgeOf(r).tuned?.rerouted, undefined, "nothing moved it")
    assert.match(edgeOf(r).tuned?.note ?? "", /waits for the reset/, "its start says it waits")
    const tree = r.world.store.journalPlacement(r.apex.conversation)!.thread
    await until("its tree's notice", () => r.world.store.limitNotice(tree) !== undefined, 10_000)
    assert.equal((await r.world.agents.limitMoves.limitPlaces(r.apex.conversation, r.world.store.limitNotice(tree)!.id))?.places[0]?.place, "claude:work", "work is a click away")
    await r.world.close()
  }
  console.log("at its start: an account at its limit holds the Fin where it was asked, its notice offering work")

  // Mid-run: the account runs out mid-turn, the same session resumes on the next account; that one runs out too, and
  // the Fin hands off to the next harness, past one above its access, never back to the first account.
  {
    const held = accounts()
    const r = await run("mid-run", {
      accounts: held,
      selected: { claude: "personal" },
      continuation: { codex: { kind: "handoff", reason: "test" } },
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          // Its reading names the window it hit (`HarnessAccounts.limitWindow`); work's, at the next turn, the week.
          held.claude[0]!.window = "5-hour limit"
          end({ limit: { window: "5-hour limit", resetsAt: RESET }, fail: LIMIT })
          return "Labelled 40."
        }
        if (turn === 2) {
          held.claude[1]!.spentUntil = RESET
          held.claude[1]!.window = "weekly limit"
          // The first account has room again: still not one this turn goes back to.
          delete held.claude[0]!.spentUntil
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
          return "Labelled 80."
        }
        return "Labelled all 120."
      },
    })
    assert.ok(!("refused" in r))
    await until("its third turn to end", () => r.finTurns().length === 3 && r.world.agents.roster(r.apex.conversation)[0]?.child?.state?.kind === "ended")
    const turns = r.finTurns()
    assert.deepEqual(turns.map((turn) => turn.harness), ["claude", "claude", "codex"], "the next account of Claude, then Codex, past Cursor, which runs only above its access")
    assert.ok(turns[1]!.text.includes("[mako · moved after a usage limit]"), turns[1]!.text)
    assert.ok(turns[1]!.text.includes("This is the same session"), turns[1]!.text)
    assert.ok(turns[2]!.text.includes("carried over from Claude (work)"), turns[2]!.text)
    const finLaunches = r.world.launches.filter((launch) => launch.conversation === r.fin() || launch.harness === "codex")
    assert.deepEqual(finLaunches.slice(0, 2).map((launch) => [launch.harness, launch.account, launch.resume]), [["claude", "personal", undefined], ["claude", "work", `native-${r.fin()}`]], "the same native session resumed on the next account")
    assert.deepEqual(finLaunches[2] && [finLaunches[2].harness, finLaunches[2].resume], ["codex", undefined], "a new Codex session for the hand-off")
    const line = "Continued on Codex: you chose it when Claude (work) hit its weekly limit"
    assert.deepEqual(edgeOf(r).tuned?.rerouted?.to, { why: "harness", harness: "codex" })
    assert.equal(edgeOf(r).tuned?.rerouted?.window, "weekly limit", "the record keeps the window, a field older builds pass over")
    assert.equal(r.world.agents.roster(r.apex.conversation)[0]!.child!.moved, line, "its row names the window")
    assert.ok(noted(r, "Continued on work") && noted(r, "Continued on Codex"), "each move is a line in its transcript")
    // And in its Apex's, where the person reads the Shiver: the Fin's name, where it went, and why under it.
    const apexLines = (r.world.live.snapshot(r.apex.conversation)?.blocks ?? []).flatMap((block) => (block.type === "event" ? [[block.label, block.detail]] : []))
    const title = r.world.store.thread(edgeOf(r).child)?.title ?? edgeOf(r).name
    assert.deepEqual(apexLines.filter(([label]) => label?.startsWith(`${title} continued on`)), [
      [`${title} continued on work`, "you chose it when personal hit its 5-hour limit"],
      [`${title} continued on Codex`, "you chose it when Claude (work) hit its weekly limit"],
    ], `each move is a line in its Apex's transcript too: ${JSON.stringify(apexLines)}`)
    const thread = edgeOf(r).child
    assert.deepEqual(r.world.store.reportsOf(thread, 0).map((report) => [report.status, report.summary]), [["done", "Labelled all 120."]], "one report, the turn that finished the work: no failure for a limit it moved past")
    await until("its Apex to hear", () => r.wakes.length === 1)
    assert.ok(r.wakes[0]!.includes('"labels" (Codex)'), `it's named for the harness it's on: ${r.wakes[0]!.slice(0, 200)}`)
    assert.ok(r.wakes[0]!.includes(`"labels" continued on work: you chose it when personal hit its 5-hour limit.`), r.wakes[0])
    assert.ok(r.wakes[0]!.includes(`"labels" continued on Codex: you chose it when Claude (work) hit its weekly limit.`), r.wakes[0])
    assert.equal(r.wakes.length, 1, "the moves never woke the Apex by themselves")
    await r.world.close()
  }
  console.log("mid-run, the person's clicks: the same session on work, then a hand-off to the next harness, said in its row, transcript and its Apex's digest")

  // A harness whose session can't go on under another account hands that account the conversation mid-run.
  {
    const held = accounts()
    held.codex.push({ name: "second" })
    const r = await run("handoff", {
      accounts: held,
      selected: { codex: "default" },
      continuation: { codex: { kind: "handoff", reason: "test" } },
      start: { harness: "codex" },
      fin: (turn, end) => {
        if (turn === 1) {
          held.codex[0]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
          return ""
        }
        return "Done."
      },
    })
    assert.ok(!("refused" in r))
    await until("its second turn to end", () => r.finTurns().length === 2 && r.world.agents.roster(r.apex.conversation)[0]?.child?.state?.kind === "ended")
    assert.deepEqual(r.finTurns().map((turn) => turn.harness), ["codex", "codex"], "Codex's other account is taken mid-run")
    const codex = r.world.launches.filter((launch) => launch.harness === "codex")
    assert.deepEqual(codex.slice(0, 2).map((launch) => [launch.account, launch.resume]), [["default", undefined], ["second", undefined]], "a session of its own on the other account, handed the conversation")
    await r.world.close()
  }
  console.log("a harness that hands over to another account: mid-run its other account takes the conversation")

  // A hand-off with messages queued behind it: the move and its context reach the next harness first, each message once, in order.
  {
    const held = { claude: named("personal"), codex: named("default") }
    let cut = () => {}
    const cutting = new Promise<void>((resolve) => (cut = resolve))
    const r = await run("queued-behind", {
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: async (turn, end) => {
        if (turn > 1) return "Done."
        await cutting
        held.claude[0]!.spentUntil = RESET
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    await until("its first turn", () => r.finTurns().length === 1)
    r.world.say(r.fin(), "After: verify the labels.")
    r.world.say(r.fin(), "After that: write them up.")
    cut()
    await until("all three to reach the next harness", () => r.finTurns().filter((turn) => turn.harness !== "claude").length === 3)
    const there = r.finTurns().filter((turn) => turn.harness !== "claude")
    assert.ok(there[0]!.text.includes("[mako · moved after a usage limit]"), `the move goes first, not: ${there[0]!.text.slice(0, 60)}`)
    assert.ok(there[1]!.text.includes("After: verify the labels."), "then what was queued, in order")
    assert.ok(there[2]!.text.includes("After that: write them up."), "and the next")
    const requests = r.world.live.snapshot(r.fin())!.requests
    const carrying = requests.filter((request) => request.context?.length)
    assert.equal(carrying.length, 1, "one row carries the hand-over's context")
    assert.ok(carrying[0]!.text.includes("[mako · moved after a usage limit]"), "and it's the move's")
    await r.world.close()
  }
  console.log("a hand-off with messages queued behind it: the move and its context go first, then each message once, in order")

  // A message that arrives while the next harness prepares can't overtake the move: it's refused in words, and sent after the move lands it goes behind it.
  {
    const held = { claude: named("personal"), codex: named("default") }
    let release = () => {}
    const released = new Promise<void>((resolve) => (release = resolve))
    let preparing = false
    const r = await run("arrives-preparing", {
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      starting: async (_conversation, harness) => {
        if (harness !== "codex") return
        preparing = true
        await released
      },
      fin: (turn, end) => {
        if (turn > 1) return "Done."
        held.claude[0]!.spentUntil = RESET
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    await until("Codex to prepare", () => preparing)
    assert.throws(() => r.world.say(r.fin(), "After: verify the labels."), /A provider switch is pending/)
    assert.equal(r.finTurns().filter((turn) => turn.harness === "codex").length, 0, "nothing reaches the next harness while it prepares")
    release()
    await until("the move to reach the next harness", () => r.finTurns().some((turn) => turn.harness === "codex"))
    r.world.say(r.fin(), "After: verify the labels.")
    await until("both to reach the next harness", () => r.finTurns().filter((turn) => turn.harness === "codex").length === 2)
    const there = r.finTurns().filter((turn) => turn.harness === "codex")
    assert.ok(there[0]!.text.includes("[mako · moved after a usage limit]"), `the move goes first, not: ${there[0]!.text.slice(0, 60)}`)
    assert.ok(there[1]!.text.includes("After: verify the labels."), "then what arrived while it prepared")
    const carrying = r.world.live.snapshot(r.fin())!.requests.filter((request) => request.context?.length)
    assert.equal(carrying.length, 1, "one row carries the hand-over's context")
    assert.ok(carrying[0]!.text.includes("[mako · moved after a usage limit]"), "and it's the move's")
    await r.world.close()
  }
  console.log("a message arriving while the next harness prepares: refused in words, and sent again it goes after the move and its context")

  // The exact words that stopped this Mac's Fins on 2026-11-05: Cursor marks no limit and its reading can't say it, so the words alone move it, with their reset.
  // Their date is three days from today, in Cursor's form: the words named 11/8/2026, which a run on that day found already past.
  {
    const resets = new Date()
    resets.setHours(0, 0, 0, 0)
    resets.setDate(resets.getDate() + 3)
    const words = `Your team has reached its usage limit Please reach out to an admin to increase your limit, or return on ${resets.getMonth() + 1}/${resets.getDate()}/${resets.getFullYear()} when your usage resets.`
    const r = await run("cursor-words", {
      accounts: { cursor: named("default"), claude: named("personal") },
      selected: { cursor: "default", claude: "personal" },
      start: { harness: "cursor" },
      ladders: {},
      fin: (turn, end) => {
        if (turn > 1) return "Done."
        end({ fail: words })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    await until("it to go on", () => r.finTurns().some((turn) => turn.harness !== "cursor"))
    const moved = edgeOf(r).tuned?.rerouted
    assert.equal(moved?.until, resets.getTime(), "until the date Cursor's words name")
    assert.equal(moved?.from, "cursor")
    await r.world.close()
  }
  console.log("Cursor's exact words, with no limit marked and no reading: it waits until the date they name, and the click moves it")

  // One episode, one notice, whatever reading names its reset: on 2026-11-30 the Fins' read 1:00:00 PM from Claude
  // Code's words and the Apex's 1:00:00.978 from its account, and the one episode was said twice.
  {
    const at = Date.UTC(2026, 11, 1, 21)
    assert.equal(limitNoticeId({ harness: "claude", account: "you", until: at + 978 }, 0), limitNoticeId({ harness: "claude", account: "you", until: at }, 0), "the same notice for the same reset")
    assert.notEqual(limitNoticeId({ harness: "claude", account: "you", until: at + 3_600_000 }, 0), limitNoticeId({ harness: "claude", account: "you", until: at }, 0), "another reset is another episode")
    assert.ok(sameReset(at, at + 978) && !sameReset(at, at + 3_600_000) && sameReset(undefined, undefined) && !sameReset(at, undefined))
    // Either side of a half minute the two round to two minutes; the second reading joins the episode the first began.
    const words = { harness: "claude", account: "you", until: at + 29_500 }, account = { ...words, until: at + 30_478 }
    assert.notEqual(limitNoticeId(account, 0), limitNoticeId(words, 0))
    assert.equal(episodeId([{ id: limitNoticeId(words, 0), until: words.until }], account, 0), limitNoticeId(words, 0), "the same episode, read to the millisecond")
    assert.equal(episodeId([{ id: limitNoticeId(words, 0), until: words.until }], { ...account, account: "work" }, 0), limitNoticeId({ ...account, account: "work" }, 0), "another account's is its own")
    assert.equal(episodeId([{ id: limitNoticeId(words, 0), until: words.until }], { ...words, until: at + 3_600_000 }, 0), limitNoticeId({ ...words, until: at + 3_600_000 }, 0), "another reset is its own")
    // The two readings either side of a half minute, where rounding each to its minute names two: 1 in 61 runs read
    // RESET (now + 3 h, to the millisecond) there and said the episode twice.
    const reset = Math.floor(RESET / 60_000) * 60_000 + 29_500
    const held = { claude: named("personal"), codex: named("default") }
    let finLimited = false
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    const r = await run("one-episode", {
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: () => "unused",
      script: async (turn) => {
        // The Apex at work when its Fins run out, so it meets the limit itself, later, with its own reading.
        if (turn.text.includes("HOLD")) {
          await turn.world.hold(turn.conversation)
          turn.world.endWith(turn.conversation, { limit: { resetsAt: reset + 978 }, fail: WEEKLY })
          return ""
        }
        if (turn.harness === "claude" && turn.text.includes("You're fin:") && !finLimited) {
          finLimited = true
          await out
          held.claude[0]!.spentUntil = reset
          turn.world.endWith(turn.conversation, { limit: { resetsAt: reset }, fail: WEEKLY })
          return "Partial labels."
        }
        return "Done."
      },
    })
    assert.ok(!("refused" in r))
    const apex = r.apex.conversation
    r.world.say(apex, "HOLD")
    await until("the Apex at work", () => r.world.live.session(apex)?.status === "running")
    spent()
    const ran = () => (r.world.live.snapshot(apex)?.blocks ?? []).filter((block) => block.type === "event" && block.label.includes(" is out")).length
    await until("the Fin's move, said", () => r.world.live.session(r.fin())?.harness === "codex" && ran() === 1, 12_000)
    r.world.release(apex)
    await until("the Apex's own wait", () => r.world.live.snapshot(apex)?.requests.some((request) => request.status === "held" && request.retry?.cause === "rate-limited") === true, 12_000)
    assert.ok(await r.world.agents.limitMoves.continueAt(apex, randomUUID(), "codex"), "the person moves the Apex too")
    await until("the Apex's own move", () => r.world.live.session(apex)?.harness === "codex", 12_000)
    await pause(3_500)
    assert.equal(ran(), 1, "the episode is said once, though the Apex read its reset to the millisecond")
    const tree = r.world.store.journalPlacement(apex)!.thread
    assert.equal(r.world.store.limitNotices().filter(({ root }) => root === tree).length, 1, "one notice for the tree")
    const events = (r.world.live.snapshot(apex)?.blocks ?? []).flatMap((block) => (block.type === "event" ? [block.label] : []))
    assert.ok(events.includes("Continued on Codex"), `the Apex's move is its own line: ${JSON.stringify(events)}`)
    await r.world.close()
  }
  console.log("one episode, one notice: a reset read to the second and to the millisecond is the same reset")

  // The person's click on a harness that won't let go of the session (as on 2026-11-30) lands: the process it leaves is
  // closed again by its execution admission until it's gone (#2188), so the Fin goes on at the next place and the
  // notice goes with it, rather than staying where nothing takes its input.
  {
    const held = { claude: named("personal"), codex: named("default") }
    let stuck = true
    const r = await run("source-stuck", {
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      person: false,
      closing: (_binding, harness) => {
        if (stuck && harness === "claude") throw new Error("The session's process didn't exit")
      },
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: WEEKLY })
          return "Partial labels."
        }
        return "Done."
      },
    })
    assert.ok(!("refused" in r))
    const notice = () => r.world.agents.roster(r.apex.conversation).find((agent) => agent.child?.limitNotice)?.child?.limitNotice
    await until("the Fin held on the tree's notice", () => notice()?.waiting?.count === 1, 15_000)
    const next = await r.world.agents.limitMoves.nextPlace(r.apex.conversation, notice()!.id)
    assert.equal(next?.label, "Codex", "the next place, a press away")
    assert.equal(await r.world.agents.limitMoves.continueNext(r.apex.conversation, randomUUID(), next!.choice), true, "the press lands though Claude won't let go")
    await until("it moved", () => r.world.live.session(r.fin())?.harness === "codex", 12_000)
    await until("the notice gone", () => notice() === undefined)
    // Its process exits later, as the stuck one did, so the world's own close finds nothing left to wait for.
    stuck = false
    await r.world.close()
  }
  console.log("a click on a harness that won't let go of the session: the Fin goes on at the next place")

  // The person's click doesn't land (the next place won't start): the Fin isn't left silent until the reset. The tree's
  // notice still says it waits, when it goes on by itself, and offers the next place; the next press moves it, and
  // nothing more is asked.
  {
    const held = { claude: named("personal"), codex: named("default") }
    let stuck = true
    const r = await run("unlanded", {
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      person: false,
      starting: (_conversation, harness) => {
        if (stuck && harness === "codex") throw new Error("Codex didn't start")
      },
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: WEEKLY })
          return "Partial labels."
        }
        return "Done."
      },
    })
    assert.ok(!("refused" in r))
    const notice = () => r.world.agents.roster(r.apex.conversation).find((agent) => agent.child?.limitNotice)?.child?.limitNotice
    await until("the Fin held on the tree's notice", () => notice()?.waiting?.count === 1, 15_000)
    assert.deepEqual([notice()!.waiting!.at, notice()!.waiting!.resets], [RESET, true], "the notice names its reset, and that it goes on by itself then")
    assert.equal(r.world.agents.personAsk(r.apex.conversation), undefined, "nothing asks the person")
    const next = await r.world.agents.limitMoves.nextPlace(r.apex.conversation, notice()!.id)
    assert.equal(next?.label, "Codex", "the next place, a press away")
    assert.equal(await r.world.agents.limitMoves.continueNext(r.apex.conversation, randomUUID(), next!.choice), false, "a press that didn't land")
    assert.equal(r.world.live.session(r.fin())?.harness, "claude", "it's where it was")
    await until("the Fin still held on the tree's notice", () => notice()?.waiting?.count === 1, 15_000)
    stuck = false
    const again = await r.world.agents.limitMoves.nextPlace(r.apex.conversation, notice()!.id)
    assert.equal(await r.world.agents.limitMoves.continueNext(r.apex.conversation, randomUUID(), again!.choice), true, "the press is the answer")
    await until("it moved", () => r.world.live.session(r.fin())?.harness === "codex", 12_000)
    await until("the notice gone", () => notice() === undefined)
    await r.world.close()
  }
  console.log("a click that didn't land: the Fin waits on the tree's notice with its reset and the next place, a press away")

  // An Apex's own agents_move is never held for an approval: below full access, under every setting, on a Fin its
  // limit holds, it moves at once and the notice goes with it.
  for (const choice of ["wait", "ask", "continue"] as const) {
    const held = { claude: named("personal"), codex: named("default") }
    const r = await run(`apex-move-${choice}`, {
      runOut: () => choice,
      apexAccess: "ask",
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      person: false,
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: WEEKLY })
          return "Partial labels."
        }
        return "Done."
      },
    })
    assert.ok(!("refused" in r))
    const notice = () => r.world.agents.roster(r.apex.conversation).find((agent) => agent.child?.limitNotice)?.child?.limitNotice
    await until(`${choice}: the Fin held`, () => notice()?.waiting?.count === 1, 15_000)
    // The Apex, at "ask" access, moves its own Fin: nothing is raised for the person to allow.
    const moved = await r.world.agents.move(r.caller, { child: "labels", harness: "codex", clientKey: `move-${choice}` })
    assert.ok(!("refused" in moved), JSON.stringify(moved))
    assert.ok(moved.moved[0] && ["moved", "moving"].includes(moved.moved[0].state), JSON.stringify(moved))
    await until(`${choice}: it moved`, () => r.world.live.session(r.fin())?.harness === "codex", 12_000)
    await until(`${choice}: the notice gone`, () => notice() === undefined)
    assert.equal(r.world.agents.personAsk(r.apex.conversation), undefined, `${choice}: nothing asked the person`)
    assert.equal(r.world.live.snapshot(r.apex.conversation)?.permissions?.length ?? 0, 0, `${choice}: no approval card on the Apex`)
    await r.world.close()
  }
  console.log("an Apex's own agents_move: never held for an approval, under wait, ask and continue")

  // A limit on a whole tree says so once, for all of it, as a line of the Apex's transcript, and every Fin waits. The
  // person's Switch all moves them together; nothing asks but the notice, and a Fin's own question still asks.
  {
    const held = { claude: named("personal"), codex: named("default") }
    let out = () => {}
    const spent = new Promise<void>((resolve) => (out = resolve))
    const r = await run("one-notice", {
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      person: false,
      fin: async (turn, end) => {
        if (turn > 2) return "Done."
        await spent
        end({ limit: { resetsAt: RESET }, fail: WEEKLY })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    const second = await r.world.agents.start(r.caller, { brief: { objective: "Check the labels" }, harness: "claude", name: "checks", clientKey: "checks", cwd: r.world.root })
    assert.ok(!("refused" in second))
    await until("both to be at work", () => r.world.prompts.filter((prompt) => prompt.text.includes("You're fin:")).length === 2)
    held.claude[0]!.spentUntil = RESET
    held.claude[0]!.window = "5-hour limit"
    out()
    const tree = r.world.store.journalPlacement(r.apex.conversation)!.thread
    const lines = () => (r.world.live.snapshot(r.apex.conversation)?.blocks ?? []).flatMap((block) => (block.type === "event" && block.label.includes(" is out") ? [`${block.label} · ${block.detail}`] : []))
    await until("the transcript's line", () => lines().length > 0, 8_000)
    const said = `personal is out until ${resetWords(RESET, clock())} · it hit its 5-hour limit · 2 Fins wait`
    assert.deepEqual(lines(), [said], "who is out, until when, the window it hit and what waits, in one line, once")
    assert.equal(r.world.agents.personAsk(r.apex.conversation), undefined, "no question in the row's line")
    const notice = r.world.store.limitNotice(tree)!
    assert.equal(notice.line, said, "the line the digest, Needs you, the phone and the Inbox read is the same")
    const places = await r.world.agents.limitMoves.limitPlaces(r.apex.conversation, notice.id)
    assert.equal(places?.waits?.length, 2, "both Fins wait on it: the count its line says")
    assert.ok(await r.world.agents.limitMoves.continueNext(r.apex.conversation, randomUUID(), { notice: notice.id, place: "codex", waits: places!.waits!.map(({ thread, request }) => ({ thread, request })) }), "Switch all")
    await until("both on Codex", () => r.world.agents.roster(r.apex.conversation).every((agent) => (agent.child?.moved ?? "").startsWith("Continued on Codex")), 12_000)
    for (const agent of r.world.agents.roster(r.apex.conversation))
      assert.notEqual(agent.child?.state?.kind === "ended" ? agent.child.state.outcome : undefined, "failed", "never failed")
    await until("the notice put away", () => r.world.agents.roster(r.apex.conversation).every((agent) => !agent.child?.limitNotice))
    // A Fin's own question to the person is the only thing that asks.
    const asked = await r.world.agents.report(r.world.caller(second.conversation!), { status: "blocked", summary: "Two label sets disagree.", question: "Keep the old labels?", options: [{ label: "Keep" }, { label: "Replace" }], clientKey: "labels-ask" })
    assert.ok(!("refused" in asked), JSON.stringify(asked))
    const passed = await r.world.agents.answer(r.caller, { to: "checks", person: true, clientKey: "to-person" })
    assert.ok(!("refused" in passed), JSON.stringify(passed))
    await until("the Fin's question", () => r.world.agents.personAsk(r.apex.conversation)?.name === "checks", 8_000)
    const first = r.world.agents.personAsk(r.apex.conversation)!
    assert.match(first.line, /Keep the old labels\?/, "the Fin's question")
    assert.equal(first.more, 0, "and no notice behind it")
    await r.world.close()
  }
  console.log("a limit on a whole tree: one line of its transcript, every Fin waits, and the person's Switch all moves them together")

  // A host that stops while a notice gathers leaves it kept: the next says it once, and it still ends at its reset. Under
  // wait its Fin is held for the reset, and the notice stands while it waits.
  {
    const reset = clock() + 15_000
    const held = { claude: named("personal"), codex: named("default") }
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    const r = await run("notice-restart", {
      runOut: () => "wait",
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: async (turn, end) => {
        if (turn > 1) return "Done."
        await out
        end({ limit: { resetsAt: reset }, fail: LIMIT })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    held.claude[0]!.spentUntil = reset
    spent()
    await until("the hold", () => r.world.store.limitNotices().some(({ notice }) => notice.gathering))
    const tree = r.world.store.journalPlacement(r.apex.conversation)!.thread
    assert.equal(r.world.store.limitNotice(tree), undefined, "said to nobody yet: it gathers")
    assert.equal(r.world.store.limitNotices().filter(({ notice }) => notice.gathering).length, 1, "and is kept already")
    await r.world.restart()
    await until("the notice after a restart", () => r.world.agents.roster(r.apex.conversation).some((agent) => agent.child?.limitNotice?.waiting), 8_000)
    assert.match(r.world.agents.roster(r.apex.conversation).find((agent) => agent.child?.limitNotice)!.child!.limitNotice!.line, /^personal is out until .* · 1 Fin waits$/)
    assert.equal(r.world.agents.personAsk(r.apex.conversation), undefined, "a notice asks nothing")
    assert.equal((r.world.live.snapshot(r.apex.conversation)?.blocks ?? []).filter((block) => block.type === "event" && block.label.includes(" is out")).length, 1, "the transcript says it once")
    const shown = () => r.world.live.snapshot(r.apex.conversation)?.nativeAgents?.agents.filter((agent) => agent.child?.limitNotice).length
    await until("the Apex's snapshot to hold it", () => r.world.agents.roster(r.apex.conversation).some((agent) => agent.child?.limitNotice))
    await r.world.restart()
    await until("it read in again", () => r.world.agents.roster(r.apex.conversation).some((agent) => agent.child?.limitNotice))
    r.world.live.childrenChanged(r.apex.conversation, false)
    assert.equal(shown(), 1, "standing, a host read it in")
    await until("its reset, heard by a quiet Thread", () => shown() === 0, 20_000)
    await r.world.close()
  }
  // No restart at all: the notice is said, the Thread goes quiet, and its reset alone ends it there.
  {
    const reset = clock() + 7_000
    const held = { claude: named("personal"), codex: named("default") }
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    const r = await run("notice-ends", {
      runOut: () => "wait",
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: async (turn, end) => {
        if (turn > 1) return "Done."
        await out
        end({ limit: { resetsAt: reset }, fail: LIMIT })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    held.claude[0]!.spentUntil = reset
    spent()
    // No roster isn't no notice: it doesn't count as cleared, and neither does anything before the reset. This failed
    // in CI without saying if a notice stood or the roster had gone: a failure now prints which.
    const shown = () => r.world.live.snapshot(r.apex.conversation)?.nativeAgents?.agents.filter((agent) => agent.child?.limitNotice).length
    await until("the notice on the Apex's snapshot", () => shown() === 1, 6_000)
    const fresh = () => r.world.agents.roster(r.apex.conversation).filter((agent) => agent.child?.limitNotice).length
    assert.equal(fresh(), 1, "a fresh read of the roster has it too")
    await until("its reset, with nobody reading", () => shown() === 0, 12_000).catch((error) => {
      const entries = r.world.agents.roster(r.apex.conversation).map((agent) => [agent.child?.state?.kind, Boolean(agent.child?.limitNotice)])
      console.error("At its reset:", JSON.stringify({ reset, now: clock(), shown: shown() ?? "no roster", entries, session: r.world.live.session(r.apex.conversation)?.status, notices: r.world.store.limitNotices() }))
      throw error
    })
    assert.ok(clock() >= reset, `the notice held until its reset, not ${reset - clock()} ms short of it`)
    assert.equal(fresh(), 0, "and a fresh read of the roster agrees")
    await r.world.close()
  }
  // A timer can fire a moment early, and the clock can cross the reset between the two reads that follow. Linux runners
  // left a notice on the Apex's snapshot this way, past its reset, while a fresh roster was clean.
  {
    const reset = clock() + 7_000
    const held = { claude: named("personal"), codex: named("default") }
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    const r = await run("notice-early-timer", {
      runOut: () => "wait",
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: async (turn, end) => {
        if (turn > 1) return "Done."
        await out
        end({ limit: { resetsAt: reset }, fail: LIMIT })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    held.claude[0]!.spentUntil = reset
    const realTimeout = globalThis.setTimeout
    let early = 0
    // SAFETY: called as setTimeout is, with the timer it returns; only the reset's own timer is touched.
    globalThis.setTimeout = ((work: () => void, ms?: number) => {
      const forReset = ms !== undefined && ms > 1_000 && Math.abs(clock() + ms - reset) < 5
      return realTimeout(() => {
        if (forReset && !early) {
          early += 1
          clockSays.push(reset - 1, reset)
        }
        work()
      }, ms)
    }) as typeof setTimeout
    try {
      spent()
      const shown = () => r.world.live.snapshot(r.apex.conversation)?.nativeAgents?.agents.filter((agent) => agent.child?.limitNotice).length
      await until("the notice on the Apex's snapshot", () => shown() === 1, 6_000)
      await until("its reset, on a timer that fired early", () => shown() === 0, 12_000)
      assert.equal(early, 1, "the reset's timer is the one that fired early")
      assert.ok(clock() >= reset - 1, "and the notice held until its reset")
    } finally {
      globalThis.setTimeout = realTimeout
    }
    await r.world.close()
  }
  // Past its reset a notice is off the entry that carries it, whatever the cache held; and a host that comes back to
  // one it was gathering keeps it as said, with no line of news that's over.
  {
    let now = NOW
    const held = { claude: named("personal"), codex: named("default") }
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    const r = await run("notice-reset", {
      now: () => now,
      runOut: () => "wait",
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: async (turn, end) => {
        if (turn > 1) return "Done."
        await out
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    held.claude[0]!.spentUntil = RESET
    spent()
    await until("the notice", () => r.world.agents.roster(r.apex.conversation).some((agent) => agent.child?.limitNotice?.waiting), 8_000)
    assert.equal(r.world.agents.roster(r.apex.conversation).filter((agent) => agent.child?.limitNotice).length, 1)
    now = RESET + 1
    assert.equal(r.world.agents.roster(r.apex.conversation).filter((agent) => agent.child?.limitNotice).length, 0, "the Inbox and the phone read the roster")
    await r.world.close()
  }
  {
    let now = NOW
    const held = { claude: named("personal"), codex: named("default") }
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    const r = await run("notice-late", {
      now: () => now,
      runOut: () => "wait",
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: async (turn, end) => {
        if (turn > 1) return "Done."
        await out
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return "Partial labels."
      },
    })
    assert.ok(!("refused" in r))
    held.claude[0]!.spentUntil = RESET
    spent()
    await until("the hold", () => r.world.store.limitNotices().some(({ notice }) => notice.gathering))
    now = RESET + 1
    await r.world.restart()
    await until("it said", () => !r.world.store.limitNotices().some(({ notice }) => notice.gathering), 8_000)
    assert.equal(r.world.agents.personAsk(r.apex.conversation), undefined, "over before anyone could read it")
    assert.equal((r.world.live.snapshot(r.apex.conversation)?.blocks ?? []).filter((block) => block.type === "event" && block.label.includes(" is out")).length, 0, "and no line of it")
    await r.world.close()
  }
  // A move rides the digest: a second Fin's result joining it, and a restart under it, keep the line until the Apex hears it.
  {
    const held = { claude: named("personal"), codex: named("default") }
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    let limited = false
    const r = await run("moved-digest", {
      apexOn: "codex",
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: () => "unused",
      script: async (turn) => {
        if (turn.text.includes("HOLD")) return turn.world.hold(turn.conversation).then(() => "ok")
        if (!limited && turn.harness === "claude" && turn.text.includes("You're fin:")) {
          limited = true
          await out
          turn.world.endWith(turn.conversation, { limit: { resetsAt: RESET }, fail: LIMIT })
          return "Partial labels."
        }
        return "Done."
      },
    })
    assert.ok(!("refused" in r))
    const apex = r.apex.conversation
    r.world.say(apex, "HOLD")
    await until("the Apex at work", () => r.world.live.session(apex)?.status === "running")
    held.claude[0]!.spentUntil = RESET
    spent()
    const waiting = () => r.world.live.snapshot(apex)!.requests.find((request) => request.digest && (request.status === "queued" || request.status === "held"))
    const MOVED_LINE = '"labels" continued on Codex'
    await until("the digest", () => Boolean(waiting()?.text.includes(MOVED_LINE)))
    const first = waiting()!
    const second = await r.world.agents.start(r.caller, { brief: { objective: "A second result" }, harness: "codex", name: "second", clientKey: "second", cwd: r.world.root })
    assert.ok(!("refused" in second))
    await until("the second result to join", () => (waiting()?.digest?.notices.length ?? 0) >= 2)
    assert.equal(waiting()!.id, first.id, "one digest")
    assert.equal(waiting()!.text.split(MOVED_LINE).length, 2, "still saying the move, once")
    assert.equal(waiting()!.digest?.lines?.length, 1, "kept on its row")
    await r.world.restart()
    await until("the Apex read in", () => r.world.live.snapshot(apex) !== undefined)
    assert.equal(r.world.live.snapshot(apex)!.requests.find((request) => request.id === first.id)?.digest?.lines?.length, 1, "across a restart too")
    // The restart cut the Apex's turn, so its queue waits for a Resume.
    const paused = r.world.live.snapshot(apex)!.requests.find((request) => request.id === first.id)!
    if (paused.pause) r.world.live.editQueued(apex, { requestId: paused.id, expectedText: paused.text, change: { kind: "resume" } })
    await r.world.settle(40, 20_000, "ignore")
    assert.equal(r.world.prompts.filter((prompt) => prompt.conversation === apex && prompt.text.includes(MOVED_LINE)).length, 1, "the Apex hears it, once")
    await r.world.close()
  }
  // A digest that fails with nothing done goes on as a new row, carrying its move; a report joining that row keeps it.
  {
    const held = { claude: named("personal"), codex: named("default") }
    let spent!: () => void
    const out = new Promise<void>((resolve) => (spent = resolve))
    let limited = false
    let failing = true
    const heard: string[] = []
    const r = await run("moved-failed", {
      apexOn: "codex",
      // Claude spent, the Apex at a limit has nowhere to go, or it would move on with its digest.
      catalogs: { claude: CATALOGS.claude!, codex: CATALOGS.codex! },
      accounts: held,
      selected: { claude: "personal" },
      start: { harness: "claude" },
      fin: () => "unused",
      script: async (turn) => {
        if (turn.text.startsWith(FROM_AGENTS)) {
          if (!failing) {
            heard.push(turn.text)
            return "Done."
          }
          const session = turn.world.live.snapshot(turn.conversation)!.session
          turn.world.live.observe({ type: "live-session", session: { ...session, status: "failed", error: LIMIT } })
          return new Promise<string>(() => {})
        }
        if (turn.text.includes("HOLD")) return turn.world.hold(turn.conversation).then(() => "ok")
        if (!limited && turn.harness === "claude" && turn.text.includes("You're fin:")) {
          limited = true
          await out
          turn.world.endWith(turn.conversation, { limit: { resetsAt: RESET }, fail: LIMIT })
          return "Partial labels."
        }
        return "Done."
      },
    })
    assert.ok(!("refused" in r))
    const apex = r.apex.conversation
    r.world.say(apex, "HOLD")
    await until("the Apex at work", () => r.world.live.session(apex)?.status === "running")
    held.claude[0]!.spentUntil = RESET
    spent()
    const MOVED_LINE = '"labels" continued on Codex'
    const waiting = () => r.world.live.snapshot(apex)!.requests.find((request) => request.digest && (request.status === "queued" || request.status === "held"))
    await until("the digest", () => Boolean(waiting()?.text.includes(MOVED_LINE)))
    r.world.release(apex)
    await until("the digest to fail with nothing done", () => Boolean(waiting()?.continues))
    assert.equal(waiting()!.digest?.lines?.length, 1, "the row that goes on from it carries the move")
    const second = await r.world.agents.start(r.caller, { brief: { objective: "A second result" }, harness: "codex", name: "second", clientKey: "second", cwd: r.world.root })
    assert.ok(!("refused" in second))
    await until("the second result to join", () => (waiting()?.digest?.notices.length ?? 0) >= 2)
    assert.equal(waiting()!.text.split(MOVED_LINE).length, 2, "a report joining it keeps the move, once")
    failing = false
    const person = r.world.say(apex, "After the limit.")
    await until("their message", () => r.world.live.snapshot(apex)!.requests.find((request) => request.id === person)?.status === "completed")
    assert.equal(heard.filter((text) => text.includes(MOVED_LINE)).length, 1, "the Apex hears it, once")
    await r.world.close()
  }
  // A Fin placed on another account before the binding kept the pin has it on its edge alone: it comes onto the binding.
  {
    const held = accounts()
    const r = await run("old-edge-pin", { accounts: held, selected: { claude: "personal" }, start: { harness: "claude" }, fin: () => "Done." })
    assert.ok(!("refused" in r))
    await until("its first turn", () => r.world.live.session(r.fin())?.status === "ready")
    // As an older build left it: its start placed on work, which only its edge says.
    r.world.store.rerouteEdge(edgeOf(r).child, { from: "claude", account: "personal", to: { why: "account", harness: "claude", account: "work", label: "work" }, line: "Moved to Claude (work)" })
    const control = r.world.live.snapshot(r.fin())!.control!
    for (const binding of control.bindings) delete binding.account
    await r.world.restart()
    await until("the pin back on its binding", () => r.world.live.pinnedAccount(r.fin(), "claude") === "work")
    const sent = await r.world.agents.send(r.world.caller(r.apex.conversation), { to: "labels", text: "After the upgrade.", clientKey: "after" })
    assert.ok(!("refused" in sent))
    await until("the message", () => r.world.prompts.some((prompt) => prompt.conversation === r.fin() && prompt.text.includes("After the upgrade.")))
    assert.equal(r.world.launches.filter((launch) => launch.conversation === r.fin()).at(-1)?.account, "work", "the account it was placed on, though the selected one has room again")
    await r.world.close()
  }
  console.log("a limit's notice: kept before it gathers, said once after a restart, and over at its reset on every surface")

  // The person's own message in the Fin's Thread is theirs to drive: a limit there ends the turn as before.
  {
    const held = accounts()
    let finConversation = ""
    const r = await run("person", {
      accounts: held,
      selected: { claude: "personal" },
      fin: (turn, end) => {
        if (turn === 1) return "First pass."
        held.claude[0]!.spentUntil = RESET
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return ""
      },
    })
    assert.ok(!("refused" in r))
    finConversation = r.fin()
    await until("its first turn", () => r.world.agents.roster(r.apex.conversation)[0]?.child?.state?.kind === "ended")
    r.world.say(finConversation, "One more pass, please.")
    await until("the person's turn to fail", () => r.world.live.snapshot(finConversation)?.requests.some((request) => request.status === "failed") ?? false)
    await r.world.settle(300, 20_000, "ignore")
    assert.equal(r.finTurns().length, 2, "nothing moved")
    assert.equal(edgeOf(r).tuned?.rerouted, undefined)
    await r.world.close()
  }
  console.log("a turn the person sent in the Fin's Thread: no move")

  // A Stop while the move reads the accounts: the waiting continuation is the Stop's, so nothing moves or goes.
  {
    let release!: () => void
    let reading = false
    const read = new Promise<void>((resolve) => (release = resolve))
    const held = accounts()
    const r = await run("stop-during-read", {
      accounts: held,
      selected: { claude: "personal" },
      readingAccounts: async (_harness, all) => {
        if (!all) return
        reading = true
        await read
      },
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
        }
        return "partial"
      },
    })
    assert.ok(!("refused" in r))
    await until("the move to read the accounts", () => reading)
    const stopped = await r.world.agents.stop(r.world.caller(r.apex.conversation), { child: "labels" })
    assert.ok("stopped" in stopped && stopped.stopped.includes("labels"), JSON.stringify(stopped))
    release()
    await r.world.settle(400, 20_000, "ignore")
    assert.equal(r.finTurns().length, 1, "the stopped Fin got no continuation")
    assert.deepEqual(r.world.launches.filter((launch) => launch.conversation === r.fin()).map((launch) => launch.account), ["personal"], "nor a launch on the next account")
    assert.equal(edgeOf(r).tuned?.rerouted, undefined, "and its edge names no move")
    assert.equal(r.world.store.finTurn(edgeOf(r).child)?.moving, undefined, "the move let go of its claim")
    await r.world.close()
  }
  console.log("a Stop while the move reads the accounts: no move, no continuation, no launch")

  // A Stop while a hand-off prepares the next harness: retired, nothing handed off or sent.
  {
    let release!: () => void
    let preparing = false
    let limited = false
    const prepared = new Promise<void>((resolve) => (release = resolve))
    const held = accounts()
    held.claude = named("personal")
    const r = await run("stop-during-hand-off", {
      accounts: held,
      selected: { claude: "personal" },
      readingChoices: async (harness) => {
        if (!limited || harness !== "codex") return
        preparing = true
        await prepared
      },
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          limited = true
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
        }
        return "partial"
      },
    })
    assert.ok(!("refused" in r))
    await until("the hand-off to prepare Codex", () => preparing)
    const stopped = await r.world.agents.stop(r.world.caller(r.apex.conversation), { child: "labels" })
    assert.ok("stopped" in stopped && stopped.stopped.includes("labels"), JSON.stringify(stopped))
    release()
    await r.world.settle(400, 20_000, "ignore")
    assert.deepEqual(r.finTurns().map((turn) => turn.harness), ["claude"], "nothing handed off or sent")
    assert.equal(r.world.live.session(r.fin())?.harness, "claude")
    assert.equal(edgeOf(r).tuned?.rerouted, undefined)
    const turn = r.world.store.finTurn(edgeOf(r).child)
    assert.equal(turn?.moving, undefined, "nothing was claimed or it was retired")
    await r.world.close()
  }
  console.log("a Stop while a hand-off prepares the next harness: retired, nothing handed off or sent")

  // A restart in the middle of a logical turn: the places it ran on are the store's, so it never goes back to one, and
  // with every step at its limit or run on it waits for reset rather than loop or stop.
  {
    const held = accounts()
    let finConversation = ""
    const r = await run("restart", {
      accounts: held,
      selected: { claude: "personal" },
      catalogs: { claude: CATALOGS.claude! },
      fin: (turn, end) => {
        if (turn === 1) {
          held.claude[0]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
          return "partial"
        }
        // The restart cuts this one: its script never answers.
        if (turn === 2) return new Promise<string>(() => {})
        if (turn === 3) {
          delete held.claude[0]!.spentUntil
          held.claude[1]!.spentUntil = RESET
          end({ limit: { resetsAt: RESET }, fail: LIMIT })
          return "partial"
        }
        return "done"
      },
    })
    assert.ok(!("refused" in r))
    finConversation = r.fin()
    await until("the move to work", () => r.world.launches.some((launch) => launch.conversation === finConversation && launch.account === "work"))
    await until("its turn on work", () => r.finTurns().length === 2)
    await r.world.restart()
    await until("its exhausted fallback to retain the reset", () => r.finTurns().length === 3 && r.world.live.snapshot(finConversation)?.requests.some(request => request.status === "held" && request.retry?.until === RESET) === true)
    await r.world.settle(40, 20_000, "ignore")
    const accountsRun = r.world.launches.filter((launch) => launch.conversation === finConversation).map((launch) => launch.account)
    assert.equal(accountsRun.lastIndexOf("personal"), 0, `never back to personal: ${accountsRun.join(", ")}`)
    assert.equal(edgeOf(r).closedAt, undefined, "an exhausted fallback does not Stop its reset recovery")
    assert.equal(r.world.agents.roster(r.apex.conversation)[0]!.child!.state?.kind, "working", "the logical turn stays pending")
    delete held.claude[1]!.spentUntil
    r.world.live.wakeDue(RESET + 60_000)
    await until("it to finish automatically after reset", () => { const state = r.world.agents.roster(r.apex.conversation)[0]?.child?.state; return state?.kind === "ended" && state.outcome === "done" })
    assert.equal(r.finTurns().length, 4, "one continuation after reset")
    assert.equal(r.world.launches.filter(launch => launch.conversation === finConversation && launch.account === "personal").length, 1, "reset does not revisit a previous account")
    await r.world.close()
  }
  console.log("a restart mid-turn: never back to an account the turn ran on, and exhausted fallback resumes in place after reset")

  // Wait: a start on an account at its limit starts there and holds, named or not; an established turn waits in place.
  {
    const held = accounts()
    held.claude[0]!.spentUntil = RESET
    const off = { accounts: held, selected: { claude: "personal" }, runOut: () => "wait" as const, person: false as const }
    const unnamed = await run("off-start", { ...off, fin: () => "Labelled." })
    assert.ok(!("refused" in unnamed))
    await until("its launch", () => unnamed.world.launches.some((launch) => launch.conversation === unnamed.fin()))
    assert.deepEqual(unnamed.world.launches.filter((launch) => launch.conversation === unnamed.fin()).map((launch) => launch.harness), ["claude"], "where it was asked")
    assert.equal(edgeOf(unnamed).tuned?.rerouted, undefined, "not rerouted")
    await unnamed.world.close()

    const fresh = accounts()
    const midRun = await run("off-mid-run", {
      accounts: fresh,
      selected: { claude: "personal" },
      runOut: () => "wait",
      person: false,
      fin: (_turn, end) => {
        fresh.claude[0]!.spentUntil = RESET
        end({ limit: { resetsAt: RESET }, fail: LIMIT })
        return ""
      },
    })
    assert.ok(!("refused" in midRun))
    await until("its reset wait", () => midRun.world.live.snapshot(midRun.fin())?.requests.some(request => request.status === "held" && request.retry?.until === RESET) === true)
    await pause(500)
    assert.equal(midRun.finTurns().length, 1, "no continuation")
    assert.deepEqual(midRun.world.launches.filter((launch) => launch.conversation === midRun.fin()).map((launch) => launch.account), ["personal"], "no other launch")
    assert.equal(edgeOf(midRun).tuned?.rerouted, undefined)
    assert.equal(noted(midRun, "Continued on work"), false)
    await midRun.world.close()
  }
  console.log("wait: a start on an account at its limit holds where it was asked, and an established turn waits in place")
  console.log("fin fallback: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
