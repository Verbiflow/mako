import type { AgentsStartInput } from "../contracts/agent-tools.js"
import type { AgentsPlaceInput, Report, ThreadParent } from "../contracts/agents.js"
import type { ThreadStore } from "../threads/index.js"
import { noteLine } from "./agent-tool-compact.js"
import { notesOfStart, resultLine } from "./lead-notes.js"
import { noteLine as sharedLine, notesForBrief, notesSince, personLines, sharedBlock, siblingLines, type SiblingFacts } from "../contracts/shared-notes.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { Apex } from "./queued-starts.js"
import { firstLine } from "./fin-words.js"
import type { FinStates } from "./fin-states.js"
import type { FinCallers } from "./fin-callers.js"
import { type FinHandoffs, RECENT_RESULT_MS, resultAmong } from "./fin-handoff.js"

/** What `FinNotes` is built on. */
interface FinNotesParts {
  deps: Pick<AgentsDeps, "notes">
  store: () => ThreadStore | undefined
  now: () => number
  states: FinStates
  callers: FinCallers
  handoffs: FinHandoffs
}

/** A lead's shared notes as its Fins hear them: with a start, with a message, and each once. */
export class FinNotes {
  private readonly deps: FinNotesParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly states: FinStates
  private readonly callers: FinCallers
  private readonly handoffs: FinHandoffs
  /** When each Fin was last given what its lead's shared notes gained (`notesNews`). */
  private readonly notesHeard = new Map<string, number>()

  constructor(parts: FinNotesParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.states = parts.states
    this.callers = parts.callers
    this.handoffs = parts.handoffs
  }

  /**
   * What a new Fin reads beneath its brief of its lead's other work: what the Fins it goes on from leave it
   * (`FinHandoffs`), the shared notes that bear on it, the Fins it was started after with what they found, and those at
   * work beside it. `here`: it runs where the notes file is.
   */
  async sharedFor(apex: Apex, input: AgentsStartInput, here: boolean): Promise<string> {
    const about = [input.brief.objective, ...(input.brief.packet?.decisions ?? []), ...(input.brief.packet?.rejected ?? []), ...(input.brief.boundaries ?? []), ...(input.brief.doneWhen ?? []), ...(input.touches ?? [])].join("\n")
    const notes = this.deps.notes
    const after = new Set((input.after ?? []).flatMap((ref) => this.callers.resolve(apex, ref, false)?.child ?? []))
    const before = this.handoffs.before(apex, input, about)
    const siblings = this.store()!.edges().children(apex.thread).flatMap((edge): SiblingFacts[] => {
      if (before.includes(edge)) return []
      const waited = after.has(edge.child)
      const ended = this.states.stateOf(edge).kind === "ended"
      const result = waited || ended ? this.resultOf(edge.child) : undefined
      const report = result && (waited || this.now() - result.at < RECENT_RESULT_MS) ? result : undefined
      if (!report && ended) return []
      const branch = edge.asked.workspace?.branch
      return [{ name: edge.name, about: firstLine(edge.asked.brief.objective), ...(branch && { branch }), ...(edge.asked.touches && { touches: edge.asked.touches }), ...(report && { result: resultLine(report) }), ...(waited && { waited }) }]
    })
    const handedOver = (await Promise.all(before.map((edge) => this.handoffs.lines(edge, input, here)))).flat()
    const kept = notes ? notesForBrief(notes.read(apex.thread), about, here ? notes.path(apex.thread) : undefined) : []
    return sharedBlock([
      ...handedOver,
      ...personLines(apex.said, about),
      ...siblingLines(siblings, about, input.touches),
      // What a handoff says already isn't said again as a note.
      ...kept.filter((line) => !handedOver.some((said) => said.endsWith(line.replace(/^- /, "")))),
    ])
  }

  resultOf(child: string): Report | undefined {
    return resultAmong(this.store()!.reportsOf(child))
  }

  async sharedToPlace(apex: Apex, input: AgentsStartInput): Promise<Pick<AgentsPlaceInput, "shared">> {
    const shared = await this.sharedFor(apex, input, false)
    return shared ? { shared } : {}
  }

  /** What a start told its lead's shared notes (`notesOfStart`), once it went ahead: only where the lead runs. */
  noteStart(apex: Apex, input: AgentsStartInput, child: string): void {
    if (apex.away) return
    const earlier = this.store()!.edges().children(apex.thread).filter((edge) => edge.child !== child)
    this.deps.notes?.add(apex.thread, notesOfStart(input.brief, earlier.map((edge) => ({ name: edge.name, boundaries: edge.asked.brief.boundaries })), this.now()), true)
  }

  /**
   * What the shared notes gained since this Fin last heard from its lead and that bears on it, beneath the message it's
   * getting anyway: nothing is sent for a note alone. A host that restarted counts from the Fin's start again.
   */
  notesNews(edge: ThreadParent, message: string): string {
    const notes = this.deps.notes
    if (!notes || edge.remote) return ""
    const news = sharedBlock(notesSince(notes.read(edge.parent), this.notesHeard.get(edge.child) ?? edge.createdAt, `${edge.asked.brief.objective}\n${(edge.asked.touches ?? []).join("\n")}`, `fin:${edge.name}`, message))
    this.notesHeard.set(edge.child, this.now())
    return news
  }

  /** A question answered, as the shared notes keep it: what was asked and what was decided. */
  noteAnswer(edge: ThreadParent, question: string, answer: string, by: "lead" | "person"): void {
    if (!edge.remote) this.deps.notes?.add(edge.parent, [{ kind: "decided", at: this.now(), by, text: `${noteLine(question, 240)} → ${sharedLine(answer)}` }])
  }
}
