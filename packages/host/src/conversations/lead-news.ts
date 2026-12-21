import { hostLog } from "../base/host-log.js"
import { insideOf, within } from "../base/path-style.js"
import type { Report, ThreadParent } from "../contracts/agents.js"
import { COLLIDE_FILES, collisionLine, quietLine } from "../contracts/children.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { ThreadStore } from "../threads/index.js"
import { lastStep } from "./agent-runs.js"
import type { AgentWakes } from "./agent-wakes.js"
import type { Mate } from "./fin-collisions.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import type { FinRows } from "./fin-rows.js"

/** A quiet Fin's notice (`QuietWatch`): no report row holds it, and it goes once heard. */
export const QUIET_PREFIX = "quiet:"

/** A collision's notice (`FinCollisions`): `collide:<thread>:<thread>`, one a pair, which no report row holds. */
export const COLLIDE_PREFIX = "collide:"

/** What `LeadNews` is built on. */
interface LeadNewsParts {
  deps: Pick<AgentsDeps, "harnessLabel" | "live">
  store: () => ThreadStore | undefined
  now: () => number
  generation: number
  stopped: () => boolean
  wakes: AgentWakes
  index: FinIndex
  states: FinStates
  rows: FinRows
}

/** What Mako notices about Fins at work and tells their Apex: one gone quiet, two changing the same file, and the lines its next digest carries. */
export class LeadNews {
  private readonly deps: LeadNewsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly generation: number
  private readonly stopped: () => boolean
  private readonly wakes: AgentWakes
  private readonly index: FinIndex
  private readonly states: FinStates
  private readonly rows: FinRows
  /** What each quiet Fin's notice read of it: its last step then, and whether that ran. */
  private readonly quietSteps = new Map<string, { since: number; step?: string; running?: true }>()
  /** By Apex, the moves of its Fins its next digest says, once. */
  private readonly movedNotes = new Map<string, string[]>()

  constructor(parts: LeadNewsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.generation = parts.generation
    this.stopped = parts.stopped
    this.wakes = parts.wakes
    this.index = parts.index
    this.states = parts.states
    this.rows = parts.rows
  }

  /**
   * A working Fin was quiet `QUIET_MS` since `since`: its Apex hears it once, in its digest, with its last step and
   * whether that still runs, so it decides (read it, ask it, stop it, or leave a long command be). Not a report: kept
   * nowhere, it changes how the Fin reads in nothing. A Fin whose spawn asked to be heard only on results, or never,
   * isn't named.
   */
  tellQuiet(child: string, since: number): void {
    const edge = this.store()?.edges().of(child)
    if (!edge || edge.closedAt !== undefined || edge.remote) return
    const wake = edge.asked.wake ?? "decisions"
    const conversation = this.states.askingConversation(child)
    const held = conversation ? this.deps.live.held(conversation) : undefined
    const blocks = held?.blocks.slice(-24) ?? []
    const harness = this.index.harnessOf(edge)
    const step = lastStep(blocks, harness)
    const tool = [...blocks].reverse().find((block) => block.type === "tool")
    const running = tool?.type === "tool" && (tool.status === "pending" || tool.status === "running") && blocks.at(-1) === tool
    const forMs = this.now() - since
    this.quietSteps.set(child, { since, ...(step && { step: step.slice(0, 400) }), ...(running && { running: true as const }) })
    // Its row reads quiet now, whoever its notice goes to.
    this.rows.childMoved(edge, true)
    hostLog("agents", "fin quiet", { op: edge.op, forMs, ...(step && { step }), ...(running && { running }), told: wake === "decisions" })
    if (wake !== "decisions") return
    const front = this.index.frontOf(edge.parent, edge.parentSession)
    if (!front) return
    const quiet = { since, forMs, ...(step && { step: step.slice(0, 400) }), ...(running && { running: true as const }) }
    const report: Report = {
      id: `${QUIET_PREFIX}${child}:${since}`,
      child: ThreadIdSchema.parse(child),
      status: "progress",
      summary: quietLine(quiet),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    }
    this.wakes.notice(front, {
      id: `notice:${report.id}`,
      report,
      label: `"${edge.name}" (${this.deps.harnessLabel(harness)})`,
      fin: { name: edge.name, harness },
      from: this.store()?.thread(edge.child)?.sessions[0] ?? edge.parentSession,
      quiet,
    })
  }

  /** What a quiet Fin's notice read of it, while it's quiet. */
  quietStepOf(child: string): { since: number; step?: string; running?: true } | undefined {
    return this.quietSteps.get(child)
  }

  /** A quiet stretch ended: the Fin did something, or left work. Its row reads as it is again. */
  quietChanged(child: string): void {
    this.quietSteps.delete(child)
    if (this.stopped()) return
    const edge = this.store()?.edges().of(child)
    if (edge) this.rows.childMoved(edge, true)
  }

  /**
   * Who a Thread may collide with: its open Fins, and as a Fin its Apex and that Apex's other open Fins, here. A change
   * counts from the later of the two starts, so what an Apex wrote before it started a Fin, or a Fin before its
   * sibling was started, is the base the other began from. A Fin placed elsewhere writes in another checkout.
   */
  mates(thread: string): Mate[] {
    const edges = this.store()?.edges()
    if (!edges) return []
    const here = (edge: ThreadParent) => edge.closedAt === undefined && !edge.placed && !edge.remote
    const mates = edges.children(thread).filter(here).map((edge): Mate => ({ thread: edge.child, since: edge.createdAt }))
    const own = edges.of(thread)
    if (!own || !here(own)) return mates
    mates.push({ thread: own.parent, since: own.createdAt })
    for (const edge of edges.children(own.parent)) if (edge.child !== thread && here(edge)) mates.push({ thread: edge.child, since: Math.max(own.createdAt, edge.createdAt) })
    return mates
  }

  /**
   * Two Threads of one Shiver each changed `files` in one folder: both rows say so, and their Apex hears it once a pair,
   * as Mako's own notice (never held, `asksNothing`) under the pair's ID, so the receipt its queue keeps (`carried`) says
   * it once across a restart. Files the pair shares after that ride the Apex's next digest and wake nobody. Neither Fin
   * is told: each would stop for the other. A pair whose spawns asked to be heard only on results, or never, isn't said.
   */
  tellCollision(a: string, b: string, files: readonly string[], first: boolean): void {
    const shared = this.states.sharedApex(a, b)
    if (!shared || this.stopped()) return
    const { apex, fin, other } = shared
    this.rows.childMoved(fin, true)
    if (other) this.rows.childMoved(other, true)
    hostLog("agents", "fins collided", { op: fin.op, ...(other && { with: other.op }), files: files.length, first })
    if ((fin.asked.wake ?? "decisions") !== "decisions" && (other?.asked.wake ?? "decisions") !== "decisions") return
    const front = this.index.frontOf(apex, fin.parentSession)
    if (!front) return
    const label = (edge: ThreadParent) => `"${edge.name}" (${this.deps.harnessLabel(this.index.harnessOf(edge))})`
    const collision = { mate: other?.child ?? apex, ...(other && { with: label(other) }), ...this.collidedIn(files, this.deps.live.session(front)?.cwd) }
    if (!first) {
      this.movedNote(apex, `${label(fin)} ${collisionLine(collision, true)}`)
      return
    }
    const report: Report = {
      id: `${COLLIDE_PREFIX}${a}:${b}`,
      child: ThreadIdSchema.parse(fin.child),
      status: "progress",
      summary: collisionLine(collision),
      implicit: true,
      ownerGeneration: this.generation,
      at: this.now(),
    }
    this.wakes.notice(front, {
      id: `notice:${report.id}`,
      report,
      label: label(fin),
      fin: { name: fin.name, harness: this.index.harnessOf(fin) },
      from: this.store()?.thread(fin.child)?.sessions[0] ?? fin.parentSession,
      collision,
    })
  }

  /** A collision's first files as its Apex's folder holds them, and how many more there are. */
  private collidedIn(files: readonly string[], folder: string | undefined) {
    const shown = files.slice(0, COLLIDE_FILES).map((file) => (folder && file !== folder && within(folder, file) ? insideOf(folder, file) : file))
    return { files: shown, more: files.length - shown.length }
  }

  /** One more line for an Apex's next digest. */
  movedNote(apex: string, line: string): void {
    this.movedNotes.set(apex, [...(this.movedNotes.get(apex) ?? []), line])
  }

  /** A Fin's move rides the next digest, said once: it never wakes its Apex by itself. From here it's that digest's. */
  takeMoved(conversation: string): string[] {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    const moved = (thread && this.movedNotes.get(thread)) || []
    if (thread) this.movedNotes.delete(thread)
    return moved
  }

  giveMoved(conversation: string, lines: readonly string[]): void {
    const thread = this.store()?.journalPlacement(conversation)?.thread
    if (thread) this.movedNotes.set(thread, [...lines, ...this.movedNotes.get(thread) ?? []])
  }
}
