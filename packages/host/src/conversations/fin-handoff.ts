import type { HeldPull, Report, ThreadParent } from "../contracts/agents.js"
import { ago } from "../contracts/agent-tools.js"
import type { KeptAnswer } from "../threads/index.js"

/*
 * What a new Fin is told of a finished one its work goes on from: a different task goes to a fresh Fin, and this is what
 * the old one leaves it. A start says so in `context`, or its brief names something of that Fin's (`goesOnFrom`).
 * Everything here is what Mako already holds, so it costs the lead nothing to write and is never a guess: what was asked,
 * reported and settled, and where its change stands. No transcript goes along: the new Fin is told how to look one up.
 */

/** The most each part holds, in characters: the whole is about 600 tokens at its fullest, and half that for most. */
const ASKED = 300
const RESULT = 900
const EARLIER = 200
const SETTLED = 220
/** How many earlier results, settled questions and files are named, the newest ones. */
const EARLIER_RESULTS = 2
const SETTLED_LINES = 6
const FILES = 12

/** A context this full, in tokens, costs more to go on with than a fresh Fin costs to start (`docs/access-and-steering.md`). */
const FULL = 100_000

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
  /** What it changed that hasn't landed, by path in its repository. */
  files: readonly string[]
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
 * edited or reported. Leads name those in every brief that builds on another's work, and hardly ever fill in `context`.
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
  const landed = facts.pulls.length > 0 && facts.pulls.every((pull) => pull.state === "merged")
  return [
    `- fin:${name} did the work before yours${facts.working ? " and is still at it" : ""}. Go on from what it found and settled: don't redo it. It was asked: ${cut(asked.brief.objective, ASKED)}`,
    ...(result ? [`- It reported ${result.status} ${ago(result.at, now)}: ${cut(result.summary, RESULT)}`] : []),
    ...results.slice(0, -1).slice(-EARLIER_RESULTS).map((report) => `- Before that, ${ago(report.at, now)}: ${cut(report.summary, EARLIER)}`),
    ...settled.map((line) => `- Settled with it: ${line}`),
    ...(pulls.length ? [`- Its pull requests: ${pulls.join(", ")}`] : []),
    ...(branch && !landed ? [`- Its branch is ${branch}, ${facts.onIt ? "which you start from" : "not in your checkout unless git log shows it"}.${files.length ? ` It changed ${files.slice(0, FILES).join(", ")}${files.length > FILES ? ` and ${files.length - FILES} more` : ""}.` : ""}`] : []),
    facts.readable
      ? `- For more, agents_read child ${name} gives its report, and thread_history with thread ${name} searches what it did: search for what you need, never read it whole.`
      : `- For more, ask your lead: its history is on another device.`,
  ]
}

/** What a send's answer adds for a Fin that finished and holds this much of it: the message went, and the next task may do better elsewhere. */
export function fullFinNote(name: string, used: number | undefined): string {
  return used === undefined || used < FULL ? "" : ` It still holds ${Math.round(used / 1000)}k tokens of the work it finished: give a different task to a fresh one, agents_start with context fin:${name}.`
}

function cut(text: string, limit: number): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line
}
