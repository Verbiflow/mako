// Explicit isolated fixture for the phone's Apex and its Fins; never imported by the application entry point.
import { createRoot } from "react-dom/client"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { applyLiveBatch, applyLiveSnapshot, hydrateLive, unloadLive } from "@/state/live-recovery"
import { getMako } from "@/lib/bridge"
import { acp } from "@/state/acp"
import { acpStore, updateAcpConversation } from "@/state/acp-state"
import { threadsStore } from "@/state/thread-store"
import { setVariablesWriter } from "@/state/project-variables"
import { QuietWhySchema, type ListedSession } from "@mako/protocol/thread-listing"
import { WebClient, WebClientContext } from "@/web-client/client"
import { accountListStore } from "@/web-client/account-list"
import { syncingStore } from "@/web-client/syncing"
import { copyMissingStore } from "@/web-client/copies"
import { webApexesStore } from "@/web-client/apexes"
import { applyTheme } from "@/web-client/theme"
import { chooseListView, type ListView } from "@/web-client/list-view"
import { fixtureHarnesses } from "./harness-fixtures"
import { installMockBridge } from "./mock-bridge"
import { apexCopySnapshot, apexFins, apexSnapshot, apexSnapshots, placedSnapshot, APEX_CONVERSATION, APEX_CWD, APEX_SESSION, APEX_THREAD, APEX_TITLE, MOCK_ELSEWHERE_PATH, MOCK_ELSEWHERE_THREAD, MOCK_ELSEWHERE_TITLE, QUIET_APEX, PLACED_ASKS, PLACED_CONVERSATION, PLACED_DEVICE, PLACED_SCENE, PLACED_SESSION, PLACED_THREAD, PLACED_TITLE, PLACED_WHERE } from "./mock-apex-thread"
import { listedFins } from "@mako/host/contracts/children"
import { checkPlanItem, listedApex } from "@mako/host/contracts/apexes"
import { PhoneApexScreen } from "./phone-apex-screen"
import { fixtureWakeFacts, installFixtureWake } from "./wake-fixture"
import "../web-client/style.css"

/**
 * The phone's list and an Apex's screen through their production pieces (`ThreadList`, `ThreadScreen`: the bar, the
 * chips, the Fin, the dock and its Stop) on the mock bridge's Apex scene (`?app=apex`), for `test-orch-ui.mjs`.
 * The list's Apex row wears its badge from the Apex's snapshot this page holds, as a phone that opened it does.
 */

const search = new URLSearchParams(location.search)
const WAKE = search.get("wake")
const MINI = "a0000000-0000-4000-8000-00000000057d"
// By project unless `?view=` says otherwise: the checks on this page read the list's projects.
chooseListView((["apexes", "project", "recent"] as const).find((view: ListView) => view === search.get("view")) ?? "project")
applyTheme(search.get("theme") === "light" ? "light" : "dark")

installMockBridge()
// The phone writes a value an agent asked for to the account under its own sign-in: kept here by name alone, as the
// account lists one, for `test-agent-ask-ui.mjs` to read.
const mockWebVariables: string[] = []
Object.assign(globalThis, { mockWebVariables })
setVariablesWriter(async (put) => {
  await new Promise((resolve) => setTimeout(resolve, 200))
  mockWebVariables.push(`${put.scope}:${put.repository ?? put.thread ?? ""}:${put.name}`)
})
threadsStore.set({ descriptors: fixtureHarnesses })
for (const snapshot of apexSnapshots()) applyLiveSnapshot(snapshot)
// `?placed=loft|off`: a Fin placed on Loft, which lists it to the account; `off` leaves the Apex's device quiet.
const placed = placedSnapshot()
if (placed) applyLiveSnapshot(placed)
// The Apex's host moving its Fins on (an answer, a stop), as the gateway brings its batches to the phone.
// A Mac that's off sends nothing: its conversation stands as its copy says until it's back (`?listed=off`).
getMako().onEvent((event) => {
  if (event.type === "live-batch" && !(LISTED === "off" && event.batch.id === APEX_CONVERSATION && accountListStore.get().quiet.has(DEVICE))) applyLiveBatch(event.batch)
})

const DEVICE = "00000000-0000-4000-8000-0000000000d1"
const STUDIO = "00000000-0000-4000-8000-0000000000d2"
const now = new Date().toISOString()

function row(session: string, thread: string, conversation: string, title: string, harness: string, state: ListedSession["state"], minutes: number): ListedSession {
  const at = new Date(Date.now() - minutes * 60_000).toISOString()
  return { session, thread, threadTitle: title, conversation, harness, title, state, folder: APEX_CWD, createdAt: at, activityAt: at, generation: 1, runsOn: { kind: "device", deviceId: DEVICE }, listedAt: now }
}

const apexRow = row(APEX_SESSION, APEX_THREAD, APEX_CONVERSATION, APEX_TITLE, "claude", QUIET_APEX ? "idle" : "working", 1)
if (PLACED_SCENE) apexRow.fins = listedFins(apexFins())
// `?apex=quiet`: the person last wrote to the Apex ten days ago and a Fin's report woke it two days after; their work
// on it since went to a terminal's session, listed by its Mac as a Thread of its own (`MOCK_ELSEWHERE`).
const quietRows: ListedSession[] = []
if (QUIET_APEX) {
  const day = 24 * 60 * 60_000
  Object.assign(apexRow, { promptedAt: new Date(Date.now() - 10 * day).toISOString(), activityAt: new Date(Date.now() - 8 * day).toISOString(), createdAt: new Date(Date.now() - 10 * day - 52 * 60_000).toISOString(), fins: listedFins(apexFins()) })
  quietRows.push({ ...row("1ead1ead-6100-4000-8000-0000000e15e1", MOCK_ELSEWHERE_THREAD, "native:1ead1ead-6100-4000-8000-0000000e15e1", MOCK_ELSEWHERE_TITLE, "claude", "idle", 120), createdAt: new Date(Date.now() - 6 * day).toISOString(), nativeId: "terminal-sheets", capture: { path: MOCK_ELSEWHERE_PATH } })
}
// `?listed=off`: a page opened while the Apex's Mac is off, which has read nothing from it: its digest is the one the
// account lists on its row (`apex`, with its Fins), as last known; `phoneApex.back()` brings the Mac back, its row
// saying the plan a line on. `&why=sleep|quit|sign-out`: what the Mac said as it went, as the account's stream carries
// it. `&copy=none`: the account holds no copy of its Threads' conversations, so only their waiting messages show.
const LISTED = search.get("listed")
const QUIET_WHY = QuietWhySchema.parse(search.get("why") ?? undefined)
const NO_COPY = search.get("copy") === "none"
const QUIET_SINCE = Date.now() - 25 * 60_000
const [sceneApexes, scenePlan] = await Promise.all([getMako().apexes(), getMako().apexPlan(APEX_THREAD)])
const sceneApex = sceneApexes.find((apex) => apex.thread === APEX_THREAD)
if (LISTED && sceneApex) {
  apexRow.apex = listedApex(sceneApex, scenePlan.text, Date.now() - 30 * 60_000)
  apexRow.fins = listedFins(apexFins())
  // As the browser holds a conversation whose Mac is quiet: read from the copy it keeps in the account.
  if (LISTED === "off" && !NO_COPY) {
    applyLiveSnapshot(apexCopySnapshot("Studio", Date.now() - 26 * 60_000))
    // As the phone's open says the listed Session's word on its Mac (`listLive`): where it runs, quiet since when, and why.
    updateAcpConversation(APEX_CONVERSATION, (conversation) => (conversation.kind === "live" ? { ...conversation, elsewhere: "Studio", quietSince: QUIET_SINCE, ...(QUIET_WHY && { quietWhy: QUIET_WHY }) } : conversation))
  }
}
const placedRow: ListedSession = { ...row(PLACED_SESSION, PLACED_THREAD, PLACED_CONVERSATION, PLACED_TITLE, "opencode", "waiting", 3), folder: "/home/you/.mako/projects/mako/.mako/worktrees/docs-sweep", runsOn: { kind: "device", deviceId: PLACED_DEVICE }, waitingOn: PLACED_ASKS, waitingFor: "approval" }
accountListStore.set({
  phase: "live",
  ...((PLACED_SCENE === "off" || LISTED === "off") && { quiet: new Map([[DEVICE, new Date(QUIET_SINCE).toISOString()]]) }),
  ...(QUIET_WHY && { quietWhy: new Map([[DEVICE, QUIET_WHY]]) }),
  rows: [
    apexRow,
    ...quietRows,
    ...(placed ? [placedRow] : []),
    row("00000000-0000-4000-8000-0000000000a1", "00000000-0000-4000-8000-0000000000b1", "00000000-0000-4000-8000-0000000000c1", "Release 3 checks", "codex", "idle", 12),
    row("00000000-0000-4000-8000-0000000000a2", "00000000-0000-4000-8000-0000000000b2", "00000000-0000-4000-8000-0000000000c2", "Fix the flaky login test", "cursor", "idle", 20),
    row("00000000-0000-4000-8000-0000000000a3", "00000000-0000-4000-8000-0000000000b3", "00000000-0000-4000-8000-0000000000c3", "Composer focus after paste", "claude", "idle", 64),
  ],
  // `?machine`: they run on a machine of the person's own, beside a Mac, so its rows and bar wear a server and its name.
  // The placed Fin's device, Loft, is listed either way.
  devices: search.has("machine")
    ? new Map([
        [DEVICE, { id: DEVICE, kind: "runtime", name: "build-box", platform: "Linux x64 · Ubuntu 24.04", link: { up: true, at: new Date().toISOString(), quiet: false } }],
        [STUDIO, { id: STUDIO, kind: "desktop", name: "Studio", platform: "darwin", link: { up: true, at: new Date().toISOString(), quiet: false } }],
        [PLACED_DEVICE, { id: PLACED_DEVICE, kind: "runtime", name: PLACED_WHERE, platform: "Linux x64 · Debian GNU/Linux 12", link: { up: true, at: new Date().toISOString(), quiet: false } }],
      ])
    : new Map([
        [DEVICE, { id: DEVICE, kind: "desktop", name: "Studio", platform: "darwin", link: { up: true, at: new Date().toISOString(), quiet: false }, ...(WAKE !== null && { wake: fixtureWakeFacts("02:00:00:00:00:02") }) }],
        [PLACED_DEVICE, { id: PLACED_DEVICE, kind: "runtime", name: PLACED_WHERE, platform: "Linux x64 · Debian GNU/Linux 12", link: { up: true, at: new Date().toISOString(), quiet: false } }],
        // `?wake=ready|fail|slow`: Studio and the Mac mini beside it say how they're woken, on one wired network, so the
        // quiet line offers Wake, sent through the mini.
        ...(WAKE !== null ? [[MINI, { id: MINI, kind: "desktop" as const, name: "Mac mini", platform: "darwin", link: { up: true, at: new Date().toISOString(), quiet: false }, wake: fixtureWakeFacts("02:00:00:00:00:07") }] as const] : []),
      ]),
})


// No copy in the account (`&copy=none`): none of its Threads can be read while their Mac is off.
if (LISTED === "off" && NO_COPY) copyMissingStore.set({ missing: new Map(accountListStore.get().rows.map((listed) => [listed.conversation, "none"])) })

// A stand-in for the started client, without its constructor's gateway: its conversations are in the store already,
// and opening one shows it.
const client: WebClient = Object.assign(Object.create(WebClient.prototype), {
  account: { id: "account-check", name: "Ada", email: "", image: null, entitlements: [] },
  list: { refresh: async () => undefined },
  options: { origin: location.origin, base: "/" },
  gateway: { wake: () => undefined },
  push: { seen: async () => undefined },
  conversations: async () => ({
    open: (session: { row: { conversation: string } }) => {
      const conversation = session.row.conversation
      acp.activate(conversation, false)
      // One this page doesn't hold (`phoneApex.forget()`, as a reload leaves it) is read from its owner, "Syncing…"
      // meanwhile, as `WebConversations.open` reads it. One it holds isn't read again here: the checks that move it by
      // batches would see a read put it back.
      if ((acpStore.get().conversations[conversation]?.projection?.exchanges.length ?? 0) > 0) return () => undefined
      syncingStore.set({ conversation })
      void hydrateLive(conversation).finally(() => syncingStore.set({ conversation: undefined }))
      return () => undefined
    },
  }),
})

// The scene's deliberate Apex, as its Mac's `mako:apexes` and plan read answer: the digest under its bar and the Inbox.
// Read before anything is drawn, as the phone's list reads each Mac's Apexes before one is opened. A page that opened
// with the Mac off has read neither.
if (!LISTED) webApexesStore.set({ byDevice: { [DEVICE]: sceneApexes }, plans: { [APEX_THREAD]: scenePlan.text } })

// The owner's answer to a read takes `?answer=` ms, over the network (default: at once).
const ANSWER_MS = Number(search.get("answer") ?? 0)
const mako = getMako()
const answered = mako.liveSnapshot.bind(mako)
mako.liveSnapshot = async (id) => {
  if (ANSWER_MS) await new Promise((resolve) => setTimeout(resolve, ANSWER_MS))
  return answered(id)
}
/** `forget()`: the Apex's transcript let go, as a reload leaves it, so its next open reads it from its owner. */
const phoneApex = {
  forget: () => unloadLive(APEX_CONVERSATION),
  // The Mac back: no longer quiet, and its row says its plan as it stands now, its merge word given meanwhile.
  back: () => {
    const list = accountListStore.get()
    const plan = checkPlanItem(scenePlan.text, "Waiting on you", 0, true) ?? scenePlan.text
    const rows = list.rows.map((each) => (each.thread === APEX_THREAD && each.apex && sceneApex ? { ...each, apex: listedApex(sceneApex, plan, Date.now()) } : each))
    accountListStore.set({ quiet: new Map(), rows })
    // Read live from the Mac again, as `WebConversations` does once it's back: its roster, its turn, its asks.
    applyLiveSnapshot({ ...apexSnapshot(), epoch: `back-${Date.now()}` })
  },
}
Reflect.set(window, "phoneApex", phoneApex)

// Woken (`?wake`), Studio comes back as `phoneApex.back()` has it.
installFixtureWake("fixture-phone", WAKE, () => phoneApex.back())

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <WebClientContext value={client}>
      <PhoneApexScreen opened={search.get("open") ?? undefined} inbox={search.get("screen") === "inbox"} />
      <Toaster position="top-center" />
    </WebClientContext>
  </TooltipProvider>
)
