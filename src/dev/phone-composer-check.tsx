// Explicit isolated fixture for the phone's live Session; never imported by the application entry point.
import { OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import { PROMPT_CHUNK } from "@mako/host/contracts/prompt-attachments"
import type { PrincipalId } from "@mako/host/contracts/thread-identity"
import { decodeRuntimeArgs, RuntimeArgsSchema } from "@mako/host/contracts/runtime"
import { Profiler } from "react"
import { createRoot } from "react-dom/client"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { createHook, createStore } from "@/state/store"
import { applyLiveSnapshot } from "@/state/live-recovery"
import { toolStepped } from "@/state/tool-steps"
import type { ToolSteps } from "@mako/host/contracts/tool-steps"
import { acpStore } from "@/state/acp"
import { threadsStore } from "@/state/thread-store"
import { store } from "@/state/session"
import type { LiveRequest, LiveSnapshot } from "@/lib/types"
import type { SessionSettings } from "@mako/sessions/settings"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { listedOwner, listedSummary } from "@mako/host/contracts/listed-conversations"
import { accountListStore } from "@/web-client/account-list"
import { startFiles } from "@/web-client/files-client"
import { WebClient, WebClientContext } from "@/web-client/client"
import { RemoteAppViews } from "@/web-client/app-views"
import LiveSession from "@/web-client/live-session"
import { StartForm } from "@/web-client/new-thread"
import { applyTheme } from "@/web-client/theme"
import { listedFacts, type WebSession } from "@/web-client/threads"
import { fixtureHarnesses } from "./harness-fixtures"
import { installMockBridge } from "./mock-bridge"
import { namedRoster } from "./mock-busy-thread"
import { z } from "zod"
import "../web-client/style.css"

/**
 * The phone's live Session through its production pieces (`LiveSession`: the transcript, the dock, the composer and
 * its chips) on the mock bridge, for `test-phone-composer-ui.mjs` and its screenshots. `window.phoneCheck` drives what
 * the host would: a turn starting and ending, words heard by the platform's recognizer. `?start` shows New (`StartForm`)
 * instead, on a computer whose router names the listed Thread, an Apex, for every message.
 */

const search = new URLSearchParams(location.search)
applyTheme(search.get("theme") === "light" ? "light" : "dark")

/** The recognizers listening now, which `phoneCheck.say` speaks to. */
const listening = new Set<FakeRecognition>()

/** The platform's recognizer, as Safari's: it hears what `phoneCheck.say` gives it, and ends when stopped. */
class FakeRecognition extends EventTarget {
  lang = ""
  continuous = false
  interimResults = false
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  start() {
    listening.add(this)
  }
  stop() {
    listening.delete(this)
    setTimeout(() => this.onend?.(), 20)
  }
  abort() {
    listening.delete(this)
  }
}
window.SpeechRecognition = FakeRecognition
window.webkitSpeechRecognition = FakeRecognition
// No microphone to share: the bars move with the words heard (`DictationSession`'s fallback), never asking for one.
localStorage.setItem("mako.dictation.meter", "off")

const mock = installMockBridge()
const conversation = "cccccccc-3333-4333-8333-333333333333"
const cwd = "/fixture/payments"

/**
 * The Session's harness and what its record ran with (`?harness=`), from the mock's catalogs: Codex, whose every model
 * has effort, or Grok, ending on a model that has none. Its access is raised before the last turn, unless `?mode=before`.
 */
const SCENES = {
  codex: {
    modes: [
      { id: "read-only", name: "Read Only", access: "plan" as const },
      { id: "auto", name: "Auto", access: "ask" as const },
      { id: "full-access", name: "Full Access", access: "full" as const },
    ],
    before: { model: "gpt-5.5", options: { effort: "medium" } },
    after: { model: "gpt-5.6-sol", options: { effort: "high" } },
    quiet: "auto",
    raised: "full-access",
  },
  grok: {
    modes: [
      { id: "plan", name: "Plan", access: "plan" as const, enforcement: "provider" as const },
      { id: "access:ask", name: "Ask before acting", access: "ask" as const, enforcement: "launch" as const },
      { id: "access:auto", name: "Auto review", access: "auto" as const, enforcement: "launch" as const },
      { id: "access:full", name: "Full access", access: "full" as const, enforcement: "launch" as const },
    ],
    before: { model: "grok-4.7", options: { effort: "high" } },
    after: { model: "grok-4.6" },
    quiet: "access:ask",
    raised: "access:auto",
  },
}
const harness = search.get("harness") === "grok" ? "grok" : "codex"
const scene = SCENES[harness]
const modeBefore = scene.quiet
const modeAfter = search.get("mode") === "before" ? scene.quiet : scene.raised
/** `?agents=states` or `?agents=32`: the Session waits on the desk's busy roster, for the phone's footer and Agents sheet. */
const agents = search.get("agents")
const starting = search.has("start")

/** What New started, in order (`?start`): the Apex each message went to, or a new Thread. */
const started: string[] = []
/** What each message went with, as the host was asked to send it: the check's proof that a choice rides the next one. */
const sent: { text: string; tuning: SessionSettings | undefined; files: string[] }[] = []
const bridge = window.mako!
const prompt = bridge.livePrompt
bridge.livePrompt = (id, requestId, text, attachments, tuning) => {
  sent.push({ text, tuning, files: (attachments ?? []).map((each) => `${each.name} ${each.upload ? "ahead" : "inside"}`) })
  // New's message held for its file goes as any message to the Apex, which this page has open.
  if (starting) started.push("Payments")
  return prompt(id, requestId, text, attachments, tuning)
}
/** Why the owner refuses an access change, while it does: as a launch-time ladder refuses a running Session. */
let refusing: string | undefined
const setMode = bridge.liveSetMode
bridge.liveSetMode = async (id, mode) => {
  if (refusing) throw new Error(refusing)
  await setMode(id, mode)
  // This page follows no host events: the Session's new mode arrives as the host's next batch would bring it.
  const moved = await bridge.liveSnapshot(id)
  if (moved) applyLiveSnapshot(moved)
}

const answer = [
  "The retry fix holds. The backoff now doubles from 200 ms and stops at 6.4 s, so a slow runner gets six tries before the job fails, and the jitter keeps two runners from retrying in step.",
  "",
  "What changed:",
  "",
  "1. `retryDelay` takes the attempt and returns the capped delay.",
  "2. The worker reads `MAX_ATTEMPTS` from the queue's config instead of a constant.",
  "3. A failed charge is kept with its last error, so the dashboard can say why.",
  "",
  "To try it on your machine:",
  "",
  "```sh",
  "npm run test:payments -- --grep backoff",
  "```",
  "",
  "Every case passes, including the one that used to time out on the slow runner.",
].join("\n")

/** `?prompt-suggestion`: the person sent each message, as the host records them, so the last turn's suggestion is offered. */
// SAFETY: a fixed UUID, the shape `PrincipalIdSchema` brands.
const person = search.has("prompt-suggestion") ? { actor: { kind: "person" as const, principal: "00000000-0000-4000-8000-0000000000aa" as PrincipalId } } : {}

function request(id: string, text: string, tuning: SessionSettings, mode: string): LiveRequest {
  return { id, text, attachments: [], status: "completed", tuning, mode, ...person }
}

/** The Session's record: three turns, the access raised and the model changed before the third. */
const requests: LiveRequest[] = [
  request("11111111-1111-4111-8111-111111111111", "Check the retry fix", scene.before, modeBefore),
  request("22222222-2222-4222-8222-222222222222", "Run the payments tests again", scene.before, modeBefore),
  request("33333333-3333-4333-8333-333333333333", "Explain what changed", scene.after, modeAfter),
]

function snapshot(status: "ready" | "running", extra: LiveRequest[] = [], running?: LiveSnapshot["blocks"]): LiveSnapshot {
  return {
    session: {
      id: conversation,
      harness,
      nativeId: "native-phone",
      cwd,
      title: "Retry backoff on slow runners",
      connection: "connected",
      status,
      modes: scene.modes,
      currentMode: modeAfter,
      configOptions: [],
      settings: scene.after,
    },
    revision: Date.now(),
    createdAt: 1,
    base: null,
    permissions: [],
    requests: [...requests, ...extra],
    blocks: [
      { type: "user", text: requests[0]!.text, requestId: requests[0]!.id },
      { type: "tool", id: "read-retry", toolKind: "read", title: "Read src/payments/retry.ts", input: "{\"path\":\"src/payments/retry.ts\"}", output: "export function retryDelay(attempt: number) {}", status: "completed" },
      { type: "text", text: "The fix is in `retryDelay`: it now caps the delay. Running the tests next." },
      { type: "user", text: requests[1]!.text, requestId: requests[1]!.id },
      { type: "tool", id: "run-tests", toolKind: "execute", title: "npm run test:payments", input: "{\"command\":\"npm run test:payments\"}", output: "42 passing", status: "completed" },
      { type: "text", text: "All 42 payment tests pass." },
      { type: "user", text: requests[2]!.text, requestId: requests[2]!.id },
      { type: "text", text: answer },
      ...(status === "running" ? running ?? [{ type: "user" as const, text: "Now check the webhook retries too", requestId: "44444444-4444-4444-8444-444444444444" }] : []),
    ],
    control: { activeBindingId: conversation, bindings: [], merges: [], transfers: [], actions: [] },
    ...(agents && { nativeAgents: { agents: namedRoster(conversation, agents), limited: false } }),
  }
}

threadsStore.set({ composerHarness: harness, descriptors: fixtureHarnesses })
store.set({ messages: [], stream: null })
const opened = snapshot("ready")
mock.setLiveSnapshot(opened)
applyLiveSnapshot(opened)
acpStore.set({ activeKey: conversation })

const listed: ListedSession = {
  session: "00000000-0000-4000-8000-000000000001",
  thread: "00000000-0000-4000-8000-000000000002",
  conversation,
  harness,
  state: "idle",
  folder: cwd,
  createdAt: new Date(1).toISOString(),
  activityAt: new Date().toISOString(),
  generation: 1,
  runsOn: { kind: "device", deviceId: "00000000-0000-4000-8000-000000000003" },
  listedAt: new Date().toISOString(),
  ...(starting && { project: { folder: cwd }, threadTitle: "Payments", apex: { name: "Payments", purpose: "Owns payments", at: 1 } }),
}
const session: WebSession = { row: listed, owner: listedOwner(listed), summary: listedSummary(listed, "Studio", undefined), where: "Studio", waiting: [], facts: listedFacts(listed, false) }
const MacCallSchema = z.object({ args: RuntimeArgsSchema })
/**
 * The computer as New asks it (`?start`), its answer as the host encodes it: the harness's own settings, where its
 * router sends a message, and a start.
 */
async function answered(channel: string, args: readonly unknown[]): Promise<string> {
  if (channel === "harness-order-saved") return JSON.stringify([harness])
  if (channel === "harness-tuning" && args[0] === harness) return JSON.stringify(await bridge.harnessTuning(harness, cwd))
  if (channel === "apex-route") return JSON.stringify({ level: "clear", to: listed.thread, why: "It names payments" })
  if (channel === "live-start") {
    started.push("New Thread")
    return JSON.stringify({ threadId: crypto.randomUUID() })
  }
  throw new Error(`The fixture's computer doesn't answer ${channel}`)
}
/** Why the Apex's computer won't take a message, while it won't. */
let away: string | undefined
// A stand-in for the started client, without its constructor's gateway: this page opens none, and its conversation is
// already in the store. `LiveSession` and New ask it only for these.
const client: WebClient = Object.assign(Object.create(WebClient.prototype), {
  account: { id: "account-check", entitlements: [] },
  deviceId: "phone-check",
  gateway: {
    wake: () => undefined,
    onSignedOut: () => () => undefined,
    rest: async () => { throw new Error("The fixture has no account service") },
    session: {
      async call(operation: { op: string; input: { text: string } }) {
        const args = decodeRuntimeArgs(MacCallSchema.parse(JSON.parse(operation.input.text)).args)
        return { ok: true, value: { text: await answered(operation.op.slice("host.".length), args) } }
      },
    },
  },
  conversations: async () => ({
    open: () => () => undefined,
    async call(to: string) {
      if (away) throw new Error(away)
      started.push(to === conversation ? "Payments" : to)
    },
  }),
})
// The started client's app follower, as its constructor makes it.
Object.assign(client, { appViews: new RemoteAppViews(client) })

/**
 * The Session's computer as a phone sends files to it: it takes each piece after `pieceMs`, is off while `off`, and
 * refuses a file's plan with `refuse`. No bytes are kept.
 */
const receiver = { pieceMs: 30, off: false, refuse: "" }
const receiverChanged = new Set<() => void>()
const studio = "00000000-0000-4000-8000-000000000003"
accountListStore.set({ accountId: "account-check", rows: [listed], phase: "live", devices: new Map([[studio, { id: studio, name: "Studio", kind: "desktop", platform: "darwin", link: { up: true, at: new Date(1).toISOString(), quiet: false } }]]) })
startFiles(client, {
  account: "account-check",
  async send(_owner, command) {
    await new Promise((resolve) => setTimeout(resolve, command.kind === "part" ? receiver.pieceMs : 5))
    if (receiver.off) throw new OwnerUnavailableError(false)
    if (command.kind === "limits") return { bytes: 2 * 1024 ** 3 }
    if (command.kind === "plan") {
      if (receiver.refuse) throw new Error(receiver.refuse)
      return { missing: command.hashes.map((_hash, index) => index * PROMPT_CHUNK) }
    }
    return command.kind === "part" ? { received: command.offset } : { ready: command.digest }
  },
  off: () => receiver.off,
  changed(listener) {
    receiverChanged.add(listener)
    return () => receiverChanged.delete(listener)
  },
  idle: () => undefined,
})

/** Commits of the composer's tree, counted for the re-render check. */
const renders = { composer: 0 }

const check = {
  renders,
  /** Changes how the Session's computer takes files (`receiver`), and says so as the account's list would. */
  receiving(change: Partial<typeof receiver>) {
    Object.assign(receiver, change)
    for (const listener of receiverChanged) listener()
  },
  /** A turn starts (with a message queued behind it) or ends, as the host's batch says. */
  setRunning(running: boolean) {
    const queued: LiveRequest[] = running ? [{ id: "44444444-4444-4444-8444-444444444444", text: "Now check the webhook retries too", attachments: [], status: "dispatching", tuning: requests[2]!.tuning, mode: modeAfter }] : []
    applyLiveSnapshot(snapshot(running ? "running" : "ready", queued))
  },
  /** A message waits behind the running turn. */
  queue(text: string) {
    const current = snapshot("running", [
      { id: "44444444-4444-4444-8444-444444444444", text: "Now check the webhook retries too", attachments: [], status: "dispatching", tuning: requests[2]!.tuning, mode: modeAfter },
      { id: "55555555-5555-4555-8555-555555555555", text, attachments: [], status: "queued", tuning: requests[2]!.tuning },
    ])
    applyLiveSnapshot(current)
  },
  /**
   * A turn running a `mako-computer` `js` call, its steps as the host relays them (`tool-steps`, applied as the client
   * applies a heard line); `null` once the call answers. The turn stays running until `setRunning(false)`.
   */
  jsCall(steps: ToolSteps | null) {
    const asked = "66666666-6666-4666-8666-666666666666"
    applyLiveSnapshot(snapshot("running", [{ id: asked, text: "Check the session, round by round", attachments: [], status: "dispatching", tuning: requests[2]!.tuning, mode: modeAfter }], [
      { type: "user", text: "Check the session, round by round", requestId: asked },
      { type: "tool", id: "js-call", name: "mcp__mako-computer__js", title: "mako-computer: js", toolKind: "other", input: JSON.stringify({ title: "Check the session, round by round", code: "await control.status()" }), status: steps ? "in_progress" : "completed", ...(!steps && { output: "twelve rounds checked" }) },
    ]))
    toolStepped(conversation, steps)
  },
  /** The recognizer hears `words`, settled or still being heard. */
  say(words: string, final = false) {
    for (const recognizer of listening) recognizer.onresult?.({ resultIndex: 0, results: [{ isFinal: final, 0: { transcript: words } }] })
  },
  listening: () => listening.size > 0,
  /** What each message went with, in the order sent. */
  sent,
  /** What New started, and New shown again as the next one is: it closes as a message goes. */
  started,
  startAgain: () => newStore.set({ open: true }),
  /** The Apex's computer refuses a message with `why`, or takes them again. */
  refuseMessages(why: string | undefined) {
    away = why
  },
  /** The owner refuses access changes with `why`, or takes them again. */
  refuseAccess(why: string | undefined) {
    refusing = why
  },
}
Reflect.set(window, "phoneCheck", check)

const newStore = createStore({ open: true })
const useNew = createHook(newStore)
/** New in the listed project, until what it started closes it. */
export function New() {
  return useNew((state) => state.open) ? <StartForm startIn={{ place: studio, project: cwd }} onStarted={() => newStore.set({ open: false })} /> : null
}

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <WebClientContext value={client}>
      <div data-form="phone" className="web-app flex flex-col bg-surface text-foreground">
        <Profiler id="phone" onRender={() => (renders.composer += 1)}>
          {starting ? <New /> : <LiveSession session={session} />}
        </Profiler>
      </div>
      <Toaster position="top-center" />
    </WebClientContext>
  </TooltipProvider>
)
