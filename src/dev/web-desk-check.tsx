// Explicit isolated fixture for the web app's desk form; never imported by the application entry point.
import { personNow } from "@/state/screen-origin"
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
import { setSetupSource } from "@/state/setup"
import { openSetup } from "@/web-client/setup-open"
import { accountListStore, type WebDevice } from "@/web-client/account-list"
import { PlaceCheckoutInputSchema } from "@mako/host/contracts/place-checkout"
import { WebClient, WebClientContext } from "@/web-client/client"
import { RemoteAppViews } from "@/web-client/app-views"
import { WebApp } from "@/web-client/app"
import type { WebRoute } from "@/web-client/route"
import { webSetup } from "@/web-client/setup-source"
import { applyTheme } from "@/web-client/theme"
import type { WebSession } from "@/web-client/threads"
import { fixtureHarnesses } from "./harness-fixtures"
import { BUSY_CWD, BUSY_SESSIONS, BUSY_THREAD, BUSY_TITLE, busyActivity, busySnapshot } from "./mock-busy-thread"
import { apexCopySnapshot, apexFins, apexSnapshot, APEX_CONVERSATION, APEX_CWD, APEX_SESSION, APEX_THREAD, APEX_TITLE, PLACED_DEVICE, PLACED_WHERE } from "./mock-apex-thread"
import { listedFins } from "@mako/host/contracts/children"
import { listedApex } from "@mako/host/contracts/apexes"
import "@/web-client/apexes"
import { decodeRuntimeArgs, RuntimeArgsSchema } from "@mako/host/contracts/runtime"
import { z } from "zod"
import { installMockBridge, MOCK_HEADS } from "./mock-bridge"
import { splitQueue } from "./mock-rail-worktrees"
import { mockThreads } from "./mock-runtime-fixtures"
import { PICTURE_CONVERSATION, PICTURE_CWD, PICTURE_SESSION, PICTURE_THREAD, PICTURE_TITLE, pictureSnapshot } from "./mock-picture-thread"
import "../web-client/style.css"

/*
 * The web app in a laptop's browser (`Desk`) through its production pieces, on the mock bridge: the account's list
 * holds the threads the desktop's `?mock&app=busy` desk lists (the same titles, agents and folders, run on one Mac),
 * and opening one draws its conversation from the same fixtures.
 * `?thread=busy` opens the busy Thread, `?thread=pictures` one with screenshots in it, `?thread=apex` the mock Apex (`&turns=260` for a long one), `?settings` the
 * Settings pane, and `?setup=<project>` that project's Setup in it, on an account broker with nothing to list;
 * `?theme=light` draws it light; `?machine` runs the Threads on a Linux machine of the person's own. `?places` adds the
 * account's other devices in each state New's place sheet lists: a Linux machine online, one asleep or off since 3
 * hours ago, and one whose Mako is behind.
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
    doneBuilds: refused,
    freeDoneBuilds: refused,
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
// A Thread with the person's screenshot and an agent's, for zooming pictures on each form (`mock-picture-thread.ts`).
const pictures = row({ session: PICTURE_SESSION, thread: PICTURE_THREAD, conversation: PICTURE_CONVERSATION, harness: "claude", title: PICTURE_TITLE, folder: PICTURE_CWD, createdAt: now, activityAt: new Date(Date.now() - 30_000).toISOString() })
const picturesOpened = await pictureSnapshot()
const apex = row({ session: APEX_SESSION, thread: APEX_THREAD, threadTitle: APEX_TITLE, conversation: APEX_CONVERSATION, harness: "claude", title: APEX_TITLE, folder: APEX_CWD, createdAt: now, activityAt: now })

// `?listed=off`: the Apex's Mac is off and this page read nothing from it: its row says its deliberate Apex (`apex`)
// and its Fins, as last known, and the Overview in Agents draws them.
const LISTED = search.get("listed")
const QUIET_WHY = QuietWhySchema.parse(search.get("why") ?? undefined)
const [sceneApexes, scenePlan] = LISTED && macBridge ? await Promise.all([macBridge.apexes(), macBridge.apexPlan(APEX_THREAD)]) : [[], { text: "" }]
const sceneApex = sceneApexes.find((each) => each.thread === APEX_THREAD)
if (sceneApex) {
  apex.apex = listedApex(sceneApex, scenePlan.text, Date.now() - 30 * 60_000)
  apex.fins = listedFins(apexFins())
}
/** `?places`' Mac behind on Mako, which updates itself when asked. */
const STALE_MAC = "5f0d0000-0000-4000-8000-00000000f0f0"
/** A device's runtime link as the account holds one that's up. */
const LINK_UP = { up: true, at: new Date(Date.now() - 60 * 60_000).toISOString(), quiet: false }
/**
 * `?places`: a machine online, one quiet three hours without a word, one behind on Mako, a Mac asleep, and a Mac behind
 * on Mako that updates itself when asked (`mako:place-update`), as New's place sheet lists them.
 */
const OTHER_PLACES: Array<[string, WebDevice]> = [
  ["5f0d0000-0000-4000-8000-00000000b0b0", { id: "5f0d0000-0000-4000-8000-00000000b0b0", kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04", appVersion: "0.4.0", link: LINK_UP }],
  ["5f0d0000-0000-4000-8000-00000000c0c0", { id: "5f0d0000-0000-4000-8000-00000000c0c0", kind: "runtime", name: "gpu-rig", platform: "Linux x64 · Debian 13", appVersion: "0.4.0", link: { up: false, at: new Date(Date.now() - 3 * 60 * 60_000).toISOString(), quiet: true } }],
  ["5f0d0000-0000-4000-8000-00000000e0e0", { id: "5f0d0000-0000-4000-8000-00000000e0e0", kind: "runtime", name: "nas", platform: "Linux arm64 · Alpine 3.22", appVersion: "0.1.37", link: LINK_UP }],
  ["5f0d0000-0000-4000-8000-00000000a0a0", { id: "5f0d0000-0000-4000-8000-00000000a0a0", kind: "desktop", name: "Den", platform: "macOS 26.0", appVersion: "0.4.0", link: { up: false, at: new Date(Date.now() - 40 * 60_000).toISOString(), quiet: true, why: "sleep" } }],
  [STALE_MAC, { id: STALE_MAC, kind: "desktop", name: "Attic", platform: "macOS 26.0", appVersion: "0.1.37", link: LINK_UP }],
]
// `?projects` shows an account without hosted compute, including two locations for the same repository.
const WINDOWS = uuid("windows", 1)
const projectRows = search.has("projects") ? [
  [STUDIO, "/Users/someone/shop", "https://github.com/example/shop"],
  [WINDOWS, "D:\\work\\storefront", "https://github.com/example/shop"],
  [OTHER_PLACES[0]![0], "/srv/projects/ledger"],
  [OTHER_PLACES[1]![0], "/home/dev/training"],
] as const : []
const projects = projectRows.map(([deviceId, folder, url], index) => row({
  session: uuid(folder, 1), thread: uuid(folder, 2), conversation: uuid(folder, 3), harness: "claude", title: "Work in " + folder,
  runsOn: { kind: "device", deviceId }, folder, createdAt: now, activityAt: new Date(Date.now() - index * 60_000).toISOString(),
  ...url && { repository: { url } },
}))
threadsStore.set({ composerHarness: "claude", descriptors: fixtureHarnesses })
store.set({ messages: [], stream: null })
// The same project on the wide rail and the phone, with a decision, evidence and two passing retests.
const imageFolder = search.has("longName") ? "/fixture/Image rendering and color management for exported previews" : "/fixture/Image rendering"
const imageRows = search.has("coordination") ? [
  row({ thread: uuid("render", 2), session: uuid("render", 1), conversation: uuid("render", 3), harness: fixtureHarnesses[0].provider,
    state: "waiting", waitingFor: "question", waitingOn: "Which change should we revise first?", title: "Render premultiplied alpha on transparent edges", folder: imageFolder, createdAt: now, activityAt: now }),
  row({ thread: uuid("verify", 2), session: uuid("verify", 1), conversation: uuid("verify", 3), harness: fixtureHarnesses[1].provider,
    state: "working", title: "Verify image case 41 on light and dark backgrounds", folder: imageFolder, createdAt: now, activityAt: now, runsOn: { kind: "device", deviceId: PLACED_DEVICE } }),
] : []
if (imageRows.length && window.mako) {
  const updatedAt = Date.now()
  const renderer = imageRows[0].thread
  const tester = imageRows[1].thread
  window.mako.projectCoordination = async ({ threadId }) => {
    if (!imageRows.some(item => item.thread === threadId)) throw new Error("Unknown fixture project")
    return {
      projectId: "images", version: 2, threads: imageRows.map(item => ({ threadId: item.thread, title: item.title ?? "" })),
      claims: [], queue: splitQueue("main", "Alpha blending", "Edge smoothing"),
      evidence: [{ id: "edges", ownerThreadId: tester, updatedAt, summary: "A white fringe appears on dark backgrounds in case 41.", source: "Image comparison", path: "cases/41.png", revision: "7ac2a19" }],
      decisions: [{ id: "contrast", ownerThreadId: renderer, updatedAt, summary: "Check transparent edges on both light and dark backgrounds.", version: 1, evidenceIds: ["edges"] }],
    }
  }
}

accountListStore.set({
  accountId: "account-check",
  phase: "live",
  ...projects.length && { quiet: new Map([[OTHER_PLACES[1]![0], now]]) },
  ...(LISTED === "off" && { quiet: new Map([[STUDIO, new Date(Date.now() - 25 * 60_000).toISOString()]]) }),
  // `&why=sleep|quit|sign-out`: what the Mac said as it went, as the account's stream carries it.
  ...(QUIET_WHY && { quietWhy: new Map([[STUDIO, QUIET_WHY]]) }),
  rows: projects.length ? projects : [...imageRows, ...busy, pictures, apex, ...native],
  // `?machine`: the Threads run on a machine of the person's own, so the rail, the strip and the chip wear its server.
  // Each online by its runtime link, as the account's devices say a device that's on.
  devices: new Map([
    [STUDIO, search.has("machine") ? { id: STUDIO, kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04", link: LINK_UP } : { id: STUDIO, kind: "desktop", name: "Studio", platform: "darwin", link: LINK_UP }],
    [PLACED_DEVICE, { id: PLACED_DEVICE, kind: "runtime", name: PLACED_WHERE, platform: "Linux x64 · Debian GNU/Linux 12", link: LINK_UP }],
    ...(search.has("places") || projects.length ? OTHER_PLACES : []),
    ...(projects.length ? [[WINDOWS, { id: WINDOWS, kind: "desktop", name: "Work PC", platform: "win32", link: LINK_UP }] as const] : []),
  ]),
})

/** What another Session's owner answers when it's opened: its record, a short exchange. */
function opened(session: WebSession): LiveSnapshot {
  const index = BUSY_SESSIONS.findIndex((entry) => entry.conversation === session.row.conversation)
  if (index >= 0) return busySnapshot(index)
  if (session.row.conversation === PICTURE_CONVERSATION) return picturesOpened
  // Its Mac off (`?listed=off`), the Apex is read from the copy its Mac keeps in the account, as `WebConversations` reads it.
  if (session.row.conversation === APEX_CONVERSATION) return LISTED === "off" && accountListStore.get().quiet.has(STUDIO) ? apexCopySnapshot("Studio", Date.now() - 26 * 60_000) : apexSnapshot()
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
          ? await macHarnesses()
          : channel === "place-sign-in" && PlaceUseSchema.safeParse(args[0]).success
          ? await macBridge?.selectAccount(PlaceUseSchema.parse(args[0]).harness, PlaceUseSchema.parse(args[0]).name).then(() => null)
          : channel === "worktrees"
            ? await macBridge?.worktrees()
            : undefined
  if (answer === undefined) throw new Error(`The fixture's Mac doesn't answer ${channel}`)
  return JSON.stringify(answer)
}
const PlaceUseSchema = z.object({ action: z.literal("use"), harness: z.string(), name: z.string() })
/** The Mac's harnesses as another device is told them (`mako:place-harnesses`): each with the accounts its mock lists, and which one new Threads use. */
async function macHarnesses() {
  const catalog = await macBridge?.accounts()
  return {
    harnesses: fixtureHarnesses.map((entry) => {
      const listed = catalog?.accounts.filter((account) => account.harness === entry.provider && !account.missing) ?? []
      return { harness: entry.provider, installed: true, installable: false, installing: false, ready: listed.length > 0, signIn: listed.length === 0, models: [], accounts: listed.map((account) => ({ name: account.name, label: account.email ?? account.label ?? account.name, active: account.active, ...account.signedOut && { signedOut: true as const } })) }
    }),
  }
}
/** The account's latest readings of each account's limits, as `/v1/usage` answers them: what the Mac's mock reads. */
async function accountUsageAnswer() {
  const catalog = await macBridge?.accounts()
  const read = await Promise.all((catalog?.accounts ?? []).map(async (account) => ({ account, usage: await macBridge?.accountUsage(account.harness, account.name).catch(() => undefined) })))
  const limits = read.flatMap(({ account, usage }) => usage?.status === "ok"
    ? [{ harness: account.harness, account: account.email ?? account.label ?? account.name, ...usage.plan && { plan: usage.plan }, readAt: Date.now(), windows: usage.windows.map(({ usedPercent, windowMinutes, resetsAt, scope }) => ({ usedPercent, windowMinutes, resetsAt, ...scope && { scope } })) }]
    : [])
  return { places: [{ id: "mac", kind: "device", digest: { name: "Ada's MacBook Pro", at: Date.now(), sources: [], hours: [], limits: limits.slice(0, 32) } }] }
}
const MacCallSchema = z.object({ args: RuntimeArgsSchema })
/**
 * A start on a device, as its host answers one (`?places`): its checkout of a repository it has no Thread in found or
 * cloned at `~/projects/<name>`, and the Thread started.
 */
const CheckoutAskSchema = z.tuple([PlaceCheckoutInputSchema])
function deviceStart(channel: string, args: readonly unknown[], runtime: string): string | undefined {
  if (channel === "place-update" && runtime === `d-${STALE_MAC}`) {
    // Asked to update: it installs once its turns end, and a moment later the account lists it on this build's Mako.
    setTimeout(() => {
      const state = accountListStore.get()
      const attic = state.devices.get(STALE_MAC)
      if (attic) accountListStore.set({ devices: new Map([...state.devices, [STALE_MAC, { ...attic, appVersion: "0.4.0" }]]) })
    }, 1_500)
    return JSON.stringify({ kind: "installing", version: "0.4.0" })
  }
  if (channel !== "place-checkout" && channel !== "live-start") return undefined
  if (channel === "place-checkout") {
    const [asked] = CheckoutAskSchema.parse(args)
    const name = "project" in asked ? asked.project.name : String(asked.remote.split("/").pop()).replace(/\.git$/, "")
    return JSON.stringify({ folder: `/home/ada/projects/${name}` })
  }
  return JSON.stringify({ threadId: crypto.randomUUID() })
}
/**
 * Codex on build-box, installed and not signed in (`?places`), which build-box signs in at this page's ask: its sign-in
 * begun, the code the page shows taken, and Codex ready there from then.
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
  const input = BoxSignInAskSchema.parse(args[0])
  if (channel === "place-sign-in-wait") {
    if (!boxCodexSigned) await new Promise((resolve) => setTimeout(resolve, 300))
    return JSON.stringify(boxCodexSigned ? { kind: "signed-in", email: "ada@example.com" } : { kind: "waiting" })
  }
  if (input.action === "start") return JSON.stringify({ login: { id: "box-codex", harness: "codex", url: "https://auth.example.com/device", paste: "code", pasteOnly: true } })
  if (input.action === "code") boxCodexSigned = true
  return "null"
}
const macSession = {
  async call(operation: { op: string; input: { text: string }; target?: { runtimeId?: string } }) {
    const channel = operation.op.slice("host.".length)
    const args = decodeRuntimeArgs(MacCallSchema.parse(JSON.parse(operation.input.text)).args)
    const runtime = operation.target?.runtimeId ?? ""
    const text = (await boxSignIn(channel, args, runtime)) ?? deviceStart(channel, args, runtime) ?? (await macAnswer(channel, args))
    return { ok: true, value: { text } }
  },
}

// A stand-in for the started client, without its constructor's gateway: what the desk asks of it, answered from the
// fixtures. Opening a Session applies its snapshot as its owner's would arrive.
const client: WebClient = Object.assign(Object.create(WebClient.prototype), {
  account: { id: "account-check", name: "You", email: "you@example.com", image: null, entitlements: [] },
  deviceId: "browser-check",
  options: { origin: location.origin, base: search.get("webapp") !== null ? "/scripts/web-desk.html/" : "/", build: "fixture" },
  gateway: { session: macSession, wake: () => undefined, onSignedOut: () => () => undefined, connection: async () => ({ cloud: location.origin }), rest: async (_method: string, path: string) => (path === "/v1/usage" ? accountUsageAnswer() : (search.get("setup") || search.get("side") === "setup") && path.startsWith("/v1/borrow/") ? { grants: [], leases: [], events: [], asks: [] } : Promise.reject(new Error("The fixture has no gateway"))) },
  list: { refreshDevices: async () => undefined },
  push: { seen: async () => undefined, standing: async () => ({ standing: "unsupported", quietHours: null, timeZone: "UTC" }) },
  conversations: async () => ({
    open: (session: WebSession) => {
      const snapshot = opened(session)
      mock.setLiveSnapshot(snapshot)
      applyLiveSnapshot(snapshot)
      acp.activate(personNow(), session.row.conversation, false)
      return () => {
        if (acpStore.get().activeKey === session.row.conversation) acp.deactivate(personNow())
      }
    },
    // A waiting card reads its Session in place (`WebConversations.peek`); the fixture reads one only when it's opened.
    peek: () => () => undefined,
    followSteps: () => () => undefined,
    followMac: () => () => undefined,
    wake: () => undefined,
    resync: () => undefined,
    releaseHidden: () => undefined,
  }),
})
// The started client's app follower, as its constructor makes it.
Object.assign(client, { appViews: new RemoteAppViews(client) })


// `&side=setup` opens Setup in the right rail over the Thread on screen.
if (search.get("side") === "setup") openSetup()
// The mock bridge would answer the page's first read; a real browser has only the account broker's source.
if (search.get("setup")) setSetupSource(webSetup(client.gateway, "acct", () => []))

function initialRoute(): WebRoute {
  if (projects.length) return { kind: "new" }
  if (search.get("thread") === "busy") return { kind: "thread", thread: BUSY_THREAD, session: BUSY_SESSIONS[0].session }
  if (search.get("thread") === "pictures") return { kind: "thread", thread: PICTURE_THREAD, session: PICTURE_SESSION }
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
