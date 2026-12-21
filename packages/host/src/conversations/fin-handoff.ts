import type { HeldPull, Report, ThreadParent } from "../contracts/agents.js"
import { pullKey, pullRef } from "../contracts/agents.js"
import { ago, type AgentContextInput, type AgentsSendInput, type AgentsStartInput } from "../contracts/agent-tools.js"
import type { KeptAnswer, ThreadStore } from "../threads/index.js"
import type { AgentsDeps } from "./agent-deps.js"
import type { FinCallers } from "./fin-callers.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"
import { resultLine } from "./lead-notes.js"
import type { Apex } from "./queued-starts.js"

/*
 * What a new Fin is told of a finished one its work goes on from: a different task goes to a fresh Fin, and this is what
 * the old one leaves it. A start says so in `context`, or its brief names something of that Fin's (`goesOnFrom`).
 * Everything here is what Mako already holds, so it costs the lead nothing to write and is never a guess: what was asked,
 * reported and settled, and where its change stands. No transcript goes along: the new Fin is told how to look one up.
 */

/** How long a finished Fin's result is news to the ones started after it: by then its branch has landed or gone stale. */
export const RECENT_RESULT_MS = 3 * 24 * 60 * 60_000

/** The most each part holds, in characters: the whole is about 600 tokens at its fullest, and half that for most. */
const ASKED = 300
const RESULT = 900
const EARLIER = 200
const OPEN = 500
const SETTLED = 220
/** How many earlier results, settled questions and files are named, the newest ones. */
const EARLIER_RESULTS = 2
const SETTLED_LINES = 6
const FILES = 12

/** A context this full, in tokens, costs more to go on with than a fresh Fin costs to start (`docs/access-and-steering.md`). */
const FULL = 100_000

/** A finished Fin's worktree: on this device with what it left uncommitted (undefined when Git couldn't say), gone from it, or where it ran. */
export type LeftWorktree =
  | { at: "here"; path: string; uncommitted?: readonly string[] }
  | { at: "gone" }
  | { at: "away"; where: string }

export interface HandoffFacts {
  name: string
  asked: ThreadParent["asked"]
  /** Whether it's at work now: it still owns its branch then. */
  working: boolean
  /** Its reports, oldest first, and what was answered to those that asked. */
  reports: readonly Report[]
  answerOf(report: string): Pick<KeptAnswer, "answer"> | undefined
  branch?: string
  /** Its pull requests, each as last read. */
  pulls: readonly { url: string; state?: HeldPull["state"] }[]
  /** What it committed that hasn't landed, by path in its repository; undefined where this host can't tell. */
  files?: readonly string[]
  /** Where the worktree of its own stands, when it had one: only there is what it never committed. */
  worktree?: LeftWorktree
  /** The new Fin starts from its branch or works on it. */
  onIt: boolean
  /** The new Fin runs where the old one's history is. */
  readable: boolean
}

/** The most Fins handed over because a brief names something of theirs, the newest ones: `context` can name any. */
export const HANDED_UNASKED = 2

/** What is a Fin's and nobody else's: its name, branch and pull requests, and what it was asked to edit and reported. */
export interface FinMarks {
  name: string
  branch?: string
  pulls: readonly string[]
  touches: readonly string[]
  reported: string
}

const FILE = /\/?[\w@.-]+(?:\/[\w@.-]+)+\.\w+/g

/**
 * Whether a brief goes on from a Fin's work, by what it names: the Fin, its branch or pull request, or a file the Fin
 * edited or reported. Leads name those in every brief that builds on another's work, and some models never fill in `context`.
 * Only what can't be taken for ordinary words counts.
 */
export function goesOnFrom(brief: string, fin: FinMarks): boolean {
  const words = new Set(brief.split(/[\s"'`,;()[\]]+/).map((word) => word.replace(/[.:!?]+$/, "")))
  const plain = (name: string) => !/[-/_\d]/.test(name)
  if (words.has(`fin:${fin.name}`) || !plain(fin.name) && words.has(fin.name)) return true
  if (fin.branch && !plain(fin.branch) && words.has(fin.branch)) return true
  if (fin.pulls.some((url) => words.has(url))) return true
  const its = [...fin.touches, ...fin.reported.match(FILE) ?? []]
  return (brief.match(FILE) ?? []).some((file) => its.some((own) => file === own || within(file, own) || within(own, file)))
}

/** One file, by its whole path and by its path in a checkout. */
const within = (whole: string, path: string) => whole.startsWith("/") && whole.endsWith(`/${path}`)

/** The handoff's lines, for the block beneath the new Fin's brief (`sharedBlock`). */
export function handoffLines(facts: HandoffFacts, now: number): string[] {
  const { name, asked, reports, branch, files } = facts
  const said = reports.filter((report) => !report.implicit)
  const results = said.filter((report) => report.status === "done")
  const result = results.at(-1) ?? [...reports].reverse().find((report) => report.status !== "progress")
  const pulls = facts.pulls.map((pull) => `${pull.url}${pull.state ? ` (${pull.state})` : ""}`)
  const settled = [
    ...said.flatMap((report) => {
      const answer = report.question ? facts.answerOf(report.id)?.answer : undefined
      return answer ? [`${cut(report.question!, SETTLED)} → ${cut(answer, SETTLED)}`] : []
    }),
    ...(asked.brief.packet?.decisions ?? []).map((text) => cut(text, SETTLED)),
    ...(asked.brief.packet?.rejected ?? []).map((text) => `Rejected: ${cut(text, SETTLED)}`),
    ...said.flatMap((report) => (report.note ? [cut(report.note, SETTLED)] : [])),
  ].slice(-SETTLED_LINES)
  // A branch that landed, or that it changed nothing on, is no news.
  const merged = facts.pulls.length > 0 && facts.pulls.every((pull) => pull.state === "merged")
  const landed = files?.length === 0 || merged
  const uncommitted = facts.worktree?.at === "here" && facts.worktree.uncommitted?.length
  return [
    `- fin:${name} did the work before yours${facts.working ? " and is still at it" : ""}. Go on from what it found and settled: don't redo it. It was asked: ${cut(asked.brief.objective, ASKED)}`,
    ...(result ? [`- It reported ${result.status} ${ago(result.at, now)}: ${cut(result.summary, RESULT)}`] : []),
    ...(result?.question && !facts.answerOf(result.id) ? [`- It left open: ${cut([result.question, ...(result.options ?? []).map(({ label, detail }) => `${label}${detail ? ` (${detail})` : ""}`)].join(" · "), OPEN)}`] : []),
    ...(result?.action ? [`- It left to do: ${cut(result.action, OPEN)}`] : []),
    ...results.slice(0, -1).slice(-EARLIER_RESULTS).map((report) => `- Before that, ${ago(report.at, now)}: ${cut(report.summary, EARLIER)}`),
    ...settled.map((line) => `- Settled with it: ${line}`),
    ...(pulls.length ? [`- Its pull requests: ${pulls.join(", ")}`] : []),
    ...(branch && !landed ? [`- ${files ? `Its change is on branch ${branch}, not landed yet` : `It worked on branch ${branch}`}${facts.onIt ? ", which you start from" : `: if your work uses it, merge ${facts.readable ? "that branch" : `origin/${branch}`} into yours first`}.${files ? ` It changed ${someOf(files, uncommitted ? FILES / 2 : FILES)}.` : ""}`] : []),
    ...uncommittedLine(facts, merged),
    facts.readable
      ? `- For more, ${result && result.summary.length > RESULT ? `agents_read child ${name} gives its whole report, and ` : ""}thread_history with thread "fin:${name}" searches what it read, did and said: search for what you need, never read it whole.`
      : `- For more, ask your lead: its history is on another device.`,
  ]
}

/**
 * What it never committed, which merging its branch doesn't bring: the files and where to copy them from, or why they
 * can't be. That worktree stays the old Fin's, so the new one changes nothing in it.
 */
function uncommittedLine({ worktree, readable, files }: HandoffFacts, merged: boolean): string[] {
  if (!worktree) return []
  if (worktree.at === "away") return [`- It ran ${worktree.where}: what it didn't commit and push is only there. If your work needs that, ask your lead.`]
  if (worktree.at === "gone") return merged ? [] : ["- Its worktree is gone, so what it may have left uncommitted can't be read there. If a file it names is missing, ask your lead."]
  const { path, uncommitted } = worktree
  if (!uncommitted) return [readable ? `- Mako couldn't read its worktree, ${path}, which may hold uncommitted files: look there, and change nothing in it.` : "- It may have left uncommitted files on your lead's device: ask your lead."]
  if (!uncommitted.length) return []
  return [`- It left files uncommitted, so no branch has them: ${someOf(uncommitted, files?.length ? FILES / 2 : FILES)}. ${readable
    ? `If your work uses them, read or copy them from its worktree, ${path}. Never commit, move or clean them there.`
    : "They're on your lead's device, where you can't read them: if your work uses them, ask your lead."}`]
}

/** What a send's answer adds for a Fin that finished and holds this much of it: the message went, and the next task may do better elsewhere. */
export function fullFinNote(name: string, used: number | undefined): string {
  return used === undefined || used < FULL ? "" : ` It still holds ${Math.round(used / 1000)}k tokens of the work it finished: give a different task to a fresh one, agents_start with context fin:${name}.`
}

/** What `FinHandoffs` is built on. */
export interface FinHandoffsParts {
  deps: Pick<AgentsDeps, "live" | "heldPullState" | "unlanded">
  store: () => ThreadStore | undefined
  now: () => number
  index: FinIndex
  states: FinStates
  callers: FinCallers
}

/** A start's `context`, its own Fins apart from the Threads it attaches. */
interface HandedOn { fins: ThreadParent[]; threads: AgentContextInput[] }

/** What this host holds of a lead's Fins, gathered for `handoffLines` and `fullFinNote`. */
export class FinHandoffs {
  private readonly parts: FinHandoffsParts
  /** Finished Fins whose lead was told how much of their work they still hold (`fullNote`). */
  private readonly fullTold = new Set<string>()

  constructor(parts: FinHandoffsParts) {
    this.parts = parts
  }

  /** A start's `context`: the caller's own Fins, whose work Mako sums up for the new one, and the other Threads, attached. */
  handedOn(apex: Apex, { context = [] }: Pick<AgentsStartInput, "context">): HandedOn {
    const fins = new Map<string, ThreadParent>()
    const threads = context.filter(({ thread }) => {
      const edge = this.parts.callers.resolve(apex, thread.trim().replace(/^@/, ""), false)
      if (edge) fins.set(edge.child, edge)
      return !edge
    })
    return { fins: [...fins.values()], threads }
  }

  /** The Fins a start goes on from: those in its `context`, and the newest finished ones its brief names something of (`goesOnFrom`). */
  before(apex: Apex, input: AgentsStartInput, brief: string): ThreadParent[] {
    const { fins } = this.handedOn(apex, input)
    const words = `${brief}\n${input.workspace?.base ?? ""}`
    const named = this.parts.store()!.edges().children(apex.thread).flatMap((edge) => {
      const result = fins.some(({ child }) => child === edge.child) || this.parts.states.stateOf(edge).kind !== "ended" ? undefined : resultAmong(this.parts.store()!.reportsOf(edge.child))
      if (!result || this.parts.now() - result.at > RECENT_RESULT_MS) return []
      const branch = this.branchOf(edge)
      const pulls = (result.artifacts ?? []).flatMap(({ kind, ref }) => (kind === "pull-request" ? [ref] : []))
      return goesOnFrom(words, { name: edge.name, ...(branch && { branch }), touches: edge.asked.touches ?? [], reported: resultLine(result), pulls }) ? [{ edge, at: result.at }] : []
    })
    return [...fins, ...named.sort((a, b) => b.at - a.at).slice(0, HANDED_UNASKED).map(({ edge }) => edge)]
  }

  /** What one leaves the Fin started from it. `here`: that one runs on this device. */
  async lines(edge: ThreadParent, input: AgentsStartInput, here: boolean): Promise<string[]> {
    const { deps, index, now, states } = this.parts
    const store = this.parts.store()!
    const branch = this.branchOf(edge)
    const state = states.stateOf(edge).kind
    const working = state === "working" || state === "starting"
    const unlanded = await deps.unlanded?.(edge.child).catch(() => null)
    // One Mako made a worktree for and no longer has on its list lost it, however that went.
    const lost = !working && deps.unlanded !== undefined && unlanded === undefined && edge.asked.workspace !== undefined
    const worktree: LeftWorktree | undefined = edge.placed ? { at: "away", where: edge.placed.target.kind === "device" ? `on ${edge.placed.target.name}` : "in the cloud" }
      : lost || unlanded?.gone ? { at: "gone" }
      : !unlanded ? undefined : { at: "here", path: unlanded.folder, ...(unlanded.uncommitted && { uncommitted: unlanded.uncommitted }) }
    const pulls = new Map(index.heldPullsOf(edge.child).map((pull): [string, HeldPull["state"] | undefined] => [pull.url, pull.state]))
    for (const { artifacts = [] } of index.reportsOf(edge.child).pulls) for (const { kind, ref } of artifacts) {
      const pull = kind === "pull-request" ? pullRef(ref) : undefined
      if (pull && ![...pulls.keys()].some((url) => pullRef(url)?.number === pull.number)) pulls.set(ref, deps.heldPullState?.(pullKey(pull)))
    }
    return handoffLines({
      name: edge.name,
      asked: edge.asked,
      working,
      reports: store.reportsOf(edge.child),
      answerOf: (report) => store.answerOf(report),
      ...(branch && { branch }),
      pulls: [...pulls].map(([url, state]) => ({ url, ...(state && { state }) })),
      ...(unlanded?.committed && { files: unlanded.committed }),
      ...(worktree && { worktree }),
      onIt: branch !== undefined && (input.workspace?.base === branch || input.workspace?.branch === branch),
      readable: here && !edge.placed,
    }, now())
  }

  /** Said once a Fin, as a send gives one that finished more work of the lead's own choosing (`fullFinNote`): the person's word on who does it stands. */
  fullNote(edge: ThreadParent, input: AgentsSendInput): string {
    if (input.forward || this.fullTold.has(edge.child)) return ""
    const state = this.parts.states.stateOf(edge)
    const conversation = this.parts.index.conversationOf(edge.child)
    if (state.kind !== "ended" || state.outcome !== "done" || state.decision || !conversation) return ""
    return fullFinNote(edge.name, this.parts.deps.live.session(conversation)?.usage?.used)
  }

  /** The note went out with a send. */
  told(edge: ThreadParent): void {
    this.fullTold.add(edge.child)
  }

  private branchOf(edge: ThreadParent): string | undefined {
    return this.parts.store()!.worktrees().find((worktree) => worktree.thread === edge.child)?.branch ?? edge.asked.workspace?.branch
  }
}

/** What a Fin found: its last result in its own words, before a turn's end Mako recorded for it. */
export function resultAmong(reports: readonly Report[]): Report | undefined {
  const results = reports.filter((report) => report.status === "done").reverse()
  return results.find((report) => !report.implicit) ?? results[0]
}

function someOf(files: readonly string[], most: number): string {
  return `${files.slice(0, most).join(", ")}${files.length > most ? ` and ${files.length - most} more` : ""}`
}

function cut(text: string, limit: number): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line
}
