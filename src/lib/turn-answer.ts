import type { PlacedSection } from "@/lib/exchanges"
import { pairTools } from "@/lib/tools"
import type { ToolCall } from "@/extend/slots"

/**
 * Which of a settled stretch's replies stay in view when its fold is closed (`turnRows`). The stretch's answer is its
 * trailing run of answering sections, as it always was; around it, three things the old rule hid now stay drawn under
 * the closed line, and two things it showed no longer count as the answer:
 *
 * - The real answer before housekeeping (`HOUSEKEEPING`): a reply, then a to-do update, a status check, a wait or a
 *   report, then perhaps a short sign-off ("Watching #38"). The answer stays beside the sign-off.
 * - The last substantive reply of a stretch that ends in work: the agent answered, then ran a call or two more
 *   (`LATER_CALLS`). Before a steer, any amount of work: the reply is what the person was reacting to.
 * - The reply right before a question the person answered, and the question's row with it.
 * - An empty reply is never the answer; a Codex `commentary` message is a progress note, never the answer; a short
 *   first-person progress note at the head of the answer folds when a much longer reply closes it.
 *
 * What it reads of a reply is its words alone (`ReplyRead`), so every surface that draws a turn (the desk, the web
 * client, a phone) gets the same answer from the same sections.
 */

/** A reply this long or longer can be an answer of its own (trimmed characters), unless it's a progress note. */
export const SUBSTANTIVE = 180
/** A reply no longer than this, with no structure, can be a sign-off after the answer. */
export const SIGN_OFF = 260
/** How much longer than the sign-off the answer before it must be. */
const OVER_SIGN_OFF = 1.5
/** A progress note this short or shorter, at the head of the answer, folds when a reply at least twice its length closes it. */
const NARRATION = 320
/** The most calls other than housekeeping a stretch may run after its last reply and still keep that reply in view. */
export const LATER_CALLS = 2

/**
 * Calls an agent makes to tidy up or wait once it has answered: its to-do list, a background command's output or its
 * end, a timed wait. Each harness's own names, as its vocabulary declares them (`packages/sessions/src/harnesses`).
 */
export const HOUSEKEEPING = new Map([
  ["claude", new Set(["TodoWrite", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "BashOutput", "TaskOutput", "KillShell", "TaskStop", "ScheduleWakeup", "Monitor"])],
  ["codex", new Set(["update_plan", "wait", "sleep"])],
  ["cursor", new Set(["updateTodos", "readTodos", "AwaitShell"])],
  ["devin", new Set(["todo_write", "get_output", "kill_shell"])],
  ["grok", new Set(["todo_write", "get_command_or_subagent_output", "kill_command_or_subagent"])],
  ["opencode", new Set(["todowrite"])],
  ["antigravity", new Set(["update_steps"])],
])

/**
 * Mako's own tools that only read where things stand, wait, or file the agent's report: whatever the harness, a call
 * of these after an answer is housekeeping. Every other `mako` tool acts (starts, sends, opens, merges, moves).
 */
export const MAKO_HOUSEKEEPING: ReadonlySet<string> = new Set([
  "agents_list", "agents_status", "agents_read", "agents_wait", "agents_report",
  "pull_request_status", "worktree_status", "workspace_status", "app_status", "app_logs", "port_holder", "thread_history",
  "wait", "thread",
])

/** Whether `call`, run by `harness`, is housekeeping (`HOUSEKEEPING`, `MAKO_HOUSEKEEPING`). */
export function isHousekeeping(call: Pick<ToolCall, "name" | "tool">, harness: string | undefined): boolean {
  if (call.tool.server === "mako") return call.tool.tool !== undefined && MAKO_HOUSEKEEPING.has(call.tool.tool)
  return harness !== undefined && (HOUSEKEEPING.get(harness)?.has(call.name) ?? false)
}

const STRUCTURE = /(?:^#{1,6}\s+\S|^```|^\|.+\|\s*$)/m
const LIST_ITEM = /^\s*(?:[-*+]|\d+\.)\s+\S/gm
/** How a progress note opens: the agent saying what it is about to do, or is doing. */
const PROGRESS = /^(?:(?:ok(?:ay)?|alright|all right|good|great|right|now|next|first|then|so)\b[,.!:]?\s+)*(?:i(?:'ll|’ll| will| am going to|'m going to|’m going to|'m|’m| am| need to| want to| should)\b|let me\b|let's\b|let’s\b|going to\b|(?:checking|looking|reading|running|starting|continuing|trying|waiting|searching|investigating|digging)\b)/i

/** One reply's words, as the selector weighs them. */
interface ReplyRead {
  text: string
  phase: "commentary" | "partial_answer" | "final_answer" | undefined
  /** It carries an attachment or a proposed plan: never empty, and never a mere sign-off. */
  media: boolean
}

function readReply(section: Extract<PlacedSection, { kind: "prose" }>): ReplyRead {
  let text = ""
  let phase: ReplyRead["phase"]
  let media = false
  for (const block of section.message.blocks) {
    if (block.type === "text") {
      text += block.text
      phase ??= block.phase
    } else if (block.type === "attachment" || block.type === "proposed-plan") media = true
  }
  return { text: text.trim(), phase, media }
}

const structured = (text: string) => STRUCTURE.test(text) || (text.match(LIST_ITEM)?.length ?? 0) >= 2

/** A short first-person note of what the agent is about to do: one paragraph, no structure. */
export function isProgressNote(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length < NARRATION && !trimmed.includes("\n\n") && !structured(trimmed) && PROGRESS.test(trimmed)
}

/** Whether a section is a reply with nothing in it: whitespace, no attachment, no failure. */
export function isEmptyReply(section: PlacedSection): boolean {
  if (section.kind !== "prose" || section.message.error) return false
  const read = readReply(section)
  return !read.media && read.text.length === 0
}

/**
 * A reply that answers on its own: the harness's own `final_answer`, or words at least `SUBSTANTIVE` long (or
 * structured: a heading, code, a table, a list) that aren't a progress note. Never a `commentary` message.
 */
export function isSubstantive(read: ReplyRead): boolean {
  if (read.phase === "commentary") return false
  if (read.phase === "final_answer" || read.media) return read.media || read.text.length > 0
  return (read.text.length >= SUBSTANTIVE || structured(read.text)) && !isProgressNote(read.text)
}

const isSignOff = (read: ReplyRead) => !read.media && read.text.length <= SIGN_OFF && !structured(read.text)

/** What one stretch shows: where its answer begins, what else stays drawn under its closed fold, what isn't drawn at all. */
export interface StretchAnswer {
  /** The first section of the answer: everything from here to the stretch's end is drawn as messages. */
  answer: number
  /** Sections before `answer` drawn under the closed fold: replies the old rule hid. */
  replies: ReadonlySet<number>
  /** Sections before `answer` whose answered question is drawn under the closed fold, by the question's call. */
  asked: ReadonlyMap<number, ToolCall[]>
  /** Empty replies: never drawn. */
  silent: ReadonlySet<number>
}

/** A section that answers when it ends a stretch: the agent's words, or what it showed, made or sent. */
function answering(section: PlacedSection): boolean {
  if (section.kind === "prose") return !isEmptyReply(section) && readReply(section).phase !== "commentary"
  return section.kind === "shown" || section.kind === "made" || section.kind === "routed" || section.kind === "apex-sent"
}

function callsOf(section: Extract<PlacedSection, { kind: "work" }>): { call: ToolCall; harness: string | undefined }[] {
  return section.messages.flatMap((message) => pairTools(message.blocks).map((call) => ({ call, harness: message.provider })))
}

/** An answered question: the person's answer came back as its result. */
const answeredQuestion = (call: ToolCall) => call.tool.kind === "question" && !call.pending && !call.isError && !call.isCanceled && Boolean(call.result?.trim())

/**
 * The answer of the settled stretch `sections[start, end)` and what stays drawn beside it (`StretchAnswer`). `steered`:
 * a steer ends the stretch, so its last reply is what the person answered.
 */
export function stretchAnswer(sections: readonly PlacedSection[], start: number, end: number, steered = false): StretchAnswer {
  const silent = new Set<number>()
  for (let index = start; index < end; index++) if (isEmptyReply(sections[index]!)) silent.add(index)
  const skipped = (index: number) => sections[index]!.kind === "note" || silent.has(index)
  /** The words of the reply at `index`; undefined for any other section. */
  const replyAt = (index: number) => {
    const section = sections[index]
    return section?.kind === "prose" ? readReply(section) : undefined
  }

  // The trailing run of answering sections, past the notes and empty replies the stretch ends on.
  let answer = end
  while (answer > start && skipped(answer - 1)) answer--
  if (answer > start && answering(sections[answer - 1]!)) {
    while (answer > start && (answering(sections[answer - 1]!) || silent.has(answer - 1))) answer--
    while (answer < end && silent.has(answer)) answer++
  } else answer = end

  // A short progress note heading the answer folds when a reply at least twice its length closes it.
  const closing = [...range(answer, end)].reverse().find((index) => sections[index]!.kind === "prose" && !silent.has(index))
  const closingLength = closing === undefined ? 0 : replyAt(closing)?.text.length ?? 0
  while (answer < end && answer !== closing) {
    const head = sections[answer]!
    if (silent.has(answer)) { answer++; continue }
    if (head.kind !== "prose") break
    const read = readReply(head)
    if (read.phase !== undefined || read.media || !isProgressNote(read.text) || closingLength < read.text.length * 2) break
    answer++
  }

  const replies = new Set<number>()
  const asked = new Map<number, ToolCall[]>()
  /** The reply nearest before `index`, past notes and empty replies. */
  const replyBefore = (index: number) => {
    let at = index - 1
    while (at >= start && skipped(at)) at--
    const section = sections[at]
    return section?.kind === "prose" ? at : undefined
  }

  // The reply before each question the person answered, and the question's row.
  for (let index = start; index < answer; index++) {
    const section = sections[index]!
    if (section.kind !== "work") continue
    const calls = callsOf(section)
    const first = calls[0]?.call
    if (!first || !answeredQuestion(first)) continue
    asked.set(index, calls.map(({ call }) => call).filter(answeredQuestion))
    const reply = replyBefore(index)
    if (reply !== undefined && replyAt(reply)?.phase !== "commentary") replies.add(reply)
  }

  // The answer before housekeeping and a sign-off, or before the call or two a stretch ended on.
  const shown = [...range(answer, end)].filter((index) => !skipped(index))
  const shownReplies = shown.flatMap((index) => replyAt(index) ?? [])
  const signOff = shown.length > 0 && shownReplies.length === shown.length && shownReplies.every(isSignOff)
  if (shown.length === 0 || signOff) {
    const after = Math.max(0, ...shownReplies.map((read) => read.text.length))
    // A sign-off follows housekeeping alone; a stretch that ends in work may run a call or two more, any number before a steer.
    const allowed = signOff ? 0 : steered ? Infinity : LATER_CALLS
    let later = 0
    for (let index = answer - 1; index >= start; index--) {
      const section = sections[index]!
      if (skipped(index)) continue
      if (section.kind === "work") {
        later += callsOf(section).filter(({ call, harness }) => !isHousekeeping(call, harness)).length
        if (later > allowed) break
        continue
      }
      if (section.kind !== "prose") break
      const read = readReply(section)
      if (read.phase === "commentary") continue
      // After housekeeping alone, any reply that isn't a progress note is the answer; past real work or under a
      // sign-off, only one that answers on its own.
      const answers = signOff || later > 0 ? isSubstantive(read) : read.phase !== undefined ? isSubstantive(read) : read.media || !isProgressNote(read.text)
      if (answers && read.text.length >= after * OVER_SIGN_OFF) {
        replies.add(index)
        break
      }
      // A short line on the way (a note between two checks) doesn't end the walk; anything longer does.
      if (read.media || read.text.length >= SUBSTANTIVE) break
    }
  }
  return { answer, replies, asked, silent }
}

function* range(from: number, to: number): Generator<number> {
  for (let index = from; index < to; index++) yield index
}
