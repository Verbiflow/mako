import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { zstdCompressSync } from "node:zlib"
import { readdirSync, readFileSync } from "node:fs"
import { test, type TestContext } from "node:test"
import type { ListedFin, ListedSession } from "@mako/protocol/thread-listing"
import { answerVariables, setVariablesWriter } from "../src/state/project-variables"
import { webVariablesWriter } from "../src/web-client/variables-writer"
import { threadChildren } from "../src/state/apex-fins"
import { rollup } from "@mako/host/contracts/children"
import { foldThreads, openingSession, projectOf, sessionOf as listedSession, sessionTarget, subtitle } from "../src/web-client/threads"
import { listedApexOf } from "@mako/host/contracts/listed-conversations"
import { railGroups } from "../src/web-client/rail-groups"
import { askedMarksStore, settleAskedMarks, shownMarks } from "../src/web-client/thread-marks"
import { parseRoute, routeHref, type WebRoute } from "../src/web-client/route"
import { typedRepository } from "../src/web-client/account"
import { applyPreferenceWrites, PreferenceWritesSchema, type PreferencesAnswer } from "@mako/protocol/preferences"
import { WebPreferences, webPreference, webPreferencesStore } from "../src/web-client/account-preferences"
import { WebClient } from "../src/web-client/client"
import { Gateway, GatewayError, SignedOutError, browserEndpointPath, type WebConnection } from "../src/web-client/gateway"
import { renewAtMs } from "@mako/protocol"
import { DIRECT_SEQ_BASE } from "@mako/protocol/direct-routes"
import { deviceOf, errorReading, note, openingThread, readingsStore, readingWords } from "../src/web-client/probe"
import { endedUnread, rowDetail } from "../src/web-client/rows"
import { awakeMacs, CLOUD_PLACE, defaultPlace, draftProject, macOfFolder, macProjects, orderedHarnesses, placeKey, places, projectPlace, readStartMemory, rememberStart, startable } from "../src/web-client/places"
import { DeviceProjects, projectLocations, setUpChoice, setUpOf } from "../src/web-client/device-projects"
import { placeLine } from "@mako/host/contracts/run-places"
import { addSession, checkStart, startInCloud, startOnDevice, startTuning, withInstead, type OfferedHarness } from "../src/web-client/start"
import { BackGesture } from "../src/web-client/back-gesture"
import { ROW, rubberband, SETTLE, springPath } from "../src/web-client/motion"
import { ACTION_PX, commitDistance, swipeRelease } from "../src/web-client/row-gestures"
import { isUnread, markSeen, markUnread, noteListed, readStore } from "../src/web-client/read-state"
import { shouldOffer } from "../src/web-client/install"
import { accessInEffect, chooseAccess, orderedModes, readAccessChoices, startAccess, startingModes, type Ladder } from "../src/web-client/access"
import { AccessChoosingSchema, type AccessChoices } from "@mako/protocol/access-choices"
import { delayedStatusDeadline, stepDelayedStatus, type DelayedStatus } from "../src/web-client/delayed-status"
import { returnKind } from "../src/web-client/resume"
import { keptBottom, oldIcon } from "../src/web-client/old-icon"
import { dismissAsks, dismissedStore, keptDismissals, sortAsks, STALE_AFTER_MS, threadAskKey, undismissAsks } from "../src/web-client/dismissed-asks"
import { FRESH_RETURN_MS, newerBuild, QUIET_AFTER_MS, quietMoment, takeOnReturn } from "../src/web-client/update"
import { AT_END_PX, DISMISS_DRAG_PX, dragPutsKeyboardAway, keyboardCovers, keyboardGoesAfterSend } from "../src/web-client/keyboard"
import { newDraftKey, noteSending, openingText, readDraft, settleSending, threadDraftKey, writeDraft } from "../src/web-client/drafts"
import { answeredWords, awaitsLink, dockStatus, linkAction, linkWords, statusWords, workingWords, type DockStatusInput } from "../src/web-client/dock-status"
import { anyUnconfirmed, nextLoss } from "../src/web-client/link-loss"
import { DELIVERY_WORDS, deliveryOf, type Sending } from "../src/web-client/delivery"
import { SAY_WAKING_MS, wakeThread, wakingNow, wakingStore } from "../src/web-client/wake"
import { sendChoiceDetail, sendPresentation, type SendSituation } from "../src/web-client/send-action"
import { appendHeard, DictationSession, elapsedWords, frameDecibels, MeterLevels, METER_MS, meterLevel, splitUnsure, STOP_GRACE_MS, type DictationStep, type Recognition } from "../src/web-client/dictation"
import { freshStep, stepsLine } from "../src/web-client/steps-words"
import { recordedSwitches, sameSwitches, switchedWords, switchesOf } from "../src/web-client/answered"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { listedHeads, listedSummaries, listingChanges } from "../src/web-client/desk-listing"
import { selectAcpPresence } from "../src/state/acp-presence"
import { presenceThreadStatus } from "../src/lib/thread-fold"
import { acpStore } from "../src/state/acp-state"
import { stagePrompt } from "../src/state/acp-pending"
import { readingLive, receivingLive } from "../src/state/live-door"
import { failAroundTheDoor } from "./live-door-watch"
import { threadFolderKey, threadBelongsToWorkspace } from "../src/lib/thread-folders"
import { applyLiveSnapshot, hydrateLiveSummaries, listLive, unlistLive } from "../src/state/live-recovery"
import { personNow } from "../src/state/screen-origin"
import type { ToolCall } from "../src/extend/slots"
import { diagnose, diagnosisText, lastSeen, type ReachInput } from "../src/web-client/diagnosis"
import { longestWaitingFirst, type WebFinAsk } from "../src/web-client/inbox"
import { said } from "../src/lib/fin-report-words"
import { quietLine } from "../src/lib/quiet-device"
import { AccountSessions } from "@mako/protocol/account-sessions"
import { AccountEventSchema } from "@mako/protocol/account-events"
import { barFrom, forward, percentWords, sentWords, stepFraction, stepWords } from "../src/web-client/move-progress"
import { endMove, followedWays, listedMove, movesStore, putMove, stepHeard } from "../src/web-client/moves"
import { checkDeviceMove, followAnswer, installOnDevice, moveKept, startMove } from "../src/web-client/move-actions"
import { movePlaceRow, moveStripTitle, type DeviceCheck } from "../src/web-client/move-rows"
import type { DevicePlace } from "../src/web-client/places"
import { deskApexes, webRoute, type ListedWebApex } from "../src/web-client/apexes"
import type { Place } from "@mako/host/contracts/run-places"
import type { DeviceMoveCheck } from "@mako/host/contracts/device-move-check"
import { cloudSwitchLabel } from "@mako/host/contracts/cloud-placement"
import { placeRowFix } from "../src/lib/place-fixes"
import { harnessLabel } from "../src/lib/harness-label"
import { MOVE_WORDS } from "../src/lib/move-words"
import { railTopRows } from "../src/lib/rail-top-rows"
import { threadStatusLabel } from "../src/lib/live-mark-state"
import { fixtureHarnesses } from "../src/dev/harness-fixtures"
import { threadsStore } from "../src/state/thread-store"
import { continueChoice, startContinue, webContinues } from "../src/web-client/continue-actions"
import { continueRefusalShown } from "@mako/host/contracts/cloud-continues"
import { appKey, appShownAs, appsStore, loopbackTarget, readApp, serversOf, withPath } from "../src/web-client/previews"
import { cloudReach } from "../src/web-client/trouble-state"
import { CloudRecoveryError, OwnerUnavailableError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { WebConversations } from "../src/web-client/conversations"
import { cloudHold } from "../src/state/cloud-recovery"
import { gatewayHostCalls } from "@mako/host/contracts/gateway-host-calls"
import { JsonSchema, LinkClosedError, Payload, RouteMovedError, problem, streamNoticeText, type ClientSession, type EventFrame, type Json, type Operation, type Reply, type Subscription } from "@mako/protocol"
import { connectStep, macConnection } from "../src/web-client/mac-connection"
import { reachLog, reachStore } from "../src/web-client/reach"
import { chipReading, effortControl, modeLabel, modeSummary, type SettingsReading } from "../src/web-client/thread-settings"
import type { LiveSessionMode } from "@mako/host/contracts/providers-acp"
import type { ModelOption, SessionModel } from "@mako/sessions/settings"
import { encodeChunkPack, type PackedChunk } from "@mako/protocol/records"
import type { WaitingMessage } from "@mako/protocol/waiting"
import { z } from "zod"
import { AccountList, accountListStore, type WebDevice } from "../src/web-client/account-list"
import { WebCopies } from "../src/web-client/copies"
import type { CopyAnswer } from "@mako/host/contracts/copy-history"

/** A call to the Mac as the gateway carries it: its arguments, each a runtime value. */
const MacCallArgsSchema = z.object({ args: z.array(z.object({ value: z.unknown() })) })
const WebSessionStartSchema = z.object({ session: z.string().uuid(), webSource: z.object({
  account: z.string(), device: z.string(), thread: z.string(), session: z.string(), conversation: z.string(), generation: z.number(), folder: z.string(), branch: z.string()
}) })
/** What an install on another device asks for. */
const InstallAskSchema = z.object({ action: z.string(), harness: z.string() })
/** A move's ID. */
const MoveIdSchema = z.string().min(1)
// What the window's own code writes of a conversation goes through the door (`receiveLive`), or the suite fails.
failAroundTheDoor(acpStore, receivingLive, readingLive)

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const STUDIO = uuid(900)
const at = (minutes: number) => new Date(Date.parse("2026-10-28T12:00:00Z") + minutes * 60_000).toISOString()

function row(n: number, fields: Partial<ListedSession>): ListedSession {
  return {
    session: uuid(n),
    thread: uuid(100),
    conversation: `c${n}`,
    harness: "claude",
    state: "idle",
    folder: "/Users/ana/api",
    createdAt: at(n),
    activityAt: at(n),
    generation: 1,
    runsOn: { kind: "cloud", threadId: "t-0123456789abcdef" },
    listedAt: at(n),
    ...fields,
  }
}

const devices = new Map([[STUDIO, { id: STUDIO, kind: "desktop", name: "Studio", platform: "macOS" }]])

test("a Fin placed on another device goes under the Apex whose row names it, as listedApexOf reads it, and one list folds once", () => {
  const fin = (n: number): ListedFin => ({ thread: uuid(900 + n), name: `fin-${n}`, harness: "claude", state: { kind: "idle" }, startedAt: at(1) })
  const apex = row(1, { thread: uuid(800), threadTitle: "Lead", fins: [fin(1), fin(2)] })
  // A second Session of the Apex's own Thread names its Fins too; a Thread never sits under itself.
  const twin = row(2, { thread: uuid(800), fins: [fin(1)] })
  const placed = row(3, { thread: uuid(901), runsOn: { kind: "device", deviceId: STUDIO } })
  const self = row(4, { thread: uuid(902), fins: [fin(2), fin(3)] })
  const alone = row(5, { thread: uuid(903) })
  const list = { rows: [apex, twin, placed, self, alone], devices, quiet: new Map(), waiting: new Map(), archived: [] }
  const folded = foldThreads(list)
  for (const listed of [...folded.threads, ...folded.placed])
    for (const session of listed.sessions) assert.deepEqual(session.summary.parent, listedApexOf(session.row, list.rows), session.row.thread)
  // A Thread whose own row names it among its Fins goes under the other Apex that does; a Fin of a Fin under that Fin.
  assert.deepEqual(folded.placed.map((thread) => [thread.id, thread.apex?.thread]).sort(), [[uuid(901), uuid(800)], [uuid(902), uuid(800)], [uuid(903), uuid(902)]])
  assert.equal(foldThreads(list), folded, "the list, the desk and each open Thread share one fold of a list")
  assert.notEqual(foldThreads({ ...list }), folded, "a changed list folds again")
})

test("one row per Thread, folded by its ID, the ones that need the person first", () => {
  const rows = [
    row(1, { thread: uuid(100), harness: "claude", threadTitle: "Fix retries" }),
    row(2, { thread: uuid(100), harness: "codex", state: "working" }),
    row(3, { thread: uuid(200), state: "waiting", waitingOn: "Approve: npm test", runsOn: { kind: "device", deviceId: STUDIO } }),
    row(4, { thread: uuid(300), state: "idle", activityAt: at(50) }),
  ]
  const { threads } = foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] })
  assert.deepEqual(threads.map((thread) => [thread.id, thread.standing]), [[uuid(200), "waiting"], [uuid(100), "working"], [uuid(300), "idle"]])
  const folded = threads.find((thread) => thread.id === uuid(100))
  assert.equal(folded?.sessions.length, 2)
  assert.equal(folded?.title, "Fix retries")
  assert.equal(folded?.where, "the cloud")
  assert.equal(folded?.project, "api")
  assert.equal(threads[0]?.where, "Studio")
  assert.equal(threads[0]?.waitingOn, "Approve: npm test")
  assert.equal(openingSession(folded!).row.conversation, "c2", "a Thread opens on the Session at work")
  // The host's own mapping lists each row, as a Mac's window does.
  assert.equal(threads[0]?.sessions[0]?.summary.waitingOn, "Approve: npm test")
  assert.equal(threads[0]?.sessions[0]?.owner.kind, "device")
})

test("the phone folds the account's Sessions into Threads as a Mac's rail does: one rule, the same rows, the same Threads", async () => {
  // Another Mac's Thread of three Sessions (its second a fork, its third another harness), listed out of order; a cloud
  // Thread of two; two Threads of one Session each that share a title, as two Threads made with one prompt do.
  const rows = [
    row(13, { thread: uuid(500), harness: "cursor", runsOn: { kind: "device", deviceId: STUDIO }, threadTitle: "Find the flaky payments test" }),
    row(11, { thread: uuid(500), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, threadTitle: "Find the flaky payments test" }),
    row(12, { thread: uuid(500), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, threadTitle: "Find the flaky payments test", title: "Fork of the flaky test" }),
    row(14, { thread: uuid(600), harness: "claude" }),
    row(15, { thread: uuid(600), harness: "opencode", state: "working" }),
    row(16, { thread: uuid(700), runsOn: { kind: "device", deviceId: STUDIO }, threadTitle: "Run the payments suite" }),
    row(17, { thread: uuid(800), runsOn: { kind: "device", deviceId: STUDIO }, threadTitle: "Run the payments suite" }),
  ]
  const { threads } = foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] })
  // The rail reads its modules' stores at import, which keep drafts in the browser's storage.
  const kept = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) } })
  const { foldThreads: foldRail } = await import("../src/lib/thread-fold")
  // What a Mac's window holds for each row the account lists (`selectAcpPresence` of the host's `listedSummary`): no
  // Thread of this Mac's store, so its Thread is the one the row names.
  const sessions = threads.flatMap((thread) => thread.sessions)
  const rail = foldRail(
    sessions.map(({ summary }) => ({
      kind: "live" as const,
      key: summary.session.id,
      presence: { key: summary.session.id, harness: summary.session.harness, cwd: summary.session.cwd, createdAt: summary.createdAt, status: "ready" as const, threadId: summary.threadId, sessionId: summary.sessionId, elsewhere: summary.elsewhere },
    })),
    {},
    {}
  )
  const railThreads = sessions
    .map((session) => session.row.conversation)
    .filter((conversation) => !rail.hidden.has(conversation))
    .map((lead) => rail.byLead.get(lead)?.members.map((member) => member.key) ?? [lead])
  assert.deepEqual(
    threads.map((thread) => thread.sessions.map((session) => session.row.conversation)).sort(),
    railThreads.sort(),
    "the same Sessions make each Thread, in the same order, on the phone and on a Mac"
  )
  assert.equal(threads.length, 4, "a fork is a Session of its Thread; two Threads with one title stay two")
  assert.deepEqual(threads.find((thread) => thread.id === uuid(500))?.sessions.map((session) => session.row.conversation), ["c11", "c12", "c13"])
})

test("a quiet device's rows stand as it left them, none at work, and its Thread says when it was seen", () => {
  const rows = [row(5, { thread: uuid(400), state: "waiting", waitingOn: "Approve: rm", runsOn: { kind: "device", deviceId: STUDIO } })]
  const { threads } = foldThreads({ rows, devices, quiet: new Map([[STUDIO, at(-180)]]), waiting: new Map(), archived: [] })
  assert.equal(threads[0]?.standing, "idle")
  assert.equal(threads[0]?.waitingOn, undefined)
  assert.equal(threads[0]?.quietSince, at(-180))
  assert.equal(threads[0]?.sessions[0]?.summary.session.status, "ready", "the host's quiet status")
})

test("archived cloud Threads fold apart, as the account keeps them", () => {
  const archived = [{ thread: "t-00000000000000aa", move: uuid(7), archivedAt: at(10), sessions: [row(6, { thread: uuid(500) })] }]
  const { threads, archived: folded } = foldThreads({ rows: [], devices, quiet: new Map(), waiting: new Map(), archived })
  assert.equal(threads.length, 0)
  assert.equal(folded[0]?.archived?.move, uuid(7))
})

test("a route survives its address: Back, a reload and a notification land where they should", () => {
  const routes: WebRoute[] = [{ kind: "list" }, { kind: "thread", thread: uuid(1) }, { kind: "thread", thread: uuid(1), session: uuid(2) }, { kind: "thread", thread: uuid(1), session: uuid(2), fins: [uuid(3), uuid(4)] }, { kind: "new" }, { kind: "settings" }, { kind: "settings", section: "usage" }]
  // At the root of the app's own host, and under a path of another's.
  for (const base of ["/", "/app/"])
    for (const route of routes) {
      const href = new URL(routeHref(route, base), "https://example.test")
      assert.deepEqual(parseRoute(href.pathname, href.search, base), route, `${base} ${href.pathname}`)
    }
  assert.deepEqual(parseRoute("/elsewhere", "", "/app/"), { kind: "list" })
  assert.deepEqual(parseRoute("/elsewhere", "", "/"), { kind: "list" })
})

test("a repository typed in any of Git's shapes is the cloud's", () => {
  assert.equal(typedRepository("verbiflow/mako")?.url, "https://github.com/verbiflow/mako")
  assert.equal(typedRepository("git@github.com:verbiflow/mako.git")?.url, "https://github.com/verbiflow/mako")
  assert.equal(typedRepository("https://github.com/verbiflow/mako/")?.url, "https://github.com/verbiflow/mako")
  assert.equal(typedRepository("https://gitlab.com/a/b"), undefined)
})

/** A web connection as the gateway gives it: a JWT whose `exp` and `iat` are seconds on the gateway's clock, `expiresAt` in ms. */
function signedToken(asked: number, issuedAt: number, lifeSeconds: number) {
  const head = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT" })).toString("base64url")
  const claims = Buffer.from(JSON.stringify({ sub: uuid(2), did: uuid(1), iat: issuedAt, exp: issuedAt + lifeSeconds, n: asked })).toString("base64url")
  return { token: `${head}.${claims}.sig${asked}`, expiresAt: (issuedAt + lifeSeconds) * 1000 }
}

for (const change of ["account", "device", "neither"]) test(`a separate browser renewal during the final variable write changes ${change}`, async (t) => {
  let account = uuid(2)
  let device = uuid(1)
  let connections = 0
  const gateway = new Gateway({
    origin: "https://example.test",
    connect: async () => ({
      ...signedToken(++connections, Math.floor(Date.now() / 1000), 300),
      deviceId: device,
      account: { id: account, name: "Ana", email: "ana@example.com", image: null, entitlements: [] },
    }),
  })
  const end = setVariablesWriter(webVariablesWriter(gateway, account, device))
  gateway.onSignedOut(end)
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let writes = 0
  let approvals = 0
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    if (init.method === "GET") return new Response(null, { status: connections === 1 ? 401 : 204 })
    if (++writes === 2) {
      held.resolve()
      await release.promise
    }
    return new Response(null, { status: 204 })
  })
  try {
    if (change === "neither") {
      const field = { name: "FIELD", value: "fixture", scope: "thread" as const, thread: uuid(4) }
      await assert.rejects(webVariablesWriter(gateway, account, device)(field, () => false), /sign-in changed/)
      await assert.rejects(webVariablesWriter(gateway, uuid(5), device)(field, () => true), /sign-in changed/)
      await assert.rejects(webVariablesWriter(gateway, account, uuid(5))(field, () => true), /sign-in changed/)
      assert.equal(writes, 0)
    }
    const saving = answerVariables({ names: ["ONE", "TWO"], scope: "thread", thread: uuid(4), cwd: "/demo" },
      { ONE: "one", TWO: "two" }, true, async () => { approvals++; return true })
    await held.promise
    assert.equal(connections, 1, "both writes use one connection")
    if (change === "account") account = uuid(5)
    if (change === "device") device = uuid(3)
    const renewal = gateway.rest("GET", "/refresh")
    if (change === "neither") await renewal
    else await assert.rejects(renewal, SignedOutError)
    release.resolve()
    assert.equal(await saving, change === "neither")
    assert.equal(approvals, change === "neither" ? 1 : 0)
    assert.equal(writes, 2)
  } finally {
    end()
    setVariablesWriter(undefined)
    gateway.close()
  }
})

test("a connection token is renewed before it runs out, never on every ask, however short it lives or wrong the phone's clock", async () => {
  // A gateway once sent `expiresAt` in seconds. Read as milliseconds, every token looked due at once: a phone
  // fetched a fresh one before every request and every second in each socket (72 a minute with two open).
  for (const [lifeSeconds, skewMs] of [[20, 0], [300, 0], [300, 10 * 60_000], [300, -10 * 60_000]] as const) {
    let asked = 0
    const gateway = new Gateway({
      origin: "https://example.test",
      connect: async () => {
        asked++
        // The gateway's clock is the phone's off by `skewMs`.
        const { token, expiresAt } = signedToken(asked, Math.floor((Date.now() - skewMs) / 1000), lifeSeconds)
        return { token, expiresAt, deviceId: uuid(1), account: { id: uuid(2), name: "Ana", email: "ana@example.test", image: null, entitlements: [] } }
      },
    })
    const label = `a ${lifeSeconds}s token, the phone's clock ${skewMs / 60_000} min off`
    const first = await gateway.connection()
    const again = await Promise.all([gateway.connection(), gateway.connection()])
    assert.deepEqual([first.token, ...again.map((connection) => connection.token)], Array(3).fill(first.token), `${label}: kept while it's good`)
    assert.equal(asked, 1, label)
    const renewIn = renewAtMs(first.token, first.expiresAt) - Date.now()
    const due = Math.max(lifeSeconds - 60, lifeSeconds / 2) * 1000
    assert.ok(Math.abs(renewIn - due) < 1_000, `${label}: due in ${renewIn} ms, not ${due}`)
    gateway.close()
  }
  // A token that doesn't say its own lifetime is measured against its expiry, in ms.
  assert.ok(Math.abs(renewAtMs("opaque", Date.now() + 300_000) - Date.now() - 240_000) < 1_000)
  // The gateway's own tokens say: even an `expiresAt` in seconds, as a gateway once sent, renews on the token's life.
  let asked = 0
  const old = new Gateway({
    origin: "https://example.test",
    connect: async () => {
      asked++
      const { token, expiresAt } = signedToken(asked, Math.floor(Date.now() / 1000), 300)
      return { token, expiresAt: expiresAt / 1000, deviceId: uuid(1), account: { id: uuid(2), name: "Ana", email: "ana@example.test", image: null, entitlements: [] } }
    },
  })
  await Promise.all([old.connection(), old.connection()])
  await old.connection()
  assert.equal(asked, 1, "an older gateway's seconds still renew once per token")
  old.close()
})

test("a row says one fact under its title: what it waits on, that it failed or works, else its project", () => {
  // A machine of the person's own beside the Mac, as #468's Settings › Devices & sync › Devices adds one.
  const BUILD_BOX = uuid(960)
  const rows = [
    row(10, { thread: uuid(110), state: "waiting", waitingOn: "Approve: npm test" }),
    row(11, { thread: uuid(111), state: "failed" }),
    row(12, { thread: uuid(112), state: "working" }),
    row(13, { thread: uuid(113), runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/ana/web" }),
    row(14, { thread: uuid(114) }),
    row(15, { thread: uuid(115), runsOn: { kind: "device", deviceId: BUILD_BOX }, folder: "/srv/mako" }),
  ]
  const withMachine = new Map([...devices, [BUILD_BOX, { id: BUILD_BOX, kind: "runtime", name: "build-box", platform: "Linux x64" }]])
  const { threads } = foldThreads({ rows, devices: withMachine, quiet: new Map(), waiting: new Map(), archived: [] })
  const said = (id: number, named = false) => rowDetail(threads.find((thread) => thread.id === uuid(id))!, named)
  assert.deepEqual(said(110), { text: "Approve: npm test", tone: "attention" })
  assert.deepEqual(said(111), { text: "Failed", tone: "negative" })
  assert.deepEqual(said(112), { text: "Working", tone: "working" })
  assert.deepEqual(said(113), { text: "web", tone: "faint", place: "device" }, "one Mac: its name goes without saying")
  assert.deepEqual(said(113, true), { text: "Studio · web", tone: "faint", place: "device" }, "several: the Mac is named, then the project, as the bar says them")
  const studio = threads.find((thread) => thread.id === uuid(113))!
  assert.equal(said(113, true).text, subtitle(studio, studio.sessions[0]!), "the list's row and the Thread's bar say where it runs in one order")
  assert.deepEqual(said(114, true), { text: "api", tone: "faint", place: "cloud" }, "the cloud is its glyph, never a word again")
  assert.deepEqual(said(115, true), { text: "build-box · mako", tone: "faint", place: "machine" }, "a machine: its name, then the project, under a server")
  const machine = threads.find((thread) => thread.id === uuid(115))!
  assert.equal(said(115, true).text, subtitle(machine, machine.sessions[0]!), "the list's row and the Thread's bar say a machine's place in one order")
})

test("a Thread starts on a device that's on, the one last used first, else the cloud; one that's off or behind is listed, not chosen", () => {
  const LAPTOP = uuid(901)
  const BOX = uuid(903)
  const NAS = uuid(904)
  const up = { up: true, at: at(-60), quiet: false }
  const twoMacs = new Map([
    [STUDIO, { id: STUDIO, kind: "desktop", name: "Studio", platform: "macOS", link: up }],
    [LAPTOP, { id: LAPTOP, kind: "desktop", name: "Laptop", platform: "macOS", link: up }],
    [uuid(902), { id: uuid(902), kind: "browser", name: "Safari", platform: "iOS" }],
  ])
  const rows = [row(20, { runsOn: { kind: "device", deviceId: STUDIO }, activityAt: at(5) }), row(21, { runsOn: { kind: "device", deviceId: LAPTOP }, activityAt: at(9) })]
  const now = Date.parse(at(10))
  const listed = places({ rows, devices: twoMacs, quiet: new Map(), phase: "live" }, true, now)
  assert.deepEqual(listed.map((place) => placeKey(place)), [LAPTOP, STUDIO, CLOUD_PLACE], "browsers aren't places; the cloud comes last")
  assert.equal(placeKey(defaultPlace(listed, undefined)!), LAPTOP)
  assert.equal(placeKey(defaultPlace(listed, STUDIO)!), STUDIO, "the place last started from, while it can start one")
  const laptopOff = places({ rows, devices: twoMacs, quiet: new Map([[LAPTOP, at(0)]]), phase: "live" }, true, now)
  assert.deepEqual(laptopOff.map((place) => placeKey(place)), [STUDIO, LAPTOP, CLOUD_PLACE], "a Mac that's off goes after the ones that are on")
  assert.equal(placeKey(defaultPlace(laptopOff, LAPTOP)!), STUDIO, "remembered but off: the next that can start one")
  assert.equal(places({ rows, devices: twoMacs, quiet: new Map(), phase: "live" }, false, now).some((place) => place.kind === "cloud"), false, "no cloud without the plan")
  // A Linux machine of the person's own is a place as a Mac is, under its server; one behind on Mako is listed and
  // can't be chosen, and a machine whose link went quiet reads as asleep or off since then.
  const withMachines = new Map<string, WebDevice>([
    ...twoMacs,
    [BOX, { id: BOX, kind: "runtime", name: "build-box", platform: "Linux x64", appVersion: "0.4.0", link: up }],
    [NAS, { id: NAS, kind: "runtime", name: "nas", platform: "Linux arm64", appVersion: "0.1.37", link: up }],
  ])
  const all = places({ rows: [...rows, row(22, { runsOn: { kind: "device", deviceId: BOX }, activityAt: at(7) })], devices: withMachines, quiet: new Map(), phase: "live" }, true, now)
  assert.deepEqual(all.map((place) => placeKey(place)), [LAPTOP, BOX, STUDIO, NAS, CLOUD_PLACE], "a machine among the Macs by when it was used; one behind after those that can start")
  const box = all.find((place) => place.key === BOX)!
  assert.deepEqual([box.mark, startable(box)], ["machine", true])
  const nas = all.find((place) => place.key === NAS)!
  assert.deepEqual([startable(nas), placeLine(nas, now)], [false, "Needs Mako's update"])
  assert.deepEqual(awakeMacs({ rows, devices: withMachines, quiet: new Map(), phase: "live" }).map((place) => place.key), [LAPTOP, STUDIO], "what reads a Mac's settings asks a Mac, never a machine")
})

test("a Mac's projects are its Sessions' folders, a worktree's counted for its project, newest first", () => {
  const rows = [
    row(30, { runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/ana/api", activityAt: at(1) }),
    row(31, { runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/ana/.mako/worktrees/w1/api", activityAt: at(8) }),
    row(32, { runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/ana/web", activityAt: at(4) }),
    row(33, { runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/ana/.mako/worktrees/gone/api", activityAt: at(9) }),
    row(34, { folder: "/home/node/cloud-only", activityAt: at(9) }),
  ]
  const worktrees = { root: "/Users/ana/.mako/worktrees", worktrees: [{ path: "/Users/ana/.mako/worktrees/w1/api", thread: uuid(77), repoRoot: "/Users/ana/api", project: "/Users/ana/api", branch: "mako/w1", base: "abc", createdAt: 0 }] }
  assert.deepEqual(macProjects(rows, STUDIO, undefined), [], "legacy worktrees stay hidden until their owner resolves them")
  // SAFETY: a worktree as `mako:worktrees` answers it; its Thread ID is a branded string.
  const projects = macProjects(rows, STUDIO, worktrees as Parameters<typeof macProjects>[2])
  assert.deepEqual(projects.map((project) => [project.name, project.usedAt]), [["api", Date.parse(at(8))], ["web", Date.parse(at(4))]])
})

test("New lists each device root, joins only matching origins and removes stale choices without cloning", () => {
  const pc = uuid(901)
  const box = uuid(902)
  const project = (deviceId: string, folder: string, n: number, url?: string) =>
    row(n, { runsOn: { kind: "device", deviceId }, folder: "/worktrees/own", project: { folder }, ...url && { repository: { url } } })
  const url = "https://github.com/Example/Store"
  const rows = [
    project(STUDIO, "/Users/someone/store", 1, url),
    project(pc, "D:\\work\\storefront", 2, url.toLowerCase()),
    project(box, "/srv/store", 3),
    project(STUDIO, "/srv/store", 4),
    row(5, { folder: "/srv/cloud" }),
  ]
  const index = new DeviceProjects()
  const projects = index.read(rows)
  const devices = new Set([STUDIO, pc, box])
  assert.deepEqual(projectLocations(projects, devices).map((group) => group.map(({ device, name }) => [device, name])), [
    [[STUDIO, "store"]], [[box, "store"]], [[pc, "storefront"], [STUDIO, "store"]],
  ])
  const studio = projects.filter((each) => each.device === STUDIO)
  assert.equal(draftProject(studio, undefined), undefined, "recency never chooses an unrequested project")
  assert.equal(draftProject(studio, undefined, "/removed"), undefined, "a stale remembered path needs an explicit choice")
  const pinned = draftProject(studio, undefined, studio[1]!.id)
  assert.equal(pinned, studio[1]!.id)
  assert.equal(draftProject([...studio].reverse(), pinned), pinned)
  assert.equal(draftProject(studio.slice(0, 1), pinned), undefined, "a removed project never redirects the draft")
  assert.equal(draftProject(studio, null), undefined, "an ambiguous destination waits for a choice")
  assert.equal(index.read(rows), projects)
  assert.equal(index.read(rows.map((entry) => ({ ...entry, state: "working" }))), projects, "turn status alone changes no project")
  const conflicted = index.read([...rows, project(pc, "D:\\work\\storefront", 6, "https://github.com/other/store")])
  assert.equal(projectLocations(conflicted, devices).length, 4, "conflicting origin evidence keeps the destinations separate")
  assert.equal(conflicted.find((entry) => entry.device === box), projects.find((entry) => entry.device === box), "an unrelated project stayed put")
  assert.equal(projectLocations(index.read(rows), new Set([box])).length, 1, "removing devices hides their locations even with old rows")
  assert.equal(index.read(rows.slice(1)).length, 3, "the last session leaving removes that checkout")
  const twin = project(STUDIO, "/srv/twin", 7, url)
  const together = index.read([twin, rows[0]!])
  assert.deepEqual(projectLocations(together, devices).map((each) => each.map((location) => location.id)), [["/srv/twin", "/Users/someone/store"]])
  assert.equal(index.read([{ ...twin, generation: 2 }])[0]?.source.generation, 2, "unchanged activity does not retain an old owner generation")
  assert.deepEqual(index.read([{ ...twin, state: "moving" }]), [])
  assert.deepEqual(index.read([]), [])
})

test("New lists one project folder of several repositories as one project on every device, and offers to set it up on a device without it", () => {
  const pc = uuid(903)
  const identity = "github.com/example/api/.."
  const rows = [
    row(1, { runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/someone/monorepo/api", project: { folder: "/Users/someone/monorepo", identity } }),
    row(2, { runsOn: { kind: "device", deviceId: pc }, folder: "C:\\Users\\someone\\mako\\api", project: { folder: "C:\\Users\\someone\\mako", identity } }),
    row(3, { runsOn: { kind: "device", deviceId: pc }, folder: "C:\\Users\\someone\\notes", project: { folder: "C:\\Users\\someone\\notes" } }),
  ]
  const projects = new DeviceProjects().read(rows)
  const groups = projectLocations(projects, new Set([STUDIO, pc])).sort((a, b) => b.length - a.length)
  assert.deepEqual(groups.map((group) => group.map(({ device, name }) => `${device === pc ? "pc" : "studio"} ${name}`).sort()), [["pc mako", "studio monorepo"], ["pc notes"]], "named differently on each device, one project")
  // Set up on the Studio, which lacks notes: the choice names notes' owner and folder there, which a start asks.
  const notes = groups[1]![0]!
  const choice = setUpChoice(notes)
  assert.deepEqual(setUpOf(choice), { device: pc, folder: "C:\\Users\\someone\\notes", name: "notes" })
  assert.equal(draftProject(projects.filter((each) => each.device === STUDIO), choice), choice, "a set-up choice stands though the device has no such project yet")
  assert.equal(setUpOf("/Users/someone/notes"), undefined)
  assert.equal(setUpOf("set-up:not json"), undefined)
})

test("a phone opens a nested Fin through its listed owner and drops stale or ambiguous answers", async t => {
  const before = accountListStore.get()
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const root = row(1, { runsOn: { kind: "device", deviceId: STUDIO } })
  const first = row(2, { thread: uuid(101) })
  const leaf = row(3, { thread: uuid(102) })
  const web = new WebConversations({ gateway, deviceId: uuid(7), account: uuid(2),
    row: id => accountListStore.get().rows.find(entry => entry.conversation === id) })
  try {
    accountListStore.set({ accountId: uuid(2), phase: "live", rows: [root], quiet: new Map() })
    const session = listedSession(root, accountListStore.get())
    const path = [first.thread, leaf.thread]
    const signal = new AbortController().signal
    const location = (parent: ListedSession, child: ListedSession) => ({
      parent: { thread: parent.thread, session: parent.session },
      agent: { bindingId: "mako:children", provider: child.harness, title: "Inspect", child: {
        thread: child.thread, session: child.session, conversation: child.conversation,
      } },
    })
    const calls = t.mock.method(web, "call", async (_id: string, _channel: string, args: string[]) =>
      args[0] === root.conversation ? location(root, first) : location(first, leaf))
    const opened = await web.resolveFin(session, path, signal)
    assert.deepEqual(calls.mock.calls.map(call => call.arguments), [
      [root.conversation, "mako:live-fin", [root.conversation, first.thread]],
      [root.conversation, "mako:live-fin", [first.conversation, leaf.thread]],
    ])
    assert.equal(opened.row.conversation, leaf.conversation)
    assert.equal(opened.owner.stream, session.owner.stream.replace(root.conversation, leaf.conversation))
    assert.equal(opened.summary.accountListed, undefined)
    assert.deepEqual(opened.summary.parent, { thread: first.thread, session: first.session })
    const resolve = () => web.resolveFin(session, path, signal)
    await assert.rejects(web.resolveFin(session, [first.thread, root.thread], signal))
    const leaving = new AbortController()
    const left = web.resolveFin(session, path, leaving.signal)
    leaving.abort()
    await assert.rejects(left)
    assert.equal(calls.mock.callCount(), 3)
    for (const rows of [[root, first], [root, root], [{ ...root, generation: 2 }], [row(1, {})], []]) {
      const pending = resolve()
      accountListStore.set({ rows })
      await assert.rejects(pending)
      accountListStore.set({ rows: [root] })
    }
    const pending = resolve()
    accountListStore.set({ accountId: uuid(3) })
    await assert.rejects(pending)
    accountListStore.set({ accountId: uuid(2) })
    calls.mock.mockImplementation(async () => location(leaf, first))
    await assert.rejects(resolve())
  } finally {
    web.stopKeeping()
    accountListStore.set(before)
    gateway.close()
  }
})

test("a Fin reopens cold on a verified new owner, including after a peek, without dropping the draft", t => withStorage(async () => {
  const before = accountListStore.get()
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  const root = row(81, { thread: uuid(810), runsOn: { kind: "device", deviceId: STUDIO } })
  const moved = row(81, { thread: root.thread, runsOn: { kind: "device", deviceId: uuid(901) } })
  const child = row(82, { thread: uuid(820), runsOn: root.runsOn })
  const id = child.conversation
  const key = threadDraftKey(uuid(2), id)
  const web = new WebConversations({ gateway, deviceId: uuid(7), account: uuid(2),
    row: conversation => accountListStore.get().rows.find(entry => entry.conversation === conversation) })
  t.mock.method(web, "call", async () => ({
    parent: { thread: root.thread, session: root.session },
    agent: { bindingId: "mako:children", provider: child.harness, title: "Inspect", child },
  }))
  const resolve = (owner: ListedSession) => web.resolveFin(listedSession(owner, accountListStore.get()), [child.thread], new AbortController().signal)
  const held = () => acpStore.get().conversations[id]
  const close: (() => void)[] = []
  try {
    accountListStore.set({ accountId: uuid(2), phase: "live", rows: [root], quiet: new Map() })
    const a = await resolve(root)
    const paint = (summary: typeof a.summary, text: string) => applyLiveSnapshot({
      ...summary, revision: 4, base: null, permissions: [], requests: [], blocks: [{ type: "text", text }],
    })
    const peek = web.peek(a)
    paint(a.summary, "unverified")
    peek()
    const first = web.open(a)
    assert.deepEqual(held()?.blocks, [], "a peek without a verified origin must not paint")
    paint(a.summary, "A")
    stagePrompt(id, { id: "pending", text: "Unconfirmed", attachments: [] })
    first()
    const warm = web.open(a)
    assert.deepEqual(held()?.blocks, [{ type: "text", text: "A" }])
    warm()
    noteSending(key, "pending", "Unconfirmed")
    writeDraft(key, "Next question")
    const draft = readDraft(key)
    assert.equal(draft?.text, "Next question")
    assert.equal(draft.sending?.pending, "Unconfirmed")
    accountListStore.set({ rows: [moved] })
    assert.throws(() => web.open(a), /changed/)
    const b = await resolve(moved)
    assert.throws(() => web.open({ ...b, owner: a.owner }), /changed/)
    const opening = web.open(b)
    assert.deepEqual(held()?.blocks, [], "no frame of A while B answers")
    assert.equal(held()?.projection, undefined)
    assert.equal(held()?.pendingPrompts?.[0]?.id, "pending")
    paint(b.summary, "B")
    opening()
    const reopened = web.open(b)
    assert.deepEqual(held()?.blocks, [{ type: "text", text: "B" }])
    reopened()
    // A local Fin can later have its own independent account row on another device.
    accountListStore.set({ rows: [moved, child] })
    assert.throws(() => web.open(b), /changed/)
    const listed = listedSession(child, accountListStore.get())
    const release = web.peek(listed)
    assert.deepEqual(held()?.blocks, [])
    paint(listed.summary, "Independent")
    close.push(web.open(listed), release)
    assert.deepEqual(held()?.blocks, [{ type: "text", text: "Independent" }])
    assert.deepEqual(readDraft(key), draft)
  } finally {
    for (const stop of close) stop()
    web.stopKeeping()
    unlistLive([id])
    accountListStore.set(before)
    gateway.close()
  }
}))

test("removing a device withdraws held pages and rejects late reads before Sessions are unlisted", t => withStorage(async storage => {
  const before = accountListStore.get()
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const own = row(40, { runsOn: { kind: "device", deviceId: STUDIO } })
  const other = row(41, { thread: uuid(41) })
  const account = uuid(2)
  const stream = Promise.withResolvers<EventFrame>()
  const following = Promise.withResolvers<void>()
  const withdrawn = Promise.withResolvers<void>()
  const grant = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  const listed = { sessions: [own, other], seq: 7 }
  const removed = t.mock.method(gateway.session, "removed", () => {})
  t.mock.method(gateway, "rest", async (_method: string, path: string) => {
    if (path === "/v1/previews") {
      requested.resolve()
      await grant.promise
      return { url: "https://files.example.com" }
    }
    if (path === "/v1/devices") return { devices: [...devices.values()] }
    return listed
  })
  let followingSettled = false
  t.mock.method(gateway.session, "subscribe", ({ stream: name }: { stream: string }): Subscription => ({
    next: () => {
      if (!name.startsWith("account:") || followingSettled) return new Promise<never>(() => undefined)
      followingSettled = true
      following.resolve()
      return stream.promise
    },
    close: () => {},
  }))
  const list: AccountList = new AccountList(gateway, account, (device, rows) => {
    web.withdrawDevice(device, rows)
    withdrawn.resolve()
  })
  const web = new WebConversations({ gateway, deviceId: uuid(7), account, row: id => list.byConversation(id) })
  t.mock.method(web, "call", async () => ({ thumbnailUrl: "mako-file://asset/fixture/view.jpg" }))
  let release: (() => void) | undefined
  try {
    list.start()
    await following.promise
    const session = listedSession(list.byConversation(own.conversation)!, accountListStore.get())
    release = web.peek(session)
    applyLiveSnapshot({ ...session.summary, revision: 1, base: null, permissions: [], requests: [], blocks: [{ type: "text", text: "Held" }] })
    assert.ok(acpStore.get().conversations[own.conversation])
    const late = web.bridge.readLiveFile(own.conversation, "view.jpg", "preview")
    await requested.promise
    const usageEpoch = accountListStore.get().usageEpoch
    stream.resolve({ v: 1, stream: `account:${account}`, seq: 8, at: at(8), event: Payload.of({ type: "device-removed", deviceId: STUDIO, reason: "removed", by: uuid(7) }) })
    await withdrawn.promise
    assert.notEqual(accountListStore.get().usageEpoch, usageEpoch, "device removal invalidates usage before a late reply can restore it")
    assert.equal(acpStore.get().conversations[own.conversation], undefined)
    assert.deepEqual(accountListStore.get().rows.map(row => row.session), [other.session])
    grant.resolve()
    await assert.rejects(late, /Thread changed/)
    await list.refresh()
    assert.equal(list.byConversation(own.conversation), undefined)
    assert.deepEqual(list.rows().map(row => row.session), [other.session])
    assert.equal(accountListStore.get().devices.has(STUDIO), false)
    await list.removeDevice(STUDIO)
    assert.equal(removed.mock.callCount(), 1)
    assert.equal(storage.get(`mako:web:list:${account}`)?.includes(own.conversation), false)
  } finally {
    release?.()
    web.stopKeeping()
    list.stop()
    gateway.close()
    accountListStore.set(before)
  }
}))

test("a browser drops a page that moved during its read or grant", async t => {
  const before = accountListStore.get()
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  try {
    const device = row(1, { runsOn: { kind: "device", deviceId: STUDIO } })
    const machine = row(1, {})
    let current = device
    accountListStore.set({ accountId: uuid(2), rows: [device], quiet: new Map() })
    const web = new WebConversations({ gateway, deviceId: uuid(7), account: uuid(2), row: () => current })
    const page = { previewUrl: "mako-file://asset/fixture/report.html", contents: "REV-A" }
    t.mock.method(web, "call", async () => page)
    const read = () => web.bridge.readLiveFile(device.conversation, "report.html", "preview")
    const grants = t.mock.method(gateway, "rest", async () => {
      current = device
      return { url: "https://machine.example.com" }
    })
    const moved = read()
    current = machine
    await assert.rejects(moved, /Thread changed/)
    assert.equal(grants.mock.callCount(), 0)
    await assert.rejects(read(), /Thread changed/)
    assert.equal(grants.mock.callCount(), 1)
    current = machine
    assert.equal((await read()).previewUrl, "https://machine.example.com/file/asset/fixture/report.html")
    accountListStore.set({ accountId: uuid(3) })
    await assert.rejects(read(), /Thread changed/)
  } finally {
    accountListStore.set(before)
    gateway.close()
  }
})

test("project calls go to the listed owner and never fall back to a sleeping device's copy", async t => {
  const own = row(1, { runsOn: { kind: "device", deviceId: STUDIO } })
  const before = accountListStore.get()
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  try {
    accountListStore.set({ accountId: uuid(2), rows: [own], quiet: new Map() })
    const web = new WebConversations({ gateway, deviceId: uuid(7), account: uuid(2), row: id => id === own.conversation ? own : undefined })
    const calls = t.mock.method(web, "call", async () => undefined)
    const request = { threadId: own.thread }
    await web.bridge.projectCoordination(request)
    assert.deepEqual(calls.mock.calls[0]?.arguments, [own.conversation, "mako:project-coordination", [request], own])
    accountListStore.set({ quiet: new Map([[STUDIO, at(3)]]) })
    await assert.rejects(web.bridge.projectCoordinate({ ...request, change: { kind: "release", id: "file", expectedVersion: 1 } }), /Reconnect/)
    accountListStore.set({ accountId: uuid(3), quiet: new Map() })
    await assert.rejects(web.bridge.projectCoordination(request), /Reconnect/)
    assert.equal(calls.mock.callCount(), 1)
  } finally {
    accountListStore.set(before)
    gateway.close()
  }
})

test("opening beside a Thread keeps its own worktree and refuses a change during placement", async (t) => {
  const project = { folder: "/code/shop" }
  const runsOn = { kind: "device" as const, deviceId: STUDIO }
  const first = row(1, { runsOn, project, thread: uuid(41), folder: "/trees/a", worktree: { branch: "a" } })
  const second = row(2, { runsOn, project, thread: uuid(42), folder: "/trees/b", worktree: { branch: "b" } })
  const sibling = row(3, { runsOn, project, thread: uuid(43), folder: first.folder, worktree: first.worktree })
  const rows = [second, first, sibling]
  assert.deepEqual(new DeviceProjects().read(rows).map((each) => each.id), [project.folder])
  const before = accountListStore.get()
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const calls: unknown[] = []
  const account = { id: uuid(9), name: "Example", email: "you@example.com", image: null, entitlements: [] }
  const client = { gateway, account, deviceId: uuid(7) }
  const apex = { thread: uuid(41), deviceId: STUDIO, name: "Shop", handle: "shop", description: "Shop", conversation: first.conversation, createdAt: 1, from: "new" as const, by: "person" as const }
  let change: (() => void) | undefined
  t.mock.method(gateway.session, "call", async (operation: Operation): Promise<Reply> => {
    assert.equal(operation.target.kind === "runtime" && operation.target.runtimeId, `d-${STUDIO}`)
    const args = MacCallArgsSchema.parse(operation.input.decode()).args
    if (operation.op === "host.apex-route") change?.()
    else if (operation.op === "host.live-snapshot" || operation.op === "host.live-prompt") calls.push(args[0]?.value)
    else {
      assert.equal(operation.op, "host.live-start")
      const { session, webSource } = WebSessionStartSchema.parse(args[2]?.value)
      const row = rows.find((each) => each.session === webSource.session)!
      assert.notEqual(session, row.session)
      assert.deepEqual(webSource, { account: account.id, device: STUDIO, session: row.session, thread: row.thread, conversation: row.conversation, generation: 1, folder: row.folder, branch: row.worktree?.branch })
      calls.push(webSource.thread, args[1]?.value)
    }
    return { v: 1, id: operation.id, ok: true, value: Payload.encoded(encodeRuntimeValue({ threadId: uuid(44) })!) }
  })
  const add = (source: ListedSession) => addSession(client, source, { harness: source.harness, mode: undefined, message: { text: "Check", attachments: [] } })
  const route = () => webRoute(client, STUDIO, "Work on the shop", project.folder, [apex], first)
  try {
    accountListStore.set({ accountId: account.id, phase: "live", asOf: Date.now(), devices, rows, quiet: new Map() })
    assert.equal((await add(first)).threadId, uuid(44))
    await add(second)
    assert.deepEqual(calls, [first.thread, first.folder, second.thread, second.folder])
    accountListStore.set({ quiet: new Map([[STUDIO, at(3)]]) })
    await assert.rejects(add(first), /Reconnect/)
    accountListStore.set({ quiet: new Map(), rows: [second] })
    await assert.rejects(add(first), /checkout changed/)
    assert.equal(calls.length, 4, "an offline or removed source cannot place a tab elsewhere")
    const changes: ListedSession[] = [
      { ...first, thread: second.thread }, { ...first, conversation: second.conversation }, { ...first, project: { folder: "/other" } },
      { ...first, folder: second.folder }, { ...first, generation: 2 }, { ...first, worktree: second.worktree },
      { ...first, runsOn: { kind: "device", deviceId: uuid(8) } }, { ...first, state: "moving" },
    ]
    for (const changed of changes) {
      accountListStore.set({ rows })
      change = () => accountListStore.set({ rows: [second, changed, sibling] })
      await assert.rejects(route(), /checkout changed/)
      await assert.rejects(add(first), /checkout changed/)
    }
    accountListStore.set({ rows })
    change = () => accountListStore.set({ devices: new Map() })
    await assert.rejects(route(), /Reconnect/)
    accountListStore.set({ devices })
    change = () => accountListStore.set({ accountId: uuid(8) })
    await assert.rejects(route(), /Reconnect/)
    await assert.rejects(add(first), /Reconnect/)
    assert.deepEqual(calls.slice(4), [], "no placement or launch after the source changes")

    change = undefined
    calls.length = 0
    accountListStore.set({ accountId: account.id, rows })
    assert.throws(() => checkStart(account.id, uuid(8), first), /Reconnect|checkout changed/)
    assert.equal(checkStart(account.id, STUDIO, first).folder, first.folder)
    const { threads } = foldThreads(accountListStore.get())
    const web = new WebConversations({ gateway, deviceId: uuid(7), account: uuid(2), row: (id) => rows.find((each) => each.conversation === id) })
    for (const split of [first, sibling]) {
      const opened = openingSession(threads.find((each) => each.id === split.thread)!)
      assert.equal(opened.row.session, split.session)
      const id = opened.row.conversation
      await web.call(id, "mako:live-snapshot", [id])
      await web.call(id, "mako:live-prompt", [id, crypto.randomUUID(), "Check"])
      await add(sessionTarget(opened, false)!.row)
    }
    assert.deepEqual(calls, [first, sibling].flatMap((each) => [each.conversation, each.conversation, each.thread, first.folder]),
      "split Threads view and continue independently while a new tab from either uses the same checkout")
  } finally {
    accountListStore.set(before)
    gateway.close()
  }
})

test("a Windows project mirrors both members under one root, and a listed worktree without a known owner is never offered", () => {
  const project = "C:\\projects\\shop"
  const path = "C:\\worktrees\\one"
  assert.equal(projectOf(project), "shop")
  const worktrees = ["api", "web"].map((name) => ({
    project, path: path + "\\" + name, repoRoot: project + "\\" + name, thread: uuid(77), branch: "fix", base: "abc", createdAt: 0,
  }))
  const runsOn = { kind: "device" as const, deviceId: STUDIO }
  const rows = [row(1, { runsOn, folder: path, worktree: { branch: "fix" } })]
  assert.deepEqual(macProjects(rows, STUDIO, undefined), [])
  // SAFETY: IDs on the host's worktree wire are branded UUIDs.
  const known = { root: "C:\\worktrees", worktrees } as Parameters<typeof macProjects>[2]
  assert.deepEqual(macProjects(rows, STUDIO, known).map((each) => [each.id, each.name]), [[project, "shop"]])
})

test("a browser never reuses another account's project and a cache failure cannot undo a start", (t) => withStorage((storage) => {
  storage.set("mako:web:start", JSON.stringify({ place: STUDIO }))
  assert.equal(readStartMemory("one").place, undefined)
  const choice = { project: "/srv/store", harness: "claude", model: undefined }
  rememberStart("one", STUDIO, choice)
  assert.equal(readStartMemory("one").loadouts[STUDIO]?.project, choice.project)
  assert.deepEqual(readStartMemory("two").loadouts, {})
  storage.set("mako:web:start:two", "{")
  assert.deepEqual(readStartMemory("two").loadouts, {})
  t.mock.method(localStorage, "setItem", () => { throw new Error("storage full") })
  assert.doesNotThrow(() => rememberStart("two", STUDIO, choice))
}))

test("renewal cannot use a different account to read projects or start work", async (t) => {
  const now = Date.now()
  const clock = t.mock.method(Date, "now", () => now)
  let id = "one"
  const gateway = new Gateway({ origin: "https://app.example.com", connect: async () => ({
    token: "", expiresAt: 0, account: { id, name: id, email: "person@example.com", image: null, entitlements: [] }, deviceId: STUDIO,
  }) })
  await gateway.connection()
  id = "two"
  clock.mock.mockImplementation(() => now + 2_000)
  await assert.rejects(gateway.connection(), SignedOutError)
  gateway.close()
})

test("a routed project needs one exact destination, including worktree listings", () => {
  const folder = "/Users/someone/api"
  const first = row(30, { runsOn: { kind: "device", deviceId: STUDIO }, folder: "/worktrees/api", project: { folder } })
  const second = row(31, { runsOn: { kind: "device", deviceId: uuid(901) }, folder })
  assert.equal(projectPlace([first], folder), STUDIO)
  assert.equal(projectPlace([first, second], folder), undefined)
  assert.equal(projectPlace([second, first], folder), undefined)
  assert.equal(projectPlace([first], "/other/api"), undefined)
})

test("the browser's New Apex is made on the Mac that runs Threads in its folder, one that's awake first", () => {
  const LAPTOP = uuid(901)
  const rows = [
    row(50, { runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/ana/api", activityAt: at(1) }),
    row(51, { runsOn: { kind: "device", deviceId: LAPTOP }, folder: "/Users/ana/.mako/worktrees/w2/api", project: { folder: "/Users/ana/api" }, activityAt: at(6) }),
    row(52, { folder: "/Users/ana/api", activityAt: at(9) }),
  ]
  assert.equal(macOfFolder(rows, new Map(), "/Users/ana/api"), LAPTOP, "the Mac worked in last, by its project's folder")
  assert.equal(macOfFolder(rows, new Map([[LAPTOP, at(0)]]), "/Users/ana/api"), STUDIO, "one that's awake before one that's off")
  assert.equal(macOfFolder(rows, new Map(), "/Users/ana/web"), undefined, "a folder no Mac runs a Thread in, nor a cloud Thread's, has none")
})

test("harnesses are offered as the desk orders them: the account's most recent first, then the person's order", () => {
  const catalog = { order: ["claude", "codex", "opencode"], harnesses: [{ harness: "claude", available: true, pending: false, models: [] }, { harness: "codex", available: true, pending: false, models: [] }, { harness: "opencode", available: false, pending: true, models: [] }, { harness: "grok", available: false, pending: false, models: [] }] }
  const rows = [row(40, { harness: "codex", activityAt: at(9) }), row(41, { harness: "claude", activityAt: at(1) })]
  assert.deepEqual(orderedHarnesses(catalog, rows).map((each) => each.harness), ["codex", "claude", "opencode", "grok"])
})

test("a spring settles where it's sent, from where it is, without overshooting when critically damped", () => {
  const path = springPath(300, 0, 0, SETTLE)
  assert.equal(path[0], 300)
  assert.equal(path.at(-1), 0)
  assert.ok(path.every((value, index) => index === 0 || value <= path[index - 1]! + 1e-9), "never back up")
  assert.ok(path.length < 120, "settles within a second")
  const thrown = springPath(200, 800, 2, SETTLE)
  assert.ok(thrown[1]! - thrown[0]! > 10, "a flick's speed carries into the first frame")
  assert.ok(Math.abs(rubberband(400, 800)) < 400 && rubberband(-400, 800) < 0, "past an edge it moves less, the same way")
})

test("the install is offered once it has earned it: a second day, or an approval answered; not for 30 days after Not now", () => {
  assert.equal(shouldOffer({ days: ["2026-10-28"], answered: false, snoozedUntil: 0 }), false)
  assert.equal(shouldOffer({ days: ["2026-10-27", "2026-10-28"], answered: false, snoozedUntil: 0 }), true)
  assert.equal(shouldOffer({ days: ["2026-10-28"], answered: true, snoozedUntil: 0 }), true)
  assert.equal(shouldOffer({ days: ["2026-10-27", "2026-10-28"], answered: true, snoozedUntil: Date.now() + 1_000 }), false)
})

test("a start runs in the access the person chose for its harness, the one their account keeps for every device", async () => {
  const claude: Ladder = { defaultMode: "default", modes: [{ id: "default", name: "Default", access: "ask" }, { id: "plan", name: "Plan", access: "plan" }, { id: "bypassPermissions", name: "Bypass permissions", access: "full" }] }
  const cursor: Ladder = { defaultMode: "full-access", modes: [{ id: "full-access", name: "Full access", access: "full" }] }
  const choices = { claude: { mode: "bypassPermissions", access: "full" } }
  // As the desk's chip says it: the tier's name, the harness's own beside it, and the mode a start names.
  assert.deepEqual(accessInEffect("claude", choices, claude), { mode: "bypassPermissions", tier: "full", label: "Full access", detail: "Bypass permissions" })
  // No Mac to list the ladder (a phone, the cloud): the choice stands as the account keeps it.
  assert.deepEqual(accessInEffect("claude", choices, undefined), { mode: "bypassPermissions", tier: "full", label: "Full access" })
  // A mode the harness no longer offers names nothing, so the harness's own configuration decides, as on the desk.
  assert.equal(accessInEffect("claude", { claude: { mode: "gone" } }, claude).label, "Default access")
  assert.equal(accessInEffect("codex", choices, undefined).label, "Default access")
  // A one-mode harness runs in its one level; plan reads as what it allows.
  assert.deepEqual(accessInEffect("cursor", {}, cursor), { tier: "full", label: "Full access" })
  // Plan is one session's, never where new ones start: one an older build saved starts as the harness's own
  // configuration says, and the New sheet doesn't offer it.
  assert.equal(accessInEffect("claude", { claude: { mode: "plan" } }, claude).label, "Default access")
  assert.equal(accessInEffect("claude", { claude: { mode: "plan", access: "plan" } }, undefined).label, "Default access")
  assert.deepEqual(orderedModes(claude.modes).map((mode) => mode.id), ["plan", "default", "bypassPermissions"])
  assert.deepEqual(startingModes(claude.modes).map((mode) => mode.id), ["default", "bypassPermissions"])

  // A Thread's `+` starts in the mode its conversation runs in, as the desk's New Thread here does, over the account's
  // choice; on another harness, or with a mode the harness no longer offers, the account's choice decides.
  const asked = { claude: { mode: "default", access: "ask" } }
  const carried = { harness: "claude", mode: "bypassPermissions", access: "full" as const }
  assert.deepEqual(startAccess("claude", carried, asked, claude), { mode: "bypassPermissions", tier: "full", label: "Full access", detail: "Bypass permissions" })
  assert.deepEqual(startAccess("claude", carried, asked, undefined), { mode: "bypassPermissions", tier: "full", label: "Full access" }, "no ladder yet: the tier it carries")
  assert.equal(startAccess("codex", carried, { codex: { mode: "read-only" } }, undefined).mode, "read-only")
  assert.equal(startAccess("claude", { harness: "claude", mode: "gone" }, asked, claude).mode, "default")
  assert.equal(startAccess("claude", { harness: "claude" }, asked, claude).mode, "default", "a conversation not on screen carries no mode")

  // Read and changed in the account: one harness's choice sent, all of them answered.
  const sent: Array<{ method: string; path: string; body?: unknown }> = []
  let kept: AccessChoices = { codex: { mode: "access:ask", access: "ask" } }
  const fetched = globalThis.fetch
  // SAFETY: the gateway client calls fetch with a URL and an init, and reads only what this answers.
  globalThis.fetch = (async (input: URL, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    sent.push({ method: init.method ?? "GET", path: input.pathname, body })
    if (init.method === "PATCH") kept = { ...kept, ...AccessChoosingSchema.parse(body).choices }
    return new Response(JSON.stringify({ choices: kept, revision: sent.length }), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => ({ token: "t", expiresAt: Date.now() + 60_000, deviceId: uuid(1), account: { id: uuid(2), name: "Ana", email: "ana@example.test", image: null, entitlements: [] } }) })
  try {
    assert.deepEqual(await readAccessChoices(gateway), { codex: { mode: "access:ask", access: "ask" } })
    assert.deepEqual(await chooseAccess(gateway, "claude", claude.modes[2]!), { codex: { mode: "access:ask", access: "ask" }, claude: { mode: "bypassPermissions", access: "full" } })
    assert.deepEqual(sent, [{ method: "GET", path: "/v1/access", body: undefined }, { method: "PATCH", path: "/v1/access", body: { choices: { claude: { mode: "bypassPermissions", access: "full" } } } }])
  } finally {
    globalThis.fetch = fetched
    gateway.close()
  }
})

test("a status word shows only once it has lasted 400 ms, then stays 400 ms at least: a quick reconnect never flickers", () => {
  let clock = 1_000
  const now = () => clock
  const step = (state: DelayedStatus<string> | null, value: string | null) => stepDelayedStatus(state, "list", value, now)
  // A drop that's over in 300 ms: nothing is ever said.
  let state = step(null, "Reconnecting…")
  assert.equal(state.phase, "pending")
  clock += 300
  state = step(state, null)
  assert.equal(state.phase, "idle", "back before 400 ms: never shown")
  // A drop that lasts: said at 400 ms, and held 400 ms though it's over at once.
  state = step(state, "Reconnecting…")
  clock += 399
  assert.equal(step(state, "Reconnecting…").phase, "pending")
  clock += 1
  state = step(state, "Reconnecting…")
  assert.deepEqual(state, { phase: "shown", key: "list", value: "Reconnecting…", holdUntil: 2_100 })
  assert.equal(delayedStatusDeadline(state), 2_100)
  clock += 50
  state = step(state, null)
  assert.equal(state.phase, "shown", "over 50 ms after it showed: it stays its 400 ms")
  clock = 2_100
  assert.equal(step(state, null).phase, "idle")
  // Another word in its place is said at once, held afresh; another subject starts over.
  assert.deepEqual(step(state, "Connecting…"), { phase: "shown", key: "list", value: "Connecting…", holdUntil: 2_500 })
  assert.equal(stepDelayedStatus(state, "thread", "Syncing…", now).phase, "pending")
})

test("coming back after ten seconds away reads everything again; a glance away only checks the connection", () => {
  assert.equal(returnKind(undefined, 50_000), "probe", "never hidden (a focus, the network back)")
  assert.equal(returnKind(41_000, 50_000), "probe", "away nine seconds")
  assert.equal(returnKind(40_000, 50_000), "long", "away ten seconds")
})

test("the keyboard's height is the layout viewport less what's visible, as iOS 27 reports both in Safari and on the Home Screen", () => {
  // Measured on an iPhone 17 simulator (iOS 27.2) with a field focused: innerHeight shrank with the visual viewport, so a
  // sum built on it said no keyboard was up.
  assert.equal(keyboardCovers({ layoutPx: 714, visiblePx: 384 }), 330, "a Safari tab")
  assert.equal(keyboardCovers({ layoutPx: 812, visiblePx: 416 }), 396, "a Home Screen app")
  assert.equal(keyboardCovers({ layoutPx: 812, visiblePx: 812 }), 0, "no keyboard")
  assert.equal(keyboardCovers({ layoutPx: 600, visiblePx: 600.4 }), 0, "never less than none")
})

/** Each `<Composer …/>` in a source file: its name and its props, read to the tag's end past any JSX or braces inside. */
function composerTags(source: string): string[] {
  const tags: string[] = []
  for (let at = source.indexOf("<Composer"); at >= 0; at = source.indexOf("<Composer", at + 1)) {
    if (/\w/.test(source[at + "<Composer".length] ?? "")) continue
    let depth = 0
    let end = at + 1
    for (; end < source.length; end++) {
      const char = source[end]
      if (char === "{") depth++
      else if (char === "}") depth--
      else if (depth === 0 && (source.startsWith("/>", end) || char === ">")) break
    }
    tags.push(source.slice(at, end))
  }
  return tags
}

test("every composer at the foot of a Thread folds its status line under the keyboard, so the box sits on it", () => {
  // The Thread's dock and a quiet Mac's both sit on the keyboard; New's sheet keeps where the Thread will run in view.
  const folding = readdirSync("src/web-client")
    .filter((file) => file.endsWith(".tsx") && file !== "new-thread.tsx")
    .flatMap((file) => composerTags(readFileSync(`src/web-client/${file}`, "utf8")).map((tag) => ({ file, tag })))
  assert.ok(folding.length >= 2, "the dock's composer and a quiet Mac's")
  for (const { file, tag } of folding) assert.match(tag, /\bfoldStatus\b/, `${file}: ${tag.slice(0, 80)}`)
})

test("a send made at the end of the transcript puts the on-screen keyboard away, so the reply has the screen", () => {
  assert.equal(keyboardGoesAfterSend({ keyboardUp: true, fromEndPx: 0 }), true, "at the end")
  assert.equal(keyboardGoesAfterSend({ keyboardUp: true, fromEndPx: AT_END_PX }), true, "a few pixels short of it still counts")
  assert.equal(keyboardGoesAfterSend({ keyboardUp: true, fromEndPx: AT_END_PX + 1 }), false, "reading further up, the person is still working")
  assert.equal(keyboardGoesAfterSend({ keyboardUp: false, fromEndPx: 0 }), false, "a laptop's keyboard, or none up: nothing to put away")
})

test("a drag on the transcript toward older messages puts the keyboard away; a small one or the other way doesn't", () => {
  assert.equal(dragPutsKeyboardAway({ keyboardUp: true, downPx: DISMISS_DRAG_PX + 1 }), true)
  assert.equal(dragPutsKeyboardAway({ keyboardUp: true, downPx: DISMISS_DRAG_PX }), false, "a tap's wobble")
  assert.equal(dragPutsKeyboardAway({ keyboardUp: true, downPx: -40 }), false, "toward newer messages")
  assert.equal(dragPutsKeyboardAway({ keyboardUp: false, downPx: 80 }), false, "no keyboard up")
})

test("a newer build is taken only at a quiet moment: nothing touched for 8 s, no sheet, no keyboard, nothing on its way", () => {
  const quiet = { sinceInput: QUIET_AFTER_MS, sheetOpen: false, typing: false, busy: false }
  assert.equal(quietMoment(quiet), true)
  assert.equal(quietMoment({ ...quiet, sinceInput: QUIET_AFTER_MS - 1 }), false, "touched in the last 8 s")
  assert.equal(quietMoment({ ...quiet, sheetOpen: true }), false, "a sheet is open")
  assert.equal(quietMoment({ ...quiet, typing: true }), false, "the composer has the keyboard")
  assert.equal(quietMoment({ ...quiet, busy: true }), false, "a message is on its way")
  assert.equal(newerBuild("abc123", "def456"), true)
  assert.equal(newerBuild("abc123", "abc123"), false)
  assert.equal(newerBuild("dev", "def456"), false, "a development server never reloads itself")
  assert.equal(newerBuild(undefined, "def456"), false)
  assert.equal(newerBuild("abc123", undefined), false, "a host that names no build")
})

test("an ask put aside leaves Needs you until its Thread asks again, and one waiting over a day folds into Older", () => {
  const now = 10 * STALE_AFTER_MS
  // SAFETY: Threads and Fins' asks as the list holds them, only the fields the sort and keys read.
  const waitingThread = (id: string, since: number, other = since) => ({ id, activityAt: other, sessions: [{ row: { state: "waiting", activityAt: new Date(since).toISOString() } }] }) as never
  const fresh = waitingThread("fresh", now - 60_000)
  const old = waitingThread("old", now - STALE_AFTER_MS - 1)
  // SAFETY: a Fin's ask as the list holds it, only its key and when its Fin was seen, which the sort reads.
  const fin = (key: string, observedAt: number) => ({ key, agent: { observedAt } }) as never
  const all = sortAsks({ fins: [fin("fin:a:1", now - 1_000), fin("fin:b:1", now - 2 * STALE_AFTER_MS)], waiting: [fresh, old], dismissed: {}, now })
  assert.deepEqual(all.waiting, [fresh], "under a day old: in Needs you")
  assert.deepEqual(all.older.waiting, [old], "waiting over a day: folded into Older, still there to answer")
  assert.equal(all.fins.length, 1)
  assert.equal(all.older.fins.length, 1)
  const dismissed = { [threadAskKey(fresh)]: now, "fin:a:1": now }
  const after = sortAsks({ fins: [fin("fin:a:1", now - 1_000)], waiting: [fresh], dismissed, now })
  assert.equal(after.waiting.length + after.fins.length, 0, "dismissed: gone from Needs you and the Inbox")
  // Another Session of the Thread moving doesn't bring the ask back; the Thread asking again does.
  assert.equal(threadAskKey(waitingThread("fresh", now - 60_000, now)), threadAskKey(fresh), "the Thread's other activity is the same ask")
  const asksAgain = waitingThread("fresh", now - 5_000)
  assert.deepEqual(sortAsks({ fins: [], waiting: [asksAgain], dismissed, now }).waiting, [asksAgain], "a new ask in the same Thread shows again")
  const kept = keptDismissals({ recent: now - 1_000, stale: now - 15 * 24 * 60 * 60_000 }, now)
  assert.deepEqual(Object.keys(kept), ["recent"], "a dismissal is forgotten after two weeks")
  dismissAsks(["one", "two"])
  undismissAsks(["one"])
  assert.deepEqual(Object.keys(dismissedStore.get().asks), ["two"], "Undo brings back the ask it names, and only it")
})

test("an icon added under the old status bar style is found by its top inset, and keeps the home indicator's clearance", () => {
  const icon = { standalone: true, portrait: true, insetTop: 62 }
  assert.equal(oldIcon(icon), true, "standalone in portrait with the page under the status bar")
  assert.equal(oldIcon({ ...icon, insetTop: 0 }), false, "an icon added under the default style: the status bar sits above the page")
  assert.equal(oldIcon({ ...icon, standalone: false }), false, "a Safari tab")
  assert.equal(oldIcon({ ...icon, portrait: false }), false, "landscape hides the status bar under either style")
  assert.equal(keptBottom(34, true), 34)
  assert.equal(keptBottom(34, false), 21, "a Face ID iPhone in landscape")
  assert.equal(keptBottom(0, false), 0, "an SE has no home indicator")
})

test("a newer build found as the app comes back is taken before the person starts, never under their thumb", () => {
  const back = { sinceReturn: 400, touchedSinceReturn: false, sheetOpen: false, typing: false, busy: false }
  assert.equal(takeOnReturn(back), true, "just back, nothing touched: reload now, not after eight quiet seconds")
  assert.equal(takeOnReturn({ ...back, touchedSinceReturn: true }), false, "they've already started: wait for a quiet moment")
  assert.equal(takeOnReturn({ ...back, sinceReturn: FRESH_RETURN_MS + 1 }), false, "the answer came late: the page is in use by now")
  assert.equal(takeOnReturn({ ...back, typing: true }), false, "the composer has the keyboard")
  assert.equal(takeOnReturn({ ...back, busy: true }), false, "a message is on its way")
  assert.equal(takeOnReturn({ ...back, sheetOpen: true }), false, "a sheet is open")
})

test("a row speaks for its Thread by what needs the person most: an approval, a question, waiting, then work, a failure", () => {
  const rows = [
    row(40, { thread: uuid(140), state: "waiting", waitingFor: "needs-you", waitingOn: "Waiting for you", activityAt: at(9) }),
    row(41, { thread: uuid(141), state: "waiting", waitingFor: "question", waitingOn: "A question: which branch?", activityAt: at(8) }),
    row(42, { thread: uuid(142), state: "waiting", waitingFor: "approval", waitingOn: "Approve: npm test", activityAt: at(1) }),
    // One Session asks a question, another an approval: the approval speaks.
    row(43, { thread: uuid(143), state: "waiting", waitingFor: "question", waitingOn: "A question: which file?", activityAt: at(7) }),
    row(44, { thread: uuid(143), state: "waiting", waitingFor: "approval", waitingOn: "Approve: rm -rf dist", activityAt: at(2) }),
    // At work in one Session, failed in another: it works.
    row(45, { thread: uuid(145), state: "failed", activityAt: at(6) }),
    row(46, { thread: uuid(145), state: "working", changedAt: at(3), activityAt: at(5) }),
    row(47, { thread: uuid(147), state: "failed", activityAt: at(9) }),
  ]
  const { threads } = foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] })
  assert.deepEqual(threads.map((thread) => [thread.id, thread.standing, thread.waitingFor]), [
    [uuid(143), "waiting", "approval"],
    [uuid(142), "waiting", "approval"],
    [uuid(141), "waiting", "question"],
    [uuid(140), "waiting", "needs-you"],
    [uuid(145), "working", undefined],
    [uuid(147), "failed", undefined],
  ])
  assert.equal(threads[0]?.waitingOn, "Approve: rm -rf dist")
  assert.equal(threads.find((thread) => thread.id === uuid(145))?.workingSince, Date.parse(at(3)), "its run started when its owner said it changed")
})

test("a working row counts its run, and a finished one says Done until it's opened again", () => {
  const rows = [row(50, { thread: uuid(150), state: "working" }), row(51, { thread: uuid(151), state: "idle", activityAt: at(20) })]
  const { threads } = foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] })
  const [working, idle] = [threads.find((thread) => thread.id === uuid(150))!, threads.find((thread) => thread.id === uuid(151))!]
  assert.deepEqual(rowDetail(working, false, { now: 1_000 + 42_000, workingSince: 1_000 }), { text: "Working", tone: "working", elapsed: "42s" })
  assert.deepEqual(rowDetail(working, false, { now: 3 * 60_000 + 5_000, workingSince: 0 }).elapsed, "3m")
  assert.deepEqual(rowDetail(working, false, { now: 75 * 60_000, workingSince: 0 }).elapsed, "1h 15m")
  assert.deepEqual(rowDetail(working, false), { text: "Working", tone: "working" }, "a run whose start isn't known says only that it works")
  assert.deepEqual(rowDetail(idle, false, { done: true }), { text: "api", tone: "faint", place: "cloud", lead: "Updated" })
  assert.equal(rowDetail({ ...idle, workStatus: "done" }, false, { done: true }).lead, "Done")
  assert.equal(rowDetail({ ...idle, standing: "failed" }, false, { done: true }).text, "Failed")
  assert.equal(rowDetail({ ...idle, standing: "waiting" }, false, { done: true }).tone, "attention")
  const device = foldThreads({ rows: [row(52, { runsOn: { kind: "device", deviceId: STUDIO } })], devices, quiet: new Map(), waiting: new Map(), archived: [] })
  assert.equal(rowDetail(device.threads[0]!, false, { done: true }).lead, "Done")

  // A failed turn is news to read as a finished one is, so it reaches Finished; one never seen here, or archived, isn't.
  const ended = (standing: "idle" | "failed" | "working", extra: { archived?: { move: string; archivedAt: string } } = {}) => ({ standing, activityAt: 20, ...extra })
  assert.equal(endedUnread(ended("idle"), 10), true)
  assert.equal(endedUnread(ended("failed"), 10), true, "a failed turn not yet read stands under Finished")
  assert.equal(endedUnread(ended("working"), 10), false)
  assert.equal(endedUnread(ended("failed"), undefined), false, "a Thread never on screen here isn't news")
  assert.equal(endedUnread(ended("failed"), 20), false)
  assert.equal(endedUnread(ended("failed", { archived: { move: "m", archivedAt: at(1) } }), 10), false)

  // Read state: first listed reads as seen; a run that finishes after is news until the Thread is opened.
  const listed = { id: uuid(151), activityAt: Date.parse(at(20)) }
  noteListed([listed])
  assert.equal(isUnread(readStore.get(), listed), false, "what was there before is not news")
  const finished = { ...listed, activityAt: Date.parse(at(25)) }
  assert.equal(isUnread(readStore.get(), finished), true, "finished since it was last on screen")
  markSeen(finished.id, finished.activityAt)
  assert.equal(isUnread(readStore.get(), finished), false, "opened: read")
  markUnread(finished.id)
  assert.equal(isUnread(readStore.get(), finished), true, "marked unread by hand")
  markSeen(finished.id, finished.activityAt)
  assert.equal(isUnread(readStore.get(), finished), false, "opened again: the mark goes")
})

test("edge taps and vertical scrolls leave a phone screen in flight", () => {
  const gesture = new BackGesture(12, 300, 0)
  const take = () => assert.fail("no swipe took the screen")
  assert.equal(gesture.move(14, 301, 10, take), undefined)
  assert.equal(gesture.move(14, 330, 20, take), undefined)
  assert.equal(gesture.move(190, 330, 50, take), undefined)
  assert.equal(gesture.finish(false, 390, 190), undefined)
})

test("a swipe starts where the screen is drawn, and only a release can go back once", () => {
  for (const cancelled of [true, false]) {
    const gesture = new BackGesture(12, 300, 0)
    assert.equal(gesture.move(50, 300, 20, () => 30), 60)
    const offset = gesture.move(190, 300, 70, () => assert.fail("already tracking"))
    assert.equal(offset, 200)
    assert.equal(gesture.finish(cancelled, 390, offset)?.back, !cancelled)
    assert.equal(gesture.finish(false, 390, offset), undefined)
  }
})

test("a row swiped left opens on Archive past 42% of it, and archives past the full swipe or when thrown", () => {
  const width = 393
  assert.equal(commitDistance(width), Math.max(ACTION_PX + 44, width * 0.58))
  assert.equal(commitDistance(320), ACTION_PX + 44 > 320 * 0.58 ? ACTION_PX + 44 : 320 * 0.58)
  const release = (offset: number, velocity = 0) => swipeRelease({ offset, velocity, width })
  assert.equal(release(-ACTION_PX * 0.41), "close", "short of 42% of the action: shut")
  assert.equal(release(-ACTION_PX * 0.43), "open", "past it: open on Archive")
  assert.equal(release(-commitDistance(width) + 1), "open")
  assert.equal(release(-commitDistance(width)), "commit", "a full swipe archives")
  assert.equal(release(-ACTION_PX - 10, -0.8), "commit", "thrown left once Archive is out: archived")
  assert.equal(release(-20, -0.8), "open", "a flick left on a nudge: opened")
  assert.equal(release(-ACTION_PX, 0.8), "close", "a flick right: shut")
  // The row's spring is T3's (stiffness 330, damping 26, mass 0.7): barely under critical, at rest within 0.4 s.
  assert.ok(Math.abs(ROW.response - 0.2894) < 0.001 && Math.abs(ROW.damping - 0.855) < 0.001)
  assert.ok(springPath(-ACTION_PX, 0, 0, ROW).length / 120 < 0.4)
})

test("a finished row not yet read opens on Done and Archive together, and a full swipe still archives", () => {
  const width = 393
  const both = 2 * ACTION_PX
  const release = (offset: number, velocity = 0) => swipeRelease({ offset, velocity, width, actions: both })
  assert.equal(release(-both * 0.41), "close", "short of 42% of both: shut")
  assert.equal(release(-both * 0.43), "open", "past it: open on Done and Archive")
  assert.equal(release(-ACTION_PX - 10, -0.8), "open", "thrown left with Archive alone out isn't a full swipe here: Done is still to see")
  assert.equal(release(-both - 10, -0.8), "commit", "thrown left once both are out: archived")
  assert.equal(commitDistance(width, both), Math.max(both + 44, width * 0.58), "the full swipe sits past both actions")
  assert.equal(release(-commitDistance(width, both)), "commit")
})

/** A page's `localStorage`, for the drafts a composer keeps. */
async function withStorage(run: (storage: Map<string, string>) => void | Promise<void>): Promise<void> {
  const storage = new Map<string, string>()
  const held = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) },
  })
  try {
    await run(storage)
  } finally {
    if (held) Object.defineProperty(globalThis, "localStorage", held)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
}

test("a phone recovers unsent edits, keeps newer events over delayed reads, and refetches a gap once", () => withStorage(async (storage) => {
  let state: PreferencesAnswer = { revision: 0, preferences: {} }
  let online = false
  let reads = 0
  let writes = 0
  const delayed = Promise.withResolvers<void>()
  const reading = Promise.withResolvers<void>()
  const account: Pick<Gateway, "rest"> = {
    async rest(method, _path, body) {
      if (!online) throw new Error("offline")
      if (method === "PATCH") {
        writes++
        const { preferences } = applyPreferenceWrites(state.preferences, PreferenceWritesSchema.parse(body).preferences, Date.now())
        state = { preferences, revision: state.revision + 1 }
      } else if (++reads === 1) {
        const before = state
        reading.resolve()
        await delayed.promise
        return before
      }
      return state
    },
  }
  const first = new WebPreferences(account, "ana")
  await first.set("theme", "dark")
  first.stop()
  const phone = new WebPreferences(account, "ana")
  assert.equal(webPreference("theme"), "dark")
  online = true
  await phone.sync()
  assert.equal(writes, 1)
  const pending = phone.sync()
  await reading.promise
  state = { revision: 2, preferences: { theme: { op: "desk", at: Date.now() + 1, value: "light" } } }
  phone.heard(state)
  delayed.resolve()
  await pending
  assert.equal(webPreference("theme"), "light")
  state = { revision: 42, preferences: { theme: { op: "another", at: Date.now() + 2, value: null } } }
  for (let revision = 4; revision <= 42; revision++) phone.heard({ revision, preferences: {} })
  await phone.sync()
  assert.equal(reads, 2)
  assert.equal(writes, 1)
  assert.equal(webPreference("theme"), undefined)
  assert.ok(webPreferencesStore.get().held.has("theme"))
  await phone.set("models.defaults", {})
  assert.deepEqual(webPreference("models.defaults"), {}, "resetting the last choice has an explicit value for a desk")
  const closing = phone.set("theme", "dark")
  phone.stop()
  const other = new WebPreferences(account, "ben")
  await closing
  phone.heard({ revision: 43, preferences: { theme: { op: "old", at: 1, value: "light" } } })
  assert.equal(webPreference("theme"), undefined)
  assert.equal(webPreferencesStore.get().read, false)
  assert.equal(writes, 2, "the queued edit stays with its original account")
  other.stop()
  storage.set("mako:web:start", JSON.stringify({ place: "legacy" }))
  rememberStart("ana", "here", { project: "demo", harness: "example", model: "small" })
  assert.equal(readStartMemory("ana").loadouts.here?.model, "small")
  assert.deepEqual(readStartMemory("ben"), { loadouts: {} })
}))

test("a fresh page reads no account cache until its one connection confirms the browser", (t) => withStorage(async (storage) => {
  const account = { id: uuid(2), name: "Ana", email: "ana@example.com", image: null, entitlements: [] }
  storage.set("mako:web:who", JSON.stringify({ account, deviceId: uuid(1) }))
  storage.set("mako:web:theme", "dark")
  const previous = `mako:web:preferences:${account.id}`
  const edits = JSON.stringify({ held: {}, unsent: { theme: { value: "dark", at: 1, op: uuid(5) } } })
  storage.set(previous, edits)
  const reads = t.mock.method(localStorage, "getItem")
  const follow = t.mock.method(AccountList.prototype, "start", () => {})
  Object.assign(globalThis, { window: new EventTarget(), document: new EventTarget() })
  try {
    for (const failure of [new SignedOutError(), new Error("offline"), undefined]) {
      const pending = Promise.withResolvers<WebConnection>()
      const connect = t.mock.fn(() => pending.promise)
      const opening = WebClient.start({ origin: "https://example.test", base: "/", connect, signOut: async () => {}, signInUrl: () => "/" })
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(reads.mock.callCount(), 0)
      assert.equal(follow.mock.callCount(), 0)
      if (failure) {
        pending.reject(failure)
        await assert.rejects(opening, failure)
        assert.equal(reads.mock.callCount(), 0)
        continue
      }
      const next = { ...account, id: uuid(4) }
      pending.resolve({ token: "t", expiresAt: Date.now() + 600_000, account: next, deviceId: uuid(3) })
      const client = await opening
      try {
        assert.equal(client.account.id, next.id)
        assert.equal(follow.mock.callCount(), 1)
        assert.ok(reads.mock.calls.every(({ arguments: [key] }) => key.endsWith(next.id)))
        assert.equal(webPreferencesStore.get().values.theme, undefined)
        await client.gateway.connection()
        assert.equal(connect.mock.callCount(), 1)
        t.mock.method(client.gateway, "rest", async () => { throw new Error("offline") })
        await client.preferences.set("theme", "light")
        assert.equal(webPreferencesStore.get().values.theme, "light")
        assert.ok(storage.has(`mako:web:preferences:${next.id}`))
        assert.equal(storage.get(previous), edits)
      } finally {
        client.stop()
      }
    }
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "document")
  }
}))

test("removing a device also fences active and future upload routes for this sign-in", () => {
  const runtime = "d-" + uuid(1)
  const create = () => new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  for (const active of [true, false]) {
    const gateway = create()
    const next = create()
    try {
      const uploads = active ? gateway.uploads : undefined
      gateway.session.removed(runtime)
      gateway.session.removed(runtime)
      if (uploads) assert.equal(gateway.uploads, uploads)
      for (const session of [gateway.session, gateway.uploads]) {
        assert.deepEqual(session.routeOf(runtime), { via: "gateway", why: "removed", failures: 0 })
        assert.equal(session.directRoute(runtime), undefined)
        assert.equal(session.routeOf("d-" + uuid(2)), undefined)
      }
      assert.equal(next.uploads.routeOf(runtime), undefined)
    } finally {
      gateway.close()
      next.close()
    }
  }
})

test("a refused write cannot retry under another account or enrollment", async () => {
  const real = globalThis.fetch
  let writes = 0
  globalThis.fetch = async () => {
    writes++
    return new Response("{}", { status: 401 })
  }
  try {
    const account = { id: uuid(2), name: "Ana", email: "ana@example.com", image: null, entitlements: [] }
    for (const changeAccount of [true, false]) {
      let renewed = false
      const gateway = new Gateway({
        origin: "https://example.test",
        connect: async () => {
          const deviceId = renewed && !changeAccount ? uuid(3) : uuid(1)
          const id = renewed && changeAccount ? uuid(4) : uuid(2)
          renewed = true
          return { token: "t", expiresAt: Date.now() + 600_000, deviceId, account: { ...account, id } }
        },
      })
      try {
        await assert.rejects(gateway.rest("PATCH", "/v1/preferences", {}), SignedOutError)
        await assert.rejects(gateway.connection(), SignedOutError)
      } finally {
        gateway.close()
      }
    }
    assert.equal(writes, 2)
  } finally {
    globalThis.fetch = real
  }
})

test("a list painted from this browser's last one answers for what it shows until the gateway's is followed, so a Thread opened by a reload is read at once", async () => {
  const before = accountListStore.get()
  await withStorage((storage) => {
    const shown = row(40, { runsOn: { kind: "device", deviceId: STUDIO } })
    storage.set("mako:web:list:ana", JSON.stringify({ at: Date.parse(at(0)), listings: { sessions: [shown], seq: 7, quiet: [{ deviceId: STUDIO, since: at(-5) }] }, devices: [...devices.values()] }))
    try {
      // SAFETY: a list only paints what it kept as it's made; nothing here asks the gateway.
      const gateway = {} as Gateway
      const list = new AccountList(gateway, "ana")
      assert.equal(accountListStore.get().phase, "cached")
      assert.equal(list.byConversation("c40")?.session, shown.session, "the row on screen, with its Mac")
      assert.ok(accountListStore.get().quiet.has(STUDIO), "and that its Mac was off, so its copy is read without asking it")
      accountListStore.set({ ...accountListStore.get(), phase: "live" })
      assert.equal(list.byConversation("c40"), undefined, "once followed, only what the gateway lists")
      list.stop()
      const next = new AccountList(gateway, "ben")
      assert.deepEqual(accountListStore.get().rows, [], "a different account inherits no rows while connecting")
      assert.equal(accountListStore.get().devices.size, 0)
      next.stop()
    } finally {
      accountListStore.set(before)
    }
  })
})

test("a confirmed device removal retires cached rows before a first list arrives", t => withStorage(async storage => {
  const before = accountListStore.get()
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const shown = row(44, { runsOn: { kind: "device", deviceId: STUDIO } })
  const cached = JSON.stringify({ at: Date.now(), listings: { sessions: [shown], seq: 1 }, devices: [...devices.values()] })
  storage.set("mako:web:list:ana", cached)
  storage.set("mako:web:list:ben", cached)
  const list = new AccountList(gateway, "ana")
  try {
    t.mock.method(gateway, "rest", async () => undefined)
    assert.ok(list.byConversation(shown.conversation))
    await list.removeDevice(STUDIO)
    assert.equal(list.byConversation(shown.conversation), undefined)
    assert.equal(storage.has("mako:web:list:ana"), false)
    assert.equal(storage.get("mako:web:list:ben"), cached)
  } finally {
    list.stop()
    gateway.close()
    accountListStore.set(before)
  }
}))

test("a draft is kept by place and by account, and outlives the composer until its message is confirmed sent", async () => {
  await withStorage((storage) => {
    const here = threadDraftKey("ana", "c1")
    const elsewhere = threadDraftKey("ana", "c2")
    writeDraft(here, "Half a thought about")
    assert.equal(openingText(here, () => false), "Half a thought about")
    assert.equal(openingText(elsewhere, () => false), "", "another Thread's field starts empty")
    assert.equal(openingText(threadDraftKey("ben", "c1"), () => false), "", "another account's drafts aren't read")
    assert.notEqual(newDraftKey("ana", "thread"), here)
    // Sent: the field empties, the words are kept under the message's ID until it's confirmed.
    noteSending(here, "m1", "Half a thought about retries")
    writeDraft(here, "")
    assert.deepEqual(readDraft(here)?.sending, { m1: "Half a thought about retries" })
    // The page goes before the answer, and the outbox still holds the message: it's sent from there, not put back.
    assert.equal(openingText(here, (id) => id === "m1"), "")
    // Nothing holds it (it never reached the outbox): its words come back, after what was written since.
    writeDraft(here, "And another")
    assert.equal(openingText(here, () => false), "And another\n\nHalf a thought about retries")
    assert.equal(readDraft(here)?.sending, undefined)
    // Confirmed: nothing is kept for it, and an empty field keeps nothing at all.
    noteSending(here, "m2", "Second")
    settleSending(here, "m2")
    writeDraft(here, "")
    assert.equal(storage.has(here), false)
    // A month untouched, it goes.
    writeDraft(elsewhere, "Old words", Date.now() - 31 * 24 * 60 * 60_000)
    assert.equal(readDraft(elsewhere), undefined)
  })
})

test("the capsule says one thing, by priority, and Working only once the host started the turn", () => {
  const quiet: DockStatusInput = { online: true, unconfirmed: false, canceling: false, waking: false, wakingMessage: false, running: false, since: undefined, asking: false }
  assert.equal(dockStatus(quiet), undefined)
  assert.deepEqual(dockStatus({ ...quiet, running: true, since: 1 }), { kind: "working", since: 1 })
  assert.equal(dockStatus({ ...quiet, running: true, since: 1, asking: true }), undefined, "the card says it while the agent waits on the person")
  assert.deepEqual(dockStatus({ ...quiet, running: true, since: 1, canceling: true }), { kind: "stopping" })
  assert.deepEqual(dockStatus({ ...quiet, wakingMessage: true }), { kind: "waking", message: true })
  assert.deepEqual(dockStatus({ ...quiet, canceling: true, unconfirmed: true }), { kind: "reconnecting" })
  // Only a message asked again once the link is back waits on the link; one that waits for its receipt, or was
  // refused, says so in its own row while the link is up.
  assert.equal(awaitsLink([{ unconfirmed: true }]), true)
  assert.equal(awaitsLink([{ unconfirmed: true, checking: true }]), false)
  assert.equal(awaitsLink([{ unconfirmed: true, refused: true }]), false)
  assert.equal(awaitsLink([{ unconfirmed: false }, { unconfirmed: true, checking: true }]), false)
  assert.deepEqual(dockStatus({ ...quiet, online: false, unconfirmed: true, running: true, since: 1 }), { kind: "offline" })
  assert.equal(statusWords({ kind: "waking", message: true }), "Waking the agent… your message sends when it's ready.")
  assert.deepEqual([0, 9_400, 59_999, 60_000, 83_000, 3_600_000 + 120_000].map(workingWords), ["Working 0s", "Working 9s", "Working 59s", "Working 1m 00s", "Working 1m 23s", "Working 1h 02m"])
  assert.deepEqual(["Allow once", "Deny and stop", "Allow matching commands", "Blue"].map(answeredWords), ["Allowed once", "Denied and stopped", "Allowed matching commands", "Blue"])
})

test("a lost link follows the desk's stages: quiet, then Try now, then Reload, and offline never reloads", () => {
  const reconnecting = { kind: "reconnecting" } as const
  const offline = { kind: "offline" } as const
  assert.deepEqual((["quiet", "long", "restart"] as const).map((stage) => linkAction(reconnecting, stage)), [undefined, "try", "reload"])
  assert.deepEqual((["quiet", "long", "restart"] as const).map((stage) => linkAction(offline, stage)), [undefined, "try", "try"], "with no network a reload can't load the page")
  assert.equal(linkWords(reconnecting, "quiet", false), "Reconnecting…", "nothing to press while Mako asks again by itself")
  assert.equal(linkWords(reconnecting, "long", false), "Reconnecting… · Try now")
  assert.equal(linkWords(reconnecting, "long", true), "Reconnecting… · Trying…")
  assert.equal(linkWords(reconnecting, "restart", false), "Mako isn't answering · Reload")
  assert.equal(linkWords(offline, "quiet", false), "Offline")
  assert.equal(linkWords(offline, "restart", false), "Offline · Try now")
  for (const stage of ["long", "restart"] as const) for (const status of [reconnecting, offline]) assert.ok(linkAction(status, stage), `past the quiet stage a lost link always offers a way back (${status.kind}, ${stage})`)
})

test("the page keeps one link loss from its first moment, whichever Thread is open, as the desk keeps one for its window", () => {
  const none = { since: undefined, stage: undefined } as const
  const begun = nextLoss(none, true, 1_000)
  assert.deepEqual(begun, { since: 1_000, stage: "quiet" })
  const later = { since: 1_000, stage: "long" } as const
  assert.equal(nextLoss(later, true, 40_000), later, "a reading while it's still lost (another Thread opened, another message unconfirmed) keeps the loss and its stage")
  assert.deepEqual(nextLoss(later, false, 41_000), none, "back: the loss ends")
  assert.equal(nextLoss(none, false, 42_000), none, "fine and still fine: the same object, so a streamed batch writes nothing to the store")
  assert.deepEqual(nextLoss(none, true, 90_000), { since: 90_000, stage: "quiet" }, "lost again: a new loss from quiet")
  const live = (unconfirmed: boolean) => ({ kind: "live", pendingPrompts: [{ id: "p", unconfirmed }] })
  assert.equal(anyUnconfirmed({ conversations: { a: live(false), b: live(true) } }), true, "a message lost on its way in any Thread is the page's loss")
  assert.equal(anyUnconfirmed({ conversations: { a: live(false) } }), false)
})

test("a sent message says how its delivery stands, and never Delivered on a guess", () => {
  const sending = new Map<string, Sending>([["waking", "waking"]])
  const conversation = {
    requests: [
      { id: "running", status: "dispatching" as const },
      { id: "behind", status: "queued" as const },
      { id: "answered", status: "completed" as const },
    ],
    pendingPrompts: [{ id: "on-its-way" }, { id: "lost", unconfirmed: true }, { id: "waking" }],
  }
  const said = (id: string) => {
    const delivery = deliveryOf(id, conversation, sending)
    return delivery && DELIVERY_WORDS[delivery]
  }
  assert.deepEqual(["running", "behind", "answered", "on-its-way", "lost", "waking", "unknown"].map(said), ["Delivered", "Queued", undefined, "Sending…", "Not confirmed", "Waking…", undefined])
})

test("a Session open on the phone keeps its approval when the list's Needs you card reads it too, its Mac silent", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  // The Mac asleep: its stream says nothing more and no call to it is answered.
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  t.mock.method(gateway.session, "call", () => new Promise<never>(() => undefined))
  const asking = row(71, { thread: uuid(710), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, state: "working", activityAt: at(71) })
  const waiting = { ...asking, state: "waiting" as const, waitingOn: "Approve: node test/payments.mjs", activityAt: at(72) }
  const list = (entry: ListedSession) => ({ rows: [entry], devices, quiet: new Map<string, string>(), waiting: new Map(), archived: [] })
  const sessionOf = (entry: ListedSession) => foldThreads(list(entry)).threads[0]!.sessions[0]!
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => asking })
  const close = web.open(sessionOf(asking))
  try {
    // What the open Thread holds once its owner answered: the Session at work, its model, and the approval it asks.
    const opened = sessionOf(asking).summary
    const permission = { id: "allow-payments", sessionId: opened.session.id, title: "node test/payments.mjs --repeat 20", options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }] }
    applyLiveSnapshot({ ...opened, session: { ...opened.session, connection: "connected", status: "running", settings: { model: "scripted-model" } }, revision: 2, base: null, permissions: [permission], requests: [], blocks: [] })
    const held = () => {
      const conversation = acpStore.get().conversations[asking.conversation]
      assert.equal(conversation?.kind, "live")
      return conversation.kind === "live" ? conversation : undefined
    }
    assert.equal(held()?.permission?.id, permission.id)
    // The list under the open Thread now says it waits on the person: its Needs you card reads it, as it reads any it shows.
    const stop = web.peek(sessionOf(waiting))
    assert.equal(held()?.permission?.id, permission.id, "the approval the open Thread shows stays on screen")
    assert.equal(held()?.session.settings?.model, "scripted-model", "its model stays the one its owner said")
    assert.equal(held()?.hydrated, true, "what its owner's stream said isn't put back to the row's word, to read again from a Mac that's silent")
    stop()
  } finally {
    close()
    gateway.close()
  }
})

test("a Session listed before, that only a move's card follows now, is listed again for its Needs you card", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  t.mock.method(gateway.session, "call", () => new Promise<never>(() => undefined))
  const asking = row(73, { thread: uuid(730), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, state: "working", activityAt: at(73) })
  const waiting = { ...asking, state: "waiting" as const, waitingOn: "Approve: node test/payments.mjs", activityAt: at(74) }
  const sessionOf = (entry: ListedSession) => foldThreads({ rows: [entry], devices, quiet: new Map<string, string>(), waiting: new Map(), archived: [] }).threads[0]!.sessions[0]!
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => asking })
  // Opened and left: the store still holds it as it was listed then.
  web.open(sessionOf(asking))()
  // A move's card follows only its steps: nothing of the Session is listed or read for it, so it holds nothing.
  const steps = web.followSteps(sessionOf(asking))
  const stop = web.peek(sessionOf(waiting))
  try {
    const held = acpStore.get().conversations[asking.conversation]
    assert.equal(held?.kind === "live" && held.waitingOn, waiting.waitingOn, "the card lists the row's word, to read what it asks")
  } finally {
    stop()
    steps()
    gateway.close()
  }
})

test("a Session held while it was no longer listed is listed again when a card reads its row", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  t.mock.method(gateway.session, "call", () => new Promise<never>(() => undefined))
  const asking = row(79, { thread: uuid(790), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, state: "working", activityAt: at(79) })
  const waiting = { ...asking, state: "waiting" as const, waitingOn: "Approve: node test/payments.mjs", activityAt: at(80) }
  const sessionOf = (entry: ListedSession) => foldThreads({ rows: [entry], devices, quiet: new Map<string, string>(), waiting: new Map(), archived: [] }).threads[0]!.sessions[0]!
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => asking })
  const close = web.open(sessionOf(asking))
  // The desk's list stopped listing it while it's open (`followListing` unlists a row that left), and the store let it go.
  unlistLive([asking.conversation])
  const stop = web.peek(sessionOf(waiting))
  try {
    const held = acpStore.get().conversations[asking.conversation]
    assert.equal(held?.kind === "live" && held.waitingOn, waiting.waitingOn, "held still, but the store holds nothing of it: its row is listed")
  } finally {
    stop()
    close()
    gateway.close()
  }
})

test("an open Session keeps its approval when one card that read it leaves and another reads it, its Mac silent", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  t.mock.method(gateway.session, "call", () => new Promise<never>(() => undefined))
  const asking = row(74, { thread: uuid(740), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, state: "working", activityAt: at(74) })
  const waiting = { ...asking, state: "waiting" as const, waitingOn: "Approve: node test/payments.mjs", activityAt: at(75) }
  const sessionOf = (entry: ListedSession) => foldThreads({ rows: [entry], devices, quiet: new Map<string, string>(), waiting: new Map(), archived: [] }).threads[0]!.sessions[0]!
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => asking })
  const close = web.open(sessionOf(asking))
  try {
    const opened = sessionOf(asking).summary
    const permission = { id: "allow-payments", sessionId: opened.session.id, title: "node test/payments.mjs --repeat 20", options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }] }
    applyLiveSnapshot({ ...opened, session: { ...opened.session, connection: "connected", status: "running", settings: { model: "scripted-model" } }, revision: 2, base: null, permissions: [permission], requests: [], blocks: [] })
    // One card reads it and leaves (its ask answered), then the next ask's card reads it, the Thread still open.
    web.peek(sessionOf(waiting))()
    const again = web.peek(sessionOf(waiting))
    const held = acpStore.get().conversations[asking.conversation]
    assert.equal(held?.kind === "live" && held.permission?.id, permission.id, "the open Thread still holds it: a card leaving doesn't let go of what the screen holds")
    again()
  } finally {
    close()
    gateway.close()
  }
})

test("a Session opened from its card takes the row's word that its Mac went quiet, which its stream can't say", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  t.mock.method(gateway.session, "call", () => new Promise<never>(() => undefined))
  const waiting = row(78, { thread: uuid(780), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, state: "waiting", waitingOn: "Approve: node test/payments.mjs", activityAt: at(78) })
  const sessionOf = (quiet: Map<string, string>) => foldThreads({ rows: [waiting], devices, quiet, waiting: new Map(), archived: [] }).threads[0]!.sessions[0]!
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => waiting })
  const stop = web.peek(sessionOf(new Map()))
  let close: (() => void) | undefined
  try {
    const listed = sessionOf(new Map()).summary
    applyLiveSnapshot({ ...listed, session: { ...listed.session, connection: "connected", status: "running" }, revision: 2, base: null, permissions: [], requests: [], blocks: [] })
    // Its Mac went quiet after the card read it; the person opens it from the card's row as the list now says it.
    const quiet = sessionOf(new Map([[STUDIO, at(79)]]))
    close = web.open(quiet)
    const held = acpStore.get().conversations[waiting.conversation]
    assert.equal(held?.kind === "live" && held.quietSince, quiet.summary.quietSince, "the opened Thread says its Mac is quiet")
  } finally {
    close?.()
    stop()
    gateway.close()
  }
})

test("a Session opened and closed again is listed by a card that reads it later", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  t.mock.method(gateway.session, "call", () => new Promise<never>(() => undefined))
  const asking = row(76, { thread: uuid(760), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, state: "working", activityAt: at(76) })
  const waiting = { ...asking, state: "waiting" as const, waitingOn: "Approve: node test/payments.mjs", activityAt: at(77) }
  const sessionOf = (entry: ListedSession) => foldThreads({ rows: [entry], devices, quiet: new Map<string, string>(), waiting: new Map(), archived: [] }).threads[0]!.sessions[0]!
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => asking })
  web.open(sessionOf(asking))()
  // Nothing holds it once it's closed: its stream isn't followed, so the card takes the row's word and reads it.
  const stop = web.peek(sessionOf(waiting))
  try {
    const held = acpStore.get().conversations[asking.conversation]
    assert.equal(held?.kind === "live" && held.waitingOn, waiting.waitingOn)
  } finally {
    stop()
    gateway.close()
  }
})

test("a Session its Needs you card reads keeps its approval as it's opened from the card, its Mac silent", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  t.mock.method(gateway.session, "subscribe", (): Subscription => ({ next: () => new Promise<never>(() => undefined), close: () => {} }))
  t.mock.method(gateway.session, "call", () => new Promise<never>(() => undefined))
  const waiting = row(72, { thread: uuid(720), harness: "codex", runsOn: { kind: "device", deviceId: STUDIO }, state: "waiting", waitingOn: "Approve: node test/payments.mjs", activityAt: at(72) })
  const session = foldThreads({ rows: [waiting], devices, quiet: new Map<string, string>(), waiting: new Map(), archived: [] }).threads[0]!.sessions[0]!
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => waiting })
  const stop = web.peek(session)
  let close: (() => void) | undefined
  try {
    // What the card holds once its owner answered: the approval it shows, answered in place.
    const permission = { id: "allow-payments", sessionId: session.summary.session.id, title: "node test/payments.mjs --repeat 20", options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }] }
    applyLiveSnapshot({ ...session.summary, session: { ...session.summary.session, connection: "connected", status: "running", settings: { model: "scripted-model" } }, revision: 2, base: null, permissions: [permission], requests: [], blocks: [] })
    // The person opens its Thread from the card.
    close = web.open(session)
    const held = acpStore.get().conversations[waiting.conversation]
    assert.equal(held?.kind === "live" && held.permission?.id, permission.id, "the approval the card showed is on the opened Thread at once")
    assert.equal(held?.kind === "live" && held.session.settings?.model, "scripted-model")
    assert.equal(acpStore.get().activeKey, waiting.conversation, "it's the open conversation")
  } finally {
    close?.()
    stop()
    gateway.close()
  }
})

test("the web bridge preserves both hold outcomes and typing cannot wake the held Thread again", async t => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const held = row(504, {})
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => held })
  let outcome: "unknown" | "not-applied" = "not-applied"
  const calls = t.mock.method(gateway.session, "call", async (operation: Operation) => ({
    v: operation.v, id: operation.id, ok: false as const,
    problem: problem("owner-unavailable", "An arbitrary title", operation.correlationId, outcome, { status: 409 }),
  }))
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: web.bridge } })
  try {
    for (outcome of ["not-applied", "unknown"] as const) {
      await assert.rejects(web.bridge.liveCancel(held.conversation), (error: Error) =>
        error instanceof CloudRecoveryError && error.unconfirmed === (outcome === "unknown"))
    }
    await wakeThread(held.thread, held.conversation)
    assert.equal(cloudHold(held.conversation), "held")
    for (let i = 0; i < 32; i++) await wakeThread(held.thread, held.conversation)
    assert.equal(calls.mock.callCount(), 3)
  } finally {
    gateway.close()
    Reflect.deleteProperty(globalThis, "window")
  }
})

/**
 * A browser following one of a Mac's conversations whose every subscription opens at its head and ends `ends()` a moment
 * later; `heard`, whether its link is heard while each is open. When each subscription began, and each ask to hear of
 * its link: how many frames its subscription had handed out by then, and how many times it was stopped.
 */
function webFollower(t: TestContext, ends: { error: () => Error; heard: boolean }) {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => undefined })
  const subscribedAt: number[] = []
  const hearings: Array<{ handed: number; stops: number }> = []
  let handed = 0
  t.mock.method(gateway.session, "subscribe", (request: { stream: string }): Subscription => {
    subscribedAt.push(performance.now())
    handed = 0
    let opened = false
    return {
      next: async () => {
        if (!opened) {
          opened = true
          handed++
          return { v: 1, stream: request.stream, seq: 1_000, at: new Date().toISOString(), event: Payload.encoded(streamNoticeText({ streamNotice: "head", head: 1_000 })) } satisfies EventFrame
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
        throw ends.error()
      },
      close: () => {},
    }
  })
  // A fresh gateway's own session: nothing to restore afterwards.
  gateway.session.heardOn = (_stream, heard) => {
    const hearing = { handed, stops: 0 }
    hearings.push(hearing)
    const timer = ends.heard ? setTimeout(heard, 5) : undefined
    return () => {
      hearing.stops++
      clearTimeout(timer)
    }
  }
  const quiet = console.warn
  console.warn = () => undefined
  const stop = web.followMac(STUDIO, crypto.randomUUID())
  const waits = () => subscribedAt.slice(1).map((at, index) => Math.round(at - subscribedAt[index]!))
  const until = async (count: number, ms: number) => {
    const deadline = performance.now() + ms
    while (subscribedAt.length < count && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return {
    subscribedAt, hearings, waits, until,
    close: async () => {
      stop()
      await new Promise((resolve) => setTimeout(resolve, 100))
      console.warn = quiet
      gateway.close()
    },
  }
}

test("a browser following a Mac's conversation whose route moves follows it again at once each time, its backoff never growing", async (t) => {
  const follower = webFollower(t, { error: () => new RouteMovedError(), heard: false })
  try {
    await follower.until(7, 3_000)
    const waits = follower.waits()
    assert.ok(follower.subscribedAt.length >= 7 && Math.max(...waits) < 600, `followed again at once after each move: ${waits.join(", ")} ms`)
  } finally {
    await follower.close()
  }
})

test("a browser following a Mac's conversation starts its backoff over once its link is heard while open, and only then", async (t) => {
  const dropping = webFollower(t, { error: () => new LinkClosedError(), heard: false })
  try {
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    assert.ok(dropping.subscribedAt.length <= 5, `a link that drops right after it opens is followed on the backoff: ${dropping.waits().join(", ")} ms`)
  } finally {
    await dropping.close()
  }
  assert.deepEqual(dropping.hearings.filter((hearing) => hearing.stops !== 1), [], "each ask to hear of its link stopped once its subscription ended")
  assert.ok(dropping.hearings.length >= dropping.subscribedAt.length - 1, `${dropping.hearings.length} asks for ${dropping.subscribedAt.length} subscriptions`)
  assert.deepEqual(dropping.hearings.filter((hearing) => hearing.handed < 1), [], "none before its subscription's opening notice, which says only that the route is up")
  const heard = webFollower(t, { error: () => new LinkClosedError(), heard: true })
  try {
    await heard.until(7, 3_000)
    const waits = heard.waits()
    assert.ok(heard.subscribedAt.length >= 7 && Math.max(...waits) < 600, `a link heard while open is a sound one, its next drop followed again at once: ${waits.join(", ")} ms`)
  } finally {
    await heard.close()
  }
})

test("a browser asks the gateway and a Mac's direct route alike for the owner's numbers and passing state", () => {
  const path = new URL(browserEndpointPath({ kind: "runtime", runtimeId: "d-studio" }), "https://example.test")
  assert.equal(path.searchParams.get("numbered"), "1", "placed on either route by the owner's numbers")
  assert.equal(path.searchParams.get("ephemeral"), "1")
})

test("a browser whose first subscription went through the gateway resumes a Mac's direct route by its owner's numbers, reading nothing again", async (t) => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const web = new WebConversations({ gateway, deviceId: uuid(1), account: uuid(2), row: () => undefined })
  const frame = (stream: string, seq: number, text: string, n: number): EventFrame => ({ v: 1, stream, seq, at: new Date().toISOString(), n, event: Payload.encoded(text) })
  // The gateway numbers by its clock; the Mac's direct route by its owner's numbers, which the gateway relays too.
  const routes = [
    (stream: string) => [frame(stream, 5_000, streamNoticeText({ streamNotice: "head", head: 5_000, n: 7 }), 7), frame(stream, 5_001, JSON.stringify({ u: 8 }), 8)],
    (stream: string) => [frame(stream, DIRECT_SEQ_BASE + 9, streamNoticeText({ streamNotice: "head", head: DIRECT_SEQ_BASE + 9, n: 9 }), 9)],
  ]
  const asked: number[] = []
  t.mock.method(gateway.session, "subscribe", (request: { stream: string; after: number }): Subscription => {
    asked.push(request.after)
    const frames = routes.shift()?.(request.stream) ?? []
    return {
      next: async () => frames.shift() ?? Promise.reject(new RouteMovedError()),
      close: () => {},
    }
  })
  const quiet = console.warn
  console.warn = () => undefined
  const stop = web.followMac(STUDIO, crypto.randomUUID())
  try {
    const deadline = performance.now() + 2_000
    while (asked.length < 3 && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(asked.slice(0, 3), [0, 5_001, DIRECT_SEQ_BASE + 8], "on the direct route it's asked again after the owner's number it last heard, not read again")
  } finally {
    stop()
    console.warn = quiet
    gateway.close()
  }
})

test("a cloud Thread's machine wakes once for every key and message, and is said to wake only when it takes a while", async () => {
  const asked: string[] = []
  let answer: () => void = () => undefined
  // SAFETY: the wake asks only `livePrewarm` of the bridge.
  Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: { livePrewarm: (conversation: string) => (asked.push(conversation), new Promise<"waking">((done) => (answer = () => done("waking")))) } } })
  try {
    const first = wakeThread("t1", "c1")
    const second = wakeThread("t1", "c1")
    assert.equal(first, second, "one wake per Thread, however many ask")
    assert.equal(asked.length, 1)
    assert.equal(wakingNow("t1"), true)
    assert.equal(wakingStore.get().waking.has("t1"), false, "not said at once: an awake machine answers in a moment")
    await new Promise((done) => setTimeout(done, SAY_WAKING_MS + 50))
    assert.equal(wakingStore.get().waking.has("t1"), true)
    answer()
    await first
    assert.equal(wakingStore.get().waking.has("t1"), false)
    assert.equal(wakingNow("t1"), false)
    await wakeThread("t1", "c1")
    assert.equal(asked.length, 1, "woken a moment ago: the next key asks nothing")
  } finally {
    Reflect.deleteProperty(globalThis, "window")
  }
})

test("one send button: Send idle, Stop when empty at work, Steer or Queue by the desk's choice, ✓ while editing", () => {
  const at = (situation: Partial<SendSituation>) => sendPresentation({ running: false, hasContent: true, editingQueued: false, canSteer: false, steerByDefault: true, ...situation })
  assert.deepEqual(at({}), { kind: "send", label: "Send" })
  assert.deepEqual(at({ sendLabel: "Start" }), { kind: "send", label: "Start" })
  assert.equal(at({ hasContent: false }).kind, "send")
  assert.equal(at({ running: true, hasContent: false, canSteer: true }).kind, "stop")
  // The desk's preference decides the tap; a long press offers the other, only where the harness can steer.
  assert.deepEqual(at({ running: true, canSteer: true }), { kind: "steer", label: "Steer", alternate: "queue" })
  assert.deepEqual(at({ running: true, canSteer: true, steerByDefault: false }), { kind: "queue", label: "Queue", alternate: "steer" })
  assert.deepEqual(at({ running: true, canSteer: false }), { kind: "queue", label: "Queue" })
  assert.equal(at({ running: true, editingQueued: true }).kind, "update")
  assert.equal(at({ running: true, hasContent: false, editingQueued: true }).kind, "update")
  // Words under an open question answer it: Send, whatever the turn is doing.
  assert.deepEqual(at({ running: true, canSteer: true, answering: true }), { kind: "send", label: "Send answer" })
  assert.equal(at({ running: true, hasContent: false, answering: true }).kind, "stop")
  // Words to one of an Apex's Fins go to it straight: Send, never into the Apex's turn.
  assert.deepEqual(at({ running: true, canSteer: true, straight: true }), { kind: "send", label: "Send" })
  assert.equal(at({ running: true, hasContent: false, straight: true }).kind, "stop")
  assert.equal(sendChoiceDetail("queue", "step"), "Runs after this turn")
  assert.notEqual(sendChoiceDetail("steer", "interrupt"), sendChoiceDetail("steer", "step"))
})

test("dictation's meter: −60 dB is silence, 0 dB full, the square root between; words append, the last three unsure", () => {
  assert.equal(meterLevel(undefined), 0)
  assert.equal(meterLevel(-Infinity), 0)
  assert.equal(meterLevel(-60), 0)
  assert.equal(meterLevel(-75), 0)
  assert.equal(meterLevel(0), 1)
  assert.equal(meterLevel(6), 1)
  const quiet = meterLevel(-40)
  const loud = meterLevel(-10)
  assert.ok(quiet > 0.05 && quiet < loud && loud < 1)
  // Square-root scaling: −40 dB (amplitude 0.01) reads near 0.1, not 0.01.
  assert.ok(Math.abs(quiet - Math.sqrt((0.01 - 0.001) / (1 - 0.001))) < 1e-9)
  assert.equal(frameDecibels(new Uint8Array(64).fill(128)), -Infinity)
  assert.ok(Math.abs(frameDecibels(Uint8Array.from({ length: 64 }, (_, index) => (index % 2 ? 192 : 64))) - 20 * Math.log10(0.5)) < 1e-9)
  assert.deepEqual(splitUnsure("check the retry backoff on a slow runner"), { sure: "check the retry backoff on", unsure: "a slow runner" })
  assert.deepEqual(splitUnsure("two words"), { sure: "", unsure: "two words" })
  assert.equal(elapsedWords(7_400), "0:07")
  assert.equal(elapsedWords(102_000), "1:42")
  assert.equal(elapsedWords(725_000), "12:05")
  assert.equal(appendHeard("", " Let's check "), "Let's check")
  assert.equal(appendHeard("Fix the retry.", "Then the lint"), "Fix the retry. Then the lint")
  assert.equal(appendHeard("Fix it\n", "then"), "Fix it\nthen")
  assert.equal(appendHeard("Kept", "  "), "Kept")
})

test("a run of steps is one line: its count and its newest step, present while it runs, failed when it failed", () => {
  const call = (id: string, kind: "shell" | "read", target: string, extra: Partial<ToolCall> = {}): ToolCall => ({ id, name: kind, tool: { kind, name: kind, label: kind === "shell" ? "Shell" : "Read", target }, pending: false, ...extra })
  const three = [call("a", "read", "test/payments.mjs"), call("b", "shell", "npm test"), call("c", "shell", "npm run lint")]
  assert.deepEqual(stepsLine(three, false), { count: "3 steps", newest: "ran npm run lint", running: false, failed: false })
  assert.deepEqual(stepsLine([...three.slice(0, 2), call("c", "shell", "npm run lint", { pending: true })], true), { count: "3 steps", newest: "running npm run lint", running: true, failed: false })
  // A finished record's call that never returned isn't running: only a live run's is.
  assert.equal(stepsLine([call("c", "shell", "sleep 9", { pending: true })], false).running, false)
  assert.equal(stepsLine([...three.slice(0, 2), call("c", "shell", "npm run lint", { isError: true })], false).failed, true)
  assert.equal(stepsLine([call("c", "shell", "npm test", { isCanceled: true })], false).newest, "Ran npm test · stopped")
  // The person pausing or stopping the computer is their decision: said calmly, never red.
  const held = stepsLine([...three.slice(0, 2), call("c", "shell", "npm run lint", { isError: true, result: "Error person-stopped (nothing dispatched): Stopped by the person." })], false)
  assert.equal(held.failed, false)
  assert.equal(held.newest, "ran npm run lint · stopped by you")
  // One step is its own words: a count of one says nothing.
  assert.deepEqual(stepsLine([call("a", "read", "README.md")], false), { count: "", newest: "Read README.md", running: false, failed: false })
  assert.equal(freshStep({ startedAt: 10_000 }, 12_000), true)
  assert.equal(freshStep({ startedAt: 10_000 }, 13_500), false)
  assert.equal(freshStep({}, 13_500), false)
})

test("a switch is said in so many words: switched, or, refused, not", () => {
  assert.equal(switchedWords({ what: "GPT-5.5", refused: false }), "Switched to GPT-5.5")
  assert.equal(switchedWords({ what: "Full access", refused: true }), "Not switched to Full access")
})

test("switch lines are the Session's record: drawn where a sent turn ran with other settings or access than the one before", () => {
  const sent = (id: string, model: string | undefined, effort: string | undefined, mode: string | undefined, status: LiveRequest["status"] = "completed") =>
    ({ id, status, ...((model || effort) && { tuning: { ...(model && { model }), ...(effort && { options: { reasoning_effort: effort } }) } }), ...(mode && { mode }) })
  const record = [
    sent("a", "gpt-5.5", "medium", "auto"),
    sent("b", "gpt-5.5", "medium", "auto"),
    sent("c", "gpt-5.5-codex", "high", "full-access"),
    // Still waiting: what it will run with isn't settled, so it says nothing yet.
    sent("d", "gpt-5.5", "medium", "auto", "queued"),
  ]
  const switches = recordedSwitches(record)
  // The line goes at the end of the turn the switch was made after: b's.
  assert.deepEqual([...switches.keys()], ["b"])
  assert.deepEqual(switches.get("b"), [
    { kind: "model", model: "gpt-5.5-codex" },
    { kind: "option", option: "reasoning_effort", value: "high" },
    { kind: "mode", mode: "full-access" },
  ])
  // A reload reads the same record and draws the same lines: nothing of them is kept anywhere else.
  // SAFETY: the same record, through JSON as a reload reads it.
  assert.deepEqual(recordedSwitches(JSON.parse(JSON.stringify(record)) as typeof record), switches)
  // Read once per list of requests, and a new list that says the same keeps the lines as they were drawn.
  assert.equal(switchesOf(record), switchesOf(record))
  assert.equal(sameSwitches(switchesOf([...record]), switchesOf(record)), true)
  assert.equal(sameSwitches(switchesOf(record.slice(0, 2)), switchesOf(record)), false)
  // An older journal keeps no access: compared with nothing, it draws nothing, and the model still says itself.
  assert.deepEqual(recordedSwitches([sent("a", "gpt-5.5", undefined, undefined), sent("b", "gpt-5.5", undefined, "full-access"), sent("c", "gpt-5.5-codex", undefined, undefined)]), new Map([["b", [{ kind: "model", model: "gpt-5.5-codex" }]]]))
  // A turn that never went (canceled) is skipped: the switch is said against the turn that ran before it.
  assert.deepEqual([...recordedSwitches([sent("a", "x", undefined, "auto"), sent("b", "y", undefined, "auto", "canceled"), sent("c", "y", undefined, "auto")]).entries()], [["a", [{ kind: "model", model: "y" }]]])
})

test("dictation listens until it's stopped: silence starts it again, and what it was still hearing is kept", () => {
  const made: FakeRecognizer[] = []
  class FakeRecognizer extends EventTarget implements Recognition {
    lang = ""
    continuous = false
    interimResults = false
    onresult: Recognition["onresult"] = null
    onend: Recognition["onend"] = null
    onerror: Recognition["onerror"] = null
    stopped = false
    constructor() {
      super()
      made.push(this)
    }
    start() {}
    stop() {
      this.stopped = true
      this.onend?.()
    }
    abort() {}
    say(results: Array<[string, boolean]>) {
      this.onresult?.({ resultIndex: 0, results: results.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) })
    }
  }
  const settled: string[] = []
  const hearing: string[] = []
  let ended: string | undefined | null = null
  const session = new DictationSession(FakeRecognizer, { settled: (words) => settled.push(words), hearing: (words) => hearing.push(words), levels: () => undefined, ended: (why) => (ended = why) })
  session.begin()
  made[0]!.say([["Check the retry", true], ["backoff on a", false]])
  made[0]!.say([["Check the retry", true], ["backoff on a slow", false]])
  assert.deepEqual(settled, ["Check the retry"])
  assert.equal(hearing.at(-1), "backoff on a slow")
  // The platform ends it on silence: what it was hearing is kept, and it listens again.
  made[0]!.onend?.()
  assert.deepEqual(settled, ["Check the retry", "backoff on a slow"])
  assert.equal(made.length, 2)
  assert.equal(ended, null)
  made[1]!.say([["runner", true]])
  session.end("stop")
  assert.equal(made[1]!.stopped, true)
  assert.deepEqual(settled, ["Check the retry", "backoff on a slow", "runner"])
  assert.equal(ended, undefined)
})

test("dictation's meter goes to its subscribers, every 80 ms, without a render: nothing else hears a sample", async () => {
  class Quiet extends EventTarget implements Recognition {
    lang = ""
    continuous = false
    interimResults = false
    onresult: Recognition["onresult"] = null
    onend: Recognition["onend"] = null
    onerror: Recognition["onerror"] = null
    start() {}
    stop() {
      this.onend?.()
    }
    abort() {}
  }
  const levels = new MeterLevels()
  const drawn: number[][] = []
  const stop = levels.subscribe((sampled) => drawn.push([...sampled]))
  const session = new DictationSession(Quiet, { settled: () => undefined, hearing: () => undefined, levels: (sampled) => levels.set(sampled), ended: () => undefined })
  session.begin()
  await new Promise((done) => setTimeout(done, METER_MS * 3.5))
  assert.ok(drawn.length >= 3, `samples drawn: ${drawn.length}`)
  assert.equal(drawn.at(-1)?.length, 5)
  assert.deepEqual(levels.get(), drawn.at(-1))
  stop()
  const before = drawn.length
  await new Promise((done) => setTimeout(done, METER_MS * 2.5))
  assert.equal(drawn.length, before, "a subscriber that let go hears nothing more")
  session.end("drop")
})

test("dictation that fails keeps what it heard and says why; one that won't listen stops rather than looping", () => {
  const made: Array<Recognition & { fail(error: string): void }> = []
  class Failing extends EventTarget implements Recognition {
    lang = ""
    continuous = false
    interimResults = false
    onresult: Recognition["onresult"] = null
    onend: Recognition["onend"] = null
    onerror: Recognition["onerror"] = null
    constructor() {
      super()
      made.push(this)
    }
    start() {}
    stop() {}
    abort() {}
    fail(error: string) {
      this.onerror?.({ error })
      this.onend?.()
    }
  }
  const settled: string[] = []
  let ended: string | undefined | null = null
  const session = new DictationSession(Failing, { settled: (words) => settled.push(words), hearing: () => undefined, levels: () => undefined, ended: (why) => (ended = why) })
  session.begin()
  made[0]!.onresult?.({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "half a sentence" } }] })
  made[0]!.fail("network")
  assert.deepEqual(settled, ["half a sentence"])
  assert.equal(ended, "Dictation stopped. What it heard is kept.")
  // Ending again and again with nothing heard: it gives up after a few tries instead of spinning.
  let quit: string | undefined | null = null
  const looping = new DictationSession(Failing, { settled: () => undefined, hearing: () => undefined, levels: () => undefined, ended: (why) => (quit = why) })
  const before = made.length
  looping.begin()
  for (let index = 0; index < 8 && quit === null; index++) made.at(-1)!.onend?.()
  assert.ok(made.length - before <= 5)
  assert.equal(quit, "Dictation stopped. What it heard is kept.")
})

test("a stop stops at once, from every state: a recognizer that never ends, a second press, a refused microphone", async () => {
  // Safari's recognizer sometimes never ends after `stop()`: the microphone stayed open, the timer ran on, and
  // pressing stop again did nothing.
  const made: Hanging[] = []
  class Hanging extends EventTarget implements Recognition {
    lang = ""
    continuous = false
    interimResults = false
    onresult: Recognition["onresult"] = null
    onend: Recognition["onend"] = null
    onerror: Recognition["onerror"] = null
    stopped = false
    aborted = false
    constructor() {
      super()
      made.push(this)
    }
    start() {}
    stop() {
      this.stopped = true
    }
    abort() {
      this.aborted = true
    }
    say(results: Array<[string, boolean]>) {
      this.onresult?.({ resultIndex: 0, results: results.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })) })
    }
  }
  const watched = () => {
    const settled: string[] = []
    const ended: Array<string | undefined> = []
    const steps: DictationStep[] = []
    const seen = { settled, ended, done: 0, steps }
    const session = new DictationSession(Hanging, {
      settled: (words) => seen.settled.push(words),
      hearing: () => undefined,
      levels: () => undefined,
      ended: (why) => seen.ended.push(why),
      done: () => (seen.done += 1),
      report: (step) => seen.steps.push(step),
    })
    session.begin()
    return { session, seen, recognizer: made.at(-1)! }
  }

  const hung = watched()
  hung.recognizer.say([["almost done", false]])
  hung.session.end("stop")
  assert.deepEqual(hung.seen.ended, [undefined], "listening is over at the press, whatever the recognizer does")
  assert.equal(hung.session.listening, false)
  assert.equal(hung.recognizer.stopped, true, "the recognizer is asked to settle its last words")
  assert.equal(hung.seen.done, 0)
  await new Promise((done) => setTimeout(done, STOP_GRACE_MS + 100))
  assert.deepEqual(hung.seen.settled, ["almost done"], "what it was hearing is taken as said")
  assert.equal(hung.recognizer.aborted, true, "and the recognizer is let go")
  assert.equal(hung.seen.done, 1)
  assert.deepEqual(hung.seen.steps.map((step) => step.step), ["started", "stop-pressed", "levels", "stop-overdue", "stopped"])
  assert.deepEqual(hung.seen.ended, [undefined], "said once")

  const twice = watched()
  twice.recognizer.say([["one more", false]])
  twice.session.end("stop")
  twice.session.end("stop")
  assert.deepEqual([twice.seen.settled, twice.recognizer.aborted, twice.seen.done], [["one more"], true, 1], "a second press settles it now")

  const refused = watched()
  refused.recognizer.say([["before the", false]])
  refused.recognizer.onerror?.({ error: "not-allowed" })
  assert.deepEqual(refused.seen.ended, ["Allow the microphone to dictate."], "a refused microphone is over at once, with no end from the recognizer")
  assert.deepEqual([refused.seen.settled, refused.recognizer.aborted, refused.seen.done], [["before the"], true, 1])
  assert.equal(refused.seen.steps.find((step) => step.step === "failed")?.step, "failed")

  const late = watched()
  late.recognizer.say([["send it", false]])
  late.session.end("stop")
  late.recognizer.say([["Send it.", true]])
  late.recognizer.onend?.()
  assert.deepEqual(late.seen.settled, ["Send it."], "the recognizer's own last words, settled in the grace, replace its guess")
  assert.deepEqual([late.recognizer.aborted, late.seen.done], [false, 1], "it ended itself: nothing to let go")
  assert.equal(late.seen.steps.some((step) => step.step === "stop-overdue"), false)

  const put = watched()
  put.recognizer.say([["on the train", false]])
  put.session.end("settle")
  assert.deepEqual([put.seen.settled, put.seen.ended, put.seen.done], [["on the train"], [undefined], 1], "a page put away keeps what was heard and is over")
})

test("the device's readings: what the phone is, an error's words without anyone's, a few of a kind a minute, an open said once", () => {
  const phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1"
  assert.deepEqual(deviceOf(phone, 5), { os: "iOS", osVersion: "18.7", browser: "safari", browserVersion: "27.0" })
  assert.deepEqual(deviceOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15", 5).os, "iOS", "an iPad asks for the desktop's pages")
  assert.deepEqual(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1", 5).browser, "chrome")

  const thrown = new TypeError("Cannot read ana@example.test's draft at https://app.example.test/t/abc?x=1")
  thrown.stack = "TypeError: Cannot read\n    at open (https://app.example.test/assets/index-Bq1x.js:1:2040)\n    at /Users/ana/notes/x.js:3:1"
  const reading = errorReading("web-uncaught", thrown, "https://app.example.test")
  assert.equal(reading.name, "TypeError")
  assert.equal(reading.message, "Cannot read <email>'s draft at https://app.example.test/<path>")
  assert.ok(reading.stack?.includes("(/assets/index-Bq1x.js:1:2040)"), "the app's own frame is kept")
  assert.ok(!reading.stack?.includes("/Users/ana"), "anyone else's path isn't")

  const before = readingsStore.get().readings.length
  for (let index = 0; index < 25; index++) note("web.long-task", { ms: 300, during: "idle", source: "timer" }, 1_000_000 + index)
  assert.equal(readingsStore.get().readings.length - before, 10, "ten of a kind a minute")
  note("web.long-task", { ms: 300, during: "idle", source: "timer" }, 1_000_000 + 61_000)
  assert.equal(readingsStore.get().readings.length - before, 11, "and more the next minute")

  const opened = openingThread()
  opened.caughtUp()
  opened.painted("kept", 12)
  opened.close()
  const said = readingsStore.get().readings.filter((each) => each.name === "web.thread-open")
  assert.equal(said.length, 1, "said once, with both")
  assert.match(readingWords(said[0]!), /^Opened: newest in \d+ ms \(kept\), caught up in \d+ ms, 12 turns$/)
})

const reach = (fields: Partial<ReachInput> = {}): ReachInput => ({ now: Date.parse("2026-10-30T12:00:00Z"), online: true, cloud: "ok", ...fields })

test("what can't be reached is said at the first hop that failed, every hop before it reached and every one after not checked", () => {
  const studio = { name: "Studio", link: "unknown" as const }
  assert.equal(diagnose(reach({ mac: studio, harness: { name: "Codex", state: "unknown" } })), undefined, "nothing failed: nothing said, and nothing unknown is painted as off")
  const asleep = diagnose(reach({ mac: { ...studio, quietSince: "2026-10-30T11:55:00Z" }, harness: { name: "Codex", state: "unknown" } }))
  assert.equal(asleep?.headline, "Studio is asleep or offline")
  assert.equal(asleep?.detail, "Last seen 5 minutes ago")
  assert.deepEqual(asleep?.hops.map((hop) => [hop.label, hop.state]), [["This phone", "ok"], ["Mako Cloud", "ok"], ["Studio", "failed"], ["Codex", "unknown"]])
  assert.equal(asleep?.causes[0], "It may be asleep, or its lid closed.")
  const copied = diagnose(reach({ mac: { ...studio, quietSince: "2026-10-30T11:55:00Z" }, copy: { at: reach().now - 7 * 60_000, read: "head through 12, 4 MB in 300 chunks, 33 fetched (400 KB), 180 ms" } }))
  assert.equal(copied?.detail, "Last seen 5 minutes ago · reading its copy from 7 minutes ago", "its copy, and how old it is, beside when it was last seen")
  assert.ok(copied && diagnosisText(copied).includes("Copy read: head through 12"), "how the copy was read goes with the diagnostics")
  assert.equal(diagnose(reach({ mac: { ...studio, link: "failed" }, copy: { at: reach().now } }))?.detail, "Reading its copy from a moment ago")
  const ahead = diagnose(reach({ mac: { ...studio, quietSince: "2026-10-30T12:09:00Z" } }))
  assert.equal(ahead?.detail, "Last seen a moment ago", "a clock ahead of this one never makes it seen in the future")
  assert.equal(lastSeen("not a time", reach().now), "a moment ago")
  const closed = diagnose(reach({ mac: { ...studio, link: "failed" }, failure: { message: "No answer", at: reach().now, correlationId: "c-9", outcome: "owner-unavailable" } }))
  assert.equal(closed?.headline, "Mako Cloud answers, but Studio's Mako isn't connected")
  assert.ok(closed && diagnosisText(closed).includes("Correlation ID: c-9"), "its correlation ID goes with the diagnostics")
  assert.equal(diagnose(reach({ online: false, cloud: "failed", mac: { ...studio, quietSince: "2026-10-30T11:00:00Z" } }))?.headline, "This phone is offline", "the nearest hop that failed is the one said")
  const cloudDown = diagnose(reach({ cloud: "failed", mac: studio, failure: { message: "fetch failed", at: reach().now } }))
  assert.equal(cloudDown?.headline, "Reconnecting to Mako Cloud…", "a cloud that doesn't answer is said as Mako trying again")
  assert.equal(cloudDown?.retrying, true)
  assert.equal(cloudDown?.detail, "Mako keeps trying by itself. You're seeing the last known state.", "never the raw error on the card")
  assert.equal(cloudDown?.reason, "fetch failed", "the raw error goes with Copy diagnostics")
  assert.ok(diagnosisText(cloudDown!).includes("Reason: fetch failed") && diagnosisText(cloudDown!).includes("Mako Cloud: FAILED"), "and so does the chain")
  const harness = diagnose(reach({ mac: { ...studio, link: "ok" }, harness: { name: "Codex", state: "failed", reason: "Codex is not installed" } }))
  assert.equal(harness?.headline, "Codex on Studio didn't start")
  assert.equal(harness?.detail, undefined, "the harness's own words aren't the card's")
  assert.equal(harness?.reason, "Codex is not installed")
  assert.deepEqual(harness?.hops.map((hop) => hop.state), ["ok", "ok", "ok", "failed"])
  assert.equal(diagnose(reach({ machine: { state: "unknown" }, harness: { name: "Claude", state: "failed" } }))?.headline, "Claude in the cloud didn't start")
})

test("a device that can't be reached is said by the stage that failed, with the one thing that brings it back", () => {
  const studio = { name: "Studio", link: "failed" as const, quietSince: "2026-10-30T11:55:00Z" }
  const stage = (mac: NonNullable<ReachInput["mac"]>) => {
    const found = diagnose(reach({ mac }))
    return [found?.stage, found?.headline, found?.fix, found?.causes.length]
  }
  assert.deepEqual(stage({ ...studio, why: "sleep" }), ["asleep", "Studio is asleep", "Wake Studio: press a key or open its lid. Mako reconnects by itself.", 0], "it said it was going to sleep: nothing to guess")
  assert.deepEqual(stage({ ...studio, why: "quit" }), ["closed", "Mako is closed on Studio", "Open Mako on Studio.", 0])
  assert.deepEqual(stage({ ...studio, why: "sign-out" }), ["signed-out", "Studio is signed out of Mako", "Sign in to Mako on Studio with this account.", 0])
  assert.deepEqual(stage(studio), ["asleep", "Studio is asleep or offline", "Wake Studio or check its network; Mako reconnects by itself.", 3], "it said nothing: what it may be, most likely first")
  assert.deepEqual(stage({ name: "Studio", link: "ok", version: "0.1.30", behind: true }), ["update", "Studio needs Mako's update", "Update Mako on Studio.", 0])
  assert.equal(diagnose(reach({ mac: { name: "Studio", link: "ok", version: "0.1.30", behind: true } }))?.detail, "It runs Mako 0.1.30, older than this Mako works with.")
  assert.deepEqual(stage({ name: "Studio", link: "failed" }), ["network", "Mako Cloud answers, but Studio's Mako isn't connected", "Check Studio's network; Mako reconnects by itself.", 3])
  assert.deepEqual(stage({ name: "Studio", link: "unknown", never: true }).slice(0, 3), ["never", "Studio hasn't connected yet", "Open Mako on Studio and sign in with this account."])
  const quit = diagnose(reach({ mac: { ...studio, why: "quit" } }))
  assert.ok(quit && diagnosisText(quit).includes("Fix: Open Mako on Studio."), "the fix goes with Copy diagnostics")
  // A quiet device's own words, the same on the desk's notice and panels.
  assert.deepEqual(quietLine({ name: "Studio", why: "quit", seenAt: Date.parse(studio.quietSince), now: reach().now }), { title: "Mako is closed on Studio", fix: "Open Mako on Studio.", description: "seen 5m ago" })
})

test("the account's list keeps why each device went quiet, and drops it once the device is back", () => {
  const list = new AccountSessions()
  list.listed({ sessions: [], seq: 1, quiet: [{ deviceId: uuid(7), since: "2026-10-30T11:55:00Z", why: "quit" }] })
  assert.equal(list.quietWhy(uuid(7)), "quit")
  list.heard({ seq: 2, event: { type: "device-quiet", deviceId: uuid(7), since: "2026-10-30T11:58:00Z", why: "sleep" } })
  assert.equal(list.quietWhy(uuid(7)), "sleep")
  list.heard({ seq: 3, event: { type: "device-quiet", deviceId: uuid(7), since: null } })
  assert.equal(list.quietWhy(uuid(7)), undefined)
  // A reason this build doesn't know reads as none, never as a refused event.
  const read = AccountEventSchema.safeParse({ type: "device-quiet", deviceId: uuid(7), since: "2026-10-30T11:58:00Z", why: "hibernate" })
  assert.equal(read.success && read.data.type === "device-quiet" && read.data.why, undefined)
})

test("a Session read from an asleep Mac's copy is one line: the Mac, when it was seen, and the copy's age only when the copy misses something", () => {
  const now = Date.parse("2026-10-30T12:00:00Z")
  const minutes = (count: number) => now - count * 60_000
  assert.deepEqual(quietLine({ name: "Studio", seenAt: minutes(120), copyAt: minutes(125), activityAt: minutes(130), now }), { title: "Studio is asleep or offline", fix: "Wake Studio or check its network; Mako reconnects by itself.", description: "seen 2h ago" }, "the copy holds its last move: its age says nothing")
  assert.deepEqual(quietLine({ name: "Studio", seenAt: minutes(5), copyAt: minutes(200), activityAt: minutes(30), now }), { title: "Studio is asleep or offline", fix: "Wake Studio or check its network; Mako reconnects by itself.", description: "seen 5m ago · copy from 3h ago" }, "it moved after the copy: the copy's age says what's missing")
  assert.deepEqual(quietLine({ name: "Studio", copyAt: minutes(4), now }), { title: "Studio is asleep or offline", fix: "Wake Studio or check its network; Mako reconnects by itself.", description: "copy from 4m ago" }, "never seen going quiet: the copy's age says what's on screen")
  assert.equal(quietLine({ name: "Studio", seenAt: now + 60_000, now }).description, "seen a moment ago", "a clock ahead of this one")
  assert.equal(quietLine({ name: "Studio", seenAt: minutes(3 * 24 * 60), now }).description, "seen 3d ago")
  assert.match(quietLine({ name: "Studio", seenAt: minutes(9 * 24 * 60), now }).description ?? "", /^seen on /)
  assert.deepEqual(quietLine({ name: "Studio", now }), { title: "Studio is asleep or offline", fix: "Wake Studio or check its network; Mako reconnects by itself." })
})

test("what a call met is kept by the place it went to: refused as not connected is not reached, refused by the host itself is reached", () => {
  const log = reachLog("d-studio")
  const quiet = console.warn
  console.warn = () => undefined
  try {
    log.warn("operation failed", { op: "live.read", correlationId: "c-1", attempt: 1, outcome: "owner-unavailable", ms: 3 })
    assert.deepEqual(reachStore.get().places.get("d-studio")?.ok, false)
    assert.equal(reachStore.get().places.get("d-studio")?.correlationId, "c-1")
    log.warn("operation failed", { op: "live.start", correlationId: "c-2", attempt: 1, outcome: "failed", ms: 3 })
    assert.equal(reachStore.get().places.get("d-studio")?.ok, true, "a harness's own refusal came from a Mac that answered")
    log.warn("a conversation's stream ended", { stream: "x" })
    assert.equal(reachStore.get().places.get("d-studio")?.ok, true, "other lines say nothing of reach")
    for (const outcome of ["unavailable", "restarting"]) {
      log.warn("operation failed", { op: "live.read", correlationId: "c-3", attempt: 1, outcome, ms: 3 })
      assert.equal(reachStore.get().places.get("d-studio")?.ok, false, `${outcome}: its host is closing, not reached`)
      log.warn("operation failed", { op: "live.start", correlationId: "c-4", attempt: 1, outcome: "failed", ms: 3 })
    }
    for (const outcome of ["not-found", "conflict", "fenced", "bad-request", "forbidden"]) {
      log.warn("operation failed", { op: "live.read", correlationId: "c-5", attempt: 1, outcome, ms: 3 })
      assert.equal(reachStore.get().places.get("d-studio")?.ok, true, `${outcome} came from a Mac that answered`)
    }
    log.warn("operation lost", { op: "live.read", correlationId: "c-6", attempt: 1, error: "socket closed" })
    assert.equal(reachStore.get().places.get("d-studio")?.ok, true, "a call this browser's socket lost says nothing of the Mac")
  } finally {
    console.warn = quiet
  }
})

test("a call's refusal reaches the place's reach as the gateway said it: a Mac that joined and never connected hasn't answered", async () => {
  const place = "d-joined"
  let refusal: Parameters<typeof problem>[0] = "unavailable"
  const session: ClientSession = {
    subscribe: () => {
      throw new Error("nothing is followed here")
    },
    watch: () => {
      throw new Error("nothing is watched here")
    },
    call: async (operation: Operation): Promise<Reply> => ({ v: 1, id: operation.id, ok: false, problem: problem(refusal, "Refused", operation.correlationId, "not-applied") }),
  }
  const ask = () => gatewayHostCalls(session, { runtimeId: place, actor: { kind: "client", client: "web", deviceId: uuid(1) }, log: reachLog(place) }).call("mako:harness-order-saved", [])(1).catch(() => undefined)
  const quiet = console.warn
  console.warn = () => undefined
  try {
    for (const outcome of ["unavailable", "owner-unavailable", "restarting"] as const) {
      refusal = outcome
      await ask()
      assert.equal(reachStore.get().places.get(place)?.ok, false, `${outcome}: not reached, so Connected isn't ticked`)
      assert.equal(reachStore.get().places.get(place)?.outcome, outcome, "said in the gateway's word")
    }
    refusal = "not-found"
    await ask()
    assert.equal(reachStore.get().places.get(place)?.ok, true, "a refusal of the Mac's own came from a Mac that answered")
  } finally {
    console.warn = quiet
  }
})

test("a read the network failed is asked once more; a change never is", async () => {
  const fetched: string[] = []
  const real = globalThis.fetch
  // SAFETY: a stand-in that answers the two calls this test makes, as fetch does: a promise of a Response.
  globalThis.fetch = (async (_url: URL, init: RequestInit) => {
    fetched.push(init.method ?? "GET")
    if (fetched.length % 2 === 1) throw new TypeError("Load failed")
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => ({ token: "t", expiresAt: Date.now() + 600_000, deviceId: uuid(1), account: { id: uuid(2), name: "Ana", email: "ana@example.test", image: null, entitlements: [] } }) })
  try {
    assert.deepEqual(await gateway.rest("GET", "/v1/devices"), { ok: true })
    assert.deepEqual(fetched, ["GET", "GET"])
    fetched.length = 0
    await assert.rejects(gateway.rest("PUT", "/v1/sessions/x/waiting/y", { text: "hi" }), /Load failed/)
    assert.deepEqual(fetched, ["PUT"], "a message may have landed: it isn't sent twice")
  } finally {
    globalThis.fetch = real
    gateway.close()
  }
})

test("a read the network failed and then refused as run out is still renewed once", async () => {
  const seen: string[] = []
  const real = globalThis.fetch
  let tries = 0
  // SAFETY: a stand-in that answers as fetch does: a promise of a Response, or a network failure.
  globalThis.fetch = (async (_url: URL, init: RequestInit) => {
    seen.push(new Headers(init.headers).get("authorization") ?? "")
    tries++
    if (tries === 1) throw new TypeError("Load failed")
    if (tries === 2) return new Response(JSON.stringify({ title: "Expired" }), { status: 401 })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  let asked = 0
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => ({ token: `t${++asked}`, expiresAt: Date.now() + 600_000, deviceId: uuid(1), account: { id: uuid(2), name: "Ana", email: "ana@example.test", image: null, entitlements: [] } }) })
  try {
    assert.deepEqual(await gateway.rest("GET", "/v1/devices"), { ok: true })
    assert.deepEqual(seen, ["Bearer t1", "Bearer t1", "Bearer t2"], "asked again after the network, then renewed")
  } finally {
    globalThis.fetch = real
    gateway.close()
  }
})

test("a move's bar only goes forward: each step its own span, an upload by its bytes, a wait creeping and never reaching the next step", () => {
  const packingStart = stepFraction("cloud", "packing", 0)!
  const handing = stepFraction("cloud", "handing-over", 0)!
  assert.ok(stepFraction("cloud", "asking", 0)! < packingStart)
  assert.ok(stepFraction("cloud", "packing", 10 * 60_000)! < stepFraction("cloud", "pausing", 0)!, "a wait never reaches the next step, however long")
  const half = stepFraction("cloud", "packing", 0, { bytes: 5_000_000, of: 10_000_000 })!
  assert.ok(half > packingStart && half < stepFraction("cloud", "packing", 0, { bytes: 10_000_000, of: 10_000_000 })!, "an upload fills by its bytes")
  assert.ok(handing > half)
  assert.equal(stepFraction("cloud", "unsettled", 0), undefined, "an answer waited on keeps the bar where it was")
  assert.equal(forward(0.5, 0.3), 0.5, "a step back (a bigger upload added) never moves it back")
  assert.equal(forward(0.5, undefined), 0.5)
  assert.equal(forward(0.2, 0.3), 0.3)
  assert.equal(percentWords(0.999, false), "99% done", "never 100 before it ends")
  assert.equal(percentWords(0.4, true), "100% done")
  assert.equal(sentWords({ bytes: 3_200_000, of: 14_400_000 }), "3.2 of 14 MB")
  assert.equal(stepWords("device", "bringing", "Studio", false), "Bringing it to Studio")
  assert.equal(stepWords("cloud", "packing", "Studio", true), "Sending ahead")
})

test("a move is followed from its steps, said by the list from its first step, and ends once", () => {
  const thread = uuid(100)
  movesStore.set({ moves: new Map() })
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "packing" }, thread, mac: { deviceId: STUDIO, name: "Studio" } })
  assert.equal(movesStore.get().moves.get(thread)?.ours, false, "a move asked on the Mac is followed here too")
  const began = movesStore.get().moves.get(thread)?.stepAt
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "packing", sent: { bytes: 1, of: 4 } }, thread, mac: undefined })
  assert.equal(movesStore.get().moves.get(thread)?.stepAt, began, "its bytes don't start the step again")
  assert.deepEqual(movesStore.get().moves.get(thread)?.sent, { bytes: 1, of: 4 })
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "pausing" }, thread, mac: undefined })
  assert.equal(movesStore.get().moves.get(thread)?.handOff, true, "a pause says its turn goes along")
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "kept-here", reason: "The cloud is full." }, thread, mac: undefined })
  assert.deepEqual(movesStore.get().moves.get(thread)?.end, { kind: "failed", reason: "The cloud is full." })
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "moved", conversations: ["c1"] }, thread, mac: undefined })
  assert.equal(movesStore.get().moves.get(thread)?.end?.kind, "failed", "an end is said once")
  putMove({ thread: uuid(200), conversation: "c2", way: "device", mac: { deviceId: STUDIO, name: "Studio" }, step: "asking", stepAt: 0, handOff: false, ours: true })
  // Straight to another device: its destination stays with the move through each step heard, and goes with a new move.
  const box = { deviceId: uuid(300), name: "build-box" }
  putMove({ thread: uuid(201), conversation: "c3", way: "cloud", mac: { deviceId: STUDIO, name: "Studio" }, to: box, move: "m3", step: "asking", stepAt: 0, handOff: false, ours: true })
  stepHeard({ conversation: "c3", move: "m3", way: "cloud", step: { kind: "packing" }, thread: undefined, mac: undefined })
  assert.deepEqual(movesStore.get().moves.get(uuid(201))?.to, box, "a step heard keeps where it goes")
  stepHeard({ conversation: "c3", move: "m4", way: "cloud", step: { kind: "packing" }, thread: undefined, mac: undefined })
  assert.equal(movesStore.get().moves.get(uuid(201))?.to, undefined, "another move isn't said to go there")
  movesStore.set({ moves: new Map() })
  const going = foldThreads({ rows: [row(1, { runsOn: { kind: "device", deviceId: STUDIO }, move: { to: "cloud", step: "packing", since: at(1) } })], devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!
  assert.equal(going.standing, "moving", "a Thread on its way stands with the ones at work from its first step")
  assert.equal(listedMove(going)?.way, "cloud")
  assert.equal(rowDetail(going, false, { move: "cloud" }).text, "Moving to the cloud")
  const transit = foldThreads({ rows: [row(2, { state: "moving" })], devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!
  assert.equal(listedMove(transit)?.way, "device", "a cloud Thread in transit is coming back")
})

test("a move whose answer the network lost is not confirmed, asked again under the same ID, and ends as the Mac says", async () => {
  const thread = uuid(100)
  const mac = { deviceId: STUDIO, name: "Studio" }
  const ask = { thread, conversation: "c1", way: "cloud" as const, mac, move: "m1" }
  movesStore.set({ moves: new Map() })
  putMove({ thread, conversation: "c1", way: "cloud", mac, move: "m1", step: "asking", stepAt: Date.now(), handOff: false, ours: true })
  const asked: number[] = []
  const said: Array<string | undefined> = []
  await followAnswer(
    ask,
    async (attempt) => {
      asked.push(attempt)
      if (attempt === 0) throw new RuntimeDisconnectedError(true, undefined, "The connection dropped mid-call.")
      return { kind: "done" }
    },
    async () => {
      said.push(movesStore.get().moves.get(thread)?.end?.kind)
      // Meanwhile the Mac goes on, and its steps say so.
      stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "packing" }, thread, mac })
      said.push(movesStore.get().moves.get(thread)?.end?.kind ?? movesStore.get().moves.get(thread)?.step)
    }
  )
  assert.deepEqual(said, ["unconfirmed", "packing"], "not confirmed, never failed; a later step carries it on")
  assert.deepEqual(asked, [0, 1], "asked again, by the same move: its ask carries one ID")
  assert.equal(movesStore.get().moves.get(thread)?.end?.kind, "done", "and it ends as the Mac answers")
  assert.equal(movesStore.get().moves.get(thread)?.move, "m1", "no second move")

  // Dropped, then its last step heard before the next ask: the step's end overrides what the phone assumed.
  movesStore.set({ moves: new Map() })
  putMove({ thread, conversation: "c1", way: "cloud", mac, move: "m2", step: "packing", stepAt: Date.now(), handOff: false, ours: true })
  const calls: number[] = []
  await followAnswer({ ...ask, move: "m2" }, async (attempt) => {
    calls.push(attempt)
    throw new RuntimeDisconnectedError(true)
  }, async () => stepHeard({ conversation: "c1", move: "m2", way: "cloud", step: { kind: "moved", conversations: ["c1"] }, thread, mac }))
  assert.equal(movesStore.get().moves.get(thread)?.end?.kind, "done")
  assert.deepEqual(calls, [0], "nothing is asked once its end is heard")

  // The move's owner requires recovery. Neither a lost reply nor a pending retry can overwrite its step.
  for (const timing of ["during", "after"]) {
    const move = `held-${timing}`
    const step = { kind: "unsettled" as const, reason: "Contact Mako support to recover this move." }
    putMove({ ...ask, move, step: "asking", stepAt: Date.now(), handOff: false, ours: true })
    const held = () => stepHeard({ conversation: "c1", move, way: "cloud", step, thread, mac })
    let attempts = 0
    await followAnswer({ ...ask, move }, async () => {
      attempts++
      if (timing === "during") held()
      if (attempts > 1) return { kind: "done" }
      throw new RuntimeDisconnectedError(true)
    }, async () => held())
    assert.equal(attempts, 1)
    assert.deepEqual(movesStore.get().moves.get(thread)?.end, step)
  }

  // Asked of a Mac that's off: nothing started, said as it is.
  movesStore.set({ moves: new Map() })
  putMove({ thread, conversation: "c1", way: "cloud", mac, move: "m3", step: "asking", stepAt: Date.now(), handOff: false, ours: true })
  await followAnswer({ ...ask, move: "m3" }, async () => {
    throw new OwnerUnavailableError(false, undefined, "Studio's Mako isn't connected.")
  })
  assert.deepEqual(movesStore.get().moves.get(thread)?.end, { kind: "failed", reason: "Studio's Mako isn't connected." })

  // The owner's refusal is its last word; an end only assumed here isn't.
  movesStore.set({ moves: new Map() })
  putMove({ thread, conversation: "c1", way: "cloud", mac, move: "m4", step: "packing", stepAt: 0, handOff: false, ours: true })
  endMove(thread, "m4", { kind: "unconfirmed", reason: "x" })
  stepHeard({ conversation: "c1", move: "m4", way: "cloud", step: { kind: "kept-here", reason: "The cloud is full." }, thread, mac })
  assert.deepEqual(movesStore.get().moves.get(thread)?.end, { kind: "failed", reason: "The cloud is full." })
  endMove(thread, "m4", { kind: "unconfirmed", reason: "x" })
  assert.equal(movesStore.get().moves.get(thread)?.end?.kind, "failed", "a lost answer after it changes nothing")
  movesStore.set({ moves: new Map() })

  // A Thread its tree of agents keeps on its Mac is told so before the move is asked, by the list this browser holds:
  // an Apex's row says its Fins, and the sheet says the Mac's own sentence in place of its button, until the last ends.
  const fin = (n: number, kind: "idle" | "ended"): ListedFin => ({ thread: uuid(7000 + n), name: `fin-${n}`, harness: "claude", state: kind === "ended" ? { kind, outcome: "done" } : { kind }, startedAt: at(1) })
  const apex = row(70, { thread: uuid(700), threadTitle: "Ship the importer", runsOn: { kind: "device", deviceId: STUDIO }, fins: [fin(1, "idle"), fin(2, "idle"), fin(3, "ended")] })
  assert.equal(moveKept(apex, [apex], "Studio"), "This Thread leads 2 Fins that haven't ended, and their reports reach it only on Studio. It can move once they finish or are stopped.")
  const ended = { ...apex, fins: [fin(1, "ended"), fin(2, "ended")] }
  assert.equal(moveKept(ended, [ended], "Studio"), undefined, "its last Fin ended: the list says so, and the sheet offers the move")
  const placed = row(71, { thread: uuid(7001), runsOn: { kind: "device", deviceId: STUDIO } })
  assert.equal(moveKept(placed, [placed, apex], "Studio"), 'This Thread is one of "Ship the importer"\'s Fins. It reports to the Thread that started it on Studio, so it stays where that Thread is.')
  assert.equal(moveKept(row(72, { runsOn: { kind: "device", deviceId: STUDIO } }), [apex], "Studio"), undefined, "a Thread in no tree moves")
  // One the Mac refuses for its tree all the same (a Fin started since) ends with its reason and no Retry to offer.
  putMove({ thread, conversation: "c1", way: "cloud", mac, move: "m5", step: "packing", stepAt: 0, handOff: false, ours: true })
  stepHeard({ conversation: "c1", move: "m5", way: "cloud", step: { kind: "kept-here", reason: "This Thread leads a Fin that hasn't ended.", tree: "open-fins" }, thread, mac })
  assert.deepEqual(movesStore.get().moves.get(thread)?.end, { kind: "failed", reason: "This Thread leads a Fin that hasn't ended.", tree: true })
  movesStore.set({ moves: new Map() })
})

test("Continue in the cloud: offered by every device's rule on a quiet Mac's idle row, pressed once under one op, followed to the account's end", async () => {
  const conversation = "7c0a0000-0000-4000-8000-0000000c0c03"
  const ready = row(1, { conversation, runsOn: { kind: "device", deviceId: STUDIO }, nativeId: "n-1", worktree: { branch: "webhooks" }, repository: { url: "https://github.com/ana/api", branch: "webhooks" } })
  const fold = (rows: ListedSession[], quiet: Map<string, string>) => foldThreads({ rows, devices, quiet, waiting: new Map(), archived: [] }).threads[0]!
  const quiet = new Map([[STUDIO, at(5)]])
  const session = fold([ready], quiet).sessions[0]!
  assert.deepEqual(continueChoice(session, [ready], quiet, new Set([STUDIO])), { offer: true, mac: { deviceId: STUDIO, name: "Studio" } })
  const older = continueChoice(session, [ready], quiet, new Set())
  assert.ok(!older.offer && older.why === "older-device" && continueRefusalShown(older.why), "a Mac that hasn't said it takes one back is said so")
  const awake = continueChoice(fold([ready], new Map()).sessions[0]!, [ready], new Map(), new Set([STUDIO]))
  assert.ok(!awake.offer && awake.why === "reachable" && !continueRefusalShown(awake.why), "a Mac that's on is asked to move it, and nothing is said")
  const inProject = { ...ready, worktree: undefined }
  const never = continueChoice(fold([inProject], quiet).sessions[0]!, [inProject], quiet, new Set([STUDIO]))
  assert.ok(!never.offer && never.why === "no-worktree" && !continueRefusalShown(never.why), "a Thread that never can continue says nothing over its Mac's quiet line")
  const working = { ...ready, state: "working" as const }
  const busy = continueChoice(fold([working], quiet).sessions[0]!, [working], quiet, new Set([STUDIO]))
  assert.ok(!busy.offer && busy.why === "working")
  assert.equal(busy.text, "It was working when Studio went quiet. It can continue in the cloud once Studio says the turn ended.")

  // The account's word on a continue under way stands for the quiet Mac's: the Thread moves, said as the account says.
  const making = { ...ready, continued: { op: uuid(7), phase: "making" as const, from: STUDIO, by: uuid(8), cloudThread: "t-0123456789abcdef", at: at(6) } }
  const listed = listedMove(fold([making], quiet))
  assert.deepEqual([listed?.way, listed?.step, listed?.continued], ["cloud", "making", true])
  assert.equal(listedMove(fold([{ ...making, continued: { ...making.continued, phase: "failed" as const } }], quiet)), undefined, "a failed one moves nothing")

  // Pressed: one op, asked again under it until the account ends it, its steps said on the way.
  const thread = fold([ready], quiet)
  const mac = { deviceId: STUDIO, name: "Studio" }
  const asked: string[] = []
  const answers: Array<"arriving" | "continued" | TypeError> = ["arriving", new TypeError("Load failed"), "continued"]
  const steps: Array<string | undefined> = []
  const gateway = {
    rest: async (method: string, path: string) => {
      asked.push(`${method} ${path.replace(/[0-9a-f-]{36}(?=[/?]|$)/g, (id) => (id === ready.session ? "S" : "OP"))}`)
      const held = movesStore.get().moves.get(thread.id)!
      steps.push(held.end?.kind ?? held.step)
      const phase = answers.shift()!
      if (phase instanceof Error) throw phase
      return { op: held.move!, thread: thread.id, from: STUDIO, by: uuid(8), cloudThread: "t-0123456789abcdef", folder: "/Users/ana/api", repository: { url: "https://github.com/ana/api", branch: "webhooks" }, sessions: [{ session: ready.session, conversation, harness: "claude", nativeId: "n-1", generation: 1, folder: "/Users/ana/api" }], phase, waiting: [], at: at(7), changedAt: at(7) }
    },
  }
  movesStore.set({ moves: new Map() })
  const waits: number[] = []
  await startContinue({ gateway }, { thread, session, mac }, async (ms) => void waits.push(ms))
  assert.deepEqual(asked, ["POST /v1/sessions/S/continue/OP", "GET /v1/sessions/S/continue/OP?wait=20000", "GET /v1/sessions/S/continue/OP?wait=20000"], "pressed once, then asked how it went under the same op")
  assert.deepEqual(steps, ["asking", "arriving", "unconfirmed"], "its steps as the account says them; a lost answer not confirmed, never failed")
  assert.equal(waits.length, 1, "asked again at once while it goes, and after a pause once the network lost an answer")
  const done = movesStore.get().moves.get(thread.id)!
  assert.deepEqual([done.continued, done.way, done.end?.kind], [true, "cloud", "done"])

  // A press whose answer was lost is pressed again under its op: read, it would find nothing of a press that never landed.
  movesStore.set({ moves: new Map() })
  asked.length = 0
  answers.push(new TypeError("Load failed"), "arriving", "continued")
  await startContinue({ gateway }, { thread, session, mac }, async (ms) => void waits.push(ms))
  assert.deepEqual(asked, ["POST /v1/sessions/S/continue/OP", "POST /v1/sessions/S/continue/OP", "GET /v1/sessions/S/continue/OP?wait=20000"], "pressed again, then followed")
  assert.equal(movesStore.get().moves.get(thread.id)?.end?.kind, "done")
  const [reading] = webContinues.readings()
  assert.deepEqual([reading?.phase, reading?.here, reading?.asks.map((each) => each.outcome)], ["continued", true, ["lost", "arriving", "continued"]], "Diagnostics read it ask by ask")

  // Refused: the account's words, its end at once.
  movesStore.set({ moves: new Map() })
  const refusing = { rest: async () => Promise.reject(new GatewayError(409, "This Session can't continue in the cloud: It's continuing in the cloud already.", "corr")) }
  await startContinue({ gateway: refusing }, { thread, session, mac })
  assert.deepEqual(movesStore.get().moves.get(thread.id)?.end, { kind: "failed", reason: "This Session can't continue in the cloud: It's continuing in the cloud already." })
  movesStore.set({ moves: new Map() })
})

test("a main-checkout Thread's move follows the conversation it forked to onto its own branch, to its end", () => {
  const thread = uuid(100)
  const mac = { deviceId: STUDIO, name: "Studio" }
  movesStore.set({ moves: new Map() })
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "own-branch" }, thread, mac })
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "own-branch", to: "c-fork" }, thread, mac })
  assert.equal(movesStore.get().moves.get(thread)?.conversation, "c-fork", "the rest of its steps are the fork's, and that's what's followed")
  // The fork's own steps, heard on its own stream, where the list doesn't name it yet.
  stepHeard({ conversation: "c-fork", move: "m1", way: "cloud", step: { kind: "packing" }, thread: undefined, mac: undefined })
  assert.equal(movesStore.get().moves.get(thread)?.step, "packing")
  stepHeard({ conversation: "c-fork", move: "m1", way: "cloud", step: { kind: "moved", conversations: ["c-fork"] }, thread: undefined, mac: undefined })
  assert.equal(movesStore.get().moves.get(thread)?.end?.kind, "done", "it ends rather than freezing at its own branch")
  movesStore.set({ moves: new Map() })
})

test("a move's bar never goes back as the list's word gives way to its steps: the step began when the list said", () => {
  const thread = uuid(100)
  const mac = { deviceId: STUDIO, name: "Studio" }
  movesStore.set({ moves: new Map() })
  const since = new Date(Date.now() - 20_000).toISOString()
  const going = foldThreads({ rows: [row(1, { runsOn: { kind: "device", deviceId: STUDIO }, move: { to: "cloud", step: "packing", since } })], devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!
  const listed = listedMove(going)!
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "packing", sent: { bytes: 0, of: 10 } }, thread, mac, listed: { to: "cloud", step: "packing", since } })
  const followed = movesStore.get().moves.get(thread)!
  assert.equal(followed.stepAt, listed.stepAt, "seeded from the list's since, not restarted now")
  const now = Date.now()
  assert.equal(stepFraction("cloud", followed.step, now - followed.stepAt, followed.sent), stepFraction("cloud", listed.step, now - listed.stepAt))
  // The bar the list drew is carried to the move it turns out to be; a retry, another move, starts its own.
  assert.deepEqual(barFrom({ move: undefined, fraction: 0.34 }, "m1"), { move: "m1", fraction: 0.34 })
  assert.deepEqual(barFrom({ move: "m1", fraction: 0.34 }, "m1"), { move: "m1", fraction: 0.34 })
  assert.deepEqual(barFrom({ move: "m1", fraction: 0.6 }, "m2"), { move: "m2", fraction: 0 })
  // A row's arrow reads only which way it goes: its bytes are no change to the list.
  const before = followedWays(movesStore.get().moves)
  stepHeard({ conversation: "c1", move: "m1", way: "cloud", step: { kind: "packing", sent: { bytes: 5, of: 10 } }, thread, mac: undefined })
  assert.deepEqual(followedWays(movesStore.get().moves), before)
  movesStore.set({ moves: new Map() })
})

test("an open cloud Thread's app is read passively: an asleep machine is said asleep, never woken; opening the app wakes it", async () => {
  const sent: Operation[] = []
  let asleep = true
  const session: ClientSession = {
    subscribe: () => {
      throw new Error("nothing is followed here")
    },
    watch: () => {
      throw new Error("nothing is watched here")
    },
    call: async (operation: Operation): Promise<Reply> => {
      sent.push(operation)
      if (asleep && operation.passive) return { v: 1, id: operation.id, ok: false, problem: problem("owner-unavailable", "Its machine is asleep", operation.correlationId, "not-applied") }
      return { v: 1, id: operation.id, ok: true, value: Payload.encoded(encodeRuntimeValue({ kind: "ready", project: "api", phase: "running", processes: [{ name: "web", state: "running", port: 5173 }], checks: [] })!) }
    },
  }
  const client = { gateway: { session }, deviceId: uuid(1) }
  const owner = { kind: "cloud", threadId: "t-0123456789abcdef" } as const
  const looked = await readApp(client, owner, "/srv/api", { passive: true })
  assert.equal(sent[0]?.passive, true, "the look a Thread on screen keeps taking is passive")
  assert.deepEqual([looked?.asleep, looked?.runnable, looked?.servers.length], [true, true, 0], "asleep, said so: Run wakes it")
  assert.equal(sent.length, 1, "a passive look isn't repeated until the machine wakes")
  asleep = false
  const opened = await readApp(client, owner, "/srv/api")
  assert.equal(sent[1]?.passive, undefined, "the person opening the app asks as themselves")
  assert.equal(opened?.servers[0]?.state, "ready")
  const current = appsStore.get().apps
  await readApp(client, owner, "/srv/api", { passive: true, current: () => false })
  assert.equal(appsStore.get().apps, current, "a preview read retired by visibility or ownership cannot publish")
  appsStore.set({ apps: new Map(), conversations: new Map() })
  assert.ok(appKey(owner, "/srv/api"))
})

test("a running app is said once per screen: the capsule on a phone, its cards where there's room", () => {
  assert.equal(appShownAs("phone"), "capsule")
  assert.equal(appShownAs("tablet"), "cards")
  assert.equal(appShownAs("desk"), "cards")
})

test("Mako Cloud is one fact for the list and a Thread: the live stream says it answers, whatever one request met", () => {
  const failed = { at: 1, ok: false, outcome: "502", message: "The gateway answered 502" }
  assert.equal(cloudReach({ phase: "live" }, failed).state, "ok", "the list's live stream answers now")
  assert.deepEqual(cloudReach({ phase: "reconnecting" }, failed), { state: "failed", failure: { message: "The gateway answered 502", at: 1, outcome: "502" } })
  assert.equal(cloudReach({ phase: "reconnecting" }, { at: 2, ok: true }).state, "ok")
  assert.equal(cloudReach({ phase: "starting" }, undefined).state, "unknown")
})

test("a Thread's app as servers: each process with a port, Ready once it runs, Starting… on its way, the address the host names first", () => {
  const ready = serversOf({ kind: "ready", project: "api", phase: "running", address: { host: "127.0.0.1", port: 5173 }, processes: [{ name: "api", state: "running", port: 8787 }, { name: "web", state: "running", port: 5173 }, { name: "worker", state: "running" }], checks: [] })
  assert.deepEqual(ready.servers, [{ name: "web", port: 5173, state: "ready" }, { name: "api", port: 8787, state: "ready" }])
  assert.equal(ready.runnable, false)
  const starting = serversOf({ kind: "ready", project: "api", phase: "starting", processes: [{ name: "web", state: "starting", port: 5173 }], checks: [] })
  assert.equal(starting.servers[0]?.state, "starting")
  const stopped = serversOf({ kind: "ready", project: "api", phase: "stopped", processes: [{ name: "web", state: "stopped", port: 5173 }], checks: [] })
  assert.deepEqual([stopped.servers[0]?.state, stopped.runnable], ["stopped", true])
  assert.match(serversOf({ kind: "none", project: "api", root: "/x" }).reason ?? "", /isn't set up yet/)
  assert.deepEqual(loopbackTarget("http://localhost:5173/login?next=1#a"), { port: 5173, path: "/login?next=1#a" })
  assert.deepEqual(loopbackTarget("http://127.0.0.1:3000"), { port: 3000, path: "/" })
  assert.deepEqual(loopbackTarget("http://[::1]:8080/x"), { port: 8080, path: "/x" })
  assert.deepEqual(loopbackTarget("http://app.localhost:4000/"), { port: 4000, path: "/" })
  assert.equal(loopbackTarget("https://example.com:5173/"), undefined, "another computer's address opens as itself")
  assert.equal(loopbackTarget("file:///etc/hosts"), undefined)
  assert.equal(withPath("https://p-1.example.test/", "/login?next=1"), "https://p-1.example.test/login?next=1")
  assert.equal(withPath("https://p-1.example.test/", "//evil.test/x"), "https://p-1.example.test/", "a path never leaves the grant's origin")
})

test("a Mac to connect: none yet, one that joined and isn't heard from, one that's there", () => {
  const none = macConnection({ devices: new Map(), rows: [], quiet: new Map() }, new Set())
  assert.equal(connectStep(none), "install")
  const joined = macConnection({ devices, rows: [], quiet: new Map() }, new Set())
  assert.deepEqual([joined.mac?.name, connectStep(joined)], ["Studio", "connect"])
  assert.equal(connectStep(macConnection({ devices, rows: [row(1, { runsOn: { kind: "device", deviceId: STUDIO } })], quiet: new Map() }, new Set())), "done", "it listed what it runs")
  assert.equal(connectStep(macConnection({ devices, rows: [], quiet: new Map() }, new Set([STUDIO]))), "done", "or answered")
  const asleep = macConnection({ devices, rows: [], quiet: new Map([[STUDIO, at(1)]]) }, new Set())
  assert.equal(asleep.connected, false, "a quiet one isn't there")
  assert.equal(connectStep(asleep), "done", "but it connected before, with nothing to list: a Mac to wake, not to connect")
})

/** Effort as a catalog reports it: the harness's own words for each level. */
function effortOption(values: string[], fields: { labels?: string[]; disabledReason?: string } = {}): ModelOption {
  const label = (value: string, at: number) => fields.labels?.[at] ?? (value === "xhigh" ? "Extra high" : value.charAt(0).toUpperCase() + value.slice(1))
  return { kind: "select", id: "effort", label: "Reasoning", role: "reasoning", values: values.map((value, at) => ({ value, label: label(value, at) })), ...(fields.disabledReason && { disabledReason: fields.disabledReason }) }
}
const catalog: SessionModel[] = [
  { id: "opus", label: "Opus 5.5", options: [effortOption(["low", "medium", "high", "xhigh", "max"])] },
  { id: "sonnet", label: "Sonnet 5", options: [effortOption(["low", "medium", "high"])] },
  { id: "haiku", label: "Haiku 4.5", options: [] },
]
test("a new Session uses the saved model and effort over a local recent, while a draft pick survives a handoff", () => {
  const place = { harness: "example", available: true, pending: false, models: catalog, defaultModel: "haiku" }
  const saved = { source: "saved" as const, settings: { model: "opus", options: { effort: "high" } } }
  assert.deepEqual(startTuning(place, saved, undefined, "sonnet").settings, saved.settings)
  assert.deepEqual(startTuning(place, saved, "sonnet", undefined).settings, { model: "sonnet" })
  assert.equal(startTuning(place, undefined, undefined, "old").settings.model, "haiku")
  const away = { ...place, models: catalog.slice(1) }
  assert.equal(startTuning(away, saved, undefined, undefined).issues[0]?.kind, "model")
  assert.equal(startTuning(away, undefined, "opus", undefined).issues[0]?.kind, "model")
  assert.deepEqual(startTuning(away, saved, "haiku", undefined).issues, [])
})

const StartOptionsSchema = z.object({ tuning: z.unknown() })

test("the model and reasoning on a new Session reach both hosts through live-start", async t => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const requests = t.mock.method(gateway, "rest", async () => undefined)
  const launches: unknown[] = []
  t.mock.method(gateway.session, "call", async (operation: Operation): Promise<Reply> => {
    if (operation.op === "host.live-start") {
      const args = MacCallArgsSchema.parse(operation.input.decode()).args
      launches.push(StartOptionsSchema.parse(args[2]?.value).tuning)
    } else assert.equal(operation.op, "host.boot")
    const answer = operation.op === "host.boot" ? { activeTabId: "a", tabs: [{ id: "a", session: { meta: { cwd: "/demo" } } }] } : { threadId: "demo" }
    return { v: 1, id: operation.id, ok: true, value: Payload.encoded(encodeRuntimeValue(answer)!) }
  })
  try {
    const settings = { model: "opus", options: { effort: "high" } }
    const offered = { harness: "example", available: true, pending: false, models: catalog }
    const tuning = startTuning(offered, { source: "saved", settings }, undefined, "haiku").settings
    const start = { harness: offered.harness, tuning, mode: undefined, message: { text: "Hello", attachments: [] } }
    await startOnDevice(gateway, uuid(1), STUDIO, { ...start, folder: "/demo" })
    assert.equal(requests.mock.callCount(), 0, "a paired device needs no hosted resource")
    await startInCloud(gateway, uuid(1), { ...start, repository: typedRepository("example/demo")! }, () => undefined)
    assert.equal(requests.mock.callCount(), 1, "only the hosted start asks for a machine")
    assert.deepEqual(launches, [settings, settings])
  } finally {
    gateway.close()
  }
})

const ThreadTargetSchema = z.object({ threadId: z.string() })

test("a cloud Thread whose files were cancelled is the one the next start in its repository uses", async t => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const made: string[] = []
  t.mock.method(gateway, "rest", async (method: string, path: string, body: { threadId: string }) => {
    assert.deepEqual([method, path], ["POST", "/v1/threads"])
    made.push(body.threadId)
  })
  const booted: string[] = []
  let started = 0
  t.mock.method(gateway.session, "call", async (operation: Operation): Promise<Reply> => {
    if (operation.op === "host.boot") booted.push(ThreadTargetSchema.parse(operation.target).threadId)
    else started += 1
    const answer = operation.op === "host.boot" ? { activeTabId: "a", tabs: [{ id: "a", session: { meta: { cwd: "/demo" } } }] } : { threadId: "demo" }
    return { v: 1, id: operation.id, ok: true, value: Payload.encoded(encodeRuntimeValue(answer)!) }
  })
  try {
    const start = { harness: "example", tuning: undefined, mode: undefined, message: { text: "Look at this", attachments: [] }, repository: typedRepository("example/demo")! }
    const cancelled = async () => { throw new DOMException("Cancelled", "AbortError") }
    await assert.rejects(startInCloud(gateway, uuid(1), { ...start, files: cancelled }, () => undefined), { name: "AbortError" })
    await assert.rejects(startInCloud(gateway, uuid(1), { ...start, files: cancelled }, () => undefined), { name: "AbortError" })
    const went = await startInCloud(gateway, uuid(1), { ...start, files: async () => [] }, () => undefined)
    assert.deepEqual(made, [went.threadId], "one Thread made, through two cancels")
    assert.deepEqual(booted, [went.threadId, went.threadId, went.threadId], "its machine asked again each time")
    assert.equal(started, 1)
    await startInCloud(gateway, uuid(1), start, () => undefined)
    assert.equal(made.length, 2, "a Thread that started is never another start's")
    await assert.rejects(startInCloud(gateway, uuid(1), { ...start, files: cancelled }, () => undefined), { name: "AbortError" })
    await startInCloud(gateway, uuid(1), { ...start, repository: typedRepository("example/other")! }, () => undefined)
    assert.equal(made.length, 4, "nor one made for another repository")
    await assert.rejects(startInCloud(gateway, uuid(1), { ...start, files: cancelled }, () => undefined), { name: "AbortError" })
    await startInCloud(gateway, uuid(1), { ...start, harness: "another" }, () => undefined)
    assert.equal(made.length, 6, "nor one made for another harness, whose sign-in its machine may have readied")
  } finally {
    gateway.close()
  }
})

/** What the chip and sheet read when `model` is chosen at `effort`, as `useComposerSettings` resolves it. */
function reading(model: SessionModel | undefined, effort?: string, models: readonly SessionModel[] = catalog): SettingsReading {
  return {
    models,
    model,
    modelLabel: model?.label ?? "Loading model…",
    options: model?.options ?? [],
    resolved: { model: model ? { kind: "known", value: model.id, source: "session" } : { kind: "unknown" }, options: effort ? { effort: { kind: "known", value: effort, source: "override" } } : {}, settings: {}, issues: [] },
  }
}
const full: LiveSessionMode = { id: "bypass", name: "Bypass permissions", access: "full" }
const ask: LiveSessionMode = { id: "default", name: "Default", access: "ask" }

test("the settings chip: the model, its effort as a suffix, a caution mark under Full access and only there", () => {
  const opus = catalog[0]!
  assert.deepEqual(chipReading(reading(opus, "high"), ask), { model: "Opus 5.5", effort: "High", risky: false, spoken: "Model and access: Opus 5.5, High reasoning, Ask before acting" })
  assert.deepEqual(chipReading(reading(opus, "xhigh"), full), { model: "Opus 5.5", effort: "Extra high", risky: true, spoken: "Model and access: Opus 5.5, Extra high reasoning, Full access" })
  assert.deepEqual(chipReading(reading(catalog[2]!), full), { model: "Haiku 4.5", effort: undefined, risky: true, spoken: "Model and access: Haiku 4.5, Full access" }, "a model without effort has no suffix")
  assert.equal(chipReading(reading(opus), undefined).effort, undefined, "an effort not reported isn't guessed")
  assert.equal(chipReading(reading(opus, "high"), undefined).risky, false, "a harness without a ladder warns of nothing")
  assert.equal(chipReading(reading(opus, "high"), { id: "yolo", name: "Yolo" }).risky, false, "a mode without a tier isn't called risky by its name")
  const grok = { ...opus, options: [effortOption(["low", "high"], { labels: ["Low Effort", "High Effort"] })] }
  assert.equal(chipReading(reading(grok, "high"), undefined).spoken, "Model and access: Opus 5.5, High Effort", "a harness's own words that already say effort aren't doubled")
})

test("the sheet's effort: the chosen model's own levels, its absence said in place, and nothing for a harness without", () => {
  const opus = catalog[0]!
  const sonnet = catalog[1]!
  const haiku = catalog[2]!
  const levels = (control: ReturnType<typeof effortControl>) => (control.kind === "choose" ? control.choices.map((choice) => choice.value) : control.kind)
  assert.deepEqual(levels(effortControl(reading(opus, "high"))), ["low", "medium", "high", "xhigh", "max"])
  assert.deepEqual(levels(effortControl(reading(sonnet, "medium"))), ["low", "medium", "high"], "only what this model offers")
  const chosen = effortControl(reading(sonnet, "medium"))
  assert.equal(chosen.kind === "choose" && chosen.current, "medium")
  assert.deepEqual(effortControl(reading(haiku)), { kind: "absent", model: "Haiku 4.5" }, "another model has effort: said where the levels were")
  assert.deepEqual(effortControl(reading(haiku, undefined, [haiku])), { kind: "none" }, "a harness without effort draws none")
  assert.deepEqual(effortControl(reading(undefined, undefined, [])), { kind: "none" }, "nor does one still reading its models")
  const fixed = { ...opus, options: [effortOption(["low", "high"], { disabledReason: "Reasoning cannot be changed in this running session." })] }
  assert.deepEqual(effortControl(reading(fixed, "high")), { kind: "fixed", label: "High", reason: "Reasoning cannot be changed in this running session." })
  const one = { ...opus, options: [effortOption(["high"])] }
  assert.deepEqual(effortControl(reading(one, "high")), { kind: "fixed", label: "High", reason: undefined }, "one level is nothing to choose")
  const onOff: ModelOption = { kind: "boolean", id: "thinking", label: "Thinking", role: "reasoning" }
  const thinking = { ...opus, options: [onOff] }
  assert.deepEqual(levels(effortControl(reading(thinking))), [false, true], "an on/off effort is two segments")
})

test("an access level in plain words: its tier's, else the harness's own", () => {
  assert.deepEqual([modeLabel(full), modeSummary(full)], ["Full access", "Nothing waits for approval: it answers its Fins' approvals and merges its own pull requests. Use in a workspace you can throw away."])
  assert.equal(modeLabel({ id: "plan", name: "Plan", access: "plan" }), "Read-only")
  assert.deepEqual([modeLabel({ id: "x", name: "Agent", description: "Cursor's own." }), modeSummary({ id: "x", name: "Agent", description: "Cursor's own." })], ["Agent", "Cursor's own."])
})

test("the desk's rail lists the account's Sessions as a Mac's window lists another device's: each change once, the open one from its own stream", () => {
  const list = { rows: [row(1, { thread: uuid(300), runsOn: { kind: "device", deviceId: STUDIO }, threadTitle: "Ship the webhooks" }), row(2, { thread: uuid(300), runsOn: { kind: "device", deviceId: STUDIO } })], devices, quiet: new Map<string, string>(), waiting: new Map() }
  const summaries = listedSummaries(list)
  assert.deepEqual(summaries.map((summary) => [summary.session.id, summary.threadId, summary.elsewhere, summary.movedAt]), [
    ["c1", uuid(300), "Studio", Date.parse(at(1))],
    ["c2", uuid(300), "Studio", Date.parse(at(2))],
  ], "one conversation per row, in its Thread, where it runs and when it last moved")
  const first = listingChanges(summaries, new Map(), null)
  assert.deepEqual(first.listed.map((summary) => summary.session.id), ["c1", "c2"], "all listed at first")
  assert.deepEqual(listingChanges(summaries, first.now, null).listed, [], "nothing again while nothing changed")

  // c1 is open: its stream says what changes; the list's word on it waits until the person leaves it.
  const moved = listedSummaries({ ...list, rows: [row(1, { thread: uuid(300), runsOn: { kind: "device", deviceId: STUDIO }, state: "working", activityAt: at(9) }), list.rows[1]!] })
  const whileOpen = listingChanges(moved, first.now, "c1")
  assert.deepEqual(whileOpen.listed, [], "the open conversation isn't overwritten by the list")
  assert.deepEqual(listingChanges(moved, whileOpen.now, null).listed.map((summary) => summary.session.id), ["c1"], "left, it's listed as it stands")
  // Its device went quiet: the stream can't say so, so the list does, open or not.
  const quiet = listedSummaries({ ...list, quiet: new Map([[STUDIO, at(10)]]) })
  assert.deepEqual(listingChanges(quiet, first.now, "c1").listed.map((summary) => summary.session.id), ["c1", "c2"], "a quiet device is said of the open one too")
  assert.deepEqual(listingChanges(summaries.slice(1), first.now, null).gone, ["c1"], "a Session no longer listed leaves the rail")
})

test("a listed Session keeps its Thread's name and its time once its owner's snapshot is read", () => {
  const [summary] = listedSummaries({ rows: [row(31, { thread: uuid(310), runsOn: { kind: "device", deviceId: STUDIO }, threadTitle: "Rotate the keys", activityAt: at(40) })], devices, quiet: new Map(), waiting: new Map() })
  listLive([summary!])
  const listed = () => selectAcpPresence(acpStore.get()).find((presence) => presence.key === "c31")
  assert.equal(listed()?.movedAt, Date.parse(at(40)), "the row says when it last moved")
  assert.equal(listed()?.threadTitle, "Rotate the keys")
  applyLiveSnapshot({ ...summary!, session: { ...summary!.session, connection: "connected", status: "ready" }, threadTitle: undefined, movedAt: undefined, revision: 2, base: null, permissions: [], requests: [], blocks: [] })
  assert.equal(listed()?.threadTitle, "Rotate the keys", "the owner's snapshot doesn't say the Thread's name; the list's stays")
  assert.equal(listed()?.movedAt, Date.parse(at(40)))
})

test("a listed Apex's Fins reach the rail from its row, and keep coming from it once it's opened here without a roster of its own", () => {
  const fin = (name: string, state: ListedFin["state"]): ListedFin => ({ thread: uuid(5100 + name.length), name, harness: "cursor", state, startedAt: at(1) })
  const rowOf = (fins: ListedFin[]) => row(51, { thread: uuid(510), runsOn: { kind: "device", deviceId: STUDIO }, activityAt: at(2), fins })
  const counts = () => ({ ...rollup(threadChildren(acpStore.get(), uuid(510))) })
  const [summary] = listedSummaries({ rows: [rowOf([fin("one", { kind: "working" }), fin("three", { kind: "queued", reason: "place-full", ahead: 0 })])], devices, quiet: new Map(), waiting: new Map() })
  listLive([summary!])
  assert.deepEqual(counts(), { total: 2, needs: 0, working: 1, queued: 1, idle: 0, failed: 0, done: 0 }, "from the row, as its owner counts them")
  applyLiveSnapshot({ ...summary!, fins: undefined, session: { ...summary!.session, connection: "connected", status: "ready" }, revision: 2, base: null, permissions: [], requests: [], blocks: [] })
  assert.equal(counts().total, 2, "opened here, its owner's snapshot holds no roster: its row's Fins stay")
  const [later] = listedSummaries({ rows: [rowOf([fin("one", { kind: "ended", outcome: "done" }), fin("three", { kind: "working" })])], devices, quiet: new Map(), waiting: new Map() })
  listLive([later!])
  assert.deepEqual(counts(), { total: 2, needs: 0, working: 1, queued: 0, idle: 0, failed: 0, done: 1 }, "opened here, it still takes the list's word on its Fins")
})

test("when the person last sent a listed Session a message reaches the desk's rail, and its owner's snapshot only moves it later", () => {
  const [summary] = listedSummaries({ rows: [row(41, { thread: uuid(410), runsOn: { kind: "device", deviceId: STUDIO }, createdAt: at(0), promptedAt: at(30), activityAt: at(45) })], devices, quiet: new Map(), waiting: new Map() })
  assert.equal(summary!.promptedAt, Date.parse(at(30)))
  listLive([summary!])
  const listed = () => selectAcpPresence(acpStore.get()).find((presence) => presence.key === "c41")
  assert.equal(listed()?.promptedAt, Date.parse(at(30)), "the owner's word, as every rail ranks its project by")
  const snapshot = { ...summary!, session: { ...summary!.session, connection: "connected" as const, status: "ready" as const }, revision: 2, base: null, permissions: [], blocks: [] }
  applyLiveSnapshot({ ...snapshot, promptedAt: undefined, requests: [] })
  assert.equal(listed()?.promptedAt, Date.parse(at(30)), "a snapshot whose requests start later doesn't forget it")
  applyLiveSnapshot({ ...snapshot, revision: 3, promptedAt: undefined, requests: [{ id: uuid(4101), text: "Ship it", attachments: [], status: "queued", createdAt: Date.parse(at(50)) }] })
  assert.equal(listed()?.promptedAt, Date.parse(at(50)), "a message sent from here moves it at once, before the list says so")
})

test("what a Mac's rail shows of a row reaches the desk's rail: its project and its checkout, its worktree, its earlier agents, the background work it waits on", () => {
  const rows = [
    row(51, { thread: uuid(510), runsOn: { kind: "device", deviceId: STUDIO }, folder: "/Users/ana/.mako/worktrees/api-1/retry/src", project: { folder: "/Users/ana/api/src", head: { kind: "rebasing", name: "pricing-table" } }, worktree: { branch: "mako/retry" }, lineage: ["devin"], state: "working", background: 25, activityAt: at(51) }),
    row(52, { thread: uuid(520), runsOn: { kind: "device", deviceId: STUDIO }, project: { folder: "/Users/ana/api/src", head: { kind: "branch", name: "main" } }, activityAt: at(40) }),
    row(53, { thread: uuid(530), runsOn: { kind: "device", deviceId: STUDIO }, state: "working", activityAt: at(53) }),
  ]
  const [waiting, other, turn] = listedSummaries({ rows, devices, quiet: new Map<string, string>(), waiting: new Map() })
  assert.deepEqual(waiting!.rail, { project: rows[0]!.project, worktree: { branch: "mako/retry" }, lineage: ["devin"], background: 25 })
  assert.equal(waiting!.session.status, "ready", "its turn is over: it waits on what it left running")
  assert.equal(turn!.session.status, "running", "a row without a count is a turn at work, as a list before version 12 says it")
  assert.equal(other!.rail?.background, undefined)
  listLive([waiting!, turn!])
  const presence = (key: string) => selectAcpPresence(acpStore.get()).find((each) => each.key === key)
  assert.deepEqual([presence("c51")?.status, presence("c51")?.background], ["background", 25], "the rail's hourglass, without opening it")
  assert.equal(presence("c53")?.status, "running")
  assert.deepEqual([presence("c51")?.workspace, presence("c51")?.worktreeBranch, presence("c51")?.lineage], ["/Users/ana/api/src", "mako/retry", ["devin"]], "filed under its project, on its worktree's branch, with the agent before")
  assert.deepEqual(listedHeads(rows), { "/Users/ana/api/src": { kind: "rebasing", name: "pricing-table" } }, "a project's checkout is its newest row's word on it")
  const quiet = listedSummaries({ rows: rows.slice(0, 1), devices, quiet: new Map([[STUDIO, at(60)]]), waiting: new Map() })[0]!
  assert.equal(quiet.rail?.background, undefined, "nothing on a quiet device is shown at work")
})

test("a single open Session takes its owner's project when an older listing only gave its checkout", () => {
  const folder = "/Users/someone/.mako/worktrees/suite-1234/retry"
  const project = "/Users/someone/suite"
  const entry = row(63, { thread: uuid(630), runsOn: { kind: "device", deviceId: STUDIO }, folder })
  const list = { rows: [entry], devices, quiet: new Map<string, string>(), waiting: new Map() }
  const [old] = listedSummaries(list)
  listLive([old!])
  const presence = () => selectAcpPresence(acpStore.get()).find((each) => each.key === "c63")!
  assert.equal(threadFolderKey(presence()), folder, "without an owner's project, never guess from a worktree name")
  applyLiveSnapshot({ ...old!, session: { ...old!.session, connection: "connected", status: "running" }, revision: 2, base: null, permissions: [], requests: [], blocks: [] })
  const corrected = listedSummaries({ ...list, rows: [{ ...entry, project: { folder: project }, worktree: { branch: "fix/retry" } }] })
  hydrateLiveSummaries(corrected, { restore: personNow() })
  const live = presence()
  assert.deepEqual([live.cwd, live.workspace, live.worktreeBranch, live.status], [folder, project, "fix/retry", "running"])
  assert.equal(threadFolderKey(live, () => "D:/unrelated"), project, "a local mapping cannot reinterpret a remote project")
  assert.equal(threadBelongsToWorkspace(live, project), true)
  assert.equal(threadBelongsToWorkspace(live, "/home/someone/suite"), false)
  hydrateLiveSummaries(corrected, "reconnect")
  assert.equal(threadFolderKey(presence()), project, "a reconnect keeps the owner's project")
})

test("a browser reads a Mac's copy as a Mac's window does: its newest page from the account at once, earlier pages as it scrolls, and a message sent waits in the account", async () => {
  const mac = uuid(901)
  const session = uuid(31)
  const listed = row(31, { session, conversation: "c31", harness: "codex", nativeId: "s-31", runsOn: { kind: "device", deviceId: mac }, folder: "/Users/someone/.mako/worktrees/suite-1234/retry", project: { folder: "/Users/someone/suite" }, worktree: { branch: "fix/retry" } })
  // A copy as a Mac's `ReadingCopies` writes it, cut at byte offsets that fall inside lines, some chunks zstd and some plain.
  const entries = Array.from({ length: 260 }, (_, n) => ({ id: `e-${n}`, type: "text" as const, text: `Answer ${n}: ${"the retry schema ".repeat(n % 7 + 1)}` }))
  const header = { copy: 1, harness: "codex", nativeId: "s-31", title: "Retry the webhooks", cwd: "/Users/ana/api", translator: "t-1", total: entries.length, stamp: "n:7", at: Date.parse(at(-20)) }
  const text = Buffer.from([header, ...entries].map((line) => JSON.stringify(line)).join("\n") + "\n")
  const chunks: PackedChunk[] = []
  for (let start = 0; start < text.length; start += 1500) {
    const plain = text.subarray(start, start + 1500)
    const hash = createHash("sha256").update(plain).digest("hex")
    chunks.push(chunks.length % 3 ? { hash, codec: 1, size: plain.length, body: new Uint8Array(zstdCompressSync(plain)) } : { hash, codec: 0, size: plain.length, body: new Uint8Array(plain) })
  }
  const version = { seq: 0, kind: "replace" as const, at: header.at, size: text.length, digest: null, tail: null, chunks: chunks.map((chunk) => chunk.hash).join(""), detail: null, writer: null, writerSource: null }
  const head = { through: 7, units: [{ key: "copy:codex/s-31.copy", role: "file" as const, path: "copy:codex/s-31.copy", places: null, versions: [version] }] }
  const asked: string[] = []
  const waiting: WaitingMessage[] = []
  const real = globalThis.fetch
  // SAFETY: the gateway's records and waiting routes as fetch answers them: a promise of a Response.
  globalThis.fetch = (async (input: URL, init: RequestInit) => {
    const path = new URL(input).pathname
    asked.push(`${init.method ?? "GET"} ${path.replace(`/v1/devices/${mac}/records`, "…/records")}`)
    if (path === `/v1/devices/${mac}/records/sessions/head`) return Response.json({ head })
    if (path === `/v1/devices/${mac}/records/chunks/read`) {
      const { hashes } = z.object({ hashes: z.array(z.string()) }).parse(JSON.parse(String(init.body)))
      return new Response(encodeChunkPack(hashes.map((hash) => chunks.find((chunk) => chunk.hash === hash)!)), { headers: { "content-type": "application/octet-stream" } })
    }
    const wait = new RegExp(`^/v1/sessions/${session}/waiting/([^/]+)$`).exec(path)
    if (wait && init.method === "PUT") {
      const { conversation, text } = z.object({ conversation: z.string(), text: z.string() }).parse(JSON.parse(String(init.body)))
      waiting.push({ id: wait[1]!, session, from: uuid(1), at: at(0), conversation, text })
      return Response.json({ messages: waiting })
    }
    return Response.json({ title: "Not found" }, { status: 404 })
  }) as typeof fetch
  const before = accountListStore.get()
  accountListStore.set({ ...before, rows: [listed], devices: new Map([[mac, { id: mac, kind: "desktop", name: "Studio", platform: "macOS" }]]), quiet: new Map([[mac, at(-5)]]) })
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => ({ token: "t", expiresAt: Date.now() + 600_000, deviceId: uuid(1), account: { id: uuid(2), name: "Ana", email: "ana@example.test", image: null, entitlements: [] } }) })
  const retold: string[] = []
  const copies = new WebCopies({ gateway, retold: (conversation) => retold.push(conversation) })
  /** A read's whole answer, its parts read in turn. */
  const Part = z.object({ record: z.string(), data: z.string(), next: z.number().nullable() })
  const whole = async (first: CopyAnswer): Promise<Json> => {
    let chunk = Part.parse(first)
    let data = chunk.data
    while (chunk.next !== null) {
      chunk = Part.parse(await copies.call(listed, "mako:live-read", ["c31", { kind: "part", record: chunk.record, offset: chunk.next }]))
      data += chunk.data
    }
    return JsonSchema.parse(JSON.parse(data))
  }
  try {
    const snapshot = z.object({ copy: z.object({ at: z.number() }), elsewhere: z.string(), rail: z.object({ project: z.unknown(), worktree: z.unknown() }), session: z.object({ cwd: z.string(), connection: z.string(), title: z.string() }), base: z.object({ start: z.number(), total: z.number(), entries: z.array(z.object({ id: z.string() })) }), history: z.object({ token: z.string(), before: z.object({ blocks: z.number(), base: z.number() }).nullable() }), requests: z.array(z.object({ id: z.string(), status: z.string() })) })
    const opened = snapshot.parse(await copies.call(listed, "mako:live-snapshot", ["c31"]))
    assert.deepEqual([opened.session.cwd, opened.rail.project, opened.rail.worktree], [listed.folder, listed.project, listed.worktree])
    assert.deepEqual([opened.copy.at, opened.elsewhere, opened.session.connection, opened.session.title], [header.at, "Studio", "hibernated", "Retry the webhooks"], "the Mac's copy, said as its, from when it was written")
    assert.equal(opened.base.total, 260)
    assert.equal(opened.base.entries.at(-1)?.id, "e-259", "it opens at the newest entry")
    assert.deepEqual(asked.slice(0, 2), ["GET …/records/sessions/head", "POST …/records/chunks/read"], "what the account holds now, then the chunks the newest page needs")

    // Scrolled back: the page before, from the same version, as a Mac's window reads one.
    const earlier = z.object({ base: z.object({ start: z.number(), entries: z.array(z.object({ id: z.string() })) }) }).parse(await whole(await copies.call(listed, "mako:live-read", ["c31", { kind: "earlier", token: opened.history.token, before: opened.history.before! }])))
    assert.equal(earlier.base.entries.at(-1)?.id, `e-${opened.base.start - 1}`, "the page just before the newest")
    assert.ok(earlier.base.start < opened.base.start)

    // A message sent waits in the account for the Mac, shown queued; anything else says the Mac is off.
    const request = z.object({ id: z.string(), status: z.string() }).parse(await copies.call(listed, "mako:live-prompt", ["c31", uuid(77), "Run the tests"]))
    assert.deepEqual([request.id, request.status], [uuid(77), "queued"])
    assert.ok(asked.includes(`PUT /v1/sessions/${session}/waiting/${uuid(77)}`))
    assert.deepEqual(retold, ["c31"], "the open conversation is read again")
    const queued = snapshot.parse(await copies.call(listed, "mako:live-snapshot", ["c31"]))
    assert.deepEqual(queued.requests.map((each) => [each.id, each.status]), [[uuid(77), "queued"]], "drawn where the transcript draws a queued message")
    await assert.rejects(Promise.resolve().then(() => copies.call(listed, "mako:live-cancel", ["c31"])), /Studio is off, so this conversation can't be changed from here until it's back/)
    assert.equal(asked.filter((each) => each.endsWith("/sessions/head")).length, 1, "read again within 10 s: the copy already held")
  } finally {
    globalThis.fetch = real
    accountListStore.set(before)
    gateway.close()
  }
})

test("a terminal's session its own app has open on a Mac wears that Mac's hollow ring on the desk's rail, while the Mac can be heard", () => {
  const ringed = row(54, { thread: uuid(540), runsOn: { kind: "device", deviceId: STUDIO }, capture: { path: "/Users/ana/.codex/sessions/rollout-54.jsonl" }, openElsewhere: true, activityAt: at(54) })
  const [summary] = listedSummaries({ rows: [ringed], devices, quiet: new Map(), waiting: new Map() })
  assert.equal(summary!.rail?.openElsewhere, true)
  listLive([summary!])
  const presence = () => selectAcpPresence(acpStore.get()).find((each) => each.key === "c54")
  assert.equal(presence()?.openElsewhere, true)
  assert.deepEqual(presenceThreadStatus(presence()!), { kind: "external-open", app: ringed.harness }, "the status the Mac's own row has")
  const quiet = listedSummaries({ rows: [ringed], devices, quiet: new Map([[STUDIO, at(60)]]), waiting: new Map() })[0]!
  assert.equal(quiet.rail?.openElsewhere, undefined, "a Mac that can't be heard says nothing of what it has open")
  const working = listedSummaries({ rows: [{ ...ringed, state: "working" }], devices, quiet: new Map(), waiting: new Map() })[0]!
  assert.equal(working.rail?.openElsewhere, undefined, "a turn at work there is the working mark, not the ring")
})

test("a Fin's finished report says who decides: the person's in the attention hue, its Apex's quietly", () => {
  const card = { report: "report:fin:merge", fin: "fin", name: "swipe", status: "done" as const, line: "Merge #371 into main?" }
  assert.deepEqual(said({ ...card, decides: "person" }), { word: "finished · needs you", tone: "text-attention" })
  assert.deepEqual(said({ ...card, decides: "lead" }), { word: "finished · asks the Thread that started it", tone: "text-muted-foreground" }, "its Apex's decision waits on no one the person sees")
  assert.deepEqual(said(card), { word: "finished", tone: "text-positive" })
})

test("the phone's asking Fins keep one order when they asked in the same moment", () => {
  const ask = (key: string, observedAt: number): WebFinAsk => ({
    key,
    ask: { fin: key, title: key, harness: "codex", question: "Merge?", ask: { kind: "report", id: key } },
    agent: { nativeId: `mako-child:${key}`, title: key, bindingId: "mako:children", provider: "codex", state: { kind: "completed" }, observedAt },
    apex: { thread: "apex", title: "Mobile polish", conversation: "apex-conversation" },
  })
  const asks = [ask("fin:c:3", 5), ask("fin:a:1", 5), ask("fin:b:2", 1), ask("fin:d:4", 5)]
  const keys = (list: WebFinAsk[]) => list.map((each) => each.key)
  assert.deepEqual(keys([...asks].sort(longestWaitingFirst)), ["fin:b:2", "fin:a:1", "fin:c:3", "fin:d:4"], "the longest waiting first, then by key")
  assert.deepEqual(keys([...asks].reverse().sort(longestWaitingFirst)), keys([...asks].sort(longestWaitingFirst)), "whatever order they came in")
})

test("a Thread's marks and project come from its rows: any row's Status, the newest set, and a Mark as unread from any", () => {
  const rows = [
    row(1, { thread: uuid(100), folder: "/Users/ana/api/.mako/worktrees/retry", project: { folder: "/Users/ana/api" }, workStatus: "in-progress", workStatusAt: 1_000 }),
    row(2, { thread: uuid(100), folder: "/Users/ana/api", workStatus: "in-review", workStatusAt: 2_000, markedUnread: true }),
    row(3, { thread: uuid(200), folder: undefined }),
  ]
  const { threads } = foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] })
  const api = threads.find((thread) => thread.id === uuid(100))!
  assert.deepEqual([api.projectFolder, api.workStatus, api.workStatusAt, api.markedUnread], ["/Users/ana/api", "in-review", 2_000, true], "a worktree's Session groups under its project; the newest Status speaks")
  const chat = threads.find((thread) => thread.id === uuid(200))!
  assert.deepEqual([chat.projectFolder, chat.workStatus, chat.markedUnread], [undefined, undefined, undefined])
})

test("the list groups by project in the list's order, the chats last, and Done folds immediately", () => {
  const now = Date.parse(at(0))
  const day = 24 * 60 * 60_000
  const rows = [
    row(1, { thread: uuid(1), folder: undefined }),
    row(2, { thread: uuid(2), folder: "/Users/ana/site", state: "waiting" }),
    row(3, { thread: uuid(3), folder: "/Users/ana/api", workStatus: "done", workStatusAt: now - 4 * day }),
    row(4, { thread: uuid(4), folder: "/Users/ana/api", workStatus: "done", workStatusAt: now - day }),
    row(5, { thread: uuid(5), folder: "/Users/ana/api", workStatus: "done" }),
  ]
  const { threads } = foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] })
  const groups = railGroups(threads, (thread) => shownMarks(thread, { status: {}, unread: {} }))
  assert.deepEqual(groups.map((group) => [group.key, group.name, group.threads.map((thread) => thread.id), group.done.map((thread) => thread.id)]), [
    ["/Users/ana/site", "site", [uuid(2)], []],
    ["/Users/ana/api", "api", [], [uuid(5), uuid(4), uuid(3)]],
    ["", "Chats", [uuid(1)], []],
  ], "the waiting one's project first; Done folds even without a timestamp")
})

test("a mark asked of a Thread's owner shows at once, and the rows speak again once they say it", () => {
  const rows = [row(1, { thread: uuid(1), workStatus: "backlog", workStatusAt: 5 }), row(2, { thread: uuid(2), markedUnread: true })]
  const listed = () => foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads
  const [first, second] = [listed().find((thread) => thread.id === uuid(1))!, listed().find((thread) => thread.id === uuid(2))!]
  askedMarksStore.set({ status: { [uuid(1)]: { status: "done", at: 9 } }, unread: { [uuid(2)]: false } })
  assert.deepEqual(shownMarks(first, askedMarksStore.get()), { markedUnread: false, workStatus: "done", workStatusAt: 9 })
  assert.deepEqual(shownMarks(second, askedMarksStore.get()), { markedUnread: false })
  settleAskedMarks(listed())
  assert.deepEqual(askedMarksStore.get(), { status: { [uuid(1)]: { status: "done", at: 9 } }, unread: { [uuid(2)]: false } }, "while the rows still say otherwise, what was asked stands")
  rows[0] = { ...rows[0]!, workStatus: "done", workStatusAt: 10 }
  delete rows[1]!.markedUnread
  settleAskedMarks(listed())
  assert.deepEqual(askedMarksStore.get(), { status: {}, unread: {} }, "once they say it, they speak")
})

test("a cloud Thread on one of the person's own machines is named, marked and summarized as that machine", async () => {
  const { ListedSessionSchema } = await import("@mako/protocol/thread-listing")
  const { sessionOf } = await import("../src/web-client/threads")
  const { listedSummary } = await import("@mako/host/contracts/listed-conversations")
  const machine = "00000000-0000-4000-8000-0000000000d1"
  const row = ListedSessionSchema.parse({
    session: "00000000-0000-4000-8000-0000000000d2", thread: "00000000-0000-4000-8000-0000000000d3", conversation: "00000000-0000-4000-8000-0000000000d4",
    harness: "codex", state: "idle", folder: "/Users/ada/work/app", createdAt: new Date(1).toISOString(), activityAt: new Date(2).toISOString(), generation: 2,
    runsOn: { kind: "cloud", threadId: "t-0123456789abcdef" }, listedAt: new Date(3).toISOString(), placedOn: machine,
  })
  assert.equal(row.placedOn, machine)
  assert.equal(ListedSessionSchema.parse({ ...row, placedOn: "not-a-device" }).placedOn, undefined, "a placement this build can't read is passed over, never the row")
  const devices = new Map([[machine, { id: machine, kind: "runtime", name: "build-box", platform: "Linux x64" }]])
  const session = sessionOf(row, { rows: [row], devices, quiet: new Map(), waiting: new Map() })
  assert.equal(session.where, "build-box")
  assert.equal(session.machine, true)
  assert.equal(session.summary.placedOn, "build-box")
  assert.equal(listedSummary({ ...row, placedOn: undefined }, "a cloud machine", undefined).placedOn, undefined, "the cloud's own stays the cloud's")
})

test("a Thread the public run API started carries its key's name from the account's list to the window", async () => {
  const { ListedSessionSchema } = await import("@mako/protocol/thread-listing")
  const { sessionOf } = await import("../src/web-client/threads")
  const row = ListedSessionSchema.parse({
    session: "00000000-0000-4000-8000-0000000000e2", thread: "00000000-0000-4000-8000-0000000000e3", conversation: "00000000-0000-4000-8000-0000000000e4",
    harness: "codex", state: "idle", folder: "/Users/ada/work/app", createdAt: new Date(1).toISOString(), activityAt: new Date(2).toISOString(), generation: 1,
    runsOn: { kind: "cloud", threadId: "t-0123456789abcdee" }, listedAt: new Date(3).toISOString(), via: "CI",
  })
  assert.equal(row.via, "CI")
  assert.equal(ListedSessionSchema.parse({ ...row, via: "" }).via, undefined, "a name this build can't read is passed over, never the row")
  const session = sessionOf(row, { rows: [row], devices: new Map(), quiet: new Map(), waiting: new Map() })
  assert.equal(session.summary.via, "CI")
  assert.equal(sessionOf({ ...row, via: undefined }, { rows: [row], devices: new Map(), quiet: new Map(), waiting: new Map() }).summary.via, undefined, "a Thread the person started has none")
})

test("a device's harness that can't start there offers the nearest that can, so nothing is sent there to be refused", () => {
  const harness = (id: string, available: boolean, pending = false): OfferedHarness => ({ harness: id, available, pending, models: [] })
  const offered = withInstead([harness("codex", false), harness("claude", true), harness("cursor", false, true), harness("grok", false)], ["codex", "cursor", "claude", "grok"])
  assert.deepEqual(offered.map((each) => [each.harness, each.instead]), [["codex", "claude"], ["claude", undefined], ["cursor", undefined], ["grok", "claude"]])
  assert.deepEqual(withInstead([harness("codex", false)], ["codex"]).map((each) => each.instead), [undefined], "none ready there: nothing to offer")
})

test("Move to…'s rows: each device's line, whether it can be chosen, and its one fix, as the Thread's Mac weighed it", () => {
  // Each harness by its own name, as the desk's descriptors give it.
  threadsStore.set({ descriptors: fixtureHarnesses })
  const now = Date.parse(at(10))
  const up = { up: true, at: at(-60), quiet: false }
  const id = (n: number) => uuid(950 + n)
  const named = ["Study", "build-box", "lab", "gpu-rig", "Attic", "edge"] as const
  const list = new Map<string, WebDevice>(named.map((name, n) => {
    const device: WebDevice = { id: id(n), kind: n === 1 || n === 3 ? "runtime" : "desktop", name, platform: n === 1 || n === 3 ? "Linux x64" : "macOS", link: up }
    if (name === "Attic") device.appVersion = "0.1.37"
    return [id(n), device]
  }))
  const listed = places({ rows: [], devices: list, quiet: new Map([[id(3), at(-120)]]), phase: "live" }, false, now).filter((place): place is DevicePlace => place.kind === "device")
  const of = (name: string) => listed.find((place) => place.name === name)!
  const ran: string[] = []
  const fixes = (place: Place, at: number) => placeRowFix(place, at, { reach: () => ({ setUp: false, asksUpdates: true }), updating: () => undefined, waker: undefined, run: (device, kind) => ran.push(`${kind} ${device.name}`) })
  const said = (check: DeviceMoveCheck): DeviceCheck => ({ kind: "said", check })
  const row = (name: string, check: DeviceCheck | undefined) => movePlaceRow(of(name), check, now, fixes)

  assert.deepEqual([row("edge", undefined).line, row("edge", undefined).ready, row("edge", undefined).check], ["Checking…", false, "checking"], "not yet weighed: Checking…, not chosen")
  assert.deepEqual([row("edge", said({ kind: "ready" })).line, row("edge", said({ kind: "ready" })).ready, row("edge", said({ kind: "ready" })).check], ["Online", true, "ready"])
  assert.equal(row("edge", { kind: "unasked" }).ready, true, "an owner that can't be asked weighs the move itself")

  const study = row("Study", said({ kind: "harness", reason: "", block: { kind: "install", harness: "codex", line: "Codex isn't installed on Study" } }))
  assert.deepEqual([study.line, study.ready, study.check, study.install, study.signIn, study.instead], ["Codex isn't installed on Study.", false, "harness", "codex", undefined, undefined], "a Mac without the Thread's harness: Install Codex its one fix")
  assert.deepEqual([row("Study", { kind: "installing", harness: "codex" }).line, row("Study", { kind: "installing", harness: "codex" }).check], ["Installing Codex there…", "installing"])

  const box = row("build-box", said({ kind: "harness", reason: "", block: { kind: "sign-in", harness: "codex", line: "Codex isn't signed in on build-box" } }))
  assert.deepEqual([box.line, box.ready, box.check, box.signIn, box.install], ["Codex isn't signed in on build-box.", false, "harness", "codex", undefined], "signed out there: Sign in its one fix")

  const lab = row("lab", said({ kind: "harness", reason: "", block: { kind: "switch", harness: "claude", line: "Claude Code can't go on in another folder on lab", instead: "codex" } }))
  assert.deepEqual([lab.line, lab.ready, lab.instead], ["Claude Code can't go on in another folder on lab. Codex is ready there.", false, "codex"], "ready on another harness: Use Codex")
  assert.equal(cloudSwitchLabel(harnessLabel(lab.instead!)), "Use Codex")

  const reach = row("edge", said({ kind: "checkout", reason: "edge can't reach github.com/acme/billing. Give edge access to it." }))
  assert.deepEqual([reach.check, reach.line, reach.ready], ["checkout", "edge can't reach github.com/acme/billing. Give edge access to it.", false], "a machine that can't reach the remote says why")

  const rig = row("gpu-rig", undefined)
  assert.deepEqual([rig.ready, rig.check], [false, undefined], "a quiet machine can't be chosen, and isn't asked")
  assert.match(rig.line ?? "", / since /)

  const attic = row("Attic", undefined)
  assert.deepEqual([attic.line, attic.check, attic.ready, attic.stopped?.action?.label], ["Needs Mako's update", undefined, false, "Update Attic"], "a Mac behind on Mako isn't asked: Update Attic from here")
  attic.stopped?.action?.run()
  assert.deepEqual(ran, ["update Attic"])
  const stale = row("edge", said({ kind: "update", reason: "edge's Mako takes no such move" }))
  assert.deepEqual([stale.line, stale.stopped?.action?.label, stale.ready], ["edge's Mako takes no such move", "Update edge", false], "a Mako that takes no such move says so, and offers its update")
})

test("a move to another device is asked of the Thread's Mac with where it goes, and its strip names that device", async () => {
  const sent: Operation[] = []
  const answer = (channel: string) =>
    channel === "mako:thread-move-check" ? { kind: "ready" }
      : channel === "mako:thread-move" ? { kind: "moved", cloudThread: "t-0123456789abcdef" }
        : null
  const session: ClientSession = {
    subscribe: () => {
      throw new Error("nothing is followed here")
    },
    watch: () => {
      throw new Error("nothing is watched here")
    },
    call: async (operation: Operation): Promise<Reply> => {
      sent.push(operation)
      const channel = `mako:${operation.op.slice(operation.op.lastIndexOf(".") + 1)}`
      return { v: 1, id: operation.id, ok: true, value: Payload.encoded(encodeRuntimeValue(answer(channel))!) }
    },
  }
  // SAFETY: the move's calls read the gateway's session, this browser's device ID, and (a way back) its conversations.
  const client = { gateway: { session }, deviceId: uuid(1), conversations: async () => ({}) } as never
  const args = (operation: Operation) => MacCallArgsSchema.parse(operation.input.decode()).args.map((arg) => arg.value)
  const studio = { deviceId: STUDIO, name: "Studio" }
  const box = { deviceId: uuid(960), name: "build-box" }

  assert.deepEqual(await checkDeviceMove(client, studio, "c1", box), { kind: "ready" })
  assert.equal(sent[0]!.target.kind === "runtime" && sent[0]!.target.runtimeId, `d-${STUDIO}`, "weighed by the Thread's own Mac")
  assert.equal(sent[0]!.passive, true, "a look as the sheet opens, never a wake")
  assert.deepEqual(args(sent[0]!), ["c1", { device: box.deviceId, name: "build-box" }])

  await installOnDevice(client, box, "codex")
  assert.equal(sent[1]!.target.kind === "runtime" && sent[1]!.target.runtimeId, `d-${box.deviceId}`, "installed by the device itself")
  const install = args(sent[1]!)
  assert.deepEqual(install[0], { kind: "person" })
  assert.deepEqual(InstallAskSchema.parse(install[1]), { action: "install", harness: "codex" })

  const thread = foldThreads({ rows: [row(70, { thread: uuid(770), runsOn: { kind: "device", deviceId: STUDIO } })], devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]!
  await startMove(client, { thread, conversation: "c70", way: "cloud", mac: studio, handOff: false, to: box })
  const moved = sent.find((operation) => operation.op.endsWith("thread-move"))!
  assert.equal(moved.target.kind === "runtime" && moved.target.runtimeId, `d-${STUDIO}`, "asked of the Thread's Mac")
  const [conversation, move, why, to] = args(moved)
  assert.deepEqual([conversation, MoveIdSchema.safeParse(move).success, why, to], ["c70", true, { why: "asked" }, { device: box.deviceId, name: "build-box" }], "with build-box as where it goes, under the move's ID")
  const shown = movesStore.get().moves.get(thread.id)!
  assert.equal(moveStripTitle({ ...shown, mac: studio }), "Moved to build-box")
  assert.equal(moveStripTitle({ ...shown, end: undefined, mac: studio }), "Moving to build-box")
  assert.equal(moveStripTitle({ ...shown, end: undefined, to: undefined, mac: studio }), MOVE_WORDS.moving, "to the cloud")
})

test("an Apex another device keeps is that device's on the desk, read-only while it's quiet, and live once it's back", () => {
  const plan = "# Billing\n\n## Now\n\n- [ ] Retry webhooks\n"
  const listed = (quietSince?: string): ListedWebApex => ({ name: "Billing", purpose: "Payments", plan, at: 1, deviceId: STUDIO, thread: uuid(700), conversation: "c700", harness: "codex", createdAt: 0, ...(quietSince && { quietSince }) })
  const off = deskApexes({ byDevice: {}, plans: {}, plansAt: {}, listed: { [uuid(700)]: listed(at(-30)) } }, devices)
  assert.deepEqual(off.elsewhere[uuid(700)], { device: "Studio", quietSince: at(-30) }, "its Mac's by name, and quiet: the Overview is its last word, read-only")
  assert.deepEqual([off.byThread[uuid(700)]?.name, off.byThread[uuid(700)]?.purpose, off.plans[uuid(700)]], ["Billing", "Payments", plan], "its name, purpose and plan as its Mac listed them")
  const back = deskApexes({ byDevice: {}, plans: {}, plansAt: {}, listed: { [uuid(700)]: listed() } }, devices)
  assert.deepEqual(back.elsewhere[uuid(700)], { device: "Studio" }, "back: still its Mac's to change, its plan's lines checked again")
})

test("a browser's rail tops with what it can reach: New thread, New Apex, Search, the Inbox and Pull requests", () => {
  const nav = { search: true, inbox: true, pulls: true, automations: true, setup: true }
  assert.deepEqual(railTopRows(nav, { routed: true, apexNew: true }), ["session.new", "apex.new", "view.command-palette", "inbox", "pulls"], "no Automations or Setup: it has no project of its own to run them in")
  assert.deepEqual(railTopRows({ ...nav, pulls: false }, { routed: true, apexNew: true }), ["session.new", "apex.new", "view.command-palette", "inbox"], "what the person hid stays hidden")
})

test("a desk rail row says what the Mac's list says of it: the background work it waits on, another app's hold", () => {
  threadsStore.set({ descriptors: fixtureHarnesses })
  assert.equal(threadStatusLabel({ kind: "background", count: 1 }), "Waiting on a background task")
  assert.equal(threadStatusLabel({ kind: "background", count: 3 }), "Waiting on 3 background tasks")
  assert.equal(threadStatusLabel({ kind: "external-open", app: "devin" }), "Open in Devin; no running turn reported")
})

test("the browser's Settings are the sections a browser reaches, under the desktop's ids and groups, the old ids landing in them", async () => {
  const { webSettingsSections } = await import("../src/web-client/settings-sections")
  const { sectionForLink } = await import("../src/components/settings/sections/manifest")
  const sections = webSettingsSections(() => undefined)
  assert.deepEqual(sections.map((section) => `${section.group} › ${section.id}`), ["Agents › agents", "Agents › models", "Agents › usage", "App › general", "App › appearance", "Work › projects", "Work › git", "Work › integrations", "Mako › account", "Mako › maintenance"])
  for (const [old, now] of [["fins", "models"], ["notifications", "general"], ["transcript", "general"], ["pull-requests", "git"], ["git", "git"], ["projects#pull-requests", "git"], ["cloud-access", "integrations"], ["diagnostics", "maintenance"], ["devices", "account"]] as const)
    assert.equal(sectionForLink(sections, old)?.id, now, `${old} opens ${now}`)
})

test("a phone drops a late history reply after the conversation changes devices without asking again", async t => {
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  let listed = row(81, { thread: uuid(810), runsOn: { kind: "device", deviceId: STUDIO } })
  const web = new WebConversations({ gateway, deviceId: uuid(7), account: uuid(2), row: () => listed })
  const answer = Promise.withResolvers<null>()
  const reads = t.mock.method(web, "call", () => answer.promise)
  const opening = web.bridge.liveSnapshot(listed.conversation)
  listed = { ...listed, runsOn: { kind: "device", deviceId: uuid(91) } }
  answer.resolve(null)
  await assert.rejects(opening, /Thread changed/)
  assert.equal(reads.mock.callCount(), 1)
  web.stopKeeping()
  gateway.close()
})

test("a duplicate conversation never captures or marks the first device in the phone list", async t => {
  const before = accountListStore.get()
  t.after(() => accountListStore.set(before))
  const gateway = new Gateway({ origin: "https://example.test", connect: async () => { throw Error("No network") } })
  const sends = t.mock.method(gateway.session, "call", async () => { throw Error("wrong destination") })
  const first = row(81, { thread: uuid(810), capture: { path: "/terminal" } })
  const target = row(82, { thread: uuid(820), conversation: first.conversation, runsOn: { kind: "device", deviceId: STUDIO } })
  const { markOnOwner } = await import("../src/web-client/thread-marks")
  for (const rows of [[first, target], [target, first]]) {
    accountListStore.set({ phase: "live", rows })
    const web = new WebConversations({ gateway, deviceId: uuid(7), account: uuid(2), row: id => rows.find(each => each.conversation === id) })
    const client = Object.assign(Object.create(WebClient.prototype), { conversations: async () => web })
    const thread = foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads.find(each => each.id === target.thread)!
    await assert.rejects(markOnOwner(client, thread, { status: "done" }), /changed/)
    assert.equal(sends.mock.callCount(), 0)
  }
})

test("a phone's held row asks the Thread's owner for its marks, and opening one marked unread asks it to read it, once", async t => {
  const before = accountListStore.get()
  t.after(() => accountListStore.set(before))

  const { markOnOwner, readOnOwnerWhenOpened } = await import("../src/web-client/thread-marks")
  const calls: Array<{ conversation: string; channel: string; args: unknown[] }> = []
  let refuse = false
  // SAFETY: a stand-in client holding only what marking asks of it, the Thread's Session's calls.
  const client = { conversations: async () => ({ call: async (conversation: string, channel: string, args: unknown[]) => {
    if (refuse) throw new Error("owner unreachable")
    calls.push({ conversation, channel, args })
  } }) } as never
  const rows = [row(81, { thread: uuid(810), workStatus: "in-progress", workStatusAt: 1 }), row(82, { thread: uuid(820), markedUnread: true }), row(83, { thread: uuid(830) })]
  accountListStore.set({ phase: "live", rows })
  const listed = () => foldThreads({ rows, devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads
  const thread = (id: number) => listed().find((each) => each.id === uuid(id))!
  askedMarksStore.set({ status: {}, unread: {} })
  await markOnOwner(client, thread(810), { status: "in-review" })
  await markOnOwner(client, thread(830), { unread: true })
  assert.deepEqual(calls.map((call) => [call.conversation, call.channel, call.args[1], call.args[2]]), [["c81", "mako:thread-mark", uuid(810), { status: "in-review" }], ["c83", "mako:thread-mark", uuid(830), { unread: true }]], "each sent to its owner as mako:thread-mark")
  assert.ok(calls.every((call) => /^[0-9a-f-]{36}$/.test(String(call.args[0]))) && calls[0]!.args[0] !== calls[1]!.args[0], "each with its own operation ID")
  assert.equal(shownMarks(thread(810), askedMarksStore.get()).workStatus, "in-review", "the Status chosen shows at once")
  assert.equal(shownMarks(thread(830), askedMarksStore.get()).markedUnread, true, "and the Mark as unread")
  refuse = true
  await assert.rejects(markOnOwner(client, thread(810), { status: "done" }), /owner unreachable/)
  assert.equal(shownMarks(thread(810), askedMarksStore.get()).workStatus, "in-progress", "a refused ask puts the rows' word back")
  refuse = false

  await markOnOwner(client, thread(810), { status: "done" })
  rows[0] = row(81, { thread: uuid(810), listedAt: at(90) })
  settleAskedMarks(listed())
  assert.equal(shownMarks(thread(810), askedMarksStore.get()).workStatus, undefined, "a coalesced reopen wins")
  const stale = thread(810)
  rows.push(row(84, { thread: uuid(810), runsOn: { kind: "device", deviceId: STUDIO } }))
  await assert.rejects(markOnOwner(client, thread(810), { status: "done" }), /finish updating/)
  await assert.rejects(markOnOwner(client, stale, { status: "done" }), /changed/)
  rows.pop()

  const { markDone } = await import("../src/web-client/thread-marks")
  const { paletteThreads } = await import("../src/web-client/palette-threads")
  await markDone(client, thread(810))
  assert.deepEqual(calls.at(-1)?.args[2], { status: "done", unread: false, humanDone: true }, "one swipe sets Done and reads it")
  const [result] = paletteThreads([thread(810)], each => shownMarks(each, askedMarksStore.get()).workStatus === "done")
  assert.equal(result?.queryOnly, true, "the phone finds Done only on an explicit search")
  assert.match(result?.meta ?? "", /Done/)

  // Opened while its rows say it's marked unread: its owner is asked to read it, once however often it's drawn.
  calls.length = 0
  readOnOwnerWhenOpened(client, thread(820), true)
  readOnOwnerWhenOpened(client, thread(820), true)
  await new Promise((settle) => setImmediate(settle))
  assert.deepEqual(calls.map((call) => [call.args[1], call.args[2]]), [[uuid(820), { unread: false }]], "asked once")
  assert.equal(shownMarks(thread(820), askedMarksStore.get()).markedUnread, false, "and it no longer shows unread")
  readOnOwnerWhenOpened(client, thread(830), false)
  await new Promise((settle) => setImmediate(settle))
  assert.equal(calls.length, 1, "one not marked asks nothing")
  // The rows stop saying it, then a later mark from anywhere: read again as it opens.
  delete rows[1]!.markedUnread
  askedMarksStore.set({ status: {}, unread: {} })
  readOnOwnerWhenOpened(client, thread(820), false)
  rows[1] = { ...rows[1]!, markedUnread: true }
  readOnOwnerWhenOpened(client, thread(820), true)
  await new Promise((settle) => setImmediate(settle))
  assert.equal(calls.length, 2, "marked again later, it's read again")
  askedMarksStore.set({ status: {}, unread: {} })
})

test("an Apex's Fins hang under its row: folded, those that ask the person; open, every one in play and the finished counted", async () => {
  const { childEntry, ThreadParentSchema } = await import("@mako/host/contracts/agents")
  const { SessionIdSchema, ThreadIdSchema } = await import("@mako/host/contracts/thread-identity")
  const { hungFins, listSections } = await import("../src/web-client/hung-fins")
  type ChildState = import("@mako/host/contracts/agents").ChildState
  const apex = ThreadIdSchema.parse(uuid(9000))
  const session = SessionIdSchema.parse(uuid(9001))
  const fin = (n: number, state: ChildState) => {
    const entry = childEntry(
      ThreadParentSchema.parse({ child: uuid(9100 + n), parent: apex, parentSession: session, name: `fin-${n}`, role: "worker", origin: "started", asked: { brief: { objective: "Work" }, harness: "claude" }, op: `start-${n}`, startedBy: { kind: "agent", session }, createdAt: 0 }),
      { source: "live", working: state.kind === "working", updatedAt: 0 },
      {}
    )
    return { ...entry, child: { ...entry.child!, state } }
  }
  const roster = [
    fin(1, { kind: "working", step: "Edit a.ts" }),
    fin(2, { kind: "blocked", on: "person", question: "Plain or friendly?", ask: { kind: "report", id: "report:2" } }),
    fin(3, { kind: "ended", outcome: "done", reason: "Shipped." }),
    fin(4, { kind: "blocked", on: "lead", question: "Which branch?" }),
    fin(5, { kind: "ended", outcome: "failed", reason: "Broke." }),
  ]
  const shown = (open: boolean) => {
    const hung = hungFins(roster, [], open)
    return { fins: hung.fins.map(({ agent, ask }) => [agent.child!.name, ask?.question ?? null]), finished: hung.finished }
  }
  assert.deepEqual(shown(false), { fins: [["fin-2", "Plain or friendly?"]], finished: 0 }, "folded, only the Fin that asks the person, with its ask")
  assert.deepEqual(shown(true), { fins: [["fin-2", "Plain or friendly?"], ["fin-1", null], ["fin-4", null]], finished: 2 }, "open, the asking first, then every Fin in play, the finished as one count")

  // With Apexes first, only the Apexes the person made lead; a Thread that leads Fins stays among the Threads.
  const threads = [{ id: "made" }, { id: "leads-fins" }, { id: "plain" }]
  assert.deepEqual(listSections("apexes", threads, new Set(["made"])), { leading: [{ id: "made" }], rest: [{ id: "leads-fins" }, { id: "plain" }] })
  assert.deepEqual(listSections("apexes", threads, new Set()).leading, [], "none made: the Apexes offer New Apex")
  assert.deepEqual(listSections("recent", threads, new Set(["made"])), { leading: [], rest: threads }, "in any other view, one list")
})

test("Finish setting up on a phone: the steps it can know, the card gone once all are done or put away on this device", async () => {
  const { dismissSetupCard, setupCardDismissed, setupSteps } = await import("../src/web-client/setup-steps")
  const acted: string[] = []
  const acts = { onNew: () => acted.push("new"), onSettings: () => acted.push("settings"), install: () => acted.push("install"), offerInstall: () => acted.push("offer"), enablePush: () => acted.push("enable") }
  const steps = (facts: Parameters<typeof setupSteps>[0]) => setupSteps(facts, acts)
  const iphone = steps({ mac: true, threads: 3, home: false, way: "ios", push: "install" })
  assert.deepEqual(iphone.map((step) => [step.id, step.done]), [["mac", true], ["thread", true], ["home", false], ["notify", false]], "a Mac heard and a Thread done; the Home Screen and notifications to do: 2 of 4")
  assert.deepEqual(iphone.map((step) => step.title), ["Connect your Mac", "Start a Thread", "Add Mako to your Home Screen", "Turn on notifications"])
  iphone[2]!.act!()
  iphone[3]!.act!()
  assert.deepEqual(acted, ["offer", "offer"], "Safari's steps to the Home Screen, which notifications need first there")
  const android = steps({ mac: true, threads: 1, home: false, way: "none", push: "on" })
  assert.deepEqual(android.map((step) => step.id), ["mac", "thread", "notify"], "a browser with no Home Screen to add to has no such step")
  assert.ok(android.every((step) => step.done), "every step done: no card")
  assert.deepEqual(steps({ mac: false, threads: 0, home: false, way: "prompt", push: "unsupported" }).map((step) => [step.id, step.done]), [["mac", false], ["thread", false], ["home", false]], "no notifications where the browser has none")
  acted.length = 0
  for (const step of [...steps({ mac: false, threads: 0, home: false, way: "prompt", push: "off" }), ...steps({ mac: true, threads: 0, home: false, way: "ios", push: "denied" })]) step.act?.()
  assert.deepEqual(acted, ["new", "install", "enable", "new", "offer", "settings"], "each step's tap: start, the browser's own install or Safari's steps, turn notifications on, or Settings where they're denied")

  // The page's storage, held in a map for the test.
  const kept = new Map<string, string>()
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } })
  try {
    assert.equal(setupCardDismissed("account-1"), false)
    dismissSetupCard("account-1")
    assert.equal(setupCardDismissed("account-1"), true, "put away, it stays away across a reload")
    assert.equal(setupCardDismissed("account-2"), false, "for that account alone")
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before)
    else Reflect.deleteProperty(globalThis, "localStorage")
  }
})

test("sharing from the list or Settings, before any conversation is opened, goes through the bridge the web app installs first", async () => {
  const { setShareBridge, sharesStore, threadShares } = await import("../src/state/thread-shares")
  // SAFETY: only read to put back after the test; Node has no window of its own.
  const held = (globalThis as { window?: unknown }).window
  // The web app before any conversation is opened: no renderer bridge yet.
  Object.assign(globalThis, { window: {} })
  try {
    sharesStore.set({ shares: undefined, busy: null, failure: null, listFailure: null, dialog: null })
    await threadShares.load()
    assert.match(sharesStore.get().listFailure ?? "", /desktop bridge is unavailable/, "with nothing set, as before: no bridge, no list")

    const listing = { token: "s1-x", url: "https://app.example/s/s1-x", conversation: "c-1", thread: "t-1", title: "A Thread", harness: "claude", audience: { kind: "link" as const }, createdAt: "2026-12-09T12:00:00.000Z" }
    const calls: string[] = []
    let installed = 0
    // As the web client sets it: the conversations' bridge, installed the first time sharing asks for it.
    setShareBridge(async () => {
      installed++
      // SAFETY: sharing calls only these five methods, each answered here in the shape the bridge returns.
      return {
        shares: async () => (calls.push("shares"), [listing]),
        shareThread: async (conversation: string) => (calls.push(`share ${conversation}`), listing),
        changeShare: async () => (calls.push("change"), listing),
        stopShare: async () => (calls.push("stop"), { ...listing, stoppedAt: "2026-12-09T12:05:00.000Z" }),
        keepMade: async (conversation: string) => void calls.push(`keep ${conversation}`),
      } as never
    })
    await threadShares.load()
    assert.equal(sharesStore.get().listFailure, null)
    assert.deepEqual(sharesStore.get().shares?.map((share) => "conversation" in share && share.conversation), ["c-1"], "the live share the panel shows as live")
    assert.equal((await threadShares.share("c-1"))?.token, "s1-x")
    assert.equal(await threadShares.stop(listing), true)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(calls, ["shares", "share c-1", "keep c-1", "stop"])
    assert.ok(installed >= 1)
  } finally {
    setShareBridge(undefined)
    Object.assign(globalThis, { window: held })
  }
})

test("a phone's Needs you answers in one tap only what one tap answers, and opens the Thread for the rest", async () => {
  const { needAnswers, needsYouOrder, NEED_CHOICES } = await import("../src/web-client/needs-you")
  const options = [
    { optionId: "always", name: "Allow matching commands", kind: "allow_always" },
    { optionId: "once", name: "Allow once", kind: "allow_once" },
    { optionId: "stop", name: "Deny and stop", kind: "reject_once" },
  ]
  // SAFETY: a stand-in for a live conversation as this page holds it, only the fields a card reads.
  const live = (fields: { hydrated?: boolean; permission?: Permission; control?: { questions: { id: string; native: { questions: Question[] } }[]; actions: []; transfers: [] } }) => ({ kind: "live", hydrated: true, harness: "codex", requests: [], ...fields }) as never
  const question = (id: string, picks: number, fields: { valueType?: "string-array" } = {}) => ({ id, header: "Colour", question: "Which colour should the new button be?", options: Array.from({ length: picks }, (_, index) => ({ label: index ? `Green` : "Blue (Recommended)", value: index ? "green" : "blue" })), ...fields })
  type Question = ReturnType<typeof question>
  type Permission = ReturnType<typeof permission>
  const permission = (fields: { kind?: string; gone?: boolean; link?: { url: string; opens: string }; options?: typeof options; questions?: Question[] } = {}) => ({ id: "p1", title: "node test/payments.mjs --repeat 20", kind: "execute", options, ...fields })

  assert.deepEqual(needAnswers(undefined, "Codex"), { kind: "open" }, "a Session this page doesn't hold opens its Thread")
  assert.deepEqual(needAnswers(live({ hydrated: false, permission: permission() }), "Codex"), { kind: "open" }, "nor one it hasn't read: what it asks may be older than its row")
  const approval = needAnswers(live({ permission: permission() }), "Codex")
  assert.equal(approval.kind, "approval")
  if (approval.kind !== "approval") return
  assert.deepEqual(approval.allow, { label: "Allow once", response: { kind: "choice", optionId: "once" } }, "Allow once, never Allow matching commands, is the one tap")
  assert.deepEqual(approval.deny, { label: "Deny", response: { kind: "choice", optionId: "stop" } }, "beside the refusal that refuses once")
  assert.equal(approval.title, "node test/payments.mjs --repeat 20", "the command shown whole")
  for (const opens of [{ kind: "authentication" }, { gone: true }, { link: { url: "https://example.com", opens: "once" } }, { options: [options[2]] }])
    assert.deepEqual(needAnswers(live({ permission: permission(opens) }), "Codex"), { kind: "open" }, `${JSON.stringify(opens)} is answered in its Thread`)

  const asked = needAnswers(live({ permission: permission({ questions: [question("q1", 2)] }) }), "Codex")
  assert.deepEqual(asked, { kind: "choice", id: "p1", harness: "Codex", question: "Which colour should the new button be?", choices: [{ label: "Blue", response: { kind: "answers", answers: { q1: ["blue"] } } }, { label: "Green", response: { kind: "answers", answers: { q1: ["green"] } } }] }, "one question with answers to pick: each a tap, its value sent")
  assert.deepEqual(needAnswers(live({ permission: permission({ questions: [question("q1", 2), question("q2", 2)] }) }), "Codex"), { kind: "open" }, "two questions are answered together, in the Thread")
  assert.deepEqual(needAnswers(live({ permission: permission({ questions: [question("q1", NEED_CHOICES + 1)] }) }), "Codex"), { kind: "open" }, "more answers than a thumb's column holds")
  assert.deepEqual(needAnswers(live({ permission: permission({ questions: [question("q1", 2, { valueType: "string-array" })] }) }), "Codex"), { kind: "open" }, "several to pick")
  assert.deepEqual(needAnswers(live({ permission: permission({ questions: [question("q1", 0)] }) }), "Codex"), { kind: "open" }, "words to type")

  const pending = live({ control: { questions: [{ id: "lq", native: { questions: [question("n1", 2)] } }], actions: [], transfers: [] } })
  const native = needAnswers(pending, "Codex")
  assert.equal(native.kind === "choice" && native.id, "lq", "a question the agent asked outside an approval is answered by its own ID")

  // SAFETY: Threads as the list folds them, only the fields the order reads.
  const waiting = [
    { id: "a", waitingFor: "needs-you", activityAt: 1 },
    { id: "b", waitingFor: "question", activityAt: 2 },
    { id: "c", waitingFor: "approval", activityAt: 9 },
    { id: "d", waitingFor: "approval", activityAt: 3 },
  ] as never[]
  assert.deepEqual(needsYouOrder(waiting).map((thread: { id: string }) => thread.id), ["c", "d", "b", "a"], "approvals, then questions, then the rest; the newest first, the one whose notice brought the person here")
})

test("Tidy on the phone sends only live device decisions and binds Undo to the original account", async t => {
  const before = accountListStore.get()
  t.after(() => accountListStore.set(before))
  const { reviewOnOwner } = await import("../src/web-client/review-on-owner")
  const account = uuid(8)
  const proposal = { thread: uuid(100), id: uuid(140), activity: 1, createdAt: 2, reason: "The requested answer was delivered." } as const
  const device = row(7, { runsOn: { kind: "device", deviceId: STUDIO }, tidy: proposal })
  const listed = (item: ListedSession) => foldThreads({ rows: [item], devices, quiet: new Map(), waiting: new Map(), archived: [] }).threads[0]?.tidy
  assert.equal(listed(device), proposal)
  assert.equal(listed(row(8, { tidy: proposal })), undefined)
  assert.equal(listed({ ...device, tidy: { ...proposal, notificationDelivery: "silent" } }), undefined)
  assert.equal(listed({ ...device, workStatus: "done" }), undefined)
  const calls: unknown[] = []
  const client = Object.assign(Object.create(WebClient.prototype), { conversations: async () => ({
    call: async (conversation: string, channel: string, args: unknown[]) => {
      calls.push([conversation, channel, args[1], args[2]])
      return { thread: proposal.thread, status: "done", by: "person", doneRequest: uuid(123) }
    },
  }) })
  const review = reviewOnOwner(client, account)
  accountListStore.set({ phase: "live", accountId: account, rows: [device], quiet: new Map([[STUDIO, at(0)]]) })
  assert.equal((await review([proposal], "approve")).unconfirmed, 1)
  accountListStore.set({ quiet: new Map() })
  assert.equal((await review([{ ...proposal, id: uuid(141) }], "approve")).unconfirmed, 1)
  const result = await review([proposal], "approve")
  assert.equal(result.confirmed, 1)
  accountListStore.set({ accountId: uuid(9) })
  assert.equal(await result.undo?.(), 0)
  assert.deepEqual(calls, [["c7", "mako:thread-mark", proposal.thread, { review: { id: proposal.id, action: "approve" } }]])
})
