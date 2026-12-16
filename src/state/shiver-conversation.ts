import { z } from "zod"
import { mapLimit } from "@mako/protocol/map-limit"
import { FROM_AGENTS, questionWords } from "@mako/host/contracts/children"
import { readFinReports } from "@mako/host/contracts/fin-reports"
import { AskOptionSchema, type NativeAgent } from "@mako/host/contracts/native-agents"
import type { Entry } from "@mako/sessions/entries"
import { reviewedTarget } from "@mako/host/contracts/agents"
import { storageKey } from "@/lib/draft-persistence"
import { getMako } from "@/lib/bridge"
import { acpStore, actionableFins } from "./acp-state"
import { personAsks } from "./fin-asks"

export interface ShiverScope {
  thread: string
  conversation: string
}

const Recipient = z.object({ fin: z.string(), title: z.string(), name: z.string() })
export type Recipient = z.infer<typeof Recipient>

const Decision = Recipient.extend({
  id: z.string(),
  question: z.string(),
  action: z.string().optional(),
  options: z.array(AskOptionSchema),
})
export type Decision = z.infer<typeof Decision>

const Draft = Decision.extend({
  words: z.string(),
  option: z.number().int().nonnegative().optional(),
  problem: z.string().optional(),
  uncertain: z.boolean().optional(),
  attempt: z.string().optional(),
})
export type Draft = z.infer<typeof Draft>

export function decisionKey(item: Decision) {
  return JSON.stringify([item.fin, item.id])
}

export function sameDecision(a: Decision, b: Decision): boolean {
  return a.id === b.id && a.fin === b.fin && a.title === b.title && a.name === b.name &&
    a.question === b.question && a.action === b.action && a.options.length === b.options.length &&
    a.options.every(({ label, detail }, i) => b.options[i]?.label === label && b.options[i]?.detail === detail)
}

interface Audience {
  people: Map<string, Recipient>
  decisions: Map<string, Decision>
}

const audiences = new WeakMap<readonly NativeAgent[], Audience>()

/** Index a roster once, including when several deliveries share a snapshot. Never use a display name for routing. */
export function audience(children: readonly NativeAgent[]): Audience {
  const cached = audiences.get(children)
  if (cached) return cached
  const people = new Map<string, Recipient>()
  for (const { child, title } of children) {
    if (child?.name && !child.place) people.set(child.thread, { fin: child.thread, name: child.name, title })
  }
  const decisions = new Map<string, Decision>()
  for (const item of personAsks(children)) {
    const { ask, fin } = item
    const person = people.get(fin)
    if (!person || ask.kind !== "report" || item.limit || ask.named || ask.review || ask.provide) continue
    const decision = { ...person, id: ask.id, question: questionWords(item), action: ask.action, options: ask.options ?? [] }
    decisions.set(decisionKey(decision), decision)
  }
  const made = { people, decisions }
  audiences.set(children, made)
  return made
}

export interface Exchange {
  id: string
  from: string
  to: string[]
  text: string
  replyTo?: string
  recipients: string[]
  status: string
}

// Only the parent conversation's own events. Never read private Fin sessions or deduce recipients from prose.
export function exchanges(blocks: readonly Entry[]): Exchange[] {
  const lines = new Map<string, Exchange>()
  for (const block of blocks) {
    if (block.type === "user" && block.text.startsWith(FROM_AGENTS)) {
      for (const card of readFinReports(block.text).reports) {
        if (card.apex) continue
        const id = `report:${card.fin}:${card.report}`
        lines.set(id, { id, from: card.name, to: [], text: card.line, recipients: [card.fin], status: card.status })
      }
    }
    if (block.type !== "event" || !block.direct || !block.body) continue
    const { exchange, fin, to, request, delivery } = block.direct
    const id = exchange ? `group:${exchange.group}` : `direct:${request}`
    const existing = lines.get(id)
    if (existing && existing.text === block.body && existing.replyTo === exchange?.replyTo) {
      if (!existing.recipients.includes(fin)) {
        existing.to.push(to)
        existing.recipients.push(fin)
        existing.status = "Separate notes"
      }
      continue
    }
    const key = existing ? `direct:${request}` : id
    lines.set(key, {
      id: key, from: "You", to: [to], text: block.body, recipients: [fin],
      replyTo: exchange?.replyTo, status: delivery === "queued" ? "Queued" : "Direct note",
    })
  }
  return [...lines.values()]
}

export function replyText(source: Exchange | undefined, text: string) {
  if (!source) return text.trim()
  const quote = source.text.slice(0, 400).replaceAll("\n", "\n> ") + (source.text.length > 400 ? "…" : "")
  return `In reply to ${source.from === "You" ? "my note" : source.from}\n> ${quote}\n\n${text.trim()}`
}

function storage(scope: ShiverScope) {
  return storageKey(`mako.shiver.answers.v1.${JSON.stringify([scope.thread, scope.conversation])}`)
}

const Drafts = z.array(Draft)
type StorageProblem = "read" | "save" | "changed" | "check"
interface Recovery {
  items: Draft[]
  base?: readonly Draft[]
  problem: StorageProblem
}

// Ordinary drafts flush on quit. A stale retry here could overwrite another window's receipts.
// Hold failed edits only in this view until the person explicitly retries or loads saved work.
const recovery = new Map<string, Recovery>()

function savedAnswers(key: string): Draft[] | undefined {
  try {
    const raw = globalThis.localStorage.getItem(key)
    if (raw === null) return []
    const result = Drafts.safeParse(JSON.parse(raw))
    return result.success ? result.data : undefined
  } catch {
    return undefined
  }
}

function remember(key: string, items: Draft[], problem: StorageProblem, base?: readonly Draft[]) {
  recovery.set(key, { items, problem, base })
  return false
}

export function storageProblem(scope: ShiverScope) {
  return recovery.get(storage(scope))?.problem
}

export function readAnswers(scope: ShiverScope): Draft[] {
  const key = storage(scope)
  const local = recovery.get(key)
  if (local) return local.items
  const saved = savedAnswers(key)
  if (saved) return saved
  remember(key, [], "read")
  return []
}

function writeChecked(key: string, items: Draft[], base: Draft[], operation: "stage" | "mark" | "settle" = "stage") {
  const fallback = operation === "stage" ? items : base
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(items))
  } catch {
    return remember(key, fallback, "save", base)
  }
  const written = savedAnswers(key)
  if (!written || !sameDrafts(written, items)) {
    // An unverified marker prevented dispatch. Checking storage can safely restore the
    // previous answers over that exact marker, but never over another window's edits.
    return remember(key, fallback, "check", operation === "mark" ? items : base)
  }
  recovery.delete(key)
  return true
}

export function keepAnswers(scope: ShiverScope, items: Draft[], expected?: readonly Draft[]) {
  const key = storage(scope)
  const local = recovery.get(key)
  if (local) return remember(key, items, local.problem, local.base)
  const saved = savedAnswers(key)
  if (!saved) return remember(key, items, "read", expected)
  if (expected && !sameDrafts(saved, expected)) return remember(key, items, "changed", expected)
  return writeChecked(key, items, saved)
}

export function recoverAnswers(scope: ShiverScope, loadSaved = false) {
  const key = storage(scope)
  const local = recovery.get(key)
  if (!local) return readAnswers(scope)
  const saved = savedAnswers(key)
  if (!saved) {
    remember(key, local.items, "read", local.base)
    return local.items
  }
  if (loadSaved || sameDrafts(local.items, saved) || (!local.base && !local.items.length)) {
    recovery.delete(key)
    return saved
  }
  if (!sameDrafts(saved, local.base ?? [])) {
    remember(key, local.items, "changed", local.base)
    return local.items
  }
  writeChecked(key, local.items, saved)
  return local.items
}

export function sameDrafts(a: readonly Draft[], b: readonly Draft[]) {
  return a.length === b.length && a.every((item, i) => {
    const other = b[i]!
    return sameDecision(item, other) && item.words === other.words && item.option === other.option &&
      item.problem === other.problem && item.uncertain === other.uncertain && item.attempt === other.attempt
  })
}

export function currentAudience(scope: ShiverScope) {
  const state = acpStore.get()
  const parent = state.conversations[scope.conversation]
  if (parent?.kind !== "live" || parent.threadId !== scope.thread) return
  const children = actionableFins(state, scope.conversation)
  return children && audience(children)
}

export function issue(question: Draft, current: Audience | undefined) {
  if (question.attempt) return "Result not saved. Check the Fin before removing this draft."
  if (question.uncertain) return uncertain.problem
  if (question.problem) return question.problem
  const now = current?.decisions.get(decisionKey(question))
  if (!now || !sameDecision(now, question)) return "Changed or closed. Check the current question."
  if (!question.words.trim() || (question.option !== undefined && now.options[question.option]?.label !== question.words))
    return "Choose an answer again."
  return undefined
}

export const uncertain = { problem: "Delivery unconfirmed. Check the Fin before writing again.", uncertain: true }
type Problem = { problem: string; uncertain?: boolean }

/** One in flight per Fin. A cancellation can leave at most four calls awaiting their own receipts. */
export async function deliverReviewed<T extends Recipient>(
  items: readonly T[], signal: AbortSignal, send: (item: T) => Promise<Problem | undefined>
) {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(item.fin)
    if (group) group.push(item)
    else groups.set(item.fin, [item])
  }
  const accepted = new Set<T>()
  const problems = new Map<T, Problem>()
  await mapLimit([...groups.values()], 4, async group => {
    for (const item of group) {
      if (signal.aborted) return
      try {
        const failure = await send(item)
        if (!failure) accepted.add(item)
        else problems.set(item, failure)
      } catch {
        problems.set(item, uncertain)
      }
    }
  })
  return { accepted, problems }
}

export async function sendAnswers(scope: ShiverScope, all: readonly Draft[], reviewed: readonly Draft[], signal: AbortSignal) {
  // If the window closes mid-send, nothing restored will be silently retried.
  const key = storage(scope)
  const stopped = () => ({ left: readAnswers(scope), accepted: 0, changed: true })
  if (recovery.has(key)) return stopped()
  const stored = savedAnswers(key)
  if (!stored || !sameDrafts(stored, all)) {
    remember(key, [...all], stored ? "changed" : "read", all)
    return stopped()
  }
  const attempt = crypto.randomUUID()
  const sending = new Set(reviewed)
  const available = new Set(all)
  const originals = new Map(reviewed.map(item => [decisionKey(item), item]))
  if (reviewed.some(item => !available.has(item) || item.uncertain || item.problem || item.attempt) || originals.size !== reviewed.length)
    return stopped()
  const marked = all.map(item => sending.has(item) ? { ...item, ...uncertain, attempt } : item)
  if (!writeChecked(key, marked, stored, "mark")) return stopped()
  const verified = JSON.stringify(marked)
  const result = await deliverReviewed(reviewed, signal, async item => {
    const problem = issue(item, currentAudience(scope))
    if (problem) return { problem }
    // A later delivery can be waiting for an earlier receipt when another window edits the group.
    // Leave unsent answers editable only if their own markers are still ours at settlement.
    try {
      if (globalThis.localStorage.getItem(key) !== verified) return { problem: "Saved drafts changed. Review this answer again." }
    } catch {
      return { problem: "Couldn't check saved drafts. Review this answer again." }
    }
    const receipt = await getMako().agentsRespond(scope.conversation, {
      request: crypto.randomUUID(), fin: item.fin, ask: reviewedTarget(item.id), staged: true,
      ...(item.option === undefined ? { answer: item.words } : { option: item.option }),
    })
    if ("refused" in receipt) return { problem: receipt.why }
    return receipt.child === item.fin && receipt.ask === item.id && receipt.answered === "report" ? undefined : uncertain
  })
  // If storage fails, the verified markers stay blocked through a reopen. Never flush stale
  // pre-send answers over a new draft or assume a missing receipt means the delivery failed.
  const current = savedAnswers(key)
  if (!current || recovery.has(key)) {
    if (!recovery.has(key)) remember(key, marked, "read", marked)
    return { left: readAnswers(scope), accepted: result.accepted.size, changed: false }
  }
  const markedKeys = new Set(current.filter(item => item.attempt === attempt).map(decisionKey))
  if (reviewed.some(item => !markedKeys.has(decisionKey(item)))) {
    // Storage was cleared or replaced during the send. Don't expose an older ready copy
    // or overwrite the replacement. The person can inspect and load the saved version.
    remember(key, marked, "changed", marked)
    return { left: marked, accepted: result.accepted.size, changed: false }
  }
  const left: Draft[] = []
  for (const saved of current) {
    const original = saved.attempt === attempt && originals.get(decisionKey(saved))
    if (!original) left.push(saved)
    else if (!result.accepted.has(original)) left.push({ ...original, ...result.problems.get(original) })
  }
  const ok = sameDrafts(left, current) || writeChecked(key, left, current, "settle")
  return { left: ok ? left : readAnswers(scope), accepted: result.accepted.size, changed: false }
}

export interface Note {
  recipients: Recipient[]
  text: string
  source?: Exchange
}

export type Compose = Note & { preview?: boolean; unconfirmed?: Set<string> }
const notes = new Map<string, Compose>()

export function readNote(scope: ShiverScope) {
  return notes.get(storage(scope))
}

export function keepNote(scope: ShiverScope, note?: Compose) {
  const key = storage(scope)
  if (note?.text.trim()) notes.set(key, { ...note, preview: false })
  else notes.delete(key)
}

export async function sendNote(scope: ShiverScope, note: Compose, signal: AbortSignal) {
  const group = crypto.randomUUID()
  const text = replyText(note.source, note.text)
  // A window can unmount while sending. Reopening must never offer to resend a pending copy.
  keepNote(scope, { ...note, unconfirmed: new Set(note.recipients.map(person => person.fin)) })
  const pending = readNote(scope)
  const result = await deliverReviewed(note.recipients, signal, async item => {
    if (note.unconfirmed?.has(item.fin)) return uncertain
    const now = currentAudience(scope)?.people.get(item.fin)
    if (!now || now.name !== item.name || now.title !== item.title ||
      (note.source && (note.recipients.length !== 1 || !note.source.recipients.includes(item.fin))))
      return { problem: "Recipient changed. Choose a current Fin." }
    const receipt = await getMako().agentsDirect(scope.conversation, {
      request: crypto.randomUUID(), to: reviewedTarget(item.fin), text,
      exchange: { group, ...(note.source && { replyTo: note.source.id }) },
    })
    if ("refused" in receipt) return { problem: receipt.why }
    return receipt.fin === item.fin ? undefined : uncertain
  })
  const recipients = note.recipients.filter(person => !result.accepted.has(person))
  const unconfirmed = new Set(note.unconfirmed)
  for (const [person, problem] of result.problems) if (problem.uncertain) unconfirmed.add(person.fin)
  const remaining = recipients.length ? { ...note, preview: false, recipients, unconfirmed } : undefined
  // A reopened editor may already hold a different reply when these receipts arrive.
  if (readNote(scope) === pending) keepNote(scope, remaining)
  return { ...result, remaining }
}
