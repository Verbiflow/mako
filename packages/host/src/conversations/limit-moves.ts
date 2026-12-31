import { signInPause } from "../contracts/sign-in-hold.js"
import type { LoginRecovery } from "../contracts/limit-policy.js"
import type { SessionSettings } from "@mako/sessions/settings"
import { checkoutSince } from "../base/checkout-since.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { AccessTier } from "../contracts/access.js"
import type { HarnessLimit } from "../contracts/account-usage.js"
import type { AgentsStartInput } from "../contracts/agent-tools.js"
import { childAccess, childMode, closedFinished, type AccountRoom, type FinBack, type LimitNotice, type LimitNoticeChoice, type LimitPlaces, type LimitWaitChoice, type LimitWaitUntil, type ThreadParent } from "../contracts/agents.js"
import { membershipLine } from "../contracts/children.js"
import { CONTINUED_ON, episodeId, limitNoticeLine, limitNoticeWords, movedWords, placeKey, sameReset, stepKey, type FallbackAccount, type FallbackStep, type FinMove, type MovedWords } from "../contracts/fin-fallback.js"
import type { LiveRequest } from "../contracts/live-conversations.js"
import type { NativeAgent } from "../contracts/native-agents.js"
import { finMovedText } from "../contracts/resume-account.js"
import type { Actor } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import type { Apex, Tuned } from "./queued-starts.js"
import type { AgentsDeps, Live } from "./agent-deps.js"
import { namedUuid } from "./cloud-moves.js"
import type { ThreadTarget } from "./continue-on.js"
import type { FinMoves, FinPlace } from "./fin-moves.js"
import { unsettled } from "./live-transfers.js"
import { treeEdges } from "./thread-tree.js"

/** What `LimitMoves` reads of the engine that owns the Fins it holds and moves (`Agents`). */
interface LimitMovesDeps {
  store(): ThreadStore | undefined
  live: Live
  now(): number
  /** Whether the engine stopped: a timer that fires after it does nothing. */
  stopped(): boolean
  /** This host's generation as a writer of reports and move claims (`Agents.generation`). */
  generation: number
  /** Where a Fin goes when its harness's account runs out; absent without the host's accounts. */
  moves: FinMoves | undefined
  continueOn: AgentsDeps["continueOn"]
  modes: AgentsDeps["modes"]
  harnessLabel: AgentsDeps["harnessLabel"]
  /** One more line for an Apex's next digest, said once (`LeadNews.movedNote`). */
  movedNote(apex: string, line: string): void
  /** A Fin's entry is read again (`FinRows.entryStale`): its limit notice changed. */
  entryStale(child: string): void
  local(conversation: string): boolean
  inTurn(conversation: string): boolean
  conversationOf(thread: string): string | undefined
  frontOf(thread: string, started: string): string | undefined
  rootOf(thread: string): string
  settingsOf(conversation: string): SessionSettings | undefined
  tierOfConversation(conversation: string): AccessTier | undefined
  tuningOf(apex: Apex, harness: string, input: Pick<AgentsStartInput, "cwd" | "model" | "reasoning" | "fast">): Promise<Tuned | { refused: string }>
  limitOf(harness: string): Promise<HarnessLimit | undefined>
  forget(thread: string): void
  childMoved(edge: ThreadParent, progressOnly: boolean): void
  asksMoved(edge: ThreadParent | undefined): void
}

/** A plan hold can move by a click or a standing approval. Only a click takes it back. */
export class LimitMoves {
  private readonly deps: LimitMovesDeps
  /** By root Thread, the limit its tree hit in the last moments, gathered into its one notice (`noteLimit`). */
  private readonly limits = new Map<string, LimitEpisode>()
  private readonly noticeEnds = new Map<string, NodeJS.Timeout>()
  /** Fins held for their reset this episode (`holdLimit`): on its notice once, however often their snapshot moves. */
  private readonly limitAsked = new Set<string>()
  /** The waits for a limit a move of this host is taking now (`limitMove`). */
  private readonly moving = new Set<string>()
  /** The person's Wait-menu presses this host answered, by id, with what each did (`waitUntil`): a repeat answers the same. */
  private readonly waitChoices = new Map<string, boolean>()

  constructor(deps: LimitMovesDeps) {
    this.deps = deps
  }

  private get moves(): FinMoves | undefined {
    return this.deps.moves
  }

  /** Whether a move of this host is taking a wait of `conversation` now. */
  movingIn(conversation: string): boolean {
    return [...this.moving].some((key) => key.startsWith(`${conversation}:`))
  }

  dispose(): void {
    for (const episode of this.limits.values()) clearTimeout(episode.timer)
    this.limits.clear()
    for (const timer of this.noticeEnds.values()) clearTimeout(timer)
    this.noticeEnds.clear()
  }

  /** The notice of a limit its tree hit, on the first Fin it touched, while it stands. */
  noticeOn(edge: ThreadParent): NonNullable<NativeAgent["child"]>["limitNotice"] {
    const root = this.deps.rootOf(edge.child)
    const notice = this.standingNotice(root)
    if (notice?.fin !== edge.child) return undefined
    const conversation = this.deps.conversationOf(root)
    const held = conversation ? this.noticeWaits(conversation, notice.id) : []
    const first = held.map(({ wait }) => wait.retry!).sort((a, b) => (a.until ?? a.at) - (b.until ?? b.at))[0]
    // Shown only while work waits on it: what moved or stopped is the transcript's line, which asks nothing of anyone.
    if (!first) return undefined
    // Under wait it holds quietly: its tree's row offers the click, and nothing asks for the person in Needs you.
    return { id: notice.id, line: notice.line, harness: notice.harness, ...(this.moves?.runOut() === "wait" && { quiet: true as const }),
      waiting: { count: held.length, at: first.until ?? first.at, resets: first.until !== undefined,
        version: namedUuid(held.map(({ edge, wait }) => `${edge.parent}:${edge.child}:${edge.op}:${edge.asked.access}:${wait.id}`).sort().join("|")) } }
  }

  /** Only current, local, Mako-owned usage waits in this exact tree episode. Closed/Stop/external work never joins. */
  private noticeWaits(conversation: string, id: string) {
    const placed = this.deps.store()?.journalPlacement(conversation)
    const root = placed && this.deps.rootOf(placed.thread)
    const notice = root && this.standingNotice(root)
    return notice && notice.id === id ? this.episodeWaits(conversation, root, notice) : []
  }

  /** The waits of tree `root`, placed in `conversation`, on `notice`'s harness and reset: said or still gathering. */
  private episodeWaits(conversation: string, root: string, notice: Pick<LimitNotice, "harness" | "until">) {
    const store = this.deps.store()
    if (!store || store.journalPlacement(conversation)?.thread !== root) return []
    return treeEdges(store.edges(), root).flatMap(edge => {
      const heldIn = this.deps.conversationOf(edge.child)
      if (!heldIn || !edge.asked.access || edge.closedAt !== undefined || (edge.run && !edge.run.ended) || this.deps.inTurn(heldIn)) return []
      if (this.deps.live.session(heldIn)?.harness !== notice.harness) return []
      // A wait whose words named no reset joins the episode its account's reading named one for.
      const wait = this.deps.live.held(heldIn)?.requests.find(request => waitsOnLimit(request) && (request.retry?.until === undefined || sameReset(request.retry.until, notice.until)))
      return wait ? [{ edge, conversation: heldIn, wait, mark: this.deps.live.stopMark(heldIn) }] : []
    })
  }

  /** A tree's notice until it's seen or its reset has passed: by then it's no news. */
  private standingNotice(root: string): LimitNotice | undefined {
    const notice = this.deps.store()?.limitNotice(root)
    return notice && (notice.until === undefined || notice.until > this.deps.now()) ? notice : undefined
  }

  /**
   * A Fin's request that waits out its account's usage limit (held with its `retry`: the continuation Mako made of a
   * turn the limit cut, or a message its harness refused) may have an approved move. Its tree's one notice
   * says when the reset is and offers the person's click to another account, model or harness (`holdLimit`). Never a
   * turn the person sent in its Thread, which is theirs.
   */
  limitMove(edge: ThreadParent, conversation: string, ended?: LiveRequest): void {
    if (!this.moves || !edge.asked.access || edge.closedAt !== undefined || (edge.run && !edge.run.ended)) return
    const requests = this.deps.live.held(conversation)?.requests ?? []
    const wait = requests.find((request) => waitsOnLimit(request) && (ended ? request.continues?.requestId === ended.id : request.continues === undefined))
    if (!wait || this.moving.has(wait.id)) return
    const origin = wait.continues ? requests.find((request) => request.id === wait.continues!.requestId) : wait
    if (!origin || origin.actor?.kind === "person") return
    this.holdLimit(edge, conversation, wait)
    if (origin.actor) this.automatic(conversation, wait, edge)
  }

  /**
   * A top-level Thread at a limit waits, whatever waits in it: the person's message, its Fins' digest or its own cut
   * turn. Its composer says when it goes and offers the person's click elsewhere (`limitPlaces`).
   * A finished turn clears what a move kept of the one before.
   */
  apexLimit(conversation: string, ended?: string): void {
    const requests = this.deps.live.held(conversation)?.requests
    const store = this.deps.store()
    if (!store || !requests) return
    const thread = store.journalPlacement(conversation)?.thread
    if (!thread || store.edges().of(thread)) return
    const wait = requests.find(waitsOnLimit)
    if (wait) return this.automatic(conversation, wait)
    if (ended && requests.find((request) => request.id === ended)?.status === "completed" && store.finTurn(thread)) store.clearFinTurn(thread)
  }

  private readonly considered = new WeakSet<NonNullable<LiveRequest["retry"]>>()
  private readonly deciding = new Map<string, string>()

  /** Only a single local plan hold can move. Landing releases queued work, so a second row needs a person. */
  private automatic(conversation: string, wait: LiveRequest, edge?: ThreadParent): void {
    const { live, moves } = this.deps
    const retry = wait.retry
    if (!moves || !retry || retry.limit !== "plan" || retry.chosen !== undefined || this.considered.has(retry)) return
    if (wait.nativeDelivery && wait.nativeDelivery.evidence.kind !== "not-accepted") return
    if (wait.editing || wait.ownerCheck || wait.signIn || wait.accountSwitch || wait.wake || wait.folder || wait.carried || (wait.continues && !wait.continues.auto)) return
    if (edge && (edge.origin !== "started" || edge.run || edge.remote || edge.placed || !edge.asked.access)) return
    const store = this.deps.store()
    const placed = store?.journalPlacement(conversation)
    const session = live.session(conversation)
    const snapshot = live.held(conversation)
    const binding = snapshot?.control?.activeBindingId
    if (!binding || !snapshot) return
    const settings = heldTuning(snapshot.requests, wait, binding)
    const model = settings?.model
    const tier = this.deps.tierOfConversation(conversation)
    const account = session && live.pinnedAccount(conversation, session.harness)
    if (!store || !placed || !session?.cwd || !model || !account || !tier || this.deps.inTurn(conversation)) return
    const execution = session.executionContext
    if (execution?.account.kind !== "configured" || execution.account.name !== account || execution.confirmation?.kind === "differs") return
    if (edge && !childAccess(edge.asked.access!, tier)) return
    const policy = moves.approval()
    if (!policy || this.deciding.has(conversation)) return
    const thread = placed.thread
    const harness = session.harness
    const mark = live.stopMark(conversation)
    const valid = () => {
      const current = live.held(conversation)
      const parent = store.edges().of(thread)
      return !this.deps.stopped() && this.deps.local(conversation) && live.stopMark(conversation) === mark &&
        !this.deps.inTurn(conversation) && this.deps.conversationOf(thread) === conversation &&
        parent?.op === edge?.op && parent?.parent === edge?.parent && parent?.asked.access === edge?.asked.access &&
        !parent?.remote && !parent?.placed && !parent?.run && parent?.closedAt === undefined &&
        current?.session.harness === harness && current.session.cwd === session.cwd && current.session.executionContext === execution && current.control?.activeBindingId === binding &&
        live.pinnedAccount(conversation, harness) === account && heldTuning(current.requests, wait, binding) === settings &&
        this.deps.tierOfConversation(conversation) === tier && current.requests.includes(wait) && waitsOnLimit(wait) &&
        !current.requests.some(row => row !== wait && (row.status === "queued" || row.status === "held" || row.status === "dispatching" || row.status === "uncertain")) &&
        retry.at > this.deps.now() && (retry.until === undefined || retry.until > this.deps.now())
    }
    if (!valid()) return
    this.considered.add(retry)
    const claim = namedUuid(`approved:${thread}:${wait.id}:${retry.since}:${retry.at}`)
    this.deciding.set(conversation, claim)
    const decide = async () => {
      const visited = store.finTurn(thread)?.visited ?? []
      const next = await moves.approved(policy, { harness, account, model }, session.cwd!, tier, !!edge, visited)
      if (!next || !valid() || !next.valid() || this.deciding.get(conversation) !== claim || this.moving.has(wait.id)) return
      const cross = next.step.why === "harness"
      const mode = childMode(this.deps.modes(next.step.harness), tier)
      if (!mode || !childAccess(tier, mode.tier) || (edge && !childAccess(edge.asked.access!, mode.tier))) return
      const target = { harness: next.step.harness, account: next.account, approvedLogin: next.login, tuning: cross ? { model: next.model } : settings, modeId: mode.id }
      const apex: Apex = { session: edge?.parentSession ?? placed.session, thread: edge?.parent ?? thread, conversation }
      const turn = store.claimFinMove(thread, claim, this.deps.generation, this.deps.now(), [placeKey({ harness, account }), stepKey(next.step), ...next.visited])
      if (!turn) return
      this.moving.add(wait.id)
      try {
        await this.moveOn({ thread, edge, apex, tier }, conversation, harness, wait, { automatic: { ...next, target, fromModel: model },
            valid: () => this.deciding.get(conversation) === claim && valid() && next.valid() })
      } finally {
        this.moving.delete(wait.id)
      }
    }
    void decide().catch(() => hostWarn("agents", "An approved move could not be verified. The Thread waits.", { thread }))
      .finally(() => { if (this.deciding.get(conversation) === claim) this.deciding.delete(conversation) })
  }

  /**
   * Whether the state a move was decided on still holds: a Fin open and Mako's to drive (not stopped, not released to a
   * process), this host's claim on it, and what it was decided for: the wait still waiting on its limit, as a person who
   * took it away and started a turn has decided otherwise, or a Thread with nothing waiting still at rest. Read again
   * right before what the move does, whatever that is.
   */
  private stillDecided(conversation: string, thread: string, claimed: string, wait?: string): boolean {
    const store = this.deps.store()!
    const edge = store.edges().of(thread)
    const claim = store.finTurn(thread)?.moving
    if (edge && (edge.closedAt !== undefined || (edge.run && edge.run.ended === undefined))) return false
    if (claim?.owner !== this.deps.generation || claim.wait !== claimed) return false
    if (!wait) return !this.deps.inTurn(conversation)
    const row = this.deps.live.held(conversation)?.requests.find((request) => request.id === wait)
    return row !== undefined && waitsOnLimit(row)
  }

  /** Manual and approved moves share the claim, Stop checks, transfer, transcript and way back. */
  private async moveOn(mover: Mover, conversation: string, harness: string, wait: LiveRequest, chosen: MoveChoice): Promise<boolean | undefined> {
    const { thread, edge, apex, tier } = mover
    const moves = this.moves!
    const store = this.deps.store()!
    const claimed = store.finTurn(thread)?.moving?.wait
    // Owned before anything is waited for: a Stop with no row to pause leaves only this.
    const mark = this.deps.live.stopMark(conversation)
    const stoppedSince = () => this.deps.live.stopMark(conversation) !== mark
    let moved = false
    try {
      const pinned = this.deps.live.pinnedAccount(conversation, harness)
      const auto = "automatic" in chosen ? chosen.automatic : undefined
      const accounts = auto ? [] : await moves.accounts(harness, pinned, true)
      const from = auto?.spent ?? sourceAccount(accounts, pinned)
      const session = this.deps.live.session(conversation)
      const model = auto?.fromModel ?? this.deps.settingsOf(conversation)?.model
      const place: FinPlace = { harness, account: pinned ?? from?.name, ...(model && { model }) }
      const step = "automatic" in chosen ? chosen.automatic.step :
        (await moves.order({ from: place, when: "mid-run", tier, ...(session?.cwd && { cwd: session.cwd }), visited: chosen.visited, accounts })).steps.find(item => stepKey(item) === chosen.place)
      const now = this.deps.now()
      const until = wait.retry?.until ?? from?.spent?.until ?? undefined
      const label = (name: string) => this.deps.harnessLabel(name)
      if (!step || !chosen.valid()) return
      const window = from && await moves.window(harness, from.name, model, until)
      const move: FinMove = { step, from: { harness, ...(from && { account: from.label }) }, ...(until !== undefined && { until }), ...(window && { window }) }
      const words = movedWords(move, label, now)
      if (auto) {
        words.why = `automatic fallback after ${from?.label ?? label(harness)} ran out`
        if (step.why === "harness") words.to += ` (${auto.label}, ${auto.target.tuning?.model})`
      }
      const where = words.to.slice(CONTINUED_ON.length)
      const line = `${words.to}: ${words.why}`
      const actor: Actor | undefined = auto ? { kind: "service", name: "auto-continue" } : undefined
      const target = auto?.target ?? await this.targetOf(step, apex, tier, session?.cwd)
      // What Mako says of the move goes on what's its to word: a Fin's waiting message, or a continuation of anyone's.
      // Never a digest, which is its Fins' reports, whatever failed under it.
      let said: string | undefined
      if (!auto && !wait.digest && (edge || wait.continues)) {
        const checkout = session?.cwd ? await checkoutSince(session.cwd, wait.createdAt ?? now) : []
        const text = finMovedText({ from: from ? `${label(harness)} (${from.label})` : label(harness), to: words.to, why: words.why, session: step.why === "harness" ? "handed-over" : "same", checkout })
        // A message the harness never took goes on with its own words beneath the move's.
        said = wait.continues ? text : `${text}\n\n${wait.text}`
      }
      // It goes as any Thread does, yielding to a Stop. Nothing says it moved until it has: a Stop or a person taking
      // the wait back leaves no trace of it.
      const decided = () => claimed !== undefined && !stoppedSince() && chosen.valid() && this.stillDecided(conversation, thread, claimed, wait.id)
      let worded = false
      const retire = (why: string): undefined => {
        // Only what the move wrote is its to take back: words edited since stand.
        if (said !== undefined && worded) this.deps.live.rewordWaiting(conversation, wait.id, said, wait.text, wait.displayText)
        moved = store.finishFinMove(thread, this.deps.generation, "retired")
        hostLog("agents", "a move was retired", { thread, harness, why })
      }
      if (decided() && said !== undefined) worded = this.deps.live.rewordWaiting(conversation, wait.id, wait.text, said)
      if (!decided() || (said !== undefined && !worded)) return retire("what it was decided on no longer holds")
      const id = namedUuid(`moved:${claimed}:${stepKey(step)}`)
      const first = edge || wait.continues ? wait.id : undefined
      const snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id, to: target, ...(auto && { exactModel: target.tuning?.model, recheck: auto.recheck }), ...(first && { first }), unlessStopped: true } }, actor, decided)
      if (this.deps.stopped()) return
      if (!snapshot) return retire("what it was decided on no longer holds")
      const switching = snapshot.control?.transfers.some((transfer) => transfer.input.id === id && unsettled(transfer))
      const settled = switching ? await this.deps.live.switchSettled(id) : undefined
      if (this.deps.stopped()) return
      if (settled && settled.state.kind !== "accepted") return retire(settled.state.kind === "failed" ? settled.state.error : settled.state.kind)
      const rerouted = edge && (store.rerouteEdge(edge.child, { from: harness, ...(until !== undefined && { until }), ...(from && { account: from.label }), ...(window && { window }), to: step, at: now, line }) ?? edge)
      moved = store.finishFinMove(thread, this.deps.generation, { visited: [placeKey(place), stepKey(step)] })
      // The way back, offered once the place it left has room: at its reset, or at the first reading with room.
      this.keepBack(thread, { harness, ...((auto || step.why === "account" || !from) && { account: place.account }), ...(model && { model }), words: backWords(step, harness, from, label), to: stepKey(step), until: until ?? now })
      if (edge) this.deps.movedNote(edge.parent, `"${edge.name}" ${line.charAt(0).toLowerCase()}${line.slice(1)}.`)
      // Its Apex's transcript says it too, where the person reads the Shiver, as a line of its own.
      const apexConversation = edge && this.deps.frontOf(edge.parent, edge.parentSession)
      if (edge && apexConversation) {
        const said = membershipLine({ kind: "moved", fin: store.thread(edge.child)?.title ?? edge.name, to: words.to, why: words.why })
        this.deps.live.recordNote(apexConversation, said.label, said.detail)
      }
      // The tree's line says an Apex's move, and more: its own line only when that line has been said already.
      if (!this.noteMove(mover, { harness, ...(from && { account: from.label }), ...(until !== undefined && { until }), ...(window && { window }) }, where) || edge) this.deps.live.recordNote(conversation, words.to, words.why)
      hostLog("agents", "a Thread at its limit goes on where the person chose", { thread, from: harness, why: step.why, to: step.harness })
      if (edge) {
        this.deps.forget(edge.parent)
        this.deps.childMoved(rerouted!, false)
      }
      return moved || undefined
    } catch (error) {
      hostWarn("agents", "a Thread couldn't go on after its account ran out; it waits as before", { thread, error: errorMessage({ error }) })
    } finally {
      // A host closing leaves its claim: the next one's gives way to it.
      if (!this.deps.stopped() && !moved) {
        store.finishFinMove(thread, this.deps.generation)
      }
    }
  }

  /**
   * A Fin that waits for its plan's reset: under wait or ask (`RunOut`), or when an approved move does not land. Its tree's one notice for the episode says when the reset is, that it goes on by itself then,
   * and the next place a press takes it to now (`LimitNoticeRow`): that press is the person's whole answer. Once per
   * Fin and wait.
   */
  private holdLimit(edge: ThreadParent, conversation: string, wait: LiveRequest): void {
    const key = `${edge.child}:${wait.id}`
    const harness = this.deps.live.session(conversation)?.harness
    if (!harness || this.limitAsked.has(key)) return
    if (this.limitAsked.size > 512) this.limitAsked.clear()
    this.limitAsked.add(key)
    const pinned = this.deps.live.pinnedAccount(conversation, harness)
    const model = this.deps.settingsOf(conversation)?.model
    const moves = this.moves!
    void moves.accounts(harness, pinned, true).then(async (accounts) => {
      const from = sourceAccount(accounts, pinned)
      const until = wait.retry?.until ?? from?.spent?.until ?? undefined
      const window = from && await moves.window(harness, from.name, model, until)
      if (!this.deps.stopped()) this.noteLimit(edge.child, { harness, ...(from && { account: from.label }), ...(until !== undefined && { until }), ...(window && { window }) }, undefined, false, true)
    })
  }

  /**
   * A limit touched Fin `fin` of a tree: the tree's one notice gathers it (`NOTICE_GATHER_MS`), then says what ran out,
   * until when, what moved where and what waits. A moved Fin says nothing of its own; `to` is where it went, none for
   * one with nowhere to go. One notice per account and reset (`episodeId`). Kept as it happens, in the same step as
   * the move: a host that stops while it gathers leaves it to the next (`resume`).
   */
  private noteLimit(fin: string, limit: NotedLimit, to?: string, apex = false, held = false): boolean {
    const store = this.deps.store()
    if (!store) return false
    const { harness, account, until, window } = limit
    const root = this.deps.rootOf(fin)
    const now = this.deps.now()
    // The episode's notice whichever reading of its reset came first: the Fins' from words, the Apex's to the millisecond.
    const id = this.limits.get(root)?.id ?? episodeId(store.limitNoticesOf(root), limit, now)
    const first = { id, fin, harness, line: "", at: now, ...(until !== undefined && { until }), gathering: { ...(account && { account }), ...(window && { window }), moved: [], stopped: 0 } }
    if (!store.gatherLimitNotice(root, first, to, apex, held)) {
      // Said already, and put away when nothing waited on it: a Fin that waits now brings it back, with the reset.
      if (held && store.standLimitNotice(root, id)) this.noticeChanged(store.edges().of(store.limitNotice(root)?.fin ?? fin))
      return false
    }
    this.gatherNotice(root, id)
    return true
  }

  /** A limit's mark on the tree's notice from `mover`: an Apex's, which has no roster entry of its own, on its first Fin's. False when the notice was said already. */
  private noteMove(mover: Mover, limit: NotedLimit, to?: string): boolean {
    if (mover.edge) return this.noteLimit(mover.edge.child, limit, to)
    const carrier = this.deps.store()?.edges().children(mover.thread)[0]
    return carrier ? this.noteLimit(carrier.child, limit, to, true) : false
  }

  gatherNotice(root: string, id: string): void {
    if (this.limits.has(root)) return
    const timer = setTimeout(() => this.sayLimit(root, id), NOTICE_GATHER_MS)
    timer.unref()
    this.limits.set(root, { id, timer })
  }

  private sayLimit(root: string, id: string): void {
    this.limits.delete(root)
    const store = this.deps.store()
    if (!store || this.deps.stopped()) return
    const notice = store.limitNotices().find((each) => each.root === root && each.notice.id === id)?.notice
    if (!notice?.gathering) return
    const { harness, until, fin, gathering: { account, window, moved, stopped, apex, paused } } = notice
    const now = this.deps.now()
    const conversation = this.deps.conversationOf(root)
    // The Fins that wait, from the list the notice's rows draw (`noticeWaits`), so its line and its rows count the same.
    const waits = conversation ? this.episodeWaits(conversation, root, notice).length : 0
    // What's on its way and what's held in a digest that hasn't gone, which already counts as delivered.
    const held = (conversation ? this.deps.live.held(conversation)?.requests ?? [] : []).filter((request) => request.status === "queued" || request.status === "held").flatMap((request) => request.digest?.notices ?? [])
    const waiting = store.undeliveredReports().filter(({ report }) => report.status !== "progress" && this.deps.rootOf(report.child) === root).length + held.filter((notice) => notice.report.status !== "progress").length
    const words = limitNoticeWords({ harness, ...(account && { account }), ...(until !== undefined && { until }), ...(window && { window }), ...(apex && { apex }), moved, stopped, ...(waits && { paused: waits }), waiting }, (name) => this.deps.harnessLabel(name), now)
    const line = limitNoticeLine(words)
    if (!store.sayLimitNotice(root, id, line)) return
    // `moved` counts Fins: an Apex's own move is `apex`, so one that moved alone logs moved=0.
    hostLog("agents", "a limit's notice", { root, harness, moved: moved.length, ...(apex && { apex }), stopped, paused: paused ?? 0 })
    // One a host came back to past its reset is no news: it's kept as said, so the episode isn't said again.
    if (conversation && (until === undefined || until > now)) this.deps.live.recordNote(conversation, words.ran, words.did)
    // What moved or stopped is that line alone: nothing waits for the person to see it. A Fin that waits keeps it up.
    if (!paused && !stopped && !(conversation && this.noticeWaits(conversation, id).length)) store.seeLimitNotice(root, id)
    // Its end first: a reset that falls between them leaves no timer to say so.
    this.endNotice(root)
    this.noticeChanged(store.edges().of(fin))
  }

  /** A tree's notice ends at its reset: every surface hears it as they hear "Got it", a quiet Thread's too. */
  endNotice(root: string): void {
    clearTimeout(this.noticeEnds.get(root))
    this.noticeEnds.delete(root)
    const notice = this.standingNotice(root)
    if (notice?.until !== undefined) this.waitOutNotice(root, notice, notice.until)
  }

  /**
   * Until `notice`'s reset. A timer can fire a moment early, so one that finds the notice standing waits on for this
   * notice: read for the tree instead, it could already be past, and that read would end the wait with nothing told.
   */
  private waitOutNotice(root: string, notice: LimitNotice, until: number): void {
    const timer = setTimeout(() => {
      this.noticeEnds.delete(root)
      if (this.standingNotice(root)?.id === notice.id) return this.waitOutNotice(root, notice, until)
      this.noticeChanged(this.deps.store()?.edges().of(notice.fin))
      this.endNotice(root)
    }, Math.min(Math.max(until - this.deps.now(), 1), LONGEST_TIMER_MS))
    timer.unref()
    this.noticeEnds.set(root, timer)
  }

  /** The notice on `edge`'s entry came or went: every surface reads the entry again. */
  noticeChanged(edge: ThreadParent | undefined): void {
    this.deps.asksMoved(edge)
    if (!edge) return
    this.deps.entryStale(edge.child)
    this.deps.forget(edge.parent)
    this.deps.childMoved(edge, false)
  }

  /** The next step of an order, as a move's target: a harness takes the model and mode the Thread would start on there. */
  private async targetOf(step: FallbackStep, apex: Apex, tier: AccessTier, cwd: string | undefined): Promise<ThreadTarget> {
    if (step.why !== "harness") return { harness: step.harness, ...(step.why === "account" && { account: step.account }), ...(step.why === "connection" && { tuning: { model: step.model } }) }
    const tuned = await this.deps.tuningOf(apex, step.harness, { ...(cwd && { cwd }) })
    const mode = childMode(this.deps.modes(step.harness), tier)
    return { harness: step.harness, ...(!("refused" in tuned) && tuned.settings && { tuning: tuned.settings }), ...(mode && { modeId: mode.id }) }
  }

  /**
   * Where a Thread held by a limit could go on, for its card: the first place the person could click to, as older
   * windows ask for it. `limitPlaces` lists them all.
   */
  async nextPlace(conversation: string, notice?: string): Promise<{ label: string; harness: string; target: ThreadTarget; choice?: LimitNoticeChoice; back?: FinBack } | undefined> {
    if (notice !== undefined) {
      const held = this.noticeWaits(conversation, notice)
      for (const item of held) {
        const next = (await this.placesFor(item.conversation, item.edge.asked.access!, this.deps.store()!.finTurn(item.edge.child)?.visited ?? []))?.places[0]
        if (next) return { label: next.label, harness: next.step.harness, target: await next.target(), choice: { notice, place: stepKey(next.step),
          waits: [item, ...held.filter(other => other !== item)].slice(0, 64).map(({ edge, wait }) => ({ thread: edge.child, request: wait.id })) } }
      }
      return undefined
    }
    const found = await this.threadPlaces(conversation)
    const next = found?.places[0]
    return next ? { label: next.label, harness: next.step.harness, target: await next.target(), back: next.back } : undefined
  }

  /**
   * Every place the person could click to from a limit, best first (`fallbackOrder`): their other accounts of the
   * harness, their model connections, their next harnesses. For a Thread's own wait, or, with `notice`, for a tree's
   * notice, with each Fin waiting on it so one can go alone or all together (`LimitNoticeChoice`). Null when nothing
   * waits on a limit there.
   */
  async limitPlaces(conversation: string, notice?: string): Promise<LimitPlaces | null> {
    if (notice !== undefined) {
      const held = this.noticeWaits(conversation, notice)
      const first = held[0]
      if (!first) return null
      const found = await this.placesFor(first.conversation, first.edge.asked.access!, this.deps.store()!.finTurn(first.edge.child)?.visited ?? [])
      if (!found) return null
      return { ...placesWords(found), waits: held.slice(0, 64).map(({ edge, wait }) => ({ thread: edge.child, request: wait.id, name: this.deps.store()!.thread(edge.child)?.title ?? edge.name })) }
    }
    const found = await this.threadPlaces(conversation)
    return found ? placesWords(found) : null
  }

  /** A top-level Thread's places from its own wait: none for a Fin, whose wait is its tree's notice's. */
  private async threadPlaces(conversation: string): Promise<HeldPlaces | undefined> {
    const store = this.deps.store()
    const placed = store?.journalPlacement(conversation)
    if (!store || !placed || store.edges().of(placed.thread)) return undefined
    return this.placesFor(conversation, this.deps.tierOfConversation(conversation) ?? "ask", [])
  }

  /** The places `conversation`'s wait on a limit could go on to, read now, each with its target and its way back. */
  private async placesFor(conversation: string, tier: AccessTier, visited: readonly string[]): Promise<HeldPlaces | undefined> {
    const moves = this.moves
    const placed = this.deps.store()?.journalPlacement(conversation)
    const session = this.deps.live.session(conversation)
    const wait = this.deps.live.held(conversation)?.requests.find(waitsOnLimit)
    if (!moves || !placed || !session || !wait) return undefined
    const pinned = this.deps.live.pinnedAccount(conversation, session.harness)
    const accounts = await moves.accounts(session.harness, pinned, true)
    const from = sourceAccount(accounts, pinned)
    const model = this.deps.settingsOf(conversation)?.model
    const place: FinPlace = { harness: session.harness, account: pinned ?? from?.name, ...(model && { model }) }
    const order = await moves.order({ from: place, when: "mid-run", tier, ...(session.cwd && { cwd: session.cwd }), visited, accounts })
    const apex: Apex = { session: placed.session, thread: placed.thread, conversation }
    const label = (name: string) => this.deps.harnessLabel(name)
    const until = wait.retry?.until ?? from?.spent?.until ?? undefined
    const window = from && await moves.window(session.harness, from.name, model, until)
    const now = this.deps.now()
    return {
      harness: session.harness, label: label(session.harness), ...(from && { from }), ...(until !== undefined && { until }), ...(window && { window }),
      places: order.steps.map(step => {
        const move: FinMove = { step, from: { harness: session.harness, ...(from && { account: from.label }) }, ...(until !== undefined && { until }), ...(window && { window }) }
        return {
          step, label: movedWords(move, label, now).to.slice(CONTINUED_ON.length), words: movedWords(move, label, now),
          back: { harness: session.harness, ...((step.why === "account" || !from) && { account: place.account }), ...(model && { model }), words: backWords(step, session.harness, from, label), to: stepKey(step), until: until ?? now },
          target: () => this.targetOf(step, apex, tier, session.cwd),
        }
      }),
    }
  }

  /**
   * The Wait menu of a tree's limit notice, for one of its waiting Fins or all of them: when their held work goes, at the
   * reset, in an hour, tomorrow morning or a time the person picks (`LimitWaitUntil`). `choice` is the notice and the
   * exact waits it showed, each re-verified as `continueNext` does, so a press never retimes newer work. Each wait keeps
   * the person's time (`retimed`), never before the reset and never sooner than chosen, early room back included; a later
   * choice replaces it. A Thread's own wait is retimed by its queued message's "at" edit (`QueuedPromptEdit`), which
   * keeps the time the same way (`retimeLimitWait`). `id` is the press: the same one again does nothing more. False when
   * none of those waits stands any more.
   */
  waitUntil(conversation: string, id: string, until: LimitWaitUntil, choice: LimitWaitChoice): boolean {
    if (until.kind === "at" && !(until.at > this.deps.now())) return false
    const done = this.waitChoices.get(id)
    if (done !== undefined) return done
    let retimed = false
    for (const item of this.noticeWaits(conversation, choice.notice)) {
      if (!choice.waits.some(wait => wait.thread === item.edge.child && wait.request === item.wait.id)) continue
      retimed = this.deps.live.retimeLimitWait(item.conversation, until, new Set([item.wait.id])).length > 0 || retimed
    }
    this.waitChoices.set(id, retimed)
    if (this.waitChoices.size > 256) this.waitChoices.delete(this.waitChoices.keys().next().value!)
    return retimed
  }

  /** An explicit press re-verifies the shown place and exact waits; it never adopts a newer request after a retry. */
  async continueNext(conversation: string, id: string, choice?: LimitNoticeChoice): Promise<boolean> {
    if (choice) {
      const store = this.deps.store()
      if (!store || !this.moves) return false
      const held = this.noticeWaits(conversation, choice.notice)
      let moved = false
      for (const item of held) {
        if (!choice.waits.some(wait => wait.thread === item.edge.child && wait.request === item.wait.id)) continue
        this.deciding.delete(item.conversation)
        if (this.moving.has(item.wait.id)) continue
        const valid = () => this.noticeWaits(conversation, choice.notice).some(current => current.edge.op === item.edge.op && current.edge.parent === item.edge.parent && current.edge.child === item.edge.child && current.wait.id === item.wait.id && current.mark === item.mark)
        if (!valid()) continue
        const claim = `person:${id}:${item.wait.id}`
        const turn = store.claimFinMove(item.edge.child, claim, this.deps.generation, this.deps.now())
        if (!turn) continue
        this.moving.add(item.wait.id)
        const apex: Apex = { session: item.edge.parentSession, thread: item.edge.parent, ...(this.deps.conversationOf(item.edge.parent) && { conversation: this.deps.conversationOf(item.edge.parent)! }) }
        try {
          const result = await this.moveOn({ thread: item.edge.child, edge: item.edge, apex, tier: item.edge.asked.access! }, item.conversation,
            this.deps.live.session(item.conversation)!.harness, item.wait, { place: choice.place, visited: turn.visited, valid })
          moved = result === true || moved
        } finally { this.moving.delete(item.wait.id) }
      }
      if (moved && !this.noticeWaits(conversation, choice.notice).length) {
        const placed = store.journalPlacement(conversation)
        const notice = placed && this.standingNotice(placed.thread)
        if (placed && notice?.id === choice.notice && store.seeLimitNotice(placed.thread, choice.notice)) this.noticeChanged(store.edges().of(notice.fin))
      }
      return moved
    }
    return this.continueAt(conversation, id)
  }

  /**
   * The person's click on a Thread held by a limit: "Continue on work", or another of the places `limitPlaces` lists
   * (`place`, a `stepKey`; none, the first). It goes there with its whole conversation and what waits goes with it; the
   * transcript says so ("Continued on work@example.com: you chose it when personal@example.com ran out"), and once the place it left has room it's
   * offered back (`backPlace`), never taken back by itself.
   */
  async continueAt(conversation: string, id: string, place?: string): Promise<boolean> {
    this.deciding.delete(conversation)
    const mark = this.deps.live.stopMark(conversation)
    const found = await this.threadPlaces(conversation)
    const next = found && (place === undefined ? found.places[0] : found.places.find(each => stepKey(each.step) === place))
    if (!next || this.deps.live.stopMark(conversation) !== mark) return false
    const went = (await this.deps.continueOn(conversation, { kind: "move", move: { id, to: await next.target() } }, undefined, () => this.deps.live.stopMark(conversation) === mark)) !== undefined
    const thread = this.deps.store()?.journalPlacement(conversation)?.thread
    if (!went || !thread) return went
    this.keepBack(thread, next.back)
    this.deps.live.recordNote(conversation, next.words.to, next.words.why)
    hostLog("agents", "a Thread at its limit goes on where the person chose", { thread, why: next.step.why, to: next.step.harness })
    return true
  }

  /**
   * The person moving a Thread to another of its harness's accounts, between turns, limit or not: from the model
   * picker, the line before sending, or extra usage. It stays there (`docs/multiple-accounts.md`): its binding is pinned
   * to `account`, and its session goes on natively where the harness can (`AccountContinuation`), else in a new one with
   * the conversation handed over. The transcript says "Running on work".
   */
  async switchAccount(conversation: string, id: string, account: string, recovery?: LoginRecovery): Promise<boolean> {
    this.deciding.delete(conversation)
    const session = this.deps.live.session(conversation)
    const moves = this.moves
    if (!session || !moves || this.deps.inTurn(conversation)) return false
    const pinned = this.deps.live.pinnedAccount(conversation, session.harness, "move")
    if (recovery) {
      const settings = this.deps.settingsOf(conversation)
      const mark = this.deps.live.stopMark(conversation)
      const valid = () => {
        const snapshot = this.deps.live.snapshot(conversation)
        const pause = snapshot && signInPause(snapshot.requests)
        return !!snapshot && !!pause && !snapshot.requests.some(row => row.pause === "stop" || row.editing) && pause.hold.id === recovery.hold && pause.hold.at === recovery.at && pause.hold.harness === recovery.harness &&
          pause.hold.account !== account && !pause.hold.ready && pause.cut?.outcome !== "review" &&
          this.deps.live.stopMark(conversation) === mark && !this.deps.inTurn(conversation) &&
          this.deps.live.pinnedAccount(conversation, session.harness, "move") === pinned &&
          this.deps.settingsOf(conversation)?.model === recovery.model && moves.accountRouting()
      }
      if (session.harness !== recovery.harness || !valid()) return false
      const recheck = () => moves.canRecover(session.harness, account, recovery.login, recovery.model, session.cwd)
      if (!await recheck()) return false
      return !!await this.deps.continueOn(conversation, { kind: "move", move: {
        id, unlessStopped: true, exactModel: recovery.model, recheck, recoverSignIn: true,
        to: { harness: session.harness, account, approvedLogin: recovery.login, tuning: settings },
      } }, undefined, valid)
    }
    const accounts = await moves.accounts(session.harness, pinned)
    const to = accounts.find(each => each.name === account)
    if (!to || to.unusable) return false
    // A withdrawn pin still names the source. The remaining default can be the destination.
    const from = sourceAccount(accounts, pinned)
    if (from?.name === account) return false
    const mark = this.deps.live.stopMark(conversation)
    const went = (await this.deps.continueOn(conversation, { kind: "move", move: { id, to: { harness: session.harness, account } } }, undefined, () => this.deps.live.stopMark(conversation) === mark &&
      this.deps.live.pinnedAccount(conversation, session.harness, "move") === pinned && !this.deps.inTurn(conversation))) !== undefined
    if (!went) return false
    const label = this.deps.harnessLabel(session.harness)
    this.deps.live.recordNote(conversation, `Running on ${to.label}`, from ? `you moved it from ${from.label}` : `you moved it from ${label}'s account`)
    hostLog("agents", "the person moved a Thread to another account", { conversation, harness: session.harness })
    return true
  }

  /**
   * Before a message goes: whether `harness`'s account (`account`, else the one selected) is out of usage now, until
   * when, and another of its accounts with room, as the composer's line says it ("personal is out until 5:00 PM · Start
   * on work"). Null with room, or when its reading can't say.
   */
  async accountRoom(harness: string, account?: string): Promise<AccountRoom | null> {
    const moves = this.moves
    if (!moves) return null
    const accounts = await moves.accounts(harness, account, true)
    const from = accounts.find(each => account === undefined ? each.active : each.name === account)
    if (!from?.spent) return null
    const instead = moves.accountRouting() && accounts.find(each => each !== from && !each.spent && !each.unread && !each.unusable)
    return { account: from.name, label: from.label, until: from.spent.until, ...(instead && { instead: { name: instead.name, label: instead.label } }) }
  }

  /**
   * The person moved `thread` off a place at its limit: where it may go back to once that place has room. A second move
   * keeps the first way back, the place it started on, with where it is now. Nothing takes it back by itself
   * (`docs/multiple-accounts.md`): its composer offers it ("Back to personal") between turns.
   */
  private keepBack(thread: string, back: FinBack): void {
    const store = this.deps.store()
    if (!store) return
    const kept = store.finTurn(thread)?.back
    store.setFinBack(thread, kept ? { ...kept, to: back.to } : back)
  }

  private dropBack(thread: string, why: string): void {
    this.deps.store()?.setFinBack(thread, undefined)
    hostLog("agents", "a Thread stays where its limit sent it", { thread, why })
  }

  /**
   * Whether `thread` can go back where its limit moved it from, now: between turns, still where the limit sent it
   * (anywhere else, the person moved it since), and that place has room: its reset passed and its reading isn't at its
   * limit again, or, with no reset known, its reading shows room. A finished Fin stays where it ended. Undefined while
   * it can't yet; a reason the way back is gone is said by dropping it.
   */
  private async backNow(thread: string): Promise<{ back: FinBack; conversation: string; edge?: ThreadParent } | undefined> {
    const store = this.deps.store()
    const moves = this.moves
    const back = store?.finTurn(thread)?.back
    if (!store || !moves || !back || this.deps.stopped()) return undefined
    const edge = store.edges().of(thread)
    if (edge && (edge.closedAt !== undefined || closedFinished(edge))) return void this.dropBack(thread, "it finished")
    const conversation = this.deps.conversationOf(thread)
    const session = conversation && this.deps.live.session(conversation)
    if (!conversation || !session) return undefined
    const [harness, account] = back.to.split(/[:@]/)
    const pinned = this.deps.live.pinnedAccount(conversation, session.harness)
    if (session.harness !== harness || (back.to.includes(":") && pinned !== undefined && pinned !== account)) return void this.dropBack(thread, "the person moved it since")
    if (back.until > this.deps.now() || this.deps.inTurn(conversation)) return undefined
    const accounts = await moves.accounts(back.harness, back.account, true)
    const there = sourceAccount(accounts, back.account)
    if (back.account !== undefined && (!there || there.unusable)) return undefined
    // A reading at its limit again waits for its reset; one naming none, or one that can't be read, for a reading with room.
    const spent = there ? there.spent : await this.deps.limitOf(back.harness)
    if (spent && (spent.until === null || spent.until > this.deps.now())) {
      if (spent.until !== null) store.setFinBack(thread, { ...back, until: spent.until })
      return undefined
    }
    if (there?.unread) return undefined
    return { back, conversation, ...(edge && { edge }) }
  }

  /** The person's click back: the Thread goes where its limit moved it from, and its transcript says "Back on personal". */
  private async moveBack(thread: string, { back, conversation, edge }: { back: FinBack; conversation: string; edge?: ThreadParent }): Promise<boolean> {
    const key = `back:${thread}`
    if (this.moving.has(key)) return false
    this.moving.add(key)
    try {
      const session = this.deps.live.session(conversation)
      const tier = edge?.asked.access ?? this.deps.tierOfConversation(conversation) ?? "ask"
      const mode = session?.harness !== back.harness ? childMode(this.deps.modes(back.harness), tier) : undefined
      const to: ThreadTarget = { harness: back.harness, ...(back.account && { account: back.account }), ...(back.model && { tuning: { model: back.model } }), ...(mode && { modeId: mode.id }) }
      const mark = this.deps.live.stopMark(conversation)
      const id = namedUuid(`back:${thread}:${back.until}`)
      const decided = () => !this.deps.inTurn(conversation) && this.deps.live.stopMark(conversation) === mark
      const snapshot = await this.deps.continueOn(conversation, { kind: "move", move: { id, to } }, undefined, decided)
      if (!snapshot || this.deps.stopped()) return false
      const switching = snapshot.control?.transfers.some((transfer) => transfer.input.id === id && unsettled(transfer))
      const settled = switching ? await this.deps.live.switchSettled(id) : undefined
      if (this.deps.stopped() || (settled && settled.state.kind !== "accepted")) return false
      const store = this.deps.store()!
      store.setFinBack(thread, undefined)
      this.deps.live.recordNote(conversation, `Back on ${back.words}`, "you moved it back: it has room again", true)
      if (edge) {
        const rerouted = store.rerouteEdge(edge.child, undefined) ?? edge
        this.deps.movedNote(edge.parent, `"${edge.name}" is back on ${back.words}: it has room again.`)
        this.deps.forget(edge.parent)
        this.deps.childMoved(rerouted, false)
      }
      hostLog("agents", "a Thread went back where its limit moved it from", { thread, to: back.harness })
      return true
    } catch (error) {
      hostWarn("agents", "a Thread couldn't go back after its limit reset; it stays", { thread, error: errorMessage({ error }) })
      return false
    } finally {
      this.moving.delete(key)
    }
  }

  /**
   * Where a Thread the person moved off a limit can go back to, for its composer's line ("Back to personal"): with the
   * time it's due, which once passed means the place has room now. Under every setting: nothing goes back by itself.
   */
  async backPlace(conversation: string): Promise<{ label: string; at: number } | undefined> {
    const thread = this.deps.store()?.journalPlacement(conversation)?.thread
    const back = thread ? this.deps.store()!.finTurn(thread)?.back : undefined
    if (!thread || !back) return undefined
    if (back.until > this.deps.now()) return { label: back.words, at: back.until }
    return (await this.backNow(thread)) ? { label: back.words, at: back.until } : undefined
  }

  /** The person's "Back to Claude": `backNow`'s checks, made again now. */
  async goBackNow(conversation: string): Promise<boolean> {
    const thread = this.deps.store()?.journalPlacement(conversation)?.thread
    const ready = thread ? await this.backNow(thread) : undefined
    return thread && ready ? this.moveBack(thread, ready) : false
  }
}

/** Only the refused request and the turn it continues can authorize a model-specific move. */
export function heldTuning(requests: readonly LiveRequest[], wait: LiveRequest, binding: string): SessionSettings | undefined {
  const origin = wait.continues ? requests.find(row => row.id === wait.continues?.requestId) : wait
  if (!origin || (wait.continues && origin.status !== "failed" && origin.status !== "interrupted")) return
  for (const row of [origin, wait]) {
    if ([row.nativeRun?.bindingId, row.nativeDelivery?.bindingId, row.targetBindingId].some(id => id && id !== binding)) return
  }
  if (origin.tuning?.model && wait.tuning?.model && origin.tuning.model !== wait.tuning.model) return
  return origin.tuning?.model ? origin.tuning : wait.tuning
}

export function waitsOnLimit(request: LiveRequest): boolean {
  return request.status === "held" && request.retry?.cause === "rate-limited" && request.pause !== "stop"
}

/** A notice gathers what one limit does across its tree for this long, so it says it all at once. */
const NOTICE_GATHER_MS = 3_000

/** A notice gathering what a limit does to its tree: kept in the store, this is only its time to go. */
interface LimitEpisode {
  id: string
  timer: NodeJS.Timeout
}

/** The longest a timer holds: a limit's reset can be further off. */
const LONGEST_TIMER_MS = 2 ** 31 - 1

/** What a Fin's or its Apex's reading says of the limit it hit, for its tree's notice (`noteLimit`). */
interface NotedLimit {
  harness: string
  /** The account at its limit, as the person reads it. */
  account?: string
  until?: number
  /** The limit it hit ("5-hour limit"), where a reading or cooldown names it (`FinMoves.window`). */
  window?: string
}

/** What a limit moves on: a Fin, by its edge, or the Apex at the top of a tree, which has none. */
interface Mover {
  thread: string
  edge?: ThreadParent
  /** Whose rules its target's model is chosen under. */
  apex: Apex
  tier: AccessTier
}

type MoveChoice = { valid(): boolean } & (
  | { place: string; visited: readonly string[] }
  | { automatic: { recheck(): Promise<boolean>; fromModel: string; step: FallbackStep; spent: FallbackAccount; target: ThreadTarget; label: string } }
)

/** A Thread's places from a limit as `placesFor` reads them: each with its words, its target and its way back. */
interface HeldPlaces {
  harness: string
  label: string
  from?: FallbackAccount
  until?: number
  /** The limit `from` is out on ("5-hour limit"), where its reading or cooldown names it. */
  window?: string
  places: { step: FallbackStep; label: string; words: MovedWords; back: FinBack; target(): Promise<ThreadTarget> }[]
}

/** The places as the wire says them (`LimitPlaces`). */
function placesWords(found: HeldPlaces): LimitPlaces {
  return {
    harness: found.harness, ...(found.from && { from: found.from.label }), ...(found.until !== undefined && { until: found.until }), ...(found.window && { window: found.window }),
    places: found.places.map(({ step, label }) => ({ place: stepKey(step), label, why: step.why, harness: step.harness, ...(step.why === "account" && { account: step.account }) })),
  }
}

/** An absent pin follows the selection. A withdrawn login still identifies which account ran out. */
function sourceAccount(accounts: readonly FallbackAccount[], pinned?: string) {
  return accounts.find(account => pinned === undefined ? account.active : account.name === pinned)
}

/** What "Back to …" names: the account it left on its harness, or the harness it left. */
function backWords(step: FallbackStep, harness: string, from: FallbackAccount | undefined, label: (harness: string) => string): string {
  if (!from || step.why === "harness") return label(harness)
  return step.why === "account" ? from.label : `${label(harness)} (${from.label})`
}
