import { ApiRunContinueSchema, ApiRunStartSchema, apiRunLog, type ApiRunBound, type ApiRunContinue, type ApiRunContinued, type ApiRunStart, type ApiRunStarted } from "@mako/protocol/device-runs"
import type { AccessTier } from "../contracts/access.js"
import type { LiveStartOptions } from "../contracts/live-conversations.js"
import type { PlaceCheckout } from "../contracts/place-checkout.js"
import type { AutomationStartInput } from "../workspaces/index.js"
import { hostLog } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import type { JsonValue } from "../contracts/json.js"

/**
 * A public API run on this device (`mako:api-run-start`), asked by the account as the key that started it. The account
 * has checked the key may name this device and that its person turned on "Accept API runs"; this host checks its own
 * record again before it starts anything. The run works in a worktree of this device's checkout of the repository,
 * never in the person's own checkout, with its harness, model and mode settled as an automation's run here settles
 * them (`planAutomationStart`) at the access its key allows. Its Thread is bound to its key before its harness starts
 * (`LiveStartOptions.apiRun`), so no Fin of its tree goes anywhere its key doesn't allow.
 *
 * Its tree's live batches go into the run's log in the account (`RunLogs`), kept for its conversation before its
 * harness starts and for its Thread once that's placed, so its events and replies are read as a cloud run's are. The
 * answer names that log (`log`), which the account reads from then on.
 *
 * A repeat (an answer lost on the way back, the account asking again under the same conversation) answers the run
 * that started, never starting another or making a second worktree.
 */

export interface ApiRunStartPorts {
  /** This device as the account lists it: its name, and whether its person turned on "Accept API runs" for it. */
  self(): Promise<{ name: string; apiRuns: boolean } | undefined>
  /** This device's checkout of a project's remote, found or cloned (`PlacedCheckouts`, as `mako:place-checkout`). */
  checkout(remote: string): Promise<PlaceCheckout>
  plan(input: AutomationStartInput): Promise<{ harness: string; options: LiveStartOptions; access: AccessTier }>
  /** `mako:live-start`. */
  start(harness: string, folder: string, options: LiveStartOptions): Promise<void>
  /** The conversation as it runs here, if it does; its access once its harness's modes say it. */
  running(conversationId: string): { harness: string; modeId: string; access?: AccessTier; folder: string } | undefined
  /** The Thread-store Thread the conversation is in. */
  thread(conversationId: string): string | undefined
  /** Binds a Thread to its run's key (`ThreadStore.keepApiRun`); the first binding stands. */
  bind(thread: string, bound: ApiRunBound): void
  /** Keeps a turn's binding (`ThreadStore.keepApiRun` under `turnKey`): the first stands. */
  bindTurn(request: string, bound: ApiRunBound): void
  /** `mako:live-prompt`: a turn of the conversation, queued after any under way. */
  prompt(conversationId: string, requestId: string, text: string): Promise<void>
  /** Whether the conversation has the request already (a repeat of a continuation). */
  asked(conversationId: string, requestId: string): boolean
  /** Where its tree's batches go (`RunLogs`); without it (a fixture desk), the run writes no log and says none. */
  logs?: { open(log: string, conversation: string): Promise<void>; placed(log: string, thread: string): Promise<void> }
}

/**
 * What binds a Thread's tree to a public API run's key: the binding of the Thread or of the nearest of its leads, here
 * or the Apex on another device a Fin placed here came from (`ThreadStore.apiRun`). Undefined for a tree that's the
 * person's own, which their consent on each place governs.
 */
export function boundTreeOf(store: { apiRun(thread: string): ApiRunBound | undefined; ancestors(thread: string): string[] }, thread: string): ApiRunBound | undefined {
  for (const each of [thread, ...store.ancestors(thread)]) {
    const bound = store.apiRun(each)
    if (bound) return bound
  }
  return undefined
}

/**
 * Where a turn a key asked of one of the person's own Threads keeps its binding (`mako:api-run-continue`): by its
 * request, so that turn alone, while it runs, is held to the key (`FinCallers.bindingOf`), never the Thread's other turns.
 */
export const turnKey = (request: string): string => `turn:${request}`

/** How long a start waits for its conversation to be listed here once `live-start` answered. */
const OPEN_WAIT_MS = 15_000

/** What doesn't accept API runs says, with the one action that changes it. */
export const notAccepting = (name: string) => `${name} doesn't accept API runs: turn on Accept API runs for it in Settings › Devices.`

export class ApiRunStarts {
  readonly #ports: ApiRunStartPorts
  /** Starts under way, by conversation: a repeat that arrives meanwhile waits on the first. */
  readonly #starting = new Map<string, Promise<ApiRunStarted>>()

  constructor(ports: ApiRunStartPorts) {
    this.#ports = ports
  }

  async start(launch: ApiRunStart): Promise<ApiRunStarted> {
    const under = this.#starting.get(launch.conversationId)
    if (under) return under
    const work = this.#start(launch).finally(() => this.#starting.delete(launch.conversationId))
    this.#starting.set(launch.conversationId, work)
    return work
  }

  /**
   * One turn of one of the person's own Threads here, asked by a key (`mako:api-run-continue`): only while this device
   * accepts API runs. Its binding is kept by the turn's request before the turn is queued, so what that turn starts
   * lands only where the key allows; the Thread, and its Fins from before, stay the person's. The turn's batches go into
   * the run's log, named from the conversation as the account names it.
   */
  async continue(turn: ApiRunContinue): Promise<ApiRunContinued> {
    const ports = this.#ports
    const self = await ports.self().catch(() => undefined)
    if (!self?.apiRuns) throw new Error(notAccepting(self?.name ?? "This device"))
    const id = turn.conversationId
    const now = ports.running(id)
    const thread = ports.thread(id)
    if (!now || !thread) throw new Error("That Thread's conversation isn't on this device.")
    const log = apiRunLog(id)
    await ports.logs?.open(log, id)
    ports.bindTurn(turn.requestId, turn.bound)
    if (!ports.asked(id, turn.requestId)) {
      await ports.prompt(id, turn.requestId, turn.text)
      hostLog("api-runs", "a key continued one of the person's Threads here", { conversation: id, request: turn.requestId, key: turn.bound.key })
    }
    return { thread, harness: now.harness, ...(ports.logs && { log }) }
  }

  async #start(launch: ApiRunStart): Promise<ApiRunStarted> {
    const ports = this.#ports
    const self = await ports.self().catch(() => undefined)
    if (!self?.apiRuns) throw new Error(notAccepting(self?.name ?? "This device"))
    const id = launch.conversationId
    const log = apiRunLog(id)
    // Kept before its harness starts, so the run's first batch goes into its log.
    await ports.logs?.open(log, id)
    let planned: { harness: string; options: LiveStartOptions; access: AccessTier } | undefined
    if (!ports.running(id)) {
      const checkout = await ports.checkout(launch.remote)
      if ("refused" in checkout) throw new Error(checkout.refused)
      planned = await ports.plan({
        cwd: checkout.folder,
        start: { access: launch.access, ...(launch.harness && { harness: launch.harness }), ...(launch.model && { model: launch.model }), ...(launch.reasoning && { reasoning: launch.reasoning }) },
        title: launch.title,
        conversationId: id,
        requestId: launch.requestId,
        text: launch.text,
      })
      // Its own worktree, so the person's checkout is never what a key's run works in.
      await ports.start(planned.harness, checkout.folder, { ...planned.options, worktree: true, ...(launch.ref && { worktreeStart: { kind: "from", ref: launch.ref } }), apiRun: launch.bound })
      hostLog("api-runs", "an API run started here", { conversation: id, key: launch.bound.key, harness: planned.harness, access: planned.access })
    }
    // Listed once its start is under way, which may be a moment after `live-start` answers.
    let now = ports.running(id)
    let thread = ports.thread(id)
    for (const deadline = Date.now() + OPEN_WAIT_MS; (!now || !thread) && Date.now() < deadline; await new Promise((done) => setTimeout(done, 200))) {
      now = ports.running(id)
      thread = ports.thread(id)
    }
    if (!now || !thread) throw new Error("The API run's conversation didn't open here, so it didn't start.")
    // Kept on its start before its harness ran; a repeat keeps it again, in case that one's answer was all that was lost.
    ports.bind(thread, launch.bound)
    // Its Thread's other conversations (a harness switch's) and its Fins' write into the same log from now on.
    await ports.logs?.placed(log, thread)
    // Its harness's modes may not be read yet: the access its plan granted, or the run's own.
    return { harness: now.harness, modeId: now.modeId || (planned?.options.modeId ?? ""), access: now.access ?? planned?.access ?? launch.access, thread, folder: now.folder, ...(ports.logs && { log }) }
  }
}

/**
 * `mako:api-run-start`: the account's start of a public API run on this device, as its key; `mako:api-run-continue`: a
 * turn of one of the person's own Threads here, asked by a key that may continue them.
 */
export function declareApiRunMethods(methods: MethodTable, starts: ApiRunStarts): void {
  methods.handle("mako:api-run-start", (launch: JsonValue) => starts.start(ApiRunStartSchema.parse(launch)))
  methods.handle("mako:api-run-continue", (turn: JsonValue) => starts.continue(ApiRunContinueSchema.parse(turn)))
}
