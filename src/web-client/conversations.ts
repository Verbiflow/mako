import { FileGrantSchema, FileOrigins } from "@mako/host/contracts/file-origins"
import { personNow } from "@/state/screen-origin"
import { RemoteAppHintSchema, type RemoteAppHint } from "@mako/host/contracts/remote-app"
import { macCall, type Owner } from "./start"
import { BELONGING_CALLS } from "@mako/host/contracts/apex-belonging"
import { LinkClosedError, NothingArrivedError, PROBE_ANSWER_MS, RouteMovedError, SILENT_WHILE_WORKING_MS, StreamCursor, followAgainInMs, sessionStream, type Actor, type Json, type Subscription } from "@mako/protocol"
import { answerClientCall, isClientCall, openableLink, UNOPENABLE_LINK, type ClientAnswers } from "@mako/host/contracts/client-calls"
import { HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { conversationCallId } from "@mako/host/contracts/conversation-calls"
import { gatewayHostCalls, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { createMakoBridge, type MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { decodeRuntimeValue, readEventLine } from "@mako/host/contracts/runtime-value"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { isCompactBatch, type HeardLiveBatch } from "@mako/host/contracts/live-conversations"
import type { ThreadMoveStep, ThreadReturnStep } from "@mako/host/contracts/cloud-threads"
import { listedOwner, type ListedOwner } from "@mako/host/contracts/listed-conversations"
import { OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import { sameRunsOn, type ListedSession } from "@mako/protocol/thread-listing"
import { z } from "zod"
import { JsonSchema } from "@mako/protocol/ids"
import { answerLiveApproval } from "@/state/live-approvals"
import { applyLiveBatch, closeLiveConversation, forgetLive, hydrateLive, keepLivePages, listLive, previewKeptPage, unloadLive } from "@/state/live-recovery"
import { keepPage, keptPage } from "./kept-pages"
import { watchLiveResidency } from "@/state/live-residency"
import { acp } from "@/state/acp"
import { toolStepped } from "@/state/tool-steps"
import { acpStore, replaceAcpConversation, type LiveAcpConversation } from "@/state/acp-state"
import { threadsStore } from "@/state/thread-store"
import { CONSOLE_LOG, type Gateway } from "./gateway"
import { whileBusy } from "./busy"
import { syncingStore } from "./syncing"
import { webSync } from "./sync-readings"
import { answered, macPlace, reachLog, threadPlace } from "./reach"
import { stepHeard } from "./moves"
import { accountListStore } from "./account-list"
import { FinAddress, localFinSession } from "./fin-of-apex"
import { FIN_PATH_LIMIT } from "@mako/host/contracts/live-history"
import type { WebSession } from "./threads"
import { webHarnessDescriptors } from "./descriptors"
import { copyRefusals, queueOnly, type CopyAnswer } from "@mako/host/contracts/copy-history"
import { WebCopies } from "./copies"
import { note } from "./probe"
import { heardWebPlan, webApexesStore, webPlanOf } from "./apexes"
import { macOfFolder } from "./places"
import { SHARE_CALLS, answerShareCall } from "./shares"

/** A file read's signed URLs: what a browser can't load as they are. */
const SignedFileSchema = z.object({ previewUrl: z.string().optional(), posterUrl: z.string().optional(), thumbnailUrl: z.string().optional() }).loose()
const SIGNED_FILES = "mako-file://asset/"
/**
 * The transcripts this browser keeps in memory besides the one on screen: the few read most recently, so going back to
 * one paints it at once and only catches up, within a bound a phone's page can hold. Hidden, it keeps only what's open.
 */
const RECENT_TRANSCRIPTS = { bytes: 32 * 1024 * 1024, recent: 4 }
/** A Mac found off by a call it couldn't take is read from its copy this long before it's asked again, as a Mac's window does. */
const ASLEEP_MS = 15_000
/** An Apex call names its Thread first. */
const FinThreadSchema = z.uuid()
const ApexCallSchema = z.tuple([z.string().min(1)]).rest(z.unknown())
/** A plan as a Mac answers a read, a check or an answer of it (`ApexPlanReading`); a refusal isn't one. */
const PlanReadingSchema = z.object({ text: z.string() }).loose()
/** What a browser asks a Mac of an Apex it keeps, by its Thread: only what any device may ask another of one (`gateway-allowed.ts`). */
const APEX_CALLS: ReadonlySet<string> = new Set(["mako:apex-plan-read", "mako:apex-plan-check", "mako:apex-plan-answer", "mako:apex-seen"])
/** Where a Thread belongs, asked of the Mac that holds it, by the Thread its first argument names (`BELONGING_CALLS`). */
const BELONGING: ReadonlySet<string> = new Set(Object.values(BELONGING_CALLS))
/**
 * The laptop browser's own Apex dialog and Thread menu, the desk's (`ApexDialog`, `ApexMenuItems`): Make this an Apex
 * and its drafted description go to the conversation's owner; Move into Apex and Back to a Thread to the Mac that keeps
 * the Apex; a new Apex to the Mac that runs Threads in its folder (`macOfFolder`).
 */
const APEX_BY_CONVERSATION: ReadonlySet<string> = new Set(["mako:apex-promote", "mako:apex-describe-draft"])
const APEX_BY_THREAD: ReadonlySet<string> = new Set(["mako:apex-gather", "mako:apex-demote"])
const ApexMadeSchema = z.object({ thread: z.string() }).loose()
const ApexFolderSchema = z.object({ cwd: z.string() }).loose()
/** The conversation or the Apex's Thread a call names first. */
const NamedFirstSchema = z.string()
const ProjectThreadSchema = z.object({ threadId: z.string() })

/** A running js call's steps as its owner relays them (`SessionReport`'s `#relaySteps`); `steps: null` once it answered. */
const ToolStepsEventSchema = z.object({
  type: z.literal("tool-steps"),
  steps: z.object({
    steps: z.array(z.object({ call: z.string(), phase: z.enum(["running", "done", "failed"]), times: z.number().int().optional() })),
    total: z.number().int(),
  }).nullable(),
})
/** A move's step as its owner's stream carries it (`thread-move-step`, `thread-return-step`): read as far as its kind. */
const MoveStepEventSchema = z.object({ type: z.enum(["thread-move-step", "thread-return-step"]), move: z.string(), step: z.object({ kind: z.string() }).loose() })

/** One owner's stream as this browser follows it: its conversations, and how many follow each. */
type Follow = { afterUpdate?: () => void; subscription?: Subscription; conversations: Set<string>; holds: Map<string, number>; stopped: boolean }
const BoardRequestSchema = z.object({ folders: z.array(z.string()).max(64), kind: z.enum(["pulls", "issues"]), why: z.enum(["look", "refresh"]).optional() })
const BoardPullSchema = z.object({ repository: z.string(), number: z.number() })
/** A host's board as the browser merges it: its lists, each row passed on as the host wrote it. */
const BoardAnswerSchema = z.object({
  viewer: z.string().optional(),
  projects: z.array(JsonSchema),
  repositories: z.record(z.string(), JsonSchema),
  pulls: z.array(JsonSchema),
  issues: z.array(JsonSchema),
})

/** How long after a newest page is read it's kept for the next visit (`kept-pages.ts`). */
const KEEP_AFTER_MS = 1_000

/**
 * The browser's conversations, each answered by its owner through the gateway exactly as a Mac's window answers
 * another device's: the host's own operations, by the routing every client shares (`conversationCallId`), with the
 * same repeats (`sendWithRepeats`), and their live updates from the owner's stream. What the renderer asks of a host
 * that isn't a conversation's (a workspace, a terminal, a folder) has no host here and is refused by name.
 */
export class WebConversations {
  readonly bridge: MakoBridge
  readonly #appHint: ((owner: Owner, hint: RemoteAppHint) => void) | undefined
  readonly #appsReconnected: ((owner: Owner) => void) | undefined
  readonly #gateway: Gateway
  readonly #deviceId: string
  /** The account whose Threads these are: what this browser keeps of them is kept under it (`kept-pages.ts`). */
  readonly #account: string
  readonly #stopKeeping: () => void
  #stopped = false
  /** Hold the newest page of a burst until the screen has drawn it. */
  readonly #keeping = new Map<string, ReturnType<typeof setTimeout>>()
  // Only the exact transcript left on screen can vouch for its origin. Unloading or replacing it drops that proof.
  readonly #warmFins = new WeakMap<LiveAcpConversation, ListedSession>()
  readonly #fins = new Map<string, { root: ListedSession; row: ListedSession }>()
  readonly #row: (conversation: string) => ListedSession | undefined
  readonly #listeners = new Set<(event: HostEvent) => void>()
  /** Sessions a terminal or another app runs, opened on their owner as the list named them, by conversation. */
  readonly #captures = new Map<string, Promise<Json | undefined>>()
  /** Where each owner's signed files are served to this browser, by owner, and when that was asked. */
  readonly #files = new FileOrigins()
  /** The owner streams followed, by stream: one follow per stream, however many of its conversations are open. */
  readonly #follows = new Map<string, Follow>()
  /** The conversations open on screen or read for a card (`open`, `peek`), each by how many hold it: listed and read once. */
  readonly #held = new Map<string, number>()
  /** Follows waiting out a backoff before they follow again: a return cuts the wait short. */
  readonly #waits = new Set<() => void>()
  /** The conversations of Macs that are off, read from their copies in the account. */
  readonly #copies: WebCopies
  /** Macs a call found off though the account's list doesn't say so yet, by device, until when they're read from their copies. */
  readonly #asleep = new Map<string, number>()
  readonly #waking = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(options: { gateway: Gateway; deviceId: string; account: string; row: (conversation: string) => ListedSession | undefined; appHint?: (owner: Owner, hint: RemoteAppHint) => void; appsReconnected?: (owner: Owner) => void }) {
    this.#appHint = options.appHint
    this.#appsReconnected = options.appsReconnected
    this.#gateway = options.gateway
    this.#deviceId = options.deviceId
    this.#account = options.account
    this.#row = id => {
      const fin = this.#fins.get(id)
      if (!fin) return options.row(id)
      if (!options.row(id) && this.#currentRoot(fin.root, options.row(fin.root.conversation))) return fin.row
    }
    // Every newest page read is kept for the next visit, a moment later so a burst of reads (a resync, a reconnect)
    // is kept once and the work stays off the frame that draws it.
    this.#stopKeeping = keepLivePages((page) => {
      const conversation = page.session.id
      const owner = this.#pageOwner(conversation)
      if (!owner) return
      clearTimeout(this.#keeping.get(conversation))
      this.#keeping.set(conversation, setTimeout(() => {
        this.#keeping.delete(conversation)
        if (this.#pageOwner(conversation) !== owner) return
        keepPage(this.#account, page, owner).catch((error) => console.warn("[mako] a Thread's page wasn't kept for the next visit", error))
      }, KEEP_AFTER_MS))
    })
    this.#copies = new WebCopies({ gateway: options.gateway, retold: (conversation) => this.#retold(conversation) })
    this.#watchQuiet()
    const answers: ClientAnswers<undefined> = {
      "mako:open-url": (_page, url) => {
        const link = openableLink(url)
        if (!link) throw new Error(UNOPENABLE_LINK)
        window.open(link, "_blank", "noopener,noreferrer")
      },
      "mako:copy": (_page, text) => navigator.clipboard.writeText(text),
      // The phone's notifications come from the account (Web Push), never from a page: a page is the one in front.
      "mako:notify": () => ({ delivered: false, reason: "unsupported" }),
      "mako:notify-dismiss": () => undefined,
      "mako:set-badge-count": () => undefined,
      "mako:notification-permission": () => "unsupported",
      "mako:request-notification-permission": () => "unsupported",
      "mako:open-notification-settings": () => false,
      "mako:open-preview-window": () => {
        throw new Error("Previews open on a computer.")
      },
      "mako:quit-client": () => undefined,
      "mako:reconnect-host": () => undefined,
      "mako:checkout-update": () => ({ kind: "idle" }),
      "mako:restart-client": () => undefined,
      "mako:surface-window": () => undefined,
      "mako:appshot-shortcut": () => {
        throw new Error("Appshots are taken on a computer.")
      },
      "mako:appshot-feedback": () => undefined,
    }
    const inputs = new HostCallInputs()
    const answer = async (channel: string, args: unknown[]) => {
      if (isClientCall(channel)) return answerClientCall(answers, channel, undefined, inputs.of(channel).parse(args))
      if (channel === "mako:harness-descriptors") return webHarnessDescriptors()
      if (SHARE_CALLS.has(channel)) return answerShareCall(this.#gateway, channel, args)
      // A turn's media is asked of the host of the conversation on screen, which keeps only what its records name.
      if (channel === "mako:resolve-turn-media") {
        const shown = acpStore.get().activeKey
        if (!shown || !this.#row(shown)) return args[0] instanceof Array ? args[0].map(() => ({ kind: "dropped", reason: "No conversation is open" })) : []
        return this.#answerFor(shown, "mako:live-turn-media", [shown, ...args])
      }
      if (APEX_CALLS.has(channel)) return this.#apexCall(channel, args)
      if (channel === "mako:apex-create") return this.#makeApex(args)
      if (APEX_BY_THREAD.has(channel)) return this.#apexOwnCall(channel, args)
      const promoting = APEX_BY_CONVERSATION.has(channel) ? NamedFirstSchema.safeParse(args[0]).data : undefined
      if (promoting && this.#row(promoting)) return this.#answerFor(promoting, channel, args)
      if (BELONGING.has(channel)) return this.#belongingCall(channel, args)
      if (channel === "mako:project-coordination" || channel === "mako:project-coordinate") {
        const { threadId } = ProjectThreadSchema.parse(args[0])
        const list = accountListStore.get()
        const row = list.rows.find(each => each.thread === threadId && !each.capture && !each.move && each.state !== "moving")
        if (!row || list.accountId !== this.#account || (row.runsOn.kind === "device" && this.#isOff(row.runsOn.deviceId)))
          throw new Error("Reconnect this Thread to read its project.")
        return this.call(row.conversation, channel, args, row)
      }
      if (channel === "mako:project-board") return this.#board(args)
      if (channel === "mako:board-pull" || channel === "mako:board-issue") return this.#boardPull(channel, args)
      // What only the computer a conversation runs on knows is asked there, though the call may name no conversation
      // of its own: which files a transcript's words name, and its harness's models and settings in its folder (by the
      // conversation open, the one its composer sends to). A phone has neither files nor harnesses.
      const active = channel === "mako:harness-tuning" ? acpStore.get().activeKey : undefined
      const conversation = conversationCallId(channel, args) ?? (active && this.#row(active) ? active : undefined)
      // With no listed owner, draw the words unchecked. Never use the front conversation for another's links.
      if (channel === "mako:resolve-file-references" && (!conversation || !this.#row(conversation))) return null
      if (conversation) return this.#answerFor(conversation, channel, args)
      console.warn(`[mako] ${channel} isn't offered in the browser`)
      throw new Error("That isn't offered in the browser.")
    }
    this.bridge = createMakoBridge({
      // SAFETY: each answer is the one the bridge's method for its channel declares, as with Electron's invoke: a client
      // call's is typed by its channel in `ClientAnswers`, the harnesses are the descriptors a window reads, and the rest
      // are the owner's host's own answers, or the null the bridge declares for unchecked file references.
      invoke: async <Result,>(channel: string, ...args: unknown[]) => (await answer(channel, args)) as Result,
      onEvent: (listener) => {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
      },
      pathForFile: () => null,
      resolveFileUrl: (url) => url,
    })
    watchLiveResidency(RECENT_TRANSCRIPTS)
  }

  /**
   * A call for one conversation: its owner's answer, or while its Mac is off, its copy's (`WebCopies`), as a Mac's
   * window reads it. A Mac the account's list says is quiet isn't asked; one that refuses a call as off is read from
   * its copy for `ASLEEP_MS`, then asked again.
   */
  async #answerFor(conversation: string, channel: string, args: unknown[]): Promise<Json | CopyAnswer | null | undefined> {
    if (channel === "mako:live-read" || channel === "mako:live-snapshot") {
      const row = this.#row(conversation)
      const answer = await this.#answerOf(conversation, channel, args)
      const current = this.#row(conversation)
      if (row && (!current || current.thread !== row.thread || current.session !== row.session || current.generation !== row.generation || listedOwner(current).stream !== listedOwner(row).stream))
        throw new Error("This Thread changed. Open it from the current list and try again.")
      return answer
    }
    if (channel !== "mako:live-prompt") return this.#answerOf(conversation, channel, args)
    // A message sent: how long until the device that runs its Thread took it, or the account kept it (`web.send`).
    const began = performance.now()
    const ackMs = () => Math.round(performance.now() - began)
    const how = { copy: false }
    try {
      const answer = await this.#answerOf(conversation, channel, args, how)
      note("web.send", { ackMs: ackMs(), outcome: how.copy ? "waiting" : "ok" })
      return answer
    } catch (error) {
      note("web.send", { ackMs: ackMs(), outcome: "failed" })
      throw error
    }
  }

  /** `how.copy`: the answer was its copy's, its Mac off. */
  async #answerOf(conversation: string, channel: string, args: unknown[], how = { copy: false }): Promise<Json | CopyAnswer | null | undefined> {
    const row = this.#row(conversation)
    const mac = row?.runsOn.kind === "device" ? row.runsOn.deviceId : undefined
    if (row && mac && this.#isOff(mac)) {
      how.copy = true
      return this.#fromCopy(row, channel, args)
    }
    if (queueOnly(channel, args)) throw new Error(copyRefusals.returned)
    try {
      if (channel === "mako:read-live-file" && row) return await this.#readable(row, await this.call(conversation, channel, args))
      return await this.call(conversation, channel, args)
    } catch (error) {
      if (!(error instanceof OwnerUnavailableError) || error.unconfirmed || !row || !mac) throw error
      this.#asleep.set(mac, Date.now() + ASLEEP_MS)
      CONSOLE_LOG.info("a Mac is off; its conversation is read from its copy", { conversation, mac, channel })
      this.#watchForWaking(mac)
      how.copy = true
      return this.#fromCopy(row, channel, args)
    }
  }

  #isOff(mac: string): boolean {
    return accountListStore.get().quiet.has(mac) || (this.#asleep.get(mac) ?? 0) > Date.now()
  }

  #fromCopy(row: ListedSession, channel: string, args: unknown[]): Promise<CopyAnswer | null> {
    // Which files a transcript's words name is the Mac's to say: unchecked, as with no owner to ask.
    if (channel === "mako:resolve-file-references") return Promise.resolve(null)
    return this.#copies.call(row, channel, args)
  }

  /** The open conversations a Mac runs: the ones its going off or coming back reads again. */
  #openOn(mac: string): string[] {
    const { conversations } = acpStore.get()
    return [...this.#follows.values()].flatMap((follow) => [...follow.conversations]).filter((conversation) => {
      const row = this.#row(conversation)
      return row?.runsOn.kind === "device" && row.runsOn.deviceId === mac && conversations[conversation]?.kind === "live"
    })
  }

  /**
   * Follows the account's word on which Macs are quiet: one that goes quiet has its open conversations read from their
   * copies, so a message sent waits for it; one that's back has them read there again, live, the copy's view replaced
   * in place by the Mac's own (`applyLiveSnapshot` takes a new epoch whole).
   */
  #watchQuiet(): void {
    let before = new Set(accountListStore.get().quiet.keys())
    accountListStore.subscribe(() => {
      const now = new Set(accountListStore.get().quiet.keys())
      const back = [...before].filter((mac) => !now.has(mac))
      const off = [...now].filter((mac) => !before.has(mac))
      before = now
      for (const mac of back) this.#back(mac, "the account's list")
      for (const mac of off) for (const conversation of this.#openOn(mac)) this.#sync(conversation, true)
    })
  }

  #back(mac: string, heard: string): void {
    this.#asleep.delete(mac)
    clearTimeout(this.#waking.get(mac))
    this.#waking.delete(mac)
    const open = this.#openOn(mac)
    CONSOLE_LOG.info("a Mac is back; its conversations are read there again", { mac, heard, open: open.length })
    for (const conversation of open) {
      this.#copies.released(conversation)
      this.#sync(conversation, true)
    }
  }

  /**
   * A Mac a call found off though its list doesn't say it's quiet (Mako closed there, its connection just gone): asked
   * every `ASLEEP_MS` with the smallest read there is while one of its conversations is open, and read live once it answers.
   */
  #watchForWaking(mac: string): void {
    if (document.visibilityState !== "visible" || this.#waking.has(mac)) return
    this.#waking.set(mac, setTimeout(async () => {
      this.#waking.delete(mac)
      if (document.visibilityState !== "visible") return
      const asked = this.#openOn(mac)[0]
      if (!asked || accountListStore.get().quiet.has(mac)) return void this.#asleep.delete(mac)
      try {
        await this.call(asked, "mako:live-state", [asked])
      } catch (error) {
        if (!(error instanceof OwnerUnavailableError)) return
        this.#asleep.set(mac, Date.now() + ASLEEP_MS)
        this.#watchForWaking(mac)
        return
      }
      if (document.visibilityState === "visible") this.#back(mac, "a call it answered")
    }, ASLEEP_MS))
  }

  /** A conversation read from its copy changed in the account (a message waits, or one was taken back): read again if open. */
  #retold(conversation: string): void {
    if (acpStore.get().conversations[conversation]?.kind === "live" && [...this.#follows.values()].some((follow) => follow.conversations.has(conversation))) this.#sync(conversation, true)
  }

  /**
   * A call about a deliberate Apex the account lists, by its Thread: asked of the device that keeps it, as the phone's
   * digest asks it (only what a device may ask another of an Apex: `APEX_CALLS`). Its
   * device quiet, its plan is read from the list and nothing else reaches it, said as a refusal the Overview never
   * offers to make, since it draws those lines to read only.
   */
  async #apexCall(channel: string, args: readonly unknown[]): Promise<Json | undefined> {
    const thread = ApexCallSchema.safeParse(args).data?.[0]
    const listed = thread ? webApexesStore.get().listed[thread] : undefined
    if (!thread || !listed) throw new Error("That isn't offered in the browser.")
    if (listed.quietSince || this.#isOff(listed.deviceId)) {
      if (channel === "mako:apex-plan-read") {
        const text = webPlanOf(webApexesStore.get(), thread) ?? ""
        return { text, chars: text.length }
      }
      if (channel === "mako:apex-seen") return undefined
      return { refused: "unavailable", why: "Its Mac is off; this is what it said last." }
    }
    const reads = channel === "mako:apex-plan-read" || channel === "mako:apex-seen"
    const answer = await macCall<Json | undefined>(this.#gateway, this.#deviceId, listed.deviceId, channel, args, { passive: reads })
    const reading = PlanReadingSchema.safeParse(answer)
    if (channel !== "mako:apex-seen" && reading.success) heardWebPlan(thread, reading.data.text)
    return answer
  }

  /** The Mac each Apex this page made is on, by its Thread, until the account lists it there. */
  readonly #madeOn = new Map<string, string>()

  /** New Apex and Promote folder to Apex: made on the Mac that runs Threads in its folder, as the phone's form makes one. */
  async #makeApex(args: readonly unknown[]): Promise<Json | undefined> {
    const folder = ApexFolderSchema.safeParse(args[0]).data?.cwd
    const { rows, quiet } = accountListStore.get()
    const mac = folder ? macOfFolder(rows, quiet, folder) : undefined
    if (!mac) return { refused: "unavailable", why: "None of your Macs runs a Thread in that folder." }
    if (this.#isOff(mac)) return { refused: "unavailable", why: "The Mac that has that folder is off; make it once it's back." }
    const made = await macCall<Json | undefined>(this.#gateway, this.#deviceId, mac, "mako:apex-create", args)
    const thread = ApexMadeSchema.safeParse(made).data?.thread
    if (thread) this.#madeOn.set(thread, mac)
    return made
  }

  /** Move into Apex and Back to a Thread, asked of the Mac that keeps the Apex its first argument names. */
  async #apexOwnCall(channel: string, args: readonly unknown[]): Promise<Json | undefined> {
    const thread = NamedFirstSchema.safeParse(args[0]).data
    const row = thread ? accountListStore.get().rows.find((each) => each.thread === thread && each.runsOn.kind === "device") : undefined
    const mac = thread ? (this.#madeOn.get(thread) ?? webApexesStore.get().listed[thread]?.deviceId ?? (row?.runsOn.kind === "device" ? row.runsOn.deviceId : undefined)) : undefined
    if (!mac) throw new Error("That isn't offered in the browser.")
    if (this.#isOff(mac)) return { refused: "unavailable", why: "Its Mac is off; try again once it's back." }
    return macCall<Json | undefined>(this.#gateway, this.#deviceId, mac, channel, args)
  }

  /**
   * "Part of <Apex>" and an Apex's latest work elsewhere, asked of the Mac that lists the Thread named first: its host
   * judges, files and takes back what it holds. A Thread on a quiet Mac or in the cloud offers nothing, as a Mac with no
   * utility model offers nothing: the answer a host gives when it has none to give.
   */
  async #belongingCall(channel: string, args: readonly unknown[]): Promise<Json | undefined> {
    const thread = ApexCallSchema.safeParse(args).data?.[0]
    const row = thread ? accountListStore.get().rows.find((each) => each.thread === thread && each.runsOn.kind === "device") : undefined
    const mac = row?.runsOn.kind === "device" ? row.runsOn.deviceId : undefined
    const none = channel === BELONGING_CALLS.elsewhere ? [] : channel === BELONGING_CALLS.belongs ? null : channel === BELONGING_CALLS.dismiss ? undefined : { refused: "unavailable", why: "Its Mac is off; try again once it's back." }
    if (!mac || this.#isOff(mac)) return none
    return macCall<Json | undefined>(this.#gateway, this.#deviceId, mac, channel, args, { passive: channel === BELONGING_CALLS.belongs || channel === BELONGING_CALLS.elsewhere })
  }

  /** The conversation each repository's rows were last read through: an opened pull request is asked of that owner. */
  readonly #boardOwners = new Map<string, string>()

  /**
   * Projects' pull requests from the browser: each project folder is asked of the computer that runs a conversation
   * filed under it, those of one owner in one call, and the answers merged. A project whose computer doesn't answer
   * is left out of this reading; the next one asks again.
   */
  async #board(args: readonly unknown[]): Promise<Json> {
    const request = BoardRequestSchema.parse(args[0])
    const byOwner = new Map<string, string[]>()
    for (const folder of request.folders) {
      const row = accountListStore.get().rows.find((each) => (each.project?.folder ?? each.folder) === folder && this.#row(each.conversation))
      if (row) byOwner.set(row.conversation, [...(byOwner.get(row.conversation) ?? []), folder])
    }
    const answers = await Promise.all([...byOwner].map(async ([conversation, folders]) => {
      const answer = BoardAnswerSchema.safeParse(await this.#answerFor(conversation, "mako:project-board", [{ ...request, folders }]).catch(() => undefined))
      if (!answer.success) return undefined
      for (const key of Object.keys(answer.data.repositories)) this.#boardOwners.set(key, conversation)
      return answer.data
    }))
    const projects: Json[] = []
    const repositories: Record<string, Json> = {}
    const pulls: Json[] = []
    const issues: Json[] = []
    let viewer: string | undefined
    for (const answer of answers) {
      if (!answer) continue
      projects.push(...answer.projects)
      Object.assign(repositories, answer.repositories)
      pulls.push(...answer.pulls)
      issues.push(...answer.issues)
      viewer ??= answer.viewer
    }
    return { kind: request.kind, projects, repositories, pulls, issues, ...(viewer && { viewer }) }
  }

  /** One pull request or issue a board listed, asked of the device whose board listed its repository. */
  async #boardPull(channel: "mako:board-pull" | "mako:board-issue", args: readonly unknown[]): Promise<Json | CopyAnswer | null | undefined> {
    const request = BoardPullSchema.parse(args[0])
    const owner = this.#boardOwners.get(request.repository.toLowerCase())
    if (!owner) throw new Error("Open the list this is in first.")
    return this.#answerFor(owner, channel, [request])
  }

  /**
   * One host call to the conversation's owner: a cloud Thread's machine, or another device's runtime. A Session its
   * owner's harness keeps that Mako there hasn't opened (a terminal's, `capture`) is opened there first, as the
   * conversation the list named, once, as a Mac's window does (`CloudConversations.#captureListed`).
   */
  async call(conversation: string, channel: string, args: readonly unknown[], expected?: ListedSession): Promise<Json | undefined> {
    const row = this.#row(conversation)
    if (!row) throw new Error("This conversation isn't in your account's list any more.")
    // Conversation IDs can repeat on different devices. Refuse before even capturing a terminal Session.
    const verify = () => {
      if (expected && (row !== expected || this.#row(conversation) !== expected ||
          accountListStore.get().rows.some(other => other !== expected && other.conversation === conversation)))
        throw new Error("This Thread changed. Open it from the current list and try again.")
    }
    verify()
    const capture = row.capture?.path
    if (capture && channel !== "mako:live-capture") {
      let captured = this.#captures.get(conversation)
      if (!captured) {
        captured = this.call(conversation, "mako:live-capture", [conversation, capture])
        this.#captures.set(conversation, captured)
        // One that failed (its device asleep, say) is asked again by the next call.
        captured.catch(() => this.#captures.delete(conversation))
      }
      await captured
      verify()
    }
    const owner = listedOwner(row)
    const actor: Actor = { kind: "client", client: "web", deviceId: this.#deviceId }
    const target = owner.kind === "cloud" ? { threadId: owner.threadId } : { runtimeId: owner.runtimeId }
    // What each call met is kept by the place it went to, for the diagnosis to say which hop failed.
    const place = owner.kind === "cloud" ? threadPlace(owner.threadId) : macPlace(owner.deviceId)
    const log = reachLog(place)
    const send = gatewayHostCalls(this.#gateway.session, { ...target, actor, history: true, log }).call(channel, args)
    const value = await sendWithRepeats(channel, send, { conversationId: conversation, ...(owner.kind === "cloud" ? { threadId: owner.threadId } : { runtime: owner.runtimeId }), log })
    answered(place)
    return decodeRuntimeValue(value)
  }

  /**
   * Archives a Session another device runs, by asking that device, as a Mac's window does
   * (`CloudConversations.archiveOnOwner`): its archive is its owner's word, and every device's list drops it once its
   * owner does. Throws, saying so, while its device is off.
   */
  async archiveOnOwner(conversation: string): Promise<void> {
    await whileBusy(this.call(conversation, "mako:thread-archive", [{ id: crypto.randomUUID(), target: { kind: "live", id: conversation }, archived: true }]))
  }

  #currentRoot(root: ListedSession, current: ListedSession | undefined): boolean {
    const list = accountListStore.get()
    return !this.#stopped && list.accountId === this.#account && list.phase !== "signed-out" &&
      current?.conversation === root.conversation && current.thread === root.thread && current.session === root.session && current.generation === root.generation &&
      sameRunsOn(current.runsOn, root.runsOn) && list.rows.filter(row => row.conversation === root.conversation).length === 1
  }

  /** A device lists its local Fins inside its own row. Ask that owner about each edge before opening the leaf. */
  async resolveFin(root: WebSession, path: readonly string[], signal: AbortSignal): Promise<WebSession> {
    const changed = () => new Error("This Fin is no longer available here.")
    if (!path.length || path.length > FIN_PATH_LIMIT || path.some(id => !FinThreadSchema.safeParse(id).success) || new Set([root.row.thread, ...path]).size !== path.length + 1) throw changed()
    const current = () => {
      signal.throwIfAborted()
      if (!this.#currentRoot(root.row, this.#row(root.row.conversation))) throw changed()
    }
    const journals = new Set([root.row.conversation])
    let parent = root
    for (const thread of path) {
      current()
      const value = await this.call(root.row.conversation, "mako:live-fin", [parent.row.conversation, thread])
      current()
      const address = FinAddress.safeParse(value).data
      if (!address || address.parent.thread !== parent.row.thread || address.parent.session !== parent.row.session ||
          address.agent.child.thread !== thread || journals.has(address.agent.child.conversation) || this.#row(address.agent.child.conversation) ||
          accountListStore.get().rows.some(row => row.thread === thread)) throw changed()
      journals.add(address.agent.child.conversation)
      parent = localFinSession(parent, address)
    }
    return { ...parent, finRoot: root.row }
  }

  /** A later enrollment or a move back to the same device gets a different cache key. */
  #placement(row: ListedSession): string {
    return JSON.stringify([this.#deviceId, listedOwner(row).stream, row.thread, row.session, row.generation])
  }

  /** A repeated conversation ID on two devices cannot identify a safe preview. */
  #pageOwner(conversation: string): string | undefined {
    const list = accountListStore.get()
    if (this.#stopped || list.accountId !== this.#account || list.phase === "signed-out") return
    const row = this.#row(conversation)
    if (!row || row.move || row.capture || (row.runsOn.kind === "device" && !list.devices.has(row.runsOn.deviceId))) return
    const owner = this.#placement(row)
    if (list.rows.some((other) => other.conversation === conversation && this.#placement(other) !== owner)) return
    return owner
  }

  stopKeeping(): void {
    this.#stopped = true
    this.#fins.clear()
    this.#stopKeeping()
    for (const timer of this.#keeping.values()) clearTimeout(timer)
    this.#keeping.clear()
  }

  /** A previous listing or peek can have the same journal ID. Retire its reads before admitting the new owner. */
  #prepareFin(session: WebSession): "keep" | "relisted" | "refused" {
    const { row, owner, finRoot } = session
    const id = row.conversation
    const previous = acpStore.get().conversations[id]
    if (!finRoot && !(previous?.kind === "live" && previous.parent && !previous.accountListed)) return "keep"
    const root = finRoot ?? row
    if (!this.#currentRoot(root, this.#row(root.conversation)) || !sameRunsOn(root.runsOn, row.runsOn) ||
        listedOwner(row).stream !== owner.stream || (finRoot && (this.#row(id) || accountListStore.get().rows.some(other => other.thread === row.thread))))
      return "refused"
    if (!previous) return "keep"
    if (previous.kind !== "live" || previous.threadId !== row.thread || previous.sessionId !== row.session ||
        previous.harness !== row.harness) return "refused"
    const warm = this.#warmFins.get(previous)
    if (finRoot && warm && sameRunsOn(warm.runsOn, row.runsOn) && warm.generation === row.generation &&
        previous.parent?.thread === session.summary.parent?.thread) return "keep"

    // The browser's drafts and durable outbox live outside the transcript. Preserve local pending work too,
    // without carrying over the old owner's blocks, approvals, projection, revision or read refusal.
    closeLiveConversation(id, () => acpStore.batch(() => {
      forgetLive(id)
      listLive([session.summary])
      const listed = acpStore.get().conversations[id]
      if (listed?.kind === "live") replaceAcpConversation(id, {
        ...listed, draftKey: previous.draftKey, pendingPrompts: previous.pendingPrompts,
        queued: previous.queued, sending: previous.sending,
      })
    }))
    return "relisted"
  }

  /** A cached listing can paint a page but cannot authorize a connection. Recheck on wake, a gap or a move. */
  #watchReader({ row, owner, finRoot, machine }: WebSession): (() => void) | undefined {
    const { thread, session, generation, runsOn, conversation } = row
    if (runsOn.kind !== "device" || machine || finRoot) return
    const follow = this.#follows.get(owner.stream)
    if (!follow) return
    const { deviceId } = runsOn
    let release: (() => void) | undefined
    const update = () => {
      const list = accountListStore.get()
      const current = this.#row(conversation)
      const eligible = list.phase === "live" && list.devices.get(deviceId)?.kind === "desktop" &&
        !list.quiet.has(deviceId) && current && !current.move && !current.capture && this.#currentRoot(row, current)
      if (eligible) release ??= this.#gateway.readPeer({ runtimeId: `d-${deviceId}`, thread, session, generation, conversation })
      else if (release) {
        release()
        release = undefined
      }
    }
    // A reader with no owner number has to fetch its snapshot again when its stream moves.
    // Keep static pages on their first route. Let the first numbered update paint before starting ICE.
    let stop: (() => void) | undefined
    let paint: number | undefined
    const start = () => {
      follow.afterUpdate = undefined
      paint = requestAnimationFrame(() => {
        paint = requestAnimationFrame(() => {
          update()
          stop = accountListStore.subscribe(update)
        })
      })
    }
    follow.afterUpdate = start
    return () => {
      if (follow.afterUpdate === start) follow.afterUpdate = undefined
      if (paint !== undefined) cancelAnimationFrame(paint)
      stop?.()
      release?.()
    }
  }

  /**
   * Opens a Session on screen: listed as a window lists it, its owner's stream followed from now, its snapshot read
   * (the newest page; earlier ones by the page as the person scrolls), and made the active conversation, whose
   * transcript, approvals and composer the renderer draws. Returns how to let it go.
   */
  open(session: WebSession): () => void {
    const conversation = session.row.conversation
    const fin = session.finRoot && { root: session.finRoot, row: session.row }
    const prepared = this.#prepareFin(session)
    if (prepared === "refused") throw new Error("This Fin changed while opening.")
    if (fin) this.#fins.set(conversation, fin)
    threadsStore.set({ descriptors: webHarnessDescriptors() })
    if (prepared === "keep" && this.#lists(session)) listLive([session.summary])
    const stop = this.#hold(session.owner, conversation)
    const release = this.#watchReader(session)
    // What this page kept of it paints at once; the read that catches it up says "Syncing…" while it runs.
    acp.activate(personNow(), conversation, false)
    this.#sync(conversation, false)
    // Nothing held (a cold start): the page this browser kept on its last visit draws as soon as it's read from
    // storage, until the owner's answer replaces it.
    const held = acpStore.get().conversations[conversation]
    const owner = this.#placement(session.row)
    let closed = false
    if (!held?.hydrated && !held?.blocks.length && this.#pageOwner(conversation) === owner)
      void keptPage(this.#account, conversation, owner).then((page) => {
        if (fin && page && (page.sessionId !== fin.row.session || (page.parent && page.parent.thread !== session.summary.parent?.thread))) return
        if (page && !closed && this.#pageOwner(conversation) === owner) previewKeptPage(conversation, page)
      }, () => undefined)
    return () => {
      closed = true
      if (fin && this.#fins.get(conversation) === fin) {
        const current = acpStore.get().conversations[conversation]
        if (current?.kind === "live" && current.blocks.length && this.#row(conversation) === fin.row)
          this.#warmFins.set(current, fin.row)
        this.#fins.delete(conversation)
      }
      stop()
      release?.()
      if (acpStore.get().activeKey === conversation) acp.deactivate(personNow())
    }
  }

  // A list card can only answer after peek has loaded the conversation. Keep live recovery out of the list bundle.
  readonly answerLiveApproval = answerLiveApproval

  /**
   * Follows a Session that waits on the person without opening it: listed as `open` lists it, its owner's stream
   * followed and its newest page read once, quietly, so the phone's Needs you holds what it asks and answers it in place
   * (`needs-you.tsx`). It's never made the open conversation, and nothing is said while it reads. Returns how to let it go.
   */
  peek(session: WebSession): () => void {
    const conversation = session.row.conversation
    const prepared = this.#prepareFin(session)
    if (prepared === "refused") return () => undefined
    if (prepared === "keep") {
      if (!this.#lists(session)) return this.#hold(session.owner, conversation)
      threadsStore.set({ descriptors: webHarnessDescriptors() })
      listLive([session.summary])
    }
    const stop = this.#hold(session.owner, conversation)
    const held = acpStore.get().conversations[conversation]
    if (held?.kind !== "live" || !held.hydrated) this.#sync(conversation, true)
    return stop
  }

  /**
   * Whether `open` or `peek` lists a Session's row. One held already (open on screen, as a phone's list stays under its
   * open Thread, or read for a card) is read from its stream: listed again, its asks would go and its model with them,
   * the row carrying neither, until a read of its owner answered, never while its Mac sleeps. Only its Mac going quiet
   * or coming back, which the stream can't say, lists it again, as the desk's list does (`listingChanges`).
   */
  #lists(session: WebSession): boolean {
    const conversation = session.row.conversation
    if (!this.#held.has(conversation)) return true
    const held = acpStore.get().conversations[conversation]
    return held?.kind !== "live" || held.quietSince !== session.summary.quietSince
  }

  /** Follows a conversation's owner for a Session open on screen or a card that reads it (`#held`). Returns how to let it go. */
  #hold(owner: ListedOwner, conversation: string): () => void {
    const stop = this.#follow(owner, conversation)
    this.#held.set(conversation, (this.#held.get(conversation) ?? 0) + 1)
    let letGo = false
    return () => {
      if (letGo) return
      letGo = true
      stop()
      const holds = (this.#held.get(conversation) ?? 1) - 1
      if (holds > 0) this.#held.set(conversation, holds)
      else this.#held.delete(conversation)
    }
  }

  /**
   * A file its owner read, as this browser can load it: the owner signed its media for its own windows
   * (`mako-file://asset/…`, each URL a capability for one file), and the gateway serves them to this person from an
   * address of their own for that owner's files (`POST /v1/previews` with `files`), through the owner's link.
   */
  async #readable(row: ListedSession, value: Json | undefined): Promise<Json | undefined> {
    const owner = listedOwner(row)
    const check = () => {
      const current = this.#row(row.conversation)
      if (accountListStore.get().accountId !== this.#account || !current || current.thread !== row.thread || current.session !== row.session || current.generation !== row.generation || !sameRunsOn(current.runsOn, row.runsOn))
        throw new Error("This Thread changed. Open it from the current list and try again.")
    }
    check()
    const read = SignedFileSchema.safeParse(value)
    if (!read.success) return value
    const signed = [read.data.previewUrl, read.data.posterUrl, read.data.thumbnailUrl].some((url) => url?.startsWith(SIGNED_FILES))
    if (!signed) return value
    const origin = await this.#filesOrigin(owner)
    check()
    const rewrite = (url: string | undefined) => (url?.startsWith(SIGNED_FILES) ? `${origin}file/asset/${url.slice(SIGNED_FILES.length)}` : url)
    // SAFETY: the same file the owner answered, its signed URLs only changed to where this browser reaches them.
    return { ...(value as Record<string, Json>), ...Object.fromEntries((["previewUrl", "posterUrl", "thumbnailUrl"] as const).flatMap((key) => (read.data[key] ? [[key, rewrite(read.data[key])!]] : []))) }
  }

  /** The address the gateway serves an owner's signed files from, asked once and kept a while: it lasts while it's used. */
  #filesOrigin(owner: ListedOwner): Promise<string> {
    const key = owner.kind === "cloud" ? `t:${owner.threadId}` : `d:${owner.deviceId}`
    return this.#files.get(key, async () => {
      const target = owner.kind === "cloud" ? { threadId: owner.threadId } : { deviceId: owner.deviceId }
      return FileGrantSchema.parse(await this.#gateway.rest("POST", "/v1/previews", { ...target, files: true }))
    })
  }

  /**
   * Follows a conversation's owner without opening it: what a move's card in its place reads, the move's steps as its
   * owner sends them to whoever watches it. Returns how to let it go.
   */
  followSteps(session: WebSession): () => void {
    return this.#follow(session.owner, session.row.conversation)
  }

  /**
   * Follows a Mac for one conversation it doesn't run now: a Thread it brings back from the cloud, whose steps it
   * sends to whoever watches that conversation there. Returns how to let it go.
   */
  followMac(deviceId: string, conversation: string): () => void {
    const runtimeId = `d-${deviceId}`
    return this.#follow({ kind: "device", deviceId, runtimeId, stream: sessionStream(runtimeId, conversation) }, conversation)
  }

  /**
   * Follows an owner's stream for one conversation's batches; the stream is shared by every open conversation on it, and
   * a conversation by everyone who follows it (an open Session and a move's strip above it): it's let go with the last.
   */
  #follow(owner: ListedOwner, conversation: string): () => void {
    let follow = this.#follows.get(owner.stream)
    if (!follow) {
      follow = { conversations: new Set(), holds: new Map(), stopped: false }
      this.#follows.set(owner.stream, follow)
      void this.#run(owner, follow)
    }
    follow.conversations.add(conversation)
    follow.holds.set(conversation, (follow.holds.get(conversation) ?? 0) + 1)
    const held = follow
    let letGo = false
    return () => {
      if (letGo) return
      letGo = true
      const holds = (held.holds.get(conversation) ?? 1) - 1
      if (holds > 0) return void held.holds.set(conversation, holds)
      held.holds.delete(conversation)
      held.conversations.delete(conversation)
      if (held.conversations.size) return
      held.stopped = true
      held.subscription?.close()
      this.#follows.delete(owner.stream)
    }
  }

  /**
   * Follows one owner's stream until it's let go. A cloud Thread's stream is its log: followed from its head the first
   * time (the snapshot covers what came before), and after the last event heard each time after. A device's conversation
   * streams while watched, and its gateway keeps the last few: followed again after the last update heard, a number
   * skipped is asked for again from there, and one too old to have is read again as a snapshot. A stream that ends is
   * followed again at once, then with a backoff (`followAgainInMs`) until its link is heard while it's open (`heardOn`) or
   * a frame applies; one whose route moved (`RouteMovedError`) is followed again at once, which is no failure. One silent
   * while its conversation is at work has its connection asked whether it's alive, so a stalled link is replaced in seconds.
   */
  async #run(owner: ListedOwner, follow: Follow): Promise<void> {
    let failures = 0
    let gapsInRow = 0
    let first = true
    const cursor = new StreamCursor(owner.kind === "cloud" ? "log" : "live")
    const readings = webSync.follow(owner.stream, this.#labelOf(follow.conversations))
    let probedAt: number | undefined
    while (!follow.stopped) {
      let moved = false
      try {
        const resumes = owner.kind === "cloud" ? cursor.last !== undefined : cursor.numbered
        // A device's stream resumes on the route it's taken from its place there; the desk drops what it heard already.
        const subscription = this.#gateway.session.subscribe({ stream: owner.stream, after: owner.kind === "cloud" ? (cursor.last ?? Number.MAX_SAFE_INTEGER) : cursor.resumeAfter() },
          owner.kind === "cloud" ? undefined : cursor.places())
        follow.subscription = subscription
        if (!first) this.#appsReconnected?.(this.#appOwner(owner))
        // Followed again where the stream can't be picked up (nothing heard yet, or a gateway that keeps nothing): what
        // went by meanwhile is read as a snapshot.
        if (!first && !resumes) for (const conversation of follow.conversations) this.#sync(conversation, true)
        first = false
        let gap = false
        // Opened, its link is sound once anything more comes on it while it's still open: its backoff starts over then.
        // Opening alone says only that the route is up, not that it stays up; a frame applied says it too.
        let hearing: (() => void) | undefined
        try {
          while (!gap) {
            let frame
            try {
              frame = await subscription.next(this.#working(follow.conversations) ? SILENT_WHILE_WORKING_MS : undefined)
            } catch (error) {
              if (!(error instanceof NothingArrivedError)) throw error
              this.#gateway.session.probe(owner.stream, PROBE_ANSWER_MS)
              readings.probe()
              probedAt = Date.now()
              continue
            }
            const verdict = cursor.heard({ seq: frame.seq, text: frame.event.text, ...frame.ephemeral && { ephemeral: true }, ...frame.n !== undefined && { n: frame.n } })
            if (verdict.kind === "notice" || verdict.kind === "reread") hearing ??= this.#gateway.session.heardOn?.(owner.stream, () => {
              failures = 0
            })
            // Passing state (steps and app hints): applied as it comes, moving no cursor and counting as no update.
            if (verdict.kind === "ephemeral") {
              this.#heard(frame.event.text, follow.conversations, owner)
              continue
            }
            if (verdict.kind === "notice" || verdict.kind === "duplicate") continue
            if (verdict.kind === "reread") {
              readings.reread()
              this.#appsReconnected?.(this.#appOwner(owner))
              for (const conversation of follow.conversations) this.#sync(conversation, true)
              continue
            }
            if (verdict.kind === "gap") {
              readings.gap()
              readings.followedAgain("gap")
              gap = true
              continue
            }
            failures = 0
            gapsInRow = 0
            // A Mac's update is the Mac answering, live: one streaming a turn isn't said to be unreachable. (A cloud Thread's
            // stream is its log, which a sleeping machine's past still fills.)
            if (owner.kind === "device") answered(macPlace(owner.deviceId))
            const heard = this.#heard(frame.event.text, follow.conversations, owner)
            readings.heard(heard?.emittedAt, heard?.compact)
            if (frame.n !== undefined && cursor.numbered) follow.afterUpdate?.()
          }
        } finally {
          hearing?.()
        }
        // A number skipped: asked for again at once after the last one heard. Gap after gap is a stream that fails.
        if (++gapsInRow <= 3) continue
      } catch (error) {
        if (follow.stopped) return
        // Its route moved (a device's direct route came up, went down or changed): followed again on the new one at once.
        if (error instanceof RouteMovedError) {
          readings.followedAgain("moved")
          moved = true
        } else {
          readings.followedAgain(!(error instanceof LinkClosedError) ? "failed" : probedAt !== undefined && Date.now() - probedAt < PROBE_ANSWER_MS * 2 ? "silent" : "closed")
          CONSOLE_LOG.warn("a conversation's stream ended; following it again", { stream: owner.stream, error: error instanceof Error ? error.message : String(error) })
        }
        probedAt = undefined
      }
      await this.#wait(moved ? followAgainInMs(0) : followAgainInMs(failures++))
    }
  }

  /** A backoff before following again, which a return (`wake`) ends at once. */
  #wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.#waits.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.#waits.add(done)
    })
  }

  /**
   * Reads a conversation again from its owner, saying "Syncing…" while it's the one open: what's on screen stays as
   * it is meanwhile, never a skeleton. `quiet`: a failure isn't said, as for a read that only catches up.
   */
  #sync(conversation: string, quiet: boolean): void {
    if (acpStore.get().activeKey === conversation) syncingStore.set({ conversation })
    void hydrateLive(conversation, quiet).finally(() => {
      if (syncingStore.get().conversation === conversation) syncingStore.set({ conversation: undefined })
    })
  }

  /** Back after a while away: the open conversation is read again, as what it shows may be minutes old. */
  resync(): void {
    const open = acpStore.get().activeKey
    if (open && [...this.#follows.values()].some((follow) => follow.conversations.has(open))) this.#sync(open, true)
  }

  /**
   * The page went out of view: every transcript but the open one, and any at work or waiting on the person, goes back
   * to its listing, read again when it's opened. A hidden page that holds less is the last iOS ends for memory.
   */
  releaseHidden(): void {
    for (const timer of this.#waking.values()) clearTimeout(timer)
    this.#waking.clear()
    const { activeKey, conversations } = acpStore.get()
    for (const conversation of Object.values(conversations)) {
      if (conversation.kind !== "live" || !conversation.hydrated || conversation.key === activeKey) continue
      if (conversation.session.status === "running" || conversation.session.status === "starting" || conversation.permission || conversation.sending || conversation.pendingPrompts?.length) continue
      unloadLive(conversation.key)
    }
  }

  /** What Diagnostics calls a followed stream: its open conversation's title, when it has one. */
  #labelOf(conversations: ReadonlySet<string>): string | undefined {
    const held = acpStore.get().conversations
    for (const conversation of conversations) {
      const conversationState = held[conversation]
      if (conversationState?.kind === "live" && conversationState.session.title) return conversationState.session.title
    }
    return undefined
  }

  /** Whether one of a stream's open conversations is at work, so silence on it may be a stalled link. */
  #working(conversations: ReadonlySet<string>): boolean {
    const held = acpStore.get().conversations
    return [...conversations].some((conversation) => {
      const conversationState = held[conversation]
      return conversationState?.kind === "live" && conversationState.session.status === "running"
    })
  }

  /**
   * One line of an owner's stream: a batch of an open conversation goes to the renderer's live state. Returns when its
   * owner emitted it, for a traced batch, and logs its trace.
   */
  #appOwner(owner: ListedOwner): Owner { return owner.kind === "cloud" ? { kind: "cloud", threadId: owner.threadId } : { kind: "mac", deviceId: owner.deviceId } }

  #heard(line: string, open: ReadonlySet<string>, owner: ListedOwner): { emittedAt?: number; compact: boolean } | undefined {
    const head = readEventLine(line)
    if (!head || head.channel !== "event" || !head.conversation || !open.has(head.conversation)) return undefined
    if (head.type === "conversation-app-hint") {
      const hint = RemoteAppHintSchema.safeParse(JSON.parse(head.payload))
      if (hint.success && hint.data.conversationId === head.conversation) this.#appHint?.(this.#appOwner(owner), hint.data)
      return undefined
    }
    if (head.type === "thread-move-step" || head.type === "thread-return-step") {
      this.#moveStep(head.conversation, head.payload)
      return undefined
    }
    if (head.type === "tool-steps") {
      const event = ToolStepsEventSchema.safeParse(JSON.parse(head.payload)).data
      if (event) toolStepped(head.conversation, event.steps)
      return undefined
    }
    if (head.type !== "live-batch") return undefined
    const fin = this.#fins.get(head.conversation)
    if (fin && (listedOwner(fin.row).stream !== owner.stream || !this.#row(head.conversation))) return undefined
    // SAFETY: the owner's host encoded this line from its own `live-batch` event, as its windows read it: whole, or in
    // the compact live form this browser said it reads.
    const event = JSON.parse(head.payload) as { type: "live-batch"; batch: HeardLiveBatch }
    applyLiveBatch(event.batch)
    // SAFETY: as a desk window hears it from a host it said it reads the compact form to (`HostEvent`'s `live-batch`).
    const told = event as Extract<HostEvent, { type: "live-batch" }>
    for (const listener of this.#listeners) listener(told)
    if (event.batch.trace) CONSOLE_LOG.info("traced update heard", { trace: event.batch.trace, conversation: head.conversation, ...(event.batch.emittedAt !== undefined && { lagMs: Date.now() - event.batch.emittedAt }) })
    if (event.batch.trace && event.batch.emittedAt !== undefined) liveLag(event.batch.emittedAt, (event.batch.requests?.length ?? 0) > 0, isCompactBatch(event.batch))
    return { ...(event.batch.emittedAt !== undefined && { emittedAt: event.batch.emittedAt }), compact: isCompactBatch(event.batch) }
  }

  /** A move's step, as its owner sent it: the Thread's card follows it (`moves.ts`). */
  #moveStep(conversation: string, payload: string): void {
    const event = MoveStepEventSchema.safeParse(JSON.parse(payload)).data
    if (!event) return
    const row = this.#row(conversation)
    const deviceId = row?.runsOn.kind === "device" ? row.runsOn.deviceId : undefined
    const name = deviceId ? accountListStore.get().devices.get(deviceId)?.name : undefined
    stepHeard({
      conversation,
      move: event.move,
      way: event.type === "thread-move-step" ? "cloud" : "device",
      // SAFETY: the owner's host encoded this step from its own event, as its windows read it.
      step: event.step as ThreadMoveStep | ThreadReturnStep,
      thread: row?.thread,
      mac: deviceId ? { deviceId, name: name ?? "its Mac" } : undefined,
      listed: row?.move,
    })
  }

  /** After a sleep, a return or a network change: every followed stream that went quiet is followed again at once. */
  wake(): void {
    if (document.visibilityState === "visible") for (const mac of this.#asleep.keys()) this.#watchForWaking(mac)
    this.#gateway.wake()
    for (const done of this.#waits) done()
  }
}

/**
 * A traced update heard in view: how long after its owner emitted it, and when the next frame after it was applied
 * painted (`web.live-lag`). The owner traces a few a second at most; the probe keeps a few a minute.
 */
function liveLag(emittedAt: number, prompt: boolean, compact: boolean): void {
  if (document.visibilityState !== "visible") return
  const heardMs = Math.max(0, Date.now() - emittedAt)
  requestAnimationFrame(() => requestAnimationFrame(() => note("web.live-lag", { heardMs, paintedMs: Math.max(heardMs, Date.now() - emittedAt), prompt, compact })))
}
