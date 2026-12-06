// Explicit isolated fixture for the web app's desk form; never imported by the application entry point.
import { lazy, Suspense, useState } from "react"
import { createRoot } from "react-dom/client"
import { QuietWhySchema, type ListedSession } from "@mako/protocol/thread-listing"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { nativeStartedAt, personPromptedAt } from "@mako/host/contracts/worked-at"
import { Toaster } from "@/components/ui/sonner"
import { acp, acpStore } from "@/state/acp"
import { getMako } from "@/lib/bridge"
import { applyLiveBatch, applyLiveSnapshot } from "@/state/live-recovery"
import { store } from "@/state/session"
import { threadsStore } from "@/state/thread-store"
import { harnessLabel } from "@/lib/harness-label"
import { setSetupSource } from "@/state/setup"
import { openSetup } from "@/web-client/setup-open"
import { openAgents } from "@/web-client/agents-open"
import { accountListStore, type WebDevice } from "@/web-client/account-list"
import { PlaceCheckoutInputSchema } from "@mako/host/contracts/place-checkout"
import { WebClient, WebClientContext } from "@/web-client/client"
import { WebApp } from "@/web-client/app"
import type { WebRoute } from "@/web-client/route"
import { webSetup } from "@/web-client/setup-source"
import { applyTheme } from "@/web-client/theme"
import type { WebSession } from "@/web-client/threads"
import { fixtureHarnesses } from "./harness-fixtures"
import { BUSY_CWD, BUSY_SESSIONS, BUSY_THREAD, BUSY_TITLE, busyActivity, busySnapshot } from "./mock-busy-thread"
import { apexCopySnapshot, apexFins, apexSnapshot, placedSnapshot, APEX_CONVERSATION, APEX_CWD, APEX_SESSION, APEX_THREAD, APEX_TITLE, PLACED_ASKS, PLACED_CONVERSATION, PLACED_DEVICE, PLACED_SCENE, PLACED_SESSION, PLACED_THREAD, PLACED_TITLE, PLACED_WHERE } from "./mock-apex-thread"
import { listedFins } from "@mako/host/contracts/children"
import { checkPlanItem, listedApex } from "@mako/host/contracts/apexes"
import "@/web-client/apexes"
import { decodeRuntimeArgs, RuntimeArgsSchema } from "@mako/host/contracts/runtime"
import { z } from "zod"
import { installMockBridge, MOCK_HEADS } from "./mock-bridge"
import { mockThreads } from "./mock-runtime-fixtures"
import "../web-client/style.css"

/*
 * The web app in a laptop's browser (`Desk`) through its production pieces, on the mock bridge: the account's list
 * holds the threads the desktop's `?mock&app=busy` desk lists (the same titles, agents and folders, run on one Mac),
 * and opening one draws its conversation from the same fixtures. `test-web-desk-ui.mjs` drives it beside the desktop.
 * `?thread=busy` opens the busy Thread, `?thread=apex` the mock Apex (`&turns=260` for a long one), `?settings` the
 * Settings pane, and `?setup=<project>` that project's Setup in it, on an account broker with nothing to list;
 * `?theme=light` draws it light; `?machine` runs the Threads on a Linux machine of the person's own. `?places` adds the
 * account's other devices in each state New's place sheet lists: a Linux machine online, one asleep or off since 3
 * hours ago, and one whose Mako is behind. `?moves` lists them as an open Thread's Move to… sheet weighs them, with a
 * Mac that lacks Codex until it's installed there and the cloud (`deviceMove`).
 */

const search = new URLSearchParams(location.search)
applyTheme(search.get("theme") === "light" ? "light" : "dark")

const mock = installMockBridge()
/** The Mac's own host, as its window reaches it: what a host call from this browser reaches through the gateway. */
const macBridge = window.mako
// As the browser's own bridge answers (`WebConversations`): a conversation's calls go to its owner, and what only a
// Mac's own window asks of its host (its checkouts' branches, worktrees, the Thread store) isn't offered.
const refused = () => Promise.reject(new Error("That isn't offered in the browser."))
if (window.mako)
  window.mako = {
    ...window.mako,
    checkoutHeads: refused,
    worktrees: refused,
    worktreeSummaries: refused,
    worktreeInventory: refused,
    storage: refused,
    freeStorage: refused,
    planStorage: refused,
    reclaimStorage: refused,
    setStorageBudget: refused,
    threadGroups: refused,
    threadTitles: refused,
    threadPurposes: refused,
    threadArchives: refused,
    threadAppMarks: refused,
    lostVersions: refused,
  }
const STUDIO = "5f0d0000-0000-4000-8000-00000000d0d0"
const now = new Date().toISOString()

/** A stable UUID from a fixture's own name, so a row keeps its IDs across reloads. */
function uuid(seed: string, kind: number): string {
  let hash = 0
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return `${hash.toString(16).padStart(8, "0")}-000${kind}-4000-8000-${hash.toString(16).padStart(12, "0")}`
}

/**
 * A row as the Mac running it lists it (link version 14): with what its rail shows, the project it's filed under and
 * what that project has checked out (the desktop fixture's own checkouts), when the person last wrote to it, and
 * whether another app has it open.
 */
function row(fields: Pick<ListedSession, "session" | "thread" | "conversation" | "harness" | "createdAt" | "activityAt"> & Partial<ListedSession>): ListedSession {
  const listed: ListedSession = { state: "idle", generation: 1, runsOn: { kind: "device", deviceId: STUDIO }, listedAt: now, ...fields }
  if (fields.folder) {
    const head = MOCK_HEADS.get(fields.folder)
    listed.project = head ? { folder: fields.folder, head } : { folder: fields.folder }
  }
  return listed
}

// The desktop's native threads, as the Mac running them lists them to the account.
const native = mockThreads().threads.map((ref) => {
  const listed = row({
    session: uuid(ref.path, 1),
    thread: uuid(ref.path, 2),
    conversation: uuid(ref.path, 3),
    harness: ref.harness,
    title: ref.title,
    folder: ref.cwd,
    createdAt: new Date(nativeStartedAt(ref)!).toISOString(),
    activityAt: ref.updatedAt,
  })
  if ("lineage" in ref && ref.lineage) listed.lineage = ref.lineage.map((origin) => origin.harness)
  // A session its own app holds, as the Mac's rail rings it.
  if ("locked" in ref && ref.locked) listed.openElsewhere = true
  return listed
})
const busy = BUSY_SESSIONS.map((entry, index) => {
  const snapshot = busySnapshot(index)
  return row({
    session: entry.session,
    thread: BUSY_THREAD,
    threadTitle: BUSY_TITLE,
    conversation: entry.conversation,
    harness: entry.harness,
    title: entry.title,
    folder: BUSY_CWD,
    createdAt: new Date(snapshot.createdAt).toISOString(),
    activityAt: new Date(busyActivity(index)).toISOString(),
    promptedAt: new Date(personPromptedAt(snapshot.requests, snapshot.control?.actions)!).toISOString(),
    // The long Session's turn ended with its background work still running: at work on it, as its owner lists it.
    ...(index === 0 && { state: "working" as const, background: 25 }),
  })
})

// The Apex's host answering, as its owner's batches reach the browser: a message sent to it gets its turn.
getMako().onEvent((event) => {
  // A Mac that's off sends nothing: its conversation stands as its copy says until it's back (`?listed=off`).
  if (event.type === "live-batch" && event.batch.id === APEX_CONVERSATION && !(LISTED === "off" && accountListStore.get().quiet.has(STUDIO))) applyLiveBatch(event.batch)
})
const apex = row({ session: APEX_SESSION, thread: APEX_THREAD, threadTitle: APEX_TITLE, conversation: APEX_CONVERSATION, harness: "claude", title: APEX_TITLE, folder: APEX_CWD, createdAt: now, activityAt: now })

// `?placed=loft|off`: a Fin of the Apex's placed on Loft, which lists it to the account under its Apex; `off` leaves the
// Apex's own device quiet, the Fin's row still saying what it asks.
if (PLACED_SCENE) apex.fins = listedFins(apexFins())
// `?listed=off`: the Apex's Mac is off and this page read nothing from it: its row says its deliberate Apex (`apex`)
// and its Fins, as last known, and the Overview in Agents draws them; `webDeskCheck.back()` brings the Mac back.
const LISTED = search.get("listed")
const QUIET_WHY = QuietWhySchema.parse(search.get("why") ?? undefined)
const [sceneApexes, scenePlan] = LISTED && macBridge ? await Promise.all([macBridge.apexes(), macBridge.apexPlan(APEX_THREAD)]) : [[], { text: "" }]
const sceneApex = sceneApexes.find((each) => each.thread === APEX_THREAD)
if (sceneApex) {
  apex.apex = listedApex(sceneApex, scenePlan.text, Date.now() - 30 * 60_000)
  apex.fins = listedFins(apexFins())
}
const placedRow = row({ session: PLACED_SESSION, thread: PLACED_THREAD, conversation: PLACED_CONVERSATION, harness: "opencode", title: PLACED_TITLE, state: "waiting", waitingOn: PLACED_ASKS, waitingFor: "approval", runsOn: { kind: "device", deviceId: PLACED_DEVICE }, createdAt: now, activityAt: now })
/** `?places`' Mac behind on Mako, which updates itself when asked. */
const STALE_MAC = "5f0d0000-0000-4000-8000-00000000f0f0"
/** A device's runtime link as the account holds one that's up. */
const LINK_UP = { up: true, at: new Date(Date.now() - 60 * 60_000).toISOString(), quiet: false }
/**
 * `?places`: a machine online, one quiet three hours without a word, one behind on Mako, a Mac asleep, and a Mac behind
 * on Mako that updates itself when asked (`mako:place-update`), as New's place sheet lists them.
 */
/**
 * `?moves`: a Mac of the person's that lacks Codex until a move's sheet installs it there, and a machine where the
 * Thread's harness can't go on in another folder while another harness is ready there (`LAB`).
 */
const DEN = "5f0d0000-0000-4000-8000-00000000a0a1"
const LAB = "5f0d0000-0000-4000-8000-00000000a0a2"
const MOVE_PLACES: Array<[string, WebDevice]> = [
  [DEN, { id: DEN, kind: "desktop", name: "Study", platform: "darwin", appVersion: "0.4.0", link: LINK_UP }],
  [LAB, { id: LAB, kind: "runtime", name: "lab", platform: "Linux arm64 · Debian 12", appVersion: "0.4.0", link: LINK_UP }],
]
const OTHER_PLACES: Array<[string, WebDevice]> = [
  ["5f0d0000-0000-4000-8000-00000000b0b0", { id: "5f0d0000-0000-4000-8000-00000000b0b0", kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04", appVersion: "0.4.0", link: LINK_UP }],
  ["5f0d0000-0000-4000-8000-00000000c0c0", { id: "5f0d0000-0000-4000-8000-00000000c0c0", kind: "runtime", name: "gpu-rig", platform: "Linux x64 · Debian 13", appVersion: "0.4.0", link: { up: false, at: new Date(Date.now() - 3 * 60 * 60_000).toISOString(), quiet: true } }],
  ["5f0d0000-0000-4000-8000-00000000e0e0", { id: "5f0d0000-0000-4000-8000-00000000e0e0", kind: "runtime", name: "nas", platform: "Linux arm64 · Alpine 3.22", appVersion: "0.1.37", link: LINK_UP }],
  ["5f0d0000-0000-4000-8000-00000000a0a0", { id: "5f0d0000-0000-4000-8000-00000000a0a0", kind: "desktop", name: "Den", platform: "macOS 26.0", appVersion: "0.4.0", link: { up: false, at: new Date(Date.now() - 40 * 60_000).toISOString(), quiet: true, why: "sleep" } }],
  [STALE_MAC, { id: STALE_MAC, kind: "desktop", name: "Attic", platform: "macOS 26.0", appVersion: "0.1.37", link: LINK_UP }],
]
threadsStore.set({ composerHarness: "claude", descriptors: fixtureHarnesses })
store.set({ messages: [], stream: null })
accountListStore.set({
  phase: "live",
  ...((PLACED_SCENE === "off" || LISTED === "off") && { quiet: new Map([[STUDIO, new Date(Date.now() - 25 * 60_000).toISOString()]]) }),
  // `&why=sleep|quit|sign-out`: what the Mac said as it went, as the account's stream carries it.
  ...(QUIET_WHY && { quietWhy: new Map([[STUDIO, QUIET_WHY]]) }),
  rows: [...busy, apex, ...(placedSnapshot() ? [placedRow] : []), ...native],
  // `?machine`: the Threads run on a machine of the person's own, so the rail, the strip and the chip wear its server.
  // Each online by its runtime link, as the account's devices say a device that's on.
  devices: new Map([
    [STUDIO, search.has("machine") ? { id: STUDIO, kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04", link: LINK_UP } : { id: STUDIO, kind: "desktop", name: "Studio", platform: "darwin", link: LINK_UP }],
    [PLACED_DEVICE, { id: PLACED_DEVICE, kind: "runtime", name: PLACED_WHERE, platform: "Linux x64 · Debian GNU/Linux 12", link: LINK_UP }],
    ...(search.has("places") || search.has("moves") ? OTHER_PLACES : []),
    ...(search.has("moves") ? MOVE_PLACES : []),
  ]),
})

/** What another Session's owner answers when it's opened: its record, a short exchange. */
function opened(session: WebSession): LiveSnapshot {
  const index = BUSY_SESSIONS.findIndex((entry) => entry.conversation === session.row.conversation)
  if (index >= 0) return busySnapshot(index)
  // Its Mac off (`?listed=off`), the Apex is read from the copy its Mac keeps in the account, as `WebConversations` reads it.
  if (session.row.conversation === APEX_CONVERSATION) return LISTED === "off" && accountListStore.get().quiet.has(STUDIO) ? apexCopySnapshot("Studio", Date.now() - 26 * 60_000) : apexSnapshot()
  const placed = placedSnapshot()
  if (placed && session.row.conversation === PLACED_CONVERSATION) return placed
  const request = { id: uuid(session.row.conversation, 4), text: session.row.title ?? "Go on", attachments: [], status: "completed" as const }
  return {
    ...session.summary,
    session: { ...session.summary.session, connection: "connected", status: "ready" },
    base: null,
    permissions: [],
    requests: [request],
    blocks: [
      { type: "user", text: request.text, requestId: request.id },
      { type: "text", text: "Done. The change is in and its tests pass." },
    ],
  }
}

/**
 * The Mac's host as the gateway reaches it from this page: the calls New makes of a Mac (its harness order, each
 * harness's tuning in a folder, its access ladders, its worktrees) answered by the Mac's own mock bridge, as its window
 * would answer them, so New lists the desk's harnesses, models, projects and access in their real words. Any other call
 * fails, as a host that doesn't answer it would.
 */
async function macAnswer(channel: string, args: readonly unknown[]): Promise<string> {
  const answer =
    channel === "harness-order-saved"
      ? fixtureHarnesses.map((entry) => entry.provider)
      : channel === "harness-tuning"
        ? await macBridge?.harnessTuning(String(args[0]), args[1] === undefined || args[1] === null ? undefined : String(args[1]))
        : channel === "harness-descriptors"
          ? await macBridge?.harnessDescriptors()
          : channel === "place-harnesses"
          ? { harnesses: fixtureHarnesses.map((entry) => ({ harness: entry.provider, installed: true, installable: false, installing: false, ready: true, models: [], accounts: [] })) }
          : channel === "worktrees"
            ? await macBridge?.worktrees()
            : undefined
  if (answer === undefined) throw new Error(`The fixture's Mac doesn't answer ${channel}`)
  return JSON.stringify(answer)
}
const MacCallSchema = z.object({ args: RuntimeArgsSchema })
/**
 * A start on a device, as its host answers one (`?places`): its checkout of a repository it has no Thread in found or
 * cloned at `~/projects/<name>`, and the Thread started. Each is kept on `window.__webDeviceCalls` with the device it
 * reached, for `test-composer-edges-ui.mjs` to read.
 */
const deviceCalls: Array<{ channel: string; runtime: string; args: readonly unknown[] }> = []
Object.assign(window, { __webDeviceCalls: deviceCalls })
const CheckoutAskSchema = z.tuple([PlaceCheckoutInputSchema])
function deviceStart(channel: string, args: readonly unknown[], runtime: string): string | undefined {
  if (channel === "place-update" && runtime === `d-${STALE_MAC}`) {
    // Asked to update: it installs once its turns end, and a moment later the account lists it on this build's Mako.
    deviceCalls.push({ channel, runtime, args })
    setTimeout(() => {
      const state = accountListStore.get()
      const attic = state.devices.get(STALE_MAC)
      if (attic) accountListStore.set({ devices: new Map([...state.devices, [STALE_MAC, { ...attic, appVersion: "0.4.0" }]]) })
    }, 1_500)
    return JSON.stringify({ kind: "installing", version: "0.4.0" })
  }
  if (channel !== "place-checkout" && channel !== "live-start") return undefined
  deviceCalls.push({ channel, runtime, args })
  if (channel === "place-checkout") return JSON.stringify({ folder: `/home/ada/projects/${String(CheckoutAskSchema.parse(args)[0].remote.split("/").pop()).replace(/\.git$/, "")}` })
  return JSON.stringify({ threadId: crypto.randomUUID() })
}
/**
 * Codex on build-box, installed and not signed in (`?places`), which build-box signs in at this page's ask: its sign-in
 * begun, the code the page shows taken, and Codex ready there from then. Each call is kept on `window.__webDeviceCalls`.
 */
let boxCodexSigned = false
const BoxSignInAskSchema = z.object({ action: z.string().optional() }).loose()
const BOX_RUNTIME = "d-5f0d0000-0000-4000-8000-00000000b0b0"
async function boxSignIn(channel: string, args: readonly unknown[], runtime: string): Promise<string | undefined> {
  if (runtime !== BOX_RUNTIME) return undefined
  if (channel === "place-harnesses") return JSON.stringify({ harnesses: [{ harness: "codex", installed: true, installable: false, installing: false, ready: boxCodexSigned, signIn: true, models: [], accounts: [] }] })
  if (channel === "harness-tuning" && args[0] === "codex" && !boxCodexSigned) {
    const profile = await macBridge?.harnessTuning("codex", undefined)
    return JSON.stringify(profile && { ...profile, available: false, signInRequired: true, error: "Sign in to Codex." })
  }
  if (channel !== "place-sign-in" && channel !== "place-sign-in-wait") return undefined
  deviceCalls.push({ channel, runtime, args })
  const input = BoxSignInAskSchema.parse(args[0])
  if (channel === "place-sign-in-wait") {
    if (!boxCodexSigned) await new Promise((resolve) => setTimeout(resolve, 300))
    return JSON.stringify(boxCodexSigned ? { kind: "signed-in", email: "ada@example.com" } : { kind: "waiting" })
  }
  if (input.action === "start") return JSON.stringify({ login: { id: "box-codex", harness: "codex", url: "https://auth.example.com/device", paste: "code", pasteOnly: true } })
  if (input.action === "code") boxCodexSigned = true
  return "null"
}
/**
 * A move of an open Thread to another device, as its Mac and the devices answer one (`?moves`): what each would meet
 * (`thread-move-check`), build-box's Codex not signed in until it's signed in there from here (`boxSignIn`), Study's
 * Codex install (`harnesses-act`), read as installed from the next check, and the move
 * itself, answered moved after a moment so its strip shows it going. Each is kept on `window.__webDeviceCalls`.
 */
let denCodex = false
const TargetSchema = z.object({ device: z.string(), name: z.string().optional() })
async function deviceMove(channel: string, args: readonly unknown[], runtime: string): Promise<string | undefined> {
  if (channel !== "thread-move-check" && channel !== "harnesses-act" && channel !== "thread-move") return undefined
  deviceCalls.push({ channel, runtime, args })
  if (channel === "harnesses-act") {
    denCodex = true
    return JSON.stringify({ outcome: "started" })
  }
  if (channel === "thread-move") {
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const to = TargetSchema.parse(args[3])
    return JSON.stringify({ kind: "moved", cloudThread: "", device: { id: to.device, name: to.name } })
  }
  const to = TargetSchema.parse(args[1])
  const check =
    to.device === DEN && !denCodex ? { kind: "harness", reason: "Codex isn't installed on Study. Install it there, then move the Thread.", block: { kind: "install", harness: "codex", line: "Codex isn't installed on Study" } }
    : to.device === "5f0d0000-0000-4000-8000-00000000b0b0" && !boxCodexSigned ? { kind: "harness", reason: "Codex isn't signed in on build-box. Sign in to it there, then move the Thread.", block: { kind: "sign-in", harness: "codex", line: "Codex isn't signed in on build-box" } }
    : to.device === LAB ? labSwitch(String(args[0]))
    : to.device === PLACED_DEVICE ? { kind: "checkout", reason: `${PLACED_WHERE} can't reach github.com/acme/billing: git ls-remote failed (Permission denied (publickey)). Give ${PLACED_WHERE} access to the remote.` }
    : { kind: "ready" }
  return JSON.stringify(check)
}
/** lab's word on a move there: the Thread's harness can't go on in another folder, and the other of Claude and Codex is ready. */
function labSwitch(conversation: string) {
  const harness = BUSY_SESSIONS.find((entry) => entry.conversation === conversation)?.harness ?? "claude"
  const instead = harness === "claude" ? "codex" : "claude"
  const line = `${harnessLabel(harness)} can't go on in another folder on lab`
  return { kind: "harness", reason: `${line}. Its next message here can go on on ${harnessLabel(instead)}, which is ready on lab; then it moves.`, block: { kind: "switch", harness, line, instead } }
}
/** Each Thread carried onto another harness, as its owner was asked (`mako:live-transfer`): read by `test-web-desk-ui.mjs`. */
const transfers: Array<{ conversation: string; provider: string; text: string }> = []
Object.assign(window, { __webTransfers: transfers, __composerHarness: () => threadsStore.get().composerHarness })
// The browser's own bridge, as the composer reaches it.
const browserBridge = window.mako
if (browserBridge) {
  const transferOnMock = browserBridge.liveTransfer
  browserBridge.liveTransfer = (id, input) => {
    transfers.push({ conversation: id, provider: input.provider, text: input.text })
    return transferOnMock(id, input)
  }
}
const macSession = {
  async call(operation: { op: string; input: { text: string }; target?: { runtimeId?: string } }) {
    const channel = operation.op.slice("host.".length)
    const args = decodeRuntimeArgs(MacCallSchema.parse(JSON.parse(operation.input.text)).args)
    const runtime = operation.target?.runtimeId ?? ""
    const text = (await boxSignIn(channel, args, runtime)) ?? deviceStart(channel, args, runtime) ?? (await deviceMove(channel, args, runtime)) ?? (await macAnswer(channel, args))
    return { ok: true, value: { text } }
  },
}

// A stand-in for the started client, without its constructor's gateway: what the desk asks of it, answered from the
// fixtures. Opening a Session applies its snapshot as its owner's would arrive.
const client: WebClient = Object.assign(Object.create(WebClient.prototype), {
  account: { id: "account-check", name: "You", email: "you@example.com", image: null, entitlements: search.has("moves") ? ["cloud"] : [] },
  deviceId: "browser-check",
  options: { origin: location.origin, base: search.get("webapp") !== null ? "/scripts/web-desk.html/" : "/", build: "fixture" },
  gateway: { session: macSession, wake: () => undefined, connection: async () => ({ cloud: location.origin }), rest: async (_method: string, path: string) => ((search.get("setup") || search.get("side") === "setup") && path.startsWith("/v1/borrow/") ? { grants: [], leases: [], events: [], asks: [] } : Promise.reject(new Error("The fixture has no gateway"))) },
  list: { refreshDevices: async () => undefined },
  push: { seen: async () => undefined, standing: async () => ({ standing: "unsupported", quietHours: null, timeZone: "UTC" }) },
  conversations: async () => ({
    open: (session: WebSession) => {
      const snapshot = opened(session)
      mock.setLiveSnapshot(snapshot)
      applyLiveSnapshot(snapshot)
      acp.activate(session.row.conversation, false)
      return () => {
        if (acpStore.get().activeKey === session.row.conversation) acp.deactivate()
      }
    },
    followSteps: () => () => undefined,
    followMac: () => () => undefined,
    wake: () => undefined,
    resync: () => undefined,
    releaseHidden: () => undefined,
  }),
})

/** What `test-web-desk-ui.mjs` drives as the account would: a Session another device starts, listed. */
Reflect.set(window, "webDeskCheck", {
  list(title: string, folder: string) {
    const listed = row({ session: uuid(title, 1), thread: uuid(title, 2), conversation: uuid(title, 3), harness: "codex", title, folder, createdAt: new Date().toISOString(), activityAt: new Date().toISOString(), state: "working" })
    accountListStore.set({ rows: [listed, ...accountListStore.get().rows] })
  },
  /** Agents in the right rail, as its button in the side rail opens it. */
  agents() {
    openAgents()
  },
  /** The Apex's Mac back (`?listed=off`): no longer quiet, its row saying its plan as it stands now. */
  back() {
    const plan = checkPlanItem(scenePlan.text, "Now", 0, true) ?? scenePlan.text
    const rows = accountListStore.get().rows.map((each) => (each.thread === APEX_THREAD && each.apex && sceneApex ? { ...each, apex: listedApex(sceneApex, plan, Date.now()) } : each))
    accountListStore.set({ quiet: new Map(), rows })
    // Read live from the Mac again, as `WebConversations` does once it's back: its roster, its turn, its asks.
    const live = { ...apexSnapshot(), epoch: `back-${Date.now()}` }
    mock.setLiveSnapshot(live)
    applyLiveSnapshot(live)
  },
})

// `&side=setup` opens Setup in the right rail over the Thread on screen.
if (search.get("side") === "setup") openSetup()
// The mock bridge would answer the page's first read; a real browser has only the account broker's source.
if (search.get("setup")) setSetupSource(webSetup(client.gateway, "acct", () => []))

function initialRoute(): WebRoute {
  if (search.get("thread") === "busy") return { kind: "thread", thread: BUSY_THREAD, session: BUSY_SESSIONS[0].session }
  if (search.get("thread") === "apex") return { kind: "thread", thread: APEX_THREAD, session: APEX_SESSION }
  if (search.get("setup")) return { kind: "setup", project: search.get("setup")! }
  if (search.get("settings") !== null) return { kind: "settings" }
  return { kind: "list" }
}

/**
 * The desk, read as the app reads it: a module of its own, so `?webapp` keeps the app's own chunks (the desk, a Thread, New)
 * apart from the page's first code, as `test-lazy-pieces-ui.mjs` needs to hold and fail them.
 */
const Desk = lazy(() => import("@/web-client/desk"))

/** The desk at its route, as the app holds it. */
export function WebDeskPage() {
  const [route, setRoute] = useState<WebRoute>(initialRoute)
  return (
    <Suspense fallback={null}>
      <Desk route={route} navigate={(next) => setRoute(next)} back={() => setRoute({ kind: "list" })} onStarted={() => undefined} />
    </Suspense>
  )
}

// `?webapp` mounts the web app itself (`WebApp`) on the same stand-in client (`app=` names the scene, as before), in whatever form the page's input and width
// ask for, with its screens read as code of their own: what `test-lazy-pieces-ui.mjs` holds and fails.
createRoot(document.getElementById("root")!).render(
  search.get("webapp") !== null ? (
    <WebClientContext value={client}>
      <WebApp />
    </WebClientContext>
  ) : (
    <WebClientContext value={client}>
      <div className="web-app flex w-full overflow-hidden bg-shell text-foreground" data-form="desk">
        <WebDeskPage />
      </div>
      <Toaster />
    </WebClientContext>
  )
)
