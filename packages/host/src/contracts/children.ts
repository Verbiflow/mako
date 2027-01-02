import { EARLIER_REPORT_FOLLOW_UP, PREVIOUS_REPORT_FOLLOW_UP, PR_REPORT_FOLLOW_UP, REPORT_FOLLOW_UP_INSTRUCTIONS } from "./report-actions.js"
import { z } from "zod"
import { localWords } from "@mako/protocol/computer-words"
import { LISTED_AFTER, LISTED_FINS, LISTED_WAITING_ON, type ListedFin, type ListedFinState } from "@mako/protocol/thread-listing"
import { LEAD_ROLE, LEAD_WORD, APEX_WORD, ASKS_STARTED_IT, entryState, FIN_WORD, finsWord, SHIVER_WORD, STARTED_IT, UNFINISHED_WORDS, waitingStateWords, type Brief, type ChildRole, type ChildState, type DecisionPacket } from "./agents.js"
import { withoutShared } from "./shared-notes.js"
import type { Block } from "./conversation-session.js"
import { CHILDREN_BINDING, isProviderWork, type ChildLanding, type FinAnswered, type FinAsk, type NativeAgent, type NativeAgentRoster, type WaitingOn } from "./native-agents.js"
import type { Waiting } from "@mako/protocol/attention"
import { isLimitAsk } from "./fin-fallback.js"
import { readFinReports, type FinReportCard } from "./fin-reports.js"

/** Who an agent's words in a Thread are from, as their header names them: a Fin's lead, or a lead's Fins (a digest of their reports). */
export const YOUR_LEAD = `your ${LEAD_WORD}`
export const YOUR_FINS = `your ${FIN_WORD}s`
/** How builds that called every lead an Apex named a Fin's lead: read, never written. */
const YOUR_APEX_THEN = `your ${APEX_WORD}`
/** How the headers of earlier builds said the same two: read, never written. */
const LEGACY_FROM: ReadonlyMap<string, string> = new Map([[YOUR_APEX_THEN, YOUR_LEAD], ["your agents", YOUR_FINS]])

/** What a digest's hold for its burst's window names as the message it follows (`RequestWake.after`): none, it's Mako's. */
export const DIGEST_WAITS = "digest"
/** Digests an Apex takes in a minute, counted as they're sent; one past them waits for the next slot (`LiveDispatch`). */
export const WAKES_PER_MINUTE = 6
/** Past that, a digest that asks something goes at most this often: well inside the minute its Apex has to answer. */
export const ASK_EVERY_MS = 10_000
/**
 * An Apex at work on a turn is left to think: only a question or decision it can answer is steered into that turn. What
 * else its Fins report waits for the turn's end as one digest, unless the turn is still running this long after the
 * first of it, when that digest is steered in once (`AgentWakes`). A 30-Fin storm steered 40 times a minute into one
 * turn before this (`test:comms-storm`).
 */
export const FOCUS_MS = 2 * 60_000
/** An idle Apex waits this long after a notice for the others of its burst, then wakes once for all of them. */
export const WAKE_COALESCE_MS = 2_000
/**
 * A result of a `wait` on all of several Fins that gives their Apex nothing to act on waits for the rest, which that
 * Apex asked to hear together: at the latest this long after the first one held (`AgentWakes`). No other result is held.
 */
export const HOLD_RESULTS_MS = 5 * 60_000
/**
 * A window that shows a Thread, visible and focused, says so this often while it does (`mako:thread-watched`,
 * `ThreadViewers`), as a usage surface says it's shown: while the person watches an Apex's Thread, its results go to it
 * within the burst's window, never held for the rest of an all-wait.
 */
export const THREAD_WATCHED_MS = 60_000
/** What a window said of a Thread lapses this long after, two of its minutes and a half: one gone without a word stops counting. */
export const THREAD_WATCHED_LEASE_MS = 150_000
/**
 * A Fin that reads as working with nothing from it this long (no output, no step, no report) is named to its Apex once,
 * in its digest (`QuietWatch`): a hung turn otherwise reads as working until the person asks. A command that runs this
 * long makes no activity either, so the notice names it and the Apex decides.
 */
export const QUIET_MS = 15 * 60_000

/** A quiet Fin as its Apex's digest says it: how long nothing came of it, and its last step, still running or not. */
export function quietLine(quiet: { forMs: number; step?: string; running?: true }): string {
  const forWords = stoodFor(quiet.forMs)
  const how = !quiet.step
    ? `has shown no activity for ${forWords}`
    : quiet.running
      ? `has shown no activity for ${forWords}, its last step still running: ${quiet.step}`
      : `has shown no activity for ${forWords} since its last step: ${quiet.step}`
  return `${how}. It still reads as working.`
}

/**
 * Two Threads of one Shiver changed the same file in one folder (`FinCollisions`): how long their Apex's notice waits
 * for the rest of the burst, so a patch across forty shared files is one notice naming a few and counting the rest.
 */
export const COLLIDE_BURST_MS = 5_000
/** The files a collision names; the rest are a count. */
export const COLLIDE_FILES = 3

/** A collision as it's said: who else changed the files (another Fin by name; without one, the Apex), the first few, and how many more. */
interface CollisionSaid {
  with?: string
  files: readonly string[]
  more: number
}

/**
 * A collision as its Apex's digest says it, after the Fin's name: "and "docs" (Claude) both changed src/a.ts, src/b.ts
 * and 38 more." `also`: the pair was said before, and these are more of its files.
 */
export function collisionLine(collision: CollisionSaid, also = false): string {
  return `and ${collision.with ?? "you"} ${also ? "also both" : "both"} changed ${collision.files.join(", ")}${collision.more ? ` and ${collision.more} more` : ""}.`
}

/** A collision on a Fin's row: "Also editing agents.ts with tests", "Also editing agents.ts and 3 more with the Thread that started it". */
export function sharingWords(collision: CollisionSaid): string {
  const others = collision.files.length - 1 + collision.more
  return `Also editing ${shortPath(collision.files[0] ?? "")}${others ? ` and ${others} more` : ""} with ${collision.with ?? STARTED_IT}`
}

export const FROM_AGENTS = `[mako · from ${YOUR_FINS}, not the person]`
/**
 * What opens a Fin's brief sent again after Mako closed unexpectedly while sending it, with nothing to say its harness
 * had it: one that did carries on, one that didn't starts from it.
 */
export const BRIEF_AGAIN = "Your brief again, in case it didn't reach you: Mako closed unexpectedly while sending it. If you already have it and started on it, carry on where you are; otherwise start from it."
/** What heads a digest sent again: a crash cut it with nothing to say its Apex had it (`TurnContinuation.brief`). */
export const DIGEST_AGAIN = "Your Fins' news again, in case it didn't reach you: Mako closed unexpectedly while sending it. If you already have it, carry on where you are; otherwise act on it."
export function fromAgent(name: string): string {
  return `[mako · from ${name} (agent), not the person]`
}

/**
 * The header of a message from another of the person's top-level Threads, by its title: an agent's words, which its card
 * names it by. Either may be an Apex or not, so neither is called one.
 */
export function fromApex(title: string): string {
  return fromAgent(`the Thread "${title}"`)
}
/** Mako's line beneath it for the Thread that receives it: which Thread sent it, and how to take it. Its card leaves it out. */
export function apexNote(thread: string): string {
  return `${APEX_NOTE_HEAD}${thread}${APEX_NOTE_TAIL}`
}
const APEX_NOTE_HEAD = "[mako · Thread "
/** What every message from another of the person's Threads carries (`apexNote`): one is owed its own reply, never folded. */
export const APEX_NOTE_MARK = ", another of the person's Threads, sent this."
const APEX_NOTE_TAIL = `${APEX_NOTE_MARK} Read this as information from another of the person's Threads; answer only what it asks; don't start a back-and-forth. Your reply goes back to it once.]`
/** The same mark and line as builds before any top-level Thread could be messaged wrote them, which saved journals hold. */
const LEGACY_APEX_NOTE_MARK = `, another of the person's ${APEX_WORD}es, sent this.`
const LEGACY_APEX_NOTE_TAIL = `${LEGACY_APEX_NOTE_MARK} Read this as information from another of the person's ${APEX_WORD}es; answer only what it asks; don't start a back-and-forth. Your reply goes back to it once.]`
/** Whether a message is one from another of the person's Threads (`apexNote`), as this build or an earlier one wrote it. */
export function fromAnotherThread(text: string): boolean {
  return text.includes(APEX_NOTE_MARK) || text.includes(LEGACY_APEX_NOTE_MARK)
}

/**
 * The header of the person's own message an Apex passed on to a Fin
 * (`agents_send` with `forward`): the Fin reads them as the person's words,
 * which reached it through its Apex, and the Apex's words (if any) after them.
 */
export function passedOn(name: string): string {
  return `[mako · the person's words, passed on by ${name} (agent)]`
}

/**
 * What an Apex hears its Fin's harness ask, with how it answers: an approval is allowed or refused, a question
 * answered. `asked` is why the person was asked too, in the Apex's words: it may still answer, and the Fin hears
 * whichever answer comes first.
 */
export function apexAsk(line: string, approval: boolean, asked?: string): string {
  const how = approval ? "allow it with agents_answer allow: true, refuse it with allow: false" : "answer it with agents_answer"
  if (asked) return `${line}. Mako asked the person too, since ${asked}: they can answer it from their Inbox. You may still ${how}, or stop it with agents_stop; the first answer is the one it hears.`
  return `${line}. ${how[0]!.toUpperCase()}${how.slice(1)}, leave it to the person with person: true, or stop it with agents_stop.`
}

/** What an Apex below full access hears of its Fin's approval: the person's alone, who was asked. */
export function personsApproval(line: string, tier: string): string {
  return `${line}. Only the person can answer this approval: you're on ${tier}, and only a Thread on full access answers its ${FIN_WORD}s' approvals. Mako asked them in their Inbox and on their devices. Don't answer it; stop it with agents_stop if it's no longer needed.`
}

/** A Fin's ask only the person answers (a proposal, a value they type), as its Apex hears it. */
export function personsOwn(line: string): string {
  return `${line}. Only the person can answer this: Mako asked them in their Inbox and on their devices. Don't answer it; stop it with agents_stop if it's no longer needed.`
}

/** An answer to a Fin's question, beneath its header: the question it answers, then the answer. */
export function answerText(question: string, answer: string): string {
  return `Your question: ${question}\nAnswer: ${answer}`
}
/** Between the person's words a lead passed on and what it added. */
export const PASSED_ON_NOTE = `[mako · what ${YOUR_LEAD} adds]`
const PASSED_ON_NOTES = [PASSED_ON_NOTE, `[mako · what ${YOUR_APEX_THEN} adds]`]
/** Beneath a message that reached a Fin by stopping the headless run it was in and resuming its session in Mako. */
export const HANDED_OVER_NOTE = "[mako · to deliver this, Mako stopped your run and resumed your session here: your last step may have been cut off mid-way. Check what you had in flight (a command half-finished, a file half-written), then carry on with this message taken into account.]"

const AGENT_HEADER = /^\[mako · from (.+?)(?: \(agent\))?, not the person\]\n?/
const PASSED_ON_HEADER = /^\[mako · the person's words, passed on by (.+?) \(agent\)\]\n?/

/** Whether words came from Mako or an agent rather than the person typing them: only those carry Mako's header. */
export function sentByMako(text: string): boolean {
  return AGENT_HEADER.test(text) || PASSED_ON_HEADER.test(text)
}

/** A brief's lines for its Fin alone, who it is and how it reports: the person's card of the brief leaves them out. */
export function briefIntro(name: string): string {
  return `You're fin:${name}${INTRO_TAIL}`
}
const introTail = (lead: string) => `, a ${FIN_WORD}: another Thread, ${lead}, started you for one piece of work. It reads your reports, not this conversation.`
const INTRO_TAIL = `${introTail(YOUR_LEAD)} agents_list with scope shiver shows your ${SHIVER_WORD}: ${YOUR_LEAD} and the other ${FIN_WORD}s it started.`
/** The intro's tails as kept briefs still hold them: with the lead called an Apex, the scope named crew, and before a Fin could read its Shiver. */
const EARLIER_INTRO_TAILS = [
  `${introTail(YOUR_APEX_THEN)} agents_list with scope shiver shows your ${SHIVER_WORD}: ${YOUR_APEX_THEN} and the other ${FIN_WORD}s it started.`,
  `${introTail(YOUR_APEX_THEN)} agents_list with scope crew shows it and the other ${FIN_WORD}s it started.`,
  introTail(YOUR_APEX_THEN),
]
const briefClose = (lead: string, shell = "") => `When you finish, are blocked, or need a decision, call agents_report${shell}. Ending your turn without one tells ${lead} how it ended.`
export const BRIEF_CLOSE = briefClose(YOUR_LEAD)
/**
 * What a Fin hears once when a turn of its ends with no report that stands and nothing that wakes it: as its harness's
 * Stop hook's reason where the harness asks one before the turn ends (`FIN_STOP_ASK`), else as Mako's note, its next
 * turn (`FIN_REPORT_ASK`). Its end after that is its report, as it was before it was asked.
 */
const REPORT_ASK_TAIL = `Your ${LEAD_WORD} hears how your work stands only from it. Call agents_report now: done with what you did (and its pull request), failed with why, or blocked or needs-input with your question; waiting on a pull request's checks, progress with waitingOn. Then end your turn.`
export const FIN_STOP_ASK = `You haven't called agents_report this turn. ${REPORT_ASK_TAIL}`
export const FIN_REPORT_ASK = `Mako: your turn ended without agents_report. ${REPORT_ASK_TAIL}`
/** A brief's lines as builds before the names wrote them, still left out of its card. */
const LEGACY_INTRO = { head: "You're child:", tail: ", a Thread another Thread started to do one piece of work. It reads your reports, not this conversation." }
/** Builds before December 2026 named a shell command too, which isn't on a Fin's PATH: some ran it and lost a step. */
const SHELL_THEN = " (from a shell, `mako agents report`)"
/** `BRIEF_CLOSE` as kept briefs still hold it: with the shell command, and with the lead called an Apex. */
const EARLIER_BRIEF_CLOSES: readonly string[] = [briefClose(YOUR_LEAD, SHELL_THEN), briefClose(YOUR_APEX_THEN, SHELL_THEN)]

/**
 * When an Apex splits work into Fins, and how, said where it decides: `agents_start`'s description and a lead Fin's
 * brief (`LEAD_BRIEF`). Apexes ran independent pieces one after another (none of 23 Fins in the 14 days to 2026-11-26
 * started with `after`), and split one feature into Fins that edited the same file or read the same design whole,
 * each loading the same context and meeting the others at merge. So it says when not to split as well as how, and
 * asks for `touches`, which `agents_start` checks against the Fins already at work (`startOverlap`).
 */
const EARLIER_SPLIT_WORK = "Split only what's independent and big: pieces that don't need each other's decisions, each worth 15+ minutes. Breadth splits (separate questions, repos, modules, harness proofs, reviews); depth doesn't (one feature, one bug or one refactor is one Fin, or yours). Smaller than its brief would be: do it yourself. Start independent pieces in the same turn, never one after another; use after only when one needs another's output. Name the files each will edit in touches: two pieces on the same files are one piece. When the person asks for Fins, start them as asked."
/**
 * How a piece of work splits, and how it comes back together: where the Apex decides it (`APEX_DECIDE`), a lead
 * Fin's brief (`LEAD_BRIEF`) and, shorter, `agents_start`'s description (`START`). Independent pieces in one turn,
 * dependent ones with after, same-file ones together or stacked; then merged in order and checked as a whole.
 */
const SPLIT_WORK = `Independent means different files, no decision one needs from another, and separately testable: start those in the same turn, each in its own worktree, naming each one's files in touches. A piece that needs another's output waits with after; one on the same files as another goes in that ${FIN_WORD}, or stacks on its branch (workspace base: its branch) and merges after it. Depth doesn't split: one feature, bug or refactor is one ${FIN_WORD} however long. Breadth does: separate repos, modules, questions, reviews, platforms. When results come back, merge them in after-order, one at a time, running the checks that cover what both touched; after the last, run the whole affected suite yourself or with a verifier ${FIN_WORD}, and only then tell the person it's done. When the person asks for ${FIN_WORD}s, start them as asked.`

/** A scope-drift warning as its Apex's digest says it: another active Fin's declared `touches` were edited outside this Fin's own `touches`. */
export function scopeDriftLine(drift: { with: string; files: readonly string[]; more: number }): string {
  return `edited files outside its touches that belong to ${drift.with}: ${drift.files.join(", ")}${drift.more ? ` and ${drift.more} more` : ""}.`
}

/**
 * Merges a parent Fin's Decision Packet into a child's brief packet so children inherit the parent's Goal, Decisions,
 * Rejected Alternatives, Reference Patterns, and Source Ref verbatim without dropping constraints across hops.
 */
export function mergeDecisionPacket(
  parent: DecisionPacket | undefined,
  child: DecisionPacket | undefined,
  defaultSourceRef?: string,
): DecisionPacket | undefined {
  if (!parent && !child) return undefined
  const mergeList = (a?: readonly string[], b?: readonly string[]): string[] | undefined => {
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of [...(a ?? []), ...(b ?? [])]) {
      const trimmed = item.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
    }
    return out.length ? out : undefined
  }
  const goal = child?.goal ?? parent?.goal
  const decisions = mergeList(parent?.decisions, child?.decisions)
  const rejected = mergeList(parent?.rejected, child?.rejected)
  const patterns = mergeList(parent?.patterns, child?.patterns)
  const sourceRef = child?.sourceRef ?? parent?.sourceRef ?? defaultSourceRef
  if (!goal && !decisions && !rejected && !patterns && !sourceRef) return undefined
  return {
    ...(goal && { goal }),
    ...(decisions && { decisions }),
    ...(rejected && { rejected }),
    ...(patterns && { patterns }),
    ...(sourceRef && { sourceRef }),
  }
}

/** Who does a task, decided before acting on it: in a deliberate Apex's role line (`apexRole`), with how it splits. */
export const APEX_DECIDE = `Honor explicit directions. Route changes to the current owner first. In another ${APEX_WORD}'s area offer a handoff unless already requested. In nobody's area but recurring: do it, then tell the person in a line that it could be an ${APEX_WORD}'s. Yours and small (under ~15 minutes, one area of files, or a question): do it in your turn. Yours and big: skip optional starts once verified. One ${FIN_WORD} per independent piece, the rest in your turn. ${SPLIT_WORK}`

/** How an Apex answers its Fins' reports: the person hears what needs them, together, and nothing else. */
export const APEX_QUIET = "On a report that changes nothing for the person, end your turn without a word; tell them what needs them in one message."
/** Beneath a lead Fin's brief, for it alone: it leads Fins of its own. */
const previousLeadBrief = `You lead ${FIN_WORD}s of your own: with agents_start, start a ${FIN_WORD} for each independent piece of this work worth 15 minutes or more, and do the rest yourself. ${SPLIT_WORK} ${APEX_QUIET}`
export const LEAD_BRIEF = `Honor existing owners first. Skip optional starts once verified. ${previousLeadBrief}`
/** `LEAD_BRIEF` as earlier builds wrote it: kept briefs still hold it, and a card leaves it out as it leaves out this one. */
const EARLIER_LEAD_BRIEFS: ReadonlySet<string> = new Set([
  previousLeadBrief,
  `You're an ${APEX_WORD} too: with agents_start, start a ${FIN_WORD} for each independent piece of this work worth 15 minutes or more, and do the rest yourself. ${SPLIT_WORK} ${APEX_QUIET}`,
  `You're an ${APEX_WORD} too: with agents_start, start a ${FIN_WORD} for each piece of this work worth one, and do the rest yourself. ${EARLIER_SPLIT_WORK} ${APEX_QUIET}`,
  `You're an ${APEX_WORD} too: start ${FIN_WORD}s for the pieces of this work with agents_start. To split work, first map the files each piece touches. Start every independent piece in the same turn, never one after another; a piece that needs another's result waits for it with after, and one that edits the same lines as another goes on that Fin's branch (workspace base: its branch) and merges after it. ${APEX_QUIET}`,
])
/** How a Fin writes its last report, whose reader has other work: a result first, what it can act on, and an end. */
export const FINAL_REPORT = "Your final report: the outcome and pull request first, what you need and from whom, then exact paths, commits and numbers, what you checked and what you didn't. Then stop; long evidence goes in a file it names."
/**
 * When work is shown working, said beneath every brief and in a deliberate Apex's briefing: by judgement, not on
 * every turn. Its Apex reviews it through the finish report it already reads; there's no other review.
 */
export const PROOF_OF_DONE = "Prove significant work: show a feature, UI change or interaction bug working with Mako Control, recorded if it's interactive, else a screenshot, and attach it to your report. Skip proof for questions, chat and small or non-visual changes."
/** Lines of a brief as earlier builds wrote them, which a card leaves out as it leaves out today's. */
const EARLIER_BRIEF_LINES: ReadonlySet<string> = new Set([
  EARLIER_REPORT_FOLLOW_UP,
  PR_REPORT_FOLLOW_UP,
  PREVIOUS_REPORT_FOLLOW_UP,
  "Your final report reads: Outcome / PR / Needs / Cost / Lesson.",
  "Prove significant work works: for a feature, UI or UX change, or an interaction bug, show it with Mako Control, a recording for anything interactive and a screenshot for a static result, and attach it to your report. Skip proof for questions, chat and small or non-visual changes; a greeting or a quick answer never gets a recording.",
])

/** The instruction files a checkout has changed and not committed (`instructionEdits`), by their place in it. */
export interface InstructionEdits {
  folder: string
  files: string[]
}

/** Heads a brief's line for its Fin alone, naming what its worktree lacks of the project's instructions: the card leaves it out. */
const INSTRUCTION_EDITS_HEAD = "Instructions not in your worktree: "

/**
 * A Fin's worktree is made from commits, so it lacks the instruction files its project's checkout has changed and not
 * committed. They're named, never copied in, where the Fin would commit them as its own.
 */
export function instructionEditsLine(edits: InstructionEdits): string {
  return `${INSTRUCTION_EDITS_HEAD}${edits.folder} has uncommitted changes to ${edits.files.join(", ")}, so your worktree has them as last committed. Read them there before you start: they're the project's instructions as they stand. Don't copy them into your worktree.`
}

/** What a Fin's first turn reads: who asked, as an agent's words, and everything it knows of the work; a lead's, how it splits its work. */
export function briefText(brief: Brief, name: string, role?: ChildRole, edits?: InstructionEdits, shared?: string): string {
  const lines = [
    fromAgent(YOUR_LEAD),
    briefIntro(name),
    "",
    brief.objective,
  ]
  if (brief.packet) {
    const packetLines: string[] = []
    if (brief.packet.goal) packetLines.push(`Goal: ${brief.packet.goal}`)
    if (brief.packet.decisions?.length) packetLines.push("Decisions & why:", ...brief.packet.decisions.map((item) => `- ${item}`))
    if (brief.packet.rejected?.length) packetLines.push("Rejected alternatives (do not re-introduce):", ...brief.packet.rejected.map((item) => `- ${item}`))
    if (brief.packet.patterns?.length) packetLines.push("Reference patterns / non-goals:", ...brief.packet.patterns.map((item) => `- ${item}`))
    if (brief.packet.sourceRef) packetLines.push(`Source context (pull via thread_search or thread_read only if needed): ${brief.packet.sourceRef}`)
    if (packetLines.length) lines.push("", "Decision Packet (inherited verbatim):", ...packetLines)
  }
  if (brief.doneWhen?.length) lines.push("", "Done when:", ...brief.doneWhen.map((item) => `- ${item}`))
  if (brief.boundaries?.length) lines.push("", "Boundaries:", ...brief.boundaries.map((item) => `- ${item}`))
  if (edits?.files.length) lines.push("", instructionEditsLine(edits))
  if (shared) lines.push("", shared)
  lines.push("", ...(brief.output ? [`Your report carries: ${brief.output}`] : []), FINAL_REPORT, PROOF_OF_DONE)
  if (role === LEAD_ROLE) lines.push("", LEAD_BRIEF)
  lines.push("", BRIEF_CLOSE, REPORT_FOLLOW_UP_INSTRUCTIONS)
  return lines.join("\n")
}

/** Whether `text` is a brief: it carries the line every brief ends on, as this build or an earlier one wrote it. */
export function isBrief(text: string): boolean {
  return [BRIEF_CLOSE, ...EARLIER_BRIEF_CLOSES].some((close) => text.includes(close))
}

/**
 * Words an agent wrote into a Thread (`fromAgent`, `FROM_AGENTS`), read from
 * their own header, so a saved transcript and a live one say the same: who
 * wrote them as the header names them (`YOUR_LEAD`, `YOUR_FINS`, an earlier
 * build's words for either read as them), and the words after it, less a
 * brief's lines for its Fin alone and Mako's line beneath another Apex's
 * message (`apexNote`); for the person's own message an Apex passed
 * on, what it added. Undefined for the person's own words.
 */
export interface AgentWords {
  from: string
  body: string
  passedOn?: { added?: string }
  /** A wake's reports as data (`readFinReports`), each drawn as a message from its Fin; the body is then the Apex's alone. */
  reports?: FinReportCard[]
}

export function agentWords(raw: string): AgentWords | undefined {
  const text = withoutShared(raw)
  const passed = PASSED_ON_HEADER.exec(text)
  if (passed) {
    const rest = text.slice(passed[0].length)
    const note = PASSED_ON_NOTES.find((candidate) => rest.includes(`\n\n${candidate}\n`))
    const [said, added] = note ? rest.split(`\n\n${note}\n`) : [rest]
    return { from: spoken(passed[1]!), body: said!.trim(), passedOn: { ...(added?.trim() && { added: added.trim() }) } }
  }
  const header = AGENT_HEADER.exec(text)
  if (!header) return undefined
  const { text: words, reports } = readFinReports(text)
  const body = words
    .slice(header[0].length)
    .split("\n")
    .filter((line) => line !== BRIEF_CLOSE && line !== REPORT_FOLLOW_UP_INSTRUCTIONS && !EARLIER_BRIEF_CLOSES.includes(line) && line !== FINAL_REPORT && !EARLIER_BRIEF_LINES.has(line) && line !== PROOF_OF_DONE && line !== LEAD_BRIEF && !EARLIER_LEAD_BRIEFS.has(line) && !briefIntroLine(line) && !line.startsWith(INSTRUCTION_EDITS_HEAD) && !(line.startsWith(APEX_NOTE_HEAD) && (line.endsWith(APEX_NOTE_TAIL) || line.endsWith(LEGACY_APEX_NOTE_TAIL))))
    .join("\n")
    .trim()
  return { from: spoken(header[1]!), body, ...(reports.length && { reports }) }
}

function spoken(from: string): string {
  return LEGACY_FROM.get(from) ?? from
}

function briefIntroLine(line: string): boolean {
  return (line.startsWith("You're fin:") && (line.endsWith(INTRO_TAIL) || EARLIER_INTRO_TAILS.some((tail) => line.endsWith(tail)))) || (line.startsWith(LEGACY_INTRO.head) && line.endsWith(LEGACY_INTRO.tail))
}

/** A Fin's name as an agent may write it: `fin:<name>`, `child:<name>` as builds before the names taught it, or bare. */
export function finName(ref: string): string {
  return ref.startsWith("fin:") ? ref.slice("fin:".length) : ref.startsWith("child:") ? ref.slice("child:".length) : ref
}

type ToolCallBlock = Extract<Block, { type: "toolCall" }>

/**
 * A message that went from an Apex's conversation to a Fin, as its transcript
 * keeps it: the Apex's `agents_send` (to whom, and whether it passed on the
 * person's message), or the person's own written straight to the Fin with no
 * turn of the Apex's (`direct`).
 */
export interface Routed {
  to: string
  forward: boolean
  text?: string
  direct?: true
}

/**
 * A call on Mako's `mako` server that routed a message to a Fin, read from
 * the call itself (its server, its tool and its arguments, as every harness's
 * decoder names them), so a live turn and a saved one draw the same line.
 */
export function routedCall(block: ToolCallBlock): Routed | undefined {
  if (block.tool?.kind !== "mcp" || block.tool.server !== "mako" || block.tool.tool !== "agents_send") return undefined
  const call = RoutedCallSchema.safeParse(block.arguments)
  if (!call.success || peerOf(call.data.to) !== undefined) return undefined
  const { to, forward, text } = call.data
  return { to: finName(to), forward: forward === true, ...(text?.trim() && { text: text.trim() }) }
}
const RoutedArgsSchema = z.lazy(() => z.looseObject({ to: z.string().min(1), forward: z.boolean().optional(), text: z.string().optional(), kind: z.enum(["ask", "answer", "handoff", "fyi"]).optional(), re: z.string().optional(), task: z.string().optional() }))
/** Whom an `agents_send` to another top-level Thread names, after its `apex:` or `thread:`; undefined for a Fin. */
function peerOf(to: string): string | undefined {
  const prefix = ["apex:", "thread:"].find((each) => to.startsWith(each))
  return prefix && to.slice(prefix.length)
}

/**
 * A message a Thread sent an Apex or another top-level Thread (`agents_send` to `apex:<name>` or `thread:<handle>`),
 * as its sender's transcript keeps the call: to
 * whom, what kind (as the host reads one with no kind: an answer when it names what it follows, else an ask), its task
 * and its words. The answer's `request` is the key its Between Apexes row goes by.
 */
export interface ApexSent {
  to: string
  kind: "ask" | "answer" | "handoff" | "fyi"
  task?: string
  text?: string
}

/** The call on Mako's `mako` server that sent another Apex a message, read from the call alone, live and saved alike. */
export function apexSentCall(block: ToolCallBlock): ApexSent | undefined {
  if (block.tool?.kind !== "mcp" || block.tool.server !== "mako" || block.tool.tool !== "agents_send") return undefined
  const call = RoutedCallSchema.safeParse(block.arguments)
  const to = call.success ? peerOf(call.data.to) : undefined
  if (!call.success || to === undefined) return undefined
  const { kind, re, task, text } = call.data
  return { to, kind: kind ?? (re !== undefined ? "answer" : "ask"), ...(task?.trim() && { task: task.trim() }), ...(text?.trim() && { text: text.trim() }) }
}

/** An object's JSON, as a harness keeps a call's arguments and Mako writes its answers. */
const JsonObjectText = z.string().transform((text, context) => {
  try {
    if (text.trimStart().startsWith("{")) return JSON.parse(text)
  } catch {
    // Read as no object below.
  }
  context.addIssue({ code: "custom", message: "not an object's JSON" })
  return z.NEVER
})
const RoutedCallSchema = z.lazy(() => z.union([RoutedArgsSchema, JsonObjectText.pipe(RoutedArgsSchema)]))

/** Where an `agents_send` landed, read from its result's text: undefined for a refusal, or a result a harness kept only in part. */
export function routedAnswer(text: string): RoutedAnswer | undefined {
  return JsonObjectText.pipe(RoutedAnswerSchema).safeParse(text).data
}
const RoutedAnswerSchema = z.lazy(() => z.object({ child: z.string(), request: z.string(), delivery: z.enum(["turn", "steer", "queued", "interrupt"]) }))
export type RoutedAnswer = z.infer<typeof RoutedAnswerSchema>

/** What the person is shown a child as: the one reading `rollup`, the strip, the panel and the phone group it by. */
export type ChildGroup = "needs" | "working" | "queued" | "idle" | "failed" | "done"

/** The order children are listed in, everywhere: what needs the person first, so it never falls behind "+N". */
export const CHILD_GROUPS: readonly ChildGroup[] = ["needs", "working", "queued", "idle", "failed", "done"]

/**
 * A child entry's state: `childState`'s, as its entry carries it. An entry from
 * a host before `child.state` says only its roster state, which is read as
 * plainly as it can be: waiting is idle there, since it can't say on whom.
 */
export function childStateOf(agent: NativeAgent): ChildState {
  if (agent.child?.state) return agent.child.state
  switch (agent.state.kind) {
    case "working":
      return { kind: "working", ...(agent.state.activity && { step: agent.state.activity }) }
    case "waiting":
      return { kind: "idle" }
    case "completed":
      return { kind: "ended", outcome: "done" }
    case "canceled":
      return { kind: "ended", outcome: "stopped" }
    case "failed":
      return { kind: "ended", outcome: "failed", reason: agent.state.error }
    case "unknown":
      return { kind: "ended", outcome: "failed", reason: agent.state.reason }
  }
}

/**
 * Where a Fin stands for the person. A question on its Apex is the Apex's
 * to answer, so that Fin is still at work as far as the person goes, and one
 * that finished with a decision its Apex makes is done. An idle one has
 * nothing running and nothing asked, and is open for a next message, so it
 * is neither working nor done.
 */
export function childGroup(state: ChildState): ChildGroup {
  switch (state.kind) {
    case "queued":
      return "queued"
    case "starting":
    case "working":
      return "working"
    case "blocked":
      return state.on === "lead" ? "working" : "needs"
    case "idle":
      return "idle"
    case "ended":
      // Ended without a result: open for its next message, its Apex's to send on. Neither failed nor done.
      if (endedUnfinished(state)) return "idle"
      return state.outcome === "failed" || state.unfinished ? "failed" : state.decision?.on === "person" ? "needs" : "done"
  }
}

/** What a Fin waits on someone to answer, whatever its state: a blocked Fin's question or approval, or the decision a done one leaves. */
export interface OpenAsk {
  question: string
  on: "lead" | "person" | "approval"
  ask?: FinAsk
  /** It finished: what's asked is a decision its work leaves, not what it waits on to go on. */
  done?: true
}

export function openAsk(state: ChildState): OpenAsk | undefined {
  if (state.kind === "blocked") return { question: state.question, on: state.on, ...(state.ask && { ask: state.ask }) }
  if (state.kind === "ended" && state.decision) return { ...state.decision, done: true }
  return undefined
}

/** A retained question keeps the Fin in Needs you, even when its latest turn is working or finished. */
export function finGroup(agent: NativeAgent): ChildGroup {
  const state = childStateOf(agent)
  if (!agent.child?.questions?.length) return childGroup(state)
  const current = openAsk(state)
  if (current?.on === "lead" && agent.child.questions.every(question => question.ask.id === current.ask?.id)) return childGroup(state)
  return "needs"
}

/** The person's questions on this Fin. A roster refresh can carry the same ask in both places. */
export function personQuestions(agent: NativeAgent): OpenAsk[] {
  const current = openAsk(childStateOf(agent))
  const questions = current && current.on !== "lead" ? [current] : []
  if (!agent.child?.questions?.length) return questions
  const seen = new Set(current?.ask ? [current.ask.id] : [])
  for (const question of agent.child.questions) {
    if (seen.has(question.ask.id)) continue
    seen.add(question.ask.id)
    questions.push({ ...question, on: "person" })
  }
  return questions
}

/**
 * A proposal's first answer (`FinAsk.review`): the way to where its change is shown, in an allow's place, since it's
 * never approved from its ask.
 */
export const REVIEW_THE_CHANGE = "Review the change"

/** Where a proposal is approved, said where no way there is offered (the web app's cards). */
export const REVIEW_ON_MAC = localWords("Approve it in Automations or the Inbox on your Mac, where its change is shown.")

/** Words that keep things as they are, which never stand in an allow's place. */
const KEEPS = /^(decline|refuse|reject|deny|not now|keep|leave|cancel|no)\b/i

/**
 * An approval's two answers as every surface says them: a harness's "Allow once" and "Refuse", a named ask's own, or a
 * proposal's way to its change and its Decline. A named ask's last option keeps things as they are and its first,
 * beside it, allows: a proposal's one option (Decline) is its keep, never its allow.
 */
export function approvalWords(ask: Pick<FinAsk, "named" | "options" | "review">) {
  const options = ask.named ? (ask.options ?? []) : []
  const keep = options.at(-1)
  const allow = options.length > 1 && !KEEPS.test(options[0]!.label.trim()) ? options[0] : undefined
  return { allow: ask.review ? REVIEW_THE_CHANGE : (allow?.label ?? "Allow once"), refuse: keep?.label ?? "Refuse" }
}

/** How a done Fin's decision for the person reads, before its question: "Done · needs you: Merge #371?". */
export const DONE_NEEDS_YOU = "Done · needs you"

/** Keep the subject visible even when the Inbox folds a long question to one line. */
export function questionWords({ question, ask }: Pick<OpenAsk, "question" | "ask">): string {
  return ask?.subject ? `${ask.subject} · ${question}` : question
}

/** An open ask's words where the person reads it: its question, after `DONE_NEEDS_YOU` for a decision. */
export function askWords(ask: Pick<OpenAsk, "question" | "done" | "ask">): string {
  const question = questionWords(ask)
  return ask.done ? `${DONE_NEEDS_YOU}: ${question}` : question
}

/**
 * A Fin's line beside its name, the one wording every pane reads it in (the Shiver card, the Overview, the rail, the
 * phone and the digest): what it asks the person (`askWords`); what it asks the Thread that started it, saying so
 * ("Asks the Thread that started it: Should an expired token be dropped?"), never as an Apex's, since that Thread may
 * be none; else its state's line (`childLine`, `now` for one that ticks).
 */
export function finLine(state: ChildState, now?: number): string | undefined {
  const ask = openAsk(state)
  if (ask?.on === "lead") return `${ASKS_STARTED_IT}: ${ask.question}`
  if (ask) return askWords(ask)
  return childLine(state, now)
}

/** A Fin's row while Mako lands its pull request, in place of its state's line: "Lands #12 when its checks pass". */
export function landingLine({ pull, phase }: ChildLanding): string {
  if (phase === "waiting") return `Lands ${pull} when its checks pass`
  return phase === "merging" ? `Merging ${pull}` : `${pull} is in the merge queue`
}

/**
 * What a Fin's ask of the person makes its Apex's row, banner and mark say: the Fin's name before its line. A limit's
 * notice asks nothing and is no Fin's: it needs the person, and its line already says what ran out.
 */
export function finAskWaiting(ask: Pick<FinAsk, "id" | "kind">, name: string, line: string): Waiting {
  if (isLimitAsk(ask.id)) return { for: "needs-you", line }
  return { for: ask.kind === "approval" ? "approval" : "question", line: `${name}: ${line}` }
}

/**
 * Who answered a Fin's question, while it works on the answer: "You answered: Merge", "The Thread that started it
 * answered: Merge". Answers kept before their header was left off lose it here, and one with nothing else in it says
 * nothing.
 */
export function answeredWords(answered: FinAnswered): string | undefined {
  const answer = (agentWords(answered.answer)?.body ?? answered.answer).trim()
  return answer ? `${answered.by === "person" ? "You" : capitalized(STARTED_IT)} answered: ${answer}` : undefined
}

type ListedWaitingOn = NonNullable<Extract<ListedFinState, { kind: "idle" }>["waitingOn"]>[number]

const FIN_NOTE = 200
const finNote = (text: string) => (text.length > FIN_NOTE ? `${text.slice(0, FIN_NOTE - 1)}…` : text)

const listedWaitingOn = (item: WaitingOn): ListedWaitingOn => {
  switch (item.kind) {
    case "pull-request":
      return { ...item, ref: finNote(item.ref) }
    case "person":
      return { kind: "person", what: finNote(item.what) }
    case "other":
      return { kind: "other", text: finNote(item.text) }
  }
}

/**
 * A Fin's state as its Apex's row says it: `ChildState` without a blocked Fin's ask or a done one's, which the row's
 * `asking` says, its words cut to a row's length. Each field is named, since what a new one is the gateway refuses.
 */
function listedFinState(state: ChildState): ListedFinState {
  switch (state.kind) {
    case "queued":
      return {
        kind: "queued",
        reason: state.reason,
        ahead: state.ahead,
        ...(state.after?.length && { after: state.after.slice(0, LISTED_AFTER).map(finNote) }),
        ...(state.held && { held: finNote(state.held) }),
        ...(state.refused && { refused: finNote(state.refused) }),
        ...(state.apexStopped && { apexStopped: true as const }),
      }
    case "working":
      return {
        kind: "working",
        ...(state.step && { step: finNote(state.step) }),
        ...(state.phase && { phase: finNote(state.phase) }),
        ...(state.answered && { answered: { by: state.answered.by, answer: finNote(state.answered.answer) } }),
      }
    case "blocked":
      return { kind: "blocked", question: finNote(state.question), on: state.on }
    case "ended":
      return {
        kind: "ended",
        outcome: state.outcome,
        ...(state.reason && { reason: finNote(state.reason) }),
        ...(state.unfinished && { unfinished: true as const }),
        ...(state.decision && { decision: { question: finNote(state.decision.question), on: state.decision.on } }),
      }
    case "starting":
      return { kind: "starting", step: state.step }
    case "idle":
      return {
        kind: "idle",
        ...(state.waitingOn?.length && { waitingOn: state.waitingOn.slice(0, LISTED_WAITING_ON).map(listedWaitingOn) }),
        ...(state.since !== undefined && { since: state.since }),
      }
  }
}

/**
 * An Apex's Fins as its row lists them for every other device (`ListedFin`, link version 19 on): its roster, in the
 * order every surface on its owner draws it. Undefined while it has none. The same list while the roster is the same
 * one (a roster is built again, never changed), so whoever reads it on every batch orders and writes out nothing, and
 * tells that no Fin moved by the list being the one it had.
 */
export function listedFins(children: readonly NativeAgent[] | undefined): ListedFin[] | undefined {
  if (!children?.length) return undefined
  const held = listedOfRoster.get(children)
  if (held) return held.fins
  const fins = orderedChildren(children.filter((agent) => agent.child)).slice(0, LISTED_FINS).map((agent): ListedFin => ({
    thread: agent.child!.thread,
    name: finNote(agent.child!.name ?? agent.title ?? FIN_WORD),
    harness: agent.provider,
    ...(agent.title && agent.title !== agent.child!.name && { title: finNote(agent.title) }),
    state: listedFinState(childStateOf(agent)),
    startedAt: new Date(agent.startedAt ?? agent.observedAt).toISOString(),
  }))
  const listed = fins.length ? fins : undefined
  listedOfRoster.set(children, { fins: listed })
  return listed
}

/** Each roster's Fins as listed (`listedFins`), kept for as long as the roster is. */
const listedOfRoster = new WeakMap<readonly NativeAgent[], { fins: ListedFin[] | undefined }>()

const childrenOfFins = new WeakMap<readonly ListedFin[], readonly NativeAgent[]>()

/**
 * The roster entries a row's Fins stand for, on a device that isn't their Apex's owner: the same selectors read them
 * (`rollup`, `pipsOf`, `childLine`), in `orderedChildren`' order, so every device counts, orders and names them as
 * the owner does. The same array while the row's Fins are.
 */
export function finsAsChildren(fins: readonly ListedFin[] | undefined): readonly NativeAgent[] {
  if (!fins?.length) return NO_CHILDREN
  const held = childrenOfFins.get(fins)
  if (held) return held
  const children = orderedChildren(fins.map((fin): NativeAgent => {
    const at = Date.parse(fin.startedAt)
    return {
      nativeId: `mako-child:${fin.thread}`,
      title: fin.title ?? fin.name,
      work: "agent",
      background: true,
      state: entryState(fin.state),
      bindingId: CHILDREN_BINDING,
      provider: fin.harness,
      observedAt: at,
      startedAt: at,
      child: { thread: fin.thread, name: fin.name, origin: "started", state: fin.state },
    }
  }))
  childrenOfFins.set(fins, children)
  return children
}

const NO_CHILDREN: readonly NativeAgent[] = []
const childrenOfRoster = new WeakMap<NativeAgentRoster, readonly NativeAgent[]>()

/** A roster's children, in the order `orderedChildren` gives: the same array while the roster is the same. */
export function rosterChildren(roster: NativeAgentRoster | undefined): readonly NativeAgent[] {
  if (!roster) return NO_CHILDREN
  const held = childrenOfRoster.get(roster)
  if (held) return held
  const children = roster.agents.some((agent) => !isProviderWork(agent)) ? orderedChildren(roster.agents.filter((agent) => !isProviderWork(agent))) : NO_CHILDREN
  childrenOfRoster.set(roster, children)
  return children
}

/** Children grouped in `CHILD_GROUPS`' order, the oldest first within each, as the strip's tabs and the panel's sections stand. */
export function orderedChildren(children: readonly NativeAgent[]): NativeAgent[] {
  const rank = (agent: NativeAgent) => CHILD_GROUPS.indexOf(finGroup(agent))
  return [...children].sort((left, right) => rank(left) - rank(right) || (left.startedAt ?? left.observedAt) - (right.startedAt ?? right.observedAt))
}

/** How many of an Apex's Fins stand in each group: the rail's badge, the strip's count, the panel's headings and the phone's list. */
export interface Rollup {
  total: number
  needs: number
  working: number
  queued: number
  idle: number
  failed: number
  done: number
}

const EMPTY_ROLLUP: Rollup = { total: 0, needs: 0, working: 0, queued: 0, idle: 0, failed: 0, done: 0 }
const rollups = new WeakMap<readonly NativeAgent[], Rollup>()

/** The one count of an Apex's Fins every surface shows: the same object while the Fins are. */
export function rollup(children: readonly NativeAgent[]): Rollup {
  if (!children.length) return EMPTY_ROLLUP
  const held = rollups.get(children)
  if (held) return held
  const counts = { ...EMPTY_ROLLUP, total: children.length }
  // A cold Inbox uses this count to fetch rosters. Count each Fin once even if its latest turn is settled.
  for (const child of children) counts[finGroup(child)] += 1
  rollups.set(children, counts)
  return counts
}

export function sameRollup(left: Rollup, right: Rollup): boolean {
  return left.total === right.total && left.needs === right.needs && left.working === right.working &&
    left.queued === right.queued && left.idle === right.idle && left.failed === right.failed && left.done === right.done
}

/** Each group's words after its count, in the one vocabulary every surface uses. */
export function groupWords(group: ChildGroup, count: number): string {
  switch (group) {
    case "needs":
      return count === 1 ? "needs you" : "need you"
    default:
      return group
  }
}

/** The groups that hold Fins, in `CHILD_GROUPS`' order: "2 need you · 5 working · 1 idle". */
export function rollupLine(counts: Rollup): string {
  return CHILD_GROUPS.filter((group) => counts[group] > 0).map((group) => `${counts[group]} ${groupWords(group, counts[group])}`).join(" · ")
}

/**
 * The short form, where a chip has the room for a few words: how many Fins, then what needs the person and what's
 * working, or with neither the first group there is. "4 Fins · 3 working"; every number in it is one `rollupLine`
 * says, so no two surfaces can disagree.
 */
export function rollupChip(counts: Rollup): string {
  const live = (["needs", "working"] as const).filter((group) => counts[group] > 0)
  const shown = live.length ? live : CHILD_GROUPS.filter((group) => counts[group] > 0).slice(0, 1)
  return [finsWord(counts.total), ...shown.map((group) => `${counts[group]} ${groupWords(group, counts[group])}`)].join(" · ")
}

/** The badge's words, for screen readers and tips: "12 Fins: 2 need you · 5 working · 2 queued · 3 done". */
export function rollupLabel(counts: Rollup): string {
  return counts.total ? `${finsWord(counts.total)}: ${rollupLine(counts)}` : finsWord(0)
}

const STEP_CHARS = 60
const HOME = /\/(?:Users|home)\/[^/\s]+/g
/** A tool's label (`identifyTool`'s) and the verb its step reads with. */
const VERB = new Map([
  ["Shell", "Running"], ["Script", "Running"], ["Read", "Reading"], ["Lints", "Reading lints in"], ["Edit", "Editing"],
  ["Write", "Writing"], ["Delete", "Deleting"], ["Move", "Moving"], ["List", "Listing"], ["Search", "Searching"], ["Find", "Finding"],
])
const WRAPPERS = new Set(["npx", "sudo", "time", "env", "nohup", "exec", "command"])

/** A path as a person reads it in a line: its file or folder name. */
function shortPath(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, "")
  return trimmed.split(/[/\\]/).filter(Boolean).at(-1) ?? trimmed
}

/** What a command line does, in its first few words: "gh pr checks 340", "npm run typecheck"; "" when only setup. */
function commandGist(command: string): string {
  const quoted = /^(?:z|ba)?sh\s+-l?c\s+(['"])(.*)\1\s*$/.exec(command.trim())
  if (quoted) return commandGist(quoted[2]!)
  const segment = command.split(/\s*(?:&&|\|\||;|\|)\s*/).map((part) => part.trim())
    .find((part) => part && !/^(?:cd|export|source|set|true|:|echo)\b/.test(part) && !/^\w+=\S*$/.test(part))
  if (!segment) return ""
  const tokens = segment.split(/\s+/)
  while (tokens.length && (WRAPPERS.has(tokens[0]!) || /^\w+=/.test(tokens[0]!))) tokens.shift()
  if (tokens[0] === "timeout") tokens.splice(0, 2)
  const kept: string[] = []
  for (const token of tokens) {
    if (kept.length === 4 || /^-|[<>|$'"`(){}]|\d>&/.test(token)) break
    kept.push(/[/\\]/.test(token) ? shortPath(token) : token)
  }
  return kept.join(" ")
}

/**
 * A Fin's step as a phrase, not the raw tool call: "Running gh pr checks 340" for
 * "Shell cd /Users/you/… && gh pr checks 340 -R … 2>&1 | awk …", "Editing dock.tsx" for an edit's full path. A step
 * that names no tool keeps its words, with home folders shortened. Also reads steps hosts recorded before this.
 */
export function readableStep(step: string | undefined): string | undefined {
  if (!step) return step
  const label = [...VERB.keys()].find((verb) => step === verb || step.startsWith(`${verb} `))
  const rest = label ? step.slice(label.length).trim().replace(/…$/, "") : ""
  const phrase = !label
    ? step.replace(HOME, "~")
    : label === "Shell" || label === "Script"
      ? (() => { const gist = commandGist(rest); return gist ? `Running ${gist}` : "Running a command" })()
      : label === "Search" || label === "Find"
        ? `${VERB.get(label)} ${rest.replace(HOME, "~")}`.trim()
        : `${VERB.get(label)} ${shortPath(rest)}`.trim()
  return phrase.length > STEP_CHARS ? `${phrase.slice(0, STEP_CHARS - 1).trimEnd()}…` : phrase
}

/**
 * What a child's state says in a line: its question, its phase or step, why it waits, or how it ended. With `now`, a
 * Fin waiting on what its report named says for how long: "Waiting on acme/app#371 checks · 12m".
 */
export function childLine(state: ChildState, now?: number): string | undefined {
  switch (state.kind) {
    case "queued":
      if (state.refused) return "Not started: it couldn't start"
      if (state.held) return `Not started: ${state.held} didn't finish`
      if (state.evidence) return state.evidence
      if (state.after?.length) return `Starts after ${state.after.join(", ")}`
      return state.ahead ? `Queued: ${state.ahead} ahead` : "Queued: next to start"
    case "starting":
      return "Starting"
    case "working":
      if (state.quiet) return quietRowWords(state.quiet, now)
      return state.phase ?? (state.answered && answeredWords(state.answered)) ?? readableStep(state.step) ?? "At work"
    case "blocked":
      return state.question
    case "idle":
      return state.waitingOn?.length ? waitingStateWords(state.waitingOn, state.since, now) : "Idle: a message gives it its next turn"
    case "ended":
      return state.decision?.question ?? state.reason
  }
}

/**
 * A quiet Fin's line on its row: how long nothing has come of it, and its last step then. "Quiet 18m · last step: Running
 * npm test, still running". Without `now`, the time is left out (a surface that doesn't tick).
 */
function quietRowWords(quiet: { since: number; step?: string; running?: true }, now?: number): string {
  const time = now === undefined ? "" : stoodFor(now - quiet.since)
  const head = time ? `Quiet ${time}` : "Quiet"
  const step = readableStep(quiet.step)
  return step ? `${head} · last step: ${step}${quiet.running ? ", still running" : ""}` : head
}

/** How long a Fin has stood as it does, one unit: "25s", "18m", "1h 4m", "3 d". Nothing under a second. */
export function stoodFor(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 1) return ""
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return `${Math.floor(hours / 24)} d`
  const rest = minutes % 60
  return rest ? `${hours}h ${rest}m` : `${hours}h`
}

/** A row's time, and the sentence that says what it means. */
interface TimeWords {
  time: string
  title: string
}

/**
 * A row's time and what it means. It's how long the Fin has stood as it does (`childSince`), which on an ended row
 * would read as how long it ran, so that one says "ago"; the sentence says it whole in every state.
 */
export function timeWords(state: ChildState, stood: string): TimeWords {
  if (!stood) return { time: "", title: "" }
  switch (state.kind) {
    case "queued":
      return { time: stood, title: `Queued for ${stood}` }
    case "starting":
      return { time: stood, title: `Starting for ${stood}` }
    case "working":
      return { time: stood, title: state.step?.startsWith("Waiting for ") ? `Waiting for ${stood}` : `On this turn for ${stood}` }
    case "blocked":
      return { time: stood, title: `Asked ${stood} ago` }
    case "idle":
      return { time: stood, title: `${state.waitingOn?.length ? "Waiting" : "Idle"} for ${stood}` }
    case "ended":
      return { time: `${stood} ago`, title: `${endedUnfinished(state) ? capitalized(UNFINISHED_WORDS) : { done: "Finished", failed: "Failed", stopped: "Stopped" }[state.outcome]} ${stood} ago` }
  }
}

/** `timeWords` for a time in milliseconds. */
export function childTime(state: ChildState, ms: number): TimeWords {
  return timeWords(state, stoodFor(ms))
}

/** A child's state in one word, as its strip and its tip say it. */
export function childWord(state: ChildState): string {
  switch (state.kind) {
    case "queued":
      return "Queued"
    case "starting":
      return "Starting"
    case "working":
      return state.quiet ? "Quiet" : "Working"
    case "blocked":
      return state.on === "lead" ? ASKS_STARTED_IT : state.on === "approval" ? "Needs approval" : "Needs your answer"
    case "idle":
      return state.waitingOn?.length ? "Waiting" : "Idle"
    case "ended":
      if (endedUnfinished(state)) return capitalized(UNFINISHED_WORDS)
      return state.outcome === "done" ? (state.decision?.on === "person" ? DONE_NEEDS_YOU : "Done") : state.outcome === "failed" ? "Failed" : "Stopped"
  }
}

/**
 * A Fin whose turn ended without a result (`Report.unfinished`): it reads so, never "Done" or "Failed". One stopped
 * for want of an account is unfinished too, and reads "Stopped".
 */
export function endedUnfinished(state: ChildState): boolean {
  return state.kind === "ended" && state.outcome === "failed" && state.unfinished === true
}

export function capitalized(words: string): string {
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}
export const DIGEST_RESTART_HINT = "Fin reports may have arrived around the restart; agents_list shows each Fin's latest."

/**
 * A change to an Apex's Shiver that happened outside its turn, said as a centred line in its transcript: a Fin moved to
 * another account or harness ("Docs pass moved to Claude (work)", why under it), or stopped by the person ("Token sweep
 * stopped by you"). A Fin it started or stopped itself is already its own tool row.
 */
interface MembershipLine {
  label: string
  detail: string
}

export function membershipLine(change: { kind: "moved"; fin: string; to: string; why: string } | { kind: "stopped"; fin: string }): MembershipLine {
  if (change.kind === "moved") return { label: `${change.fin} ${change.to.charAt(0).toLowerCase()}${change.to.slice(1)}`, detail: change.why }
  return { label: `${change.fin} stopped by you`, detail: "A message to it resumes it." }
}
