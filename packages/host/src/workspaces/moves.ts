import { randomUUID } from "node:crypto"
import { mkdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"
import { writeFileAtomicallySync } from "@mako/lazy/atomic-file"
import { AskedMoves } from "../base/asked-moves.js"
import { errorMessage } from "../base/error-message.js"
import { accessTierInfo, type AccessTier } from "../contracts/access.js"
import type { ForkInput } from "../contracts/conversation-control.js"
import type { MoveHaste, MoveShares, WorkspaceMoveAnswer, WorkspaceMoveHold, WorkspaceMoveRequest, WorkspaceMoves as WorkspaceMovesState } from "../contracts/workspace-moves.js"

export interface MoveSource {
  cwd: string
  harness: string
  title?: string
  /** In the middle of a turn, or holding prompts that will start one. */
  busy: boolean
  /** What else keeps it from moving as it is, read after its title; see `LiveConversations.relocation`. */
  waiting?: string
  /** Its last turn was cut short and hasn't gone on yet. */
  cut?: true
}

type MovePlace = { project: string; joins?: string; changed: number; shares?: MoveShares } | { refused: string }

interface Deps {
  /** Where "Always allow" is remembered. */
  file: string
  /** Where the agents still owed word of a move they asked for are kept (`AskedMoves`); in memory alone without it. */
  asked?: string
  source(conversationId: string): MoveSource | undefined
  /** The Thread's other open Sessions in the same checkout, which move with this one. */
  companions(conversationId: string): string[]
  place(conversationId: string, cwd: string): Promise<MovePlace>
  /**
   * Carry the Session onto its Thread's own branch; its turn has ended.
   * `bring`: the person chose to bring what might be its and what nobody
   * can be named for too. `tell`: its agent asked, so it hears where it goes
   * on. `input`: the person's own move, queued while the Thread was busy,
   * with the fork they chose. Returns the conversation it goes on as there.
   */
  move(conversationId: string, how: { bring: boolean; tell: boolean; input?: ForkInput }): Promise<string>
  /**
   * Carry a companion into the worktree the move made, after `lead`, the
   * conversation the move began with as it goes on there; `told` when its
   * agent had asked to move too, so it hears where it is.
   */
  /** `haste`: a handoff's, carried from the Session the move began with (`MoveHaste`). */
  follow(conversationId: string, told: boolean, lead: string, haste?: MoveHaste): Promise<void>
  announce(state: WorkspaceMovesState): void
  /**
   * A Session didn't move. `asked`: its agent asked for the move and ended its turn on it, so it has to be told to go on,
   * which is done once this returns.
   */
  failed(conversationId: string, message: string, asked: boolean): void | Promise<void>
  /** Tell an agent how the move it asked for at `at` went, when a stopped host left it unsaid (`ThreadWorktreeMoves.takeUp`). */
  takeUp?(conversationId: string, at: number): Promise<void>
  /** How long a handoff's move (`moveNow`) waits for what its Sessions are finishing; 15 s unless a test says otherwise. */
  settleMs?: number
  /**
   * The access tier this conversation runs on. A move onto the Thread's own branch is the agent's own work: on a tier
   * that may write it goes without a card (the harness's approval of the call, where its tier asks, is the person's
   * say), and on a read-only one it's refused with why. Undefined for a harness with no tiers, which may write. A host
   * that doesn't say (`tier` absent) asks the person, unless the project always allows it.
   */
  tier?(conversationId: string): AccessTier | undefined
}

/** Tiers on which an agent changes no files, so it doesn't move onto a branch either. */
const READS_ONLY: ReadonlySet<AccessTier> = new Set(["plan", "chat", "deny"])

const SETTLE_MS = 15_000

const Remembered = z.lazy(() => z.object({ alwaysAllowed: z.array(z.string()) }))

function remembered(file: string): string[] {
  try {
    return Remembered.parse(JSON.parse(readFileSync(file, "utf8"))).alwaysAllowed
  } catch {
    return []
  }
}

/**
 * Agents' requests to go on on their Thread's own branch.
 *
 * An agent asks through Mako's workspace tools and gets its answer at once:
 * the tool never waits on the user, because harnesses give MCP calls a
 * minute or so. The user answers in the composer, once or for the whole
 * project. The whole Thread moves: an allowed move is carried out once the
 * agent's turn and every companion's have ended, so nothing is pulled from
 * under a running turn, and the companions follow into the same worktree.
 * The person's move from the composer (`choose`) goes at once when nothing
 * holds it, else it is queued as a request already allowed and goes the same
 * way, until the person cancels it. An agent that makes its own worktree
 * instead is left to it.
 */
export class WorkspaceMoves {
  private readonly requests = new Map<string, WorkspaceMoveRequest>()
  /** The fork each queued move of the person's goes on as (`choose`). */
  private readonly inputs = new Map<string, ForkInput>()
  private readonly declined = new Set<string>()
  private readonly moving = new Set<string>()
  private readonly settling = new Set<() => void>()
  /** The agents that asked to move and haven't heard how it went. */
  private readonly asked: AskedMoves
  /** Whether what the last host left may be told now (`resume`). */
  private resumed = false
  private readonly deps: Deps
  private alwaysAllowed: string[]

  constructor(deps: Deps) {
    this.deps = deps
    this.asked = new AskedMoves(deps.asked)
    this.alwaysAllowed = remembered(deps.file)
  }

  state(): WorkspaceMovesState {
    for (const id of this.requests.keys()) if (!this.deps.source(id)) {
      this.drop(id)
      this.asked.heard(id)
    }
    return { requests: [...this.requests.values()], alwaysAllowed: [...this.alwaysAllowed] }
  }

  /** Where this conversation's request stands, for the agent's status tool. */
  answerFor(conversationId: string): "asking" | "allowed" | "declined" | "moving" | undefined {
    if (this.moving.has(conversationId)) return "moving"
    if (this.declined.has(conversationId)) return "declined"
    // One the last host left is still to be answered, so its Fin reads as waiting on it and not as done.
    return this.requests.get(conversationId)?.state ?? (this.asked.isLeft(conversationId) ? "allowed" : undefined)
  }

  /** Who waits on a move of this conversation still to go: its agent, which ends its turn on it, or the person alone. */
  pending(conversationId: string): "agent" | "person" | undefined {
    const answer = this.answerFor(conversationId)
    if (!answer || answer === "declined") return undefined
    return this.asked.owed(conversationId) ? "agent" : "person"
  }

  /** The conversations a stopped host left are open again: each agent whose move it never finished hears where it is. */
  resume(): void {
    this.resumed = true
    for (const [id] of this.asked.left()) this.takeUp(id)
  }

  /** Once nothing runs in it, and a turn the last host cut short has gone on and ended. */
  private takeUp(conversationId: string): void {
    const left = this.resumed && !this.moving.has(conversationId) ? this.asked.left().find(([id]) => id === conversationId) : undefined
    if (!left) return
    const source = this.deps.source(conversationId)
    if (source && (source.busy || source.waiting || source.cut)) return
    if (!source || !this.deps.takeUp) return this.asked.heard(conversationId)
    this.moving.add(conversationId)
    void this.deps.takeUp(...left).then(() => this.asked.heard(conversationId), (error) => this.unmoved([conversationId], errorMessage({ error })))
      .finally(() => this.release([conversationId]))
  }

  /** The agent asked; returns what the tool tells it. */
  async ask(conversationId: string): Promise<string> {
    const source = this.deps.source(conversationId)
    if (!source) throw new Error("Mako isn't running this conversation, so it can't move it.")
    if (this.moving.has(conversationId)) return "Mako is moving this Session into this Thread's worktree now."
    const tier = this.deps.tier?.(conversationId)
    if (tier && READS_ONLY.has(tier))
      throw new Error(`This Thread is on ${accessTierInfo(tier).label}, where an agent changes no files, so it doesn't move onto a branch of its own. Keep to reading here; a branch comes with access that edits, which is the person's to choose.`)
    let request = this.requests.get(conversationId)
    // The person queued this move already; the agent asking for it too makes it the agent's, so it hears where it goes on.
    const chosen = request?.chosen
    if (request?.chosen) {
      delete request.chosen
      this.announce()
    }
    if (!request) {
      request = await this.request(conversationId, source, (project) => this.deps.tier || this.alwaysAllowed.includes(project) ? "allowed" : "asking")
      this.requests.set(conversationId, request)
      this.announce()
    }
    this.asked.asks(conversationId)
    const where = request.joins ? `into this Thread's worktree, on ${request.joins}` : "into a new worktree for this Thread, on a branch of its own"
    const carried = request.joins ? "" : carriedText(request)
    const others = request.companions ?? 0
    const when = others ? `When this turn and those of this Thread's ${others === 1 ? "other Session" : `${others} other Sessions`} here end, Mako moves them all` : "When this turn ends, Mako moves the Session"
    const then = `${when} ${where}${carried}, and sends you a message there to carry on. Finish this turn now: make no further edits here, and tell the user you'll continue in the worktree.`
    const why = chosen ? "the user chose to move this Thread" : this.deps.tier ? "a move onto this Thread's own branch is your own work"
      : this.alwaysAllowed.includes(request.project) ? "this project lets agents move without asking" : "the user allowed it"
    return request.state === "allowed"
      ? `Allowed: ${why}. ${then}`
      : `Asked the user. Their answer is in a card above the composer; worktree_status shows it. If they allow it: ${then} If they don't, keep working here.`
  }

  answer(id: string, answer: WorkspaceMoveAnswer): void {
    const request = [...this.requests.values()].find((candidate) => candidate.id === id)
    if (!request) return
    if (answer === "deny") {
      this.drop(request.conversationId)
      // The person calling off their own queued move declines nothing the agent asked.
      if (!request.chosen) this.declined.add(request.conversationId)
      // An agent already told it would move ended its turn on that, so it hears that it won't.
      if (!request.chosen && request.state === "allowed") {
        this.moving.add(request.conversationId)
        void this.unmoved([request.conversationId], "The user called the move off.").finally(() => this.release([request.conversationId]))
      } else this.asked.heard(request.conversationId)
      this.announce()
      return
    }
    if (answer === "always" && !this.alwaysAllowed.includes(request.project)) {
      this.alwaysAllowed = [...this.alwaysAllowed, request.project]
      this.remember()
    }
    request.state = "allowed"
    this.announce()
    this.settled(request.conversationId)
  }

  /** The person chose whether the changes that might be the Thread's, and those nobody can be named for, come too. */
  bring(id: string, bring: boolean): void {
    const request = [...this.requests.values()].find((candidate) => candidate.id === id)
    if (!request || Boolean(request.bring) === bring) return
    if (bring) request.bring = true
    else delete request.bring
    this.announce()
  }

  /** Agents in this project ask again. */
  forget(project: string): void {
    if (!this.alwaysAllowed.includes(project)) return
    this.alwaysAllowed = this.alwaysAllowed.filter((candidate) => candidate !== project)
    this.remember()
    this.announce()
  }

  /**
   * Move the Thread now, as a handoff to another place needs before it goes
   * on, so nothing is asked or queued. What its Sessions are finishing, a
   * turn or its checkpoint, gets a short wait; anything still going on then
   * refuses the move, saying what, and nothing moves. `carry` moves this
   * Session, `told` when its agent had asked to move; the Thread's other
   * Sessions here follow it, as `following`. The person's own move is `choose`.
   */
  async moveNow<T extends { session: { id: string } }>(conversationId: string, carry: (told: boolean) => Promise<T>, haste?: MoveHaste): Promise<{ moved: T; following: Promise<void> }> {
    this.already(conversationId)
    const held = await this.heldWithin(conversationId, () => this.thread(conversationId), this.deps.settleMs ?? SETTLE_MS)
    if (held) throw new Error(`${held.charAt(0).toUpperCase()}${held.slice(1)}, so the Thread can't move onto its own branch yet. Move it once ${held.includes("; ") ? "they're" : "that's"} done.`)
    return this.carryNow(conversationId, carry, haste)
  }

  /**
   * The person moved the Thread from the composer, so nothing is asked. With
   * nothing holding its Sessions it moves now, as `moveNow` does. While one
   * runs a turn or finishes something, the move is queued instead, as a
   * request already allowed that the person chose (`chosen`): it goes when
   * they've all settled (`go`), as `input`, its fork, and the person calls it
   * off with `answer(id, "deny")`. A move already queued for this Session is
   * the one returned.
   */
  async choose<T extends { session: { id: string } }>(conversationId: string, input: ForkInput, carry: (told: boolean) => Promise<T>): Promise<{ moved: T; following: Promise<void> } | { queued: WorkspaceMoveRequest }> {
    this.already(conversationId)
    const waiting = this.requests.get(conversationId)
    if (waiting?.state === "allowed") return { queued: waiting }
    if (!this.held(conversationId, this.thread(conversationId), true)) return this.carryNow(conversationId, carry)
    const source = this.deps.source(conversationId)
    if (!source) throw new Error("Mako isn't running this conversation, so it can't move it.")
    // An agent's request still asking is answered by the person's choice, and stays the agent's.
    const request = waiting ?? { ...await this.request(conversationId, source, () => "allowed"), chosen: true as const }
    // A move begun while its place was read answers this one.
    this.already(conversationId)
    request.state = "allowed"
    this.requests.set(conversationId, request)
    this.inputs.set(conversationId, input)
    this.announce()
    // What held it may have ended while its place was read.
    this.go(conversationId)
    return { queued: request }
  }

  /**
   * What the person's move of a Thread would meet now, for the composer to
   * say before it's chosen: the Sessions it brings along, and what holds it,
   * which a move chosen anyway is queued behind (`choose`). `lead` is the
   * Session on screen, when it is live; a Thread shown in the viewer has none
   * yet.
   */
  hold(lead: string | undefined, companions: readonly string[]): WorkspaceMoveHold {
    const ids = lead ? [lead, ...companions] : [...companions]
    const hold: WorkspaceMoveHold = {
      companions: companions.map((id) => {
        const title = this.deps.source(id)?.title
        return title ? { id, title } : { id }
      }),
    }
    if (ids.some((id) => this.moving.has(id))) hold.moving = true
    const held = this.held(lead, ids, true)
    if (held) hold.held = held
    return hold
  }

  /** A conversation changed: an allowed move whose turns have all ended goes ahead, and a move waiting on it looks again. */
  settled(conversationId: string): void {
    for (const wake of this.settling) wake()
    if (this.asked.isLeft(conversationId)) this.takeUp(conversationId)
    for (const request of this.requests.values())
      if (request.state === "allowed" && (request.conversationId === conversationId || this.deps.companions(request.conversationId).includes(conversationId)))
        this.go(request.conversationId)
  }

  private go(conversationId: string): void {
    if (this.moving.has(conversationId)) return
    const source = this.deps.source(conversationId)
    const companions = source ? this.deps.companions(conversationId).filter((id) => !this.moving.has(id)) : []
    if (source?.busy || companions.some((id) => this.deps.source(id)?.busy)) return
    const request = this.requests.get(conversationId)
    const waiting = source && this.held(conversationId, [conversationId, ...companions], false)
    if (waiting) {
      if (request && request.waiting !== waiting) {
        request.waiting = waiting
        this.announce()
      }
      return
    }
    const input = this.inputs.get(conversationId)
    if (!source) {
      this.drop(conversationId)
      this.asked.heard(conversationId)
      this.announce()
      return
    }
    const told = this.take([conversationId, ...companions])
    void this.deps.move(conversationId, { bring: request?.bring ?? false, tell: told.has(conversationId), ...input && { input } }).then(
      (lead) => {
        this.asked.heard(conversationId)
        return this.follow(conversationId, lead, companions, told)
      },
      async (error) => {
        if (!told.has(conversationId)) await this.deps.failed(conversationId, errorMessage({ error }), false)
        await this.unmoved(told, errorMessage({ error }))
        this.release([conversationId, ...companions])
      })
  }

  /**
   * What keeps these Sessions from moving, each named, as in "this session
   * is running a turn; “Helper” has background tasks running"; empty when nothing does.
   * A running turn counts only when `turns`; the agent's own move waits on
   * those quietly.
   */
  private held(lead: string | undefined, ids: readonly string[], turns: boolean): string {
    return ids.flatMap((id) => {
      const source = this.deps.source(id)
      const why = turns && source?.busy ? "is running a turn" : source?.waiting
      return why ? [`${id === lead ? "this session" : source?.title ? `“${source.title}”` : "another session"} ${why}`] : []
    }).join("; ")
  }

  /** `held` once nothing holds these Sessions, or after `ms` as it is then; `settled` wakes it. */
  private async heldWithin(lead: string, ids: () => readonly string[], ms: number): Promise<string> {
    const deadline = Date.now() + ms
    let held = this.held(lead, ids(), true)
    while (held && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          this.settling.delete(done)
          resolve()
        }
        const timer = setTimeout(done, deadline - Date.now())
        this.settling.add(done)
      })
      held = this.held(lead, ids(), true)
    }
    return held
  }

  /** The Session and the Thread's other Sessions in its checkout, which move with it. */
  private thread(conversationId: string): string[] {
    return [conversationId, ...this.deps.companions(conversationId)]
  }

  private already(conversationId: string): void {
    if (this.thread(conversationId).some((id) => this.moving.has(id))) throw new Error("Mako is already moving this Thread onto its own branch.")
  }

  /** Move the Session now, nothing holding it, its companions following. */
  private async carryNow<T extends { session: { id: string } }>(conversationId: string, carry: (told: boolean) => Promise<T>, haste?: MoveHaste): Promise<{ moved: T; following: Promise<void> }> {
    this.already(conversationId)
    const [, ...companions] = this.thread(conversationId)
    const told = this.take([conversationId, ...companions])
    let moved: T
    try {
      moved = await carry(told.has(conversationId))
    } catch (error) {
      // Whoever pressed the move hears the error; an agent that had asked for it too waits on Mako's word.
      void this.unmoved(told, errorMessage({ error })).finally(() => this.release([conversationId, ...companions]))
      throw error
    }
    this.asked.heard(conversationId)
    return { moved, following: this.follow(conversationId, moved.session.id, companions, told, haste) }
  }

  /** A new request for this Session's move, its place read, `state` from the project it moves in; the caller keeps it. */
  private async request(conversationId: string, source: MoveSource, state: (project: string) => WorkspaceMoveRequest["state"]): Promise<WorkspaceMoveRequest> {
    const place = await this.deps.place(conversationId, source.cwd)
    if ("refused" in place) throw new Error(place.refused)
    this.declined.delete(conversationId)
    const request: WorkspaceMoveRequest = {
      id: randomUUID(),
      conversationId,
      harness: source.harness,
      project: place.project,
      changed: place.changed,
      state: state(place.project),
    }
    if (source.title) request.title = source.title
    if (place.joins) request.joins = place.joins
    if (place.shares) request.shares = place.shares
    const companions = this.deps.companions(conversationId).length
    if (companions) request.companions = companions
    return request
  }

  private drop(conversationId: string): void {
    this.requests.delete(conversationId)
    this.inputs.delete(conversationId)
  }

  /** Mark these Sessions as moving; their own requests are answered by this move. Returns those whose agents had asked. */
  private take(ids: readonly string[]): Set<string> {
    const told = new Set(ids.filter((id) => this.requests.has(id) && !this.requests.get(id)?.chosen))
    for (const id of ids) {
      this.moving.add(id)
      this.drop(id)
      this.declined.delete(id)
    }
    this.announce()
    return told
  }

  /** These Sessions' agents asked to move and didn't: each goes on from the word it gets now. They read as moving until then. */
  private async unmoved(ids: Iterable<string>, message: string): Promise<void> {
    for (const id of ids) {
      await this.deps.failed(id, message, true)
      this.asked.heard(id)
    }
  }

  private release(ids: readonly string[]): void {
    for (const id of ids) this.moving.delete(id)
    this.announce()
  }

  /** The companions follow the Session the move began with, one at a time; one that can't is reported, and the rest still go. */
  private async follow(from: string, lead: string, companions: readonly string[], told: ReadonlySet<string>, haste?: MoveHaste): Promise<void> {
    // The Session they follow has arrived and may be at work there: its next turn's end doesn't wait on theirs.
    this.release([from])
    try {
      for (const id of companions)
        await this.deps.follow(id, told.has(id), lead, haste).then(
          () => this.asked.heard(id),
          (error) => told.has(id) ? this.unmoved([id], errorMessage({ error })) : this.deps.failed(id, errorMessage({ error }), false))
    } finally {
      this.release(companions)
    }
  }

  private announce(): void {
    this.deps.announce(this.state())
  }

  private remember(): void {
    mkdirSync(dirname(this.deps.file), { recursive: true })
    writeFileAtomicallySync(this.deps.file, JSON.stringify({ alwaysAllowed: this.alwaysAllowed }, null, 2))
  }
}

/**
 * What the agent hears comes along: the Thread's own changes, by the
 * journal's last writer of each line, and what stays.
 */
function carriedText(request: WorkspaceMoveRequest): string {
  const count = (n: number) => `${n} ${n === 1 ? "file" : "files"}`
  const shares = request.shares
  if (!shares) return request.changed ? `, taking only this Thread's own changes among the ${count(request.changed)} uncommitted in this checkout` : ""
  const parts = [`, taking this Thread's own uncommitted changes (${shares.thread.files ? count(shares.thread.files) : "none yet"})`]
  const others = shares.kept ?? shares.others.files + shares.person.files
  const unsure = shares.uncertain.files + shares.unattributed.files
  if (others) parts.push(`; other Threads' and the user's changes (${count(others)}) stay in the main checkout`)
  if (unsure) parts.push(request.bring
    ? `; the user chose to bring the ${count(unsure)} whose changes might be this Thread's or nobody can be named for`
    : `; ${count(unsure)} whose changes might be this Thread's or nobody can be named for stay, and once you've read them worktree_bring brings those that are this Thread's`)
  return parts.join("")
}
