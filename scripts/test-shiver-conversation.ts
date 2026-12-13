import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { DirectRouteSchema } from "@mako/sessions/events"
import { unwrapReviewed, unwrapReviewedNote, type AgentsDirectInput, type AgentsRespondInput } from "@mako/host/contracts/agents"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { APEX_CONVERSATION, APEX_THREAD, apexSnapshot, apexSummaries } from "@/dev/mock-apex-thread"
import { acpStore } from "@/state/acp-state"
import { applyLiveBatch, listLive } from "@/state/live-recovery"
import {
  audience, currentAudience, deliverReviewed, exchanges, issue, keepAnswers, keepNote, readAnswers, readNote, recoverAnswers, storageProblem,
  sameDrafts, sendAnswers, sendNote, type Draft,
} from "@/state/shiver-conversation"

// Both Entry and CopyPage read a direct note through this non-strict object. The previous shape drops grouping only.
const previous = DirectRouteSchema.unwrap().omit({ exchange: true })
const route = { request: randomUUID(), received: randomUUID(), to: "one", fin: randomUUID(), delivery: "turn", at: 1 }
const modern = { ...route, exchange: { group: randomUUID(), replyTo: "direct:source" } }
assert.deepEqual(previous.parse(modern), route)
assert.deepEqual(DirectRouteSchema.parse(route), route)
assert.deepEqual(DirectRouteSchema.parse(modern), modern)

const scope = { thread: APEX_THREAD, conversation: APEX_CONVERSATION }
const writes = new Map<string, string>()
const responses: AgentsRespondInput[] = []
const notes: AgentsDirectInput[] = []
const bridge = {
  agentsRespond: async (conversation: string, wire: AgentsRespondInput) => {
    const input = unwrapReviewed(wire)
    assert.notEqual(input.ask, wire.ask)
    assert.equal(conversation, scope.conversation)
    responses.push(input)
    if (input.ask === "lost") throw Error("Owner disconnected")
    if (input.ask === "conflict") return { refused: "conflict", why: "Another answer arrived first" }
    if (input.ask === "wrong") return { child: "another", ask: input.ask, answered: "report" }
    return { child: input.fin, ask: input.ask, answered: "report" }
  },
  agentsDirect: async (conversation: string, wire: AgentsDirectInput) => {
    assert.equal(conversation, scope.conversation)
    const input = unwrapReviewedNote(wire)
    assert.notEqual(input.to, wire.to)
    notes.push(input)
    if (input.text === "Partial" && input.to === agents[1]!.child!.thread) return { refused: "conflict", why: "Unavailable" }
    if (input.text === "No receipt") throw Error("Disconnected")
    return { fin: input.to }
  },
}
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
let fault: "read" | "write" | "verify" | "drop" | undefined
Object.defineProperty(globalThis, "localStorage", { value: {
  getItem: (key: string) => {
    if (fault === "read") throw Error("Storage offline")
    return writes.get(key) ?? null
  },
  setItem: (key: string, text: string) => {
    if (fault === "write") throw Error("Quota exceeded")
    if (fault === "drop") return
    writes.set(key, text)
    if (fault === "verify") fault = "read"
  },
}, configurable: true })

const agents: NativeAgent[] = Array.from({ length: 40 }, (_, i) => ({
  bindingId: "mako:children", provider: "codex", title: `Fin ${i}`, nativeId: `worker-${i}`, observedAt: i,
  state: { kind: "working" },
  child: {
    thread: randomUUID(), name: `worker-${i}`, origin: "started",
    state: { kind: "blocked", on: "approval", question: "Approve?", ask: { kind: "approval", id: `permission-${i}` } },
    questions: Array.from({ length: i < 20 ? 2 : 1 }, (_, n) => ({
      question: "Keep the previous format?",
      ask: { kind: "report", id: `decision-${i}-${n}`, subject: `#${1 + i + 40 * n}`, options: [{ label: "Keep" }, { label: "Skip" }] },
    })),
  },
}))
acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
listLive(apexSummaries())
let revision = 1
function roster(group: NativeAgent[]) {
  applyLiveBatch({ id: scope.conversation, revision: ++revision, updates: [], nativeAgents: { agents: group, limited: false } })
  return currentAudience(scope)!
}
const initial = roster(agents)
const drafts: Draft[] = [...initial.decisions.values()].map(item => ({ ...item, option: 0, words: "Keep" }))
assert.equal(drafts.length, 60, "approvals are never staged")
assert.equal(audience([...agents, { ...agents[0]!, child: { ...agents[0]!.child!, thread: randomUUID(), place: "Other device" } }]).decisions.size, 60)
keepAnswers(scope, drafts)
assert.deepEqual(readAnswers({ ...scope, conversation: "different" }), [])
const restored = readAnswers(scope)
assert.equal(restored.length, 60)
const reordered = roster([...agents].reverse())
assert.ok(restored.every(item => !issue(item, reordered)))
const signal = new AbortController().signal
assert.deepEqual((await sendAnswers(scope, restored, restored, signal)).left, [])
assert.equal(new Set(responses.map(input => input.ask)).size, 60)
assert.ok(responses.every(input => input.staged && input.option === 0 && input.allow === undefined))
assert.deepEqual(readAnswers(scope), [])

// Twelve reviewed choices. Identical words on a replacement, another device winning and an unknown receipt.
const changed = structuredClone(agents)
const first = changed[0]!.child!.questions![0]!.ask
first.id = "replacement"
first.subject = "#999"
const batch = drafts.slice(0, 12)
for (const [i, id] of ["conflict", "lost", "wrong"].entries()) {
  changed[i + 1]!.child!.questions![0]!.ask.id = id
  batch[2 * (i + 1)] = { ...batch[2 * (i + 1)]!, id }
}
roster(changed)
responses.length = 0
keepAnswers(scope, batch)
const { left } = await sendAnswers(scope, batch, batch, signal)
assert.equal(left.length, 4)
assert.equal(responses.length, 11)
assert.ok(responses.every(input => input.ask !== "replacement" && input.ask !== first.id))
assert.equal(left.filter(item => item.uncertain).length, 2)
assert.equal(readAnswers(scope).length, 4)
assert.ok(left.every(item => issue(item, currentAudience(scope))))
assert.ok(issue({ ...drafts[1]!, question: "Different" }, initial))
assert.ok(issue({ ...drafts[1]!, options: [{ label: "Skip" }] }, initial))
assert.equal(currentAudience({ ...scope, thread: randomUUID() }), undefined)

// Never send a stale review, or remove a new draft when an older receipt arrives.
const oldReview = [drafts[1]!]
assert.ok((await sendAnswers(scope, oldReview, oldReview, signal)).changed)
assert.equal(responses.length, 11)
assert.equal(recoverAnswers(scope, true).length, 4)
keepAnswers(scope, oldReview)
const inFlight = sendAnswers(scope, oldReview, oldReview, signal)
const waiting = readAnswers(scope)
assert.ok(waiting[0]!.uncertain)
keepAnswers(scope, [...waiting, drafts[3]!])
assert.ok(sameDrafts((await inFlight).left, [drafts[3]!]))

// Storage failures preserve the editor, stop before dispatch and never hide another window's draft.
responses.length = 0
const original = [drafts[3]!]
const edited = [{ ...original[0]!, words: "Custom instructions", option: undefined }]
const storedKey = [...writes.keys()][0]!
fault = "read"
assert.deepEqual(readAnswers(scope), [])
assert.equal(storageProblem(scope), "read")
fault = undefined
assert.ok(sameDrafts(recoverAnswers(scope), original), "a failed first read did not clear the saved draft")
for (const failure of ["read", "write"] as const) {
  fault = failure
  assert.equal(keepAnswers(scope, edited, original), false)
  const more = [...edited, drafts[5]!]
  assert.equal(keepAnswers(scope, more, edited), false)
  assert.ok(sameDrafts(readAnswers(scope), more))
  assert.ok((await sendAnswers(scope, more, more, signal)).changed)
  fault = undefined
  assert.ok(sameDrafts(recoverAnswers(scope), more))
  assert.equal(storageProblem(scope), undefined)
  assert.ok(keepAnswers(scope, original, more))
}
fault = "read"
assert.equal(keepAnswers(scope, edited, original), false)
fault = undefined
const other = [drafts[7]!]
writes.set(storedKey, JSON.stringify(other))
assert.ok(sameDrafts(recoverAnswers(scope), edited))
assert.equal(storageProblem(scope), "changed")
assert.ok(sameDrafts(recoverAnswers(scope, true), other))
assert.ok(keepAnswers(scope, original, other))
for (const failure of ["read", "write", "verify", "drop"] as const) {
  fault = failure
  const stopped = await sendAnswers(scope, original, original, signal)
  assert.equal(stopped.accepted, 0)
  assert.equal(responses.length, 0)
  assert.ok(storageProblem(scope))
  fault = undefined
  const restored = recoverAnswers(scope)
  assert.ok(storageProblem(scope) === undefined)
  assert.ok(sameDrafts(restored, original), "nothing was sent, so the draft remains editable")
  assert.ok(keepAnswers(scope, original, restored))
}

// The receipt raced a storage error. Reopening cannot dispatch an old ready answer.
for (const failure of ["read", "write", "verify"] as const) {
  const pending = sendAnswers(scope, original, original, signal)
  const count = responses.length
  assert.ok(count > 0)
  fault = failure
  const completed = await pending
  assert.equal(completed.accepted, 1)
  assert.ok(completed.left[0]?.uncertain)
  assert.ok(storageProblem(scope))
  fault = undefined
  const reopened = readAnswers(scope)
  assert.ok(reopened[0]?.uncertain)
  assert.equal((await sendAnswers(scope, reopened, reopened, signal)).accepted, 0)
  assert.equal(responses.length, count)
  const recovered = recoverAnswers(scope, true)
  assert.ok(!recovered.length || recovered[0]?.uncertain)
  assert.ok(keepAnswers(scope, original, recovered))
}
const replaced = sendAnswers(scope, original, original, signal)
writes.set(storedKey, JSON.stringify(other))
assert.ok((await replaced).left[0]?.uncertain)
assert.ok(sameDrafts(recoverAnswers(scope, true), other))
const interrupted = [batch[4]!]
assert.ok(keepAnswers(scope, interrupted, other))
const lost = sendAnswers(scope, interrupted, interrupted, signal)
fault = "write"
await lost
fault = undefined
assert.ok(recoverAnswers(scope)[0]?.uncertain)
assert.ok(readAnswers(scope)[0]?.uncertain)

// Only four calls can cross cancellation and two answers to one Fin never overlap.
const cancel = new AbortController()
const active = new Set<string>()
let peak = 0
const stopped = await deliverReviewed(drafts, cancel.signal, async item => {
  assert.ok(!active.has(item.fin))
  active.add(item.fin)
  peak = Math.max(peak, active.size)
  await Promise.resolve()
  cancel.abort()
  active.delete(item.fin)
  return undefined
})
assert.equal(peak, 4)
assert.equal(stopped.accepted.size, 4)
assert.equal(audience(Array.from({ length: 2000 }, (_, i) => ({
  ...agents[0]!, child: { ...agents[0]!.child!, thread: `worker-${i}` },
}))).decisions.size, 4000)

const lines = exchanges(apexSnapshot().blocks)
assert.equal(lines.length, 3)
const [one, two] = [...initial.people.values()]
const recipients = [one!, two!]
assert.equal((await sendNote(scope, { text: "Keep these examples", recipients }, signal)).accepted.size, 2)
assert.equal(notes[0]!.exchange!.group, notes[1]!.exchange!.group)
assert.notEqual(notes[0]!.request, notes[1]!.request)
assert.ok(notes.every(input => input.text === "Keep these examples"))
const source = { ...lines[0]!, recipients: [one!.fin], text: "Private context" }
await sendNote(scope, { text: "Reply", source, recipients }, signal)
await sendNote(scope, { text: "Reply", source, recipients: [two!] }, signal)
assert.equal(notes.length, 2, "no group or unrelated delivery of a quotation")
await sendNote(scope, { text: "Reply", source, recipients: [one!] }, signal)
assert.match(notes[2]!.text, /Private context/)
assert.equal(notes[2]!.exchange!.replyTo, source.id)
const timeline = exchanges(notes.map(input => ({
  type: "event", label: "Direct", body: input.text,
  direct: { request: input.request, received: randomUUID(), to: input.to, fin: input.to, delivery: "turn", at: 1, exchange: input.exchange },
})))
assert.equal(timeline.length, 2)
assert.equal(timeline[0]!.recipients.length, 2)
assert.equal(timeline[1]!.replyTo, source.id)
const uncertain = await sendNote(scope, { text: "No receipt", recipients: [one!] }, signal)
assert.ok(uncertain.problems.get(one!)?.uncertain)
assert.ok(readNote(scope)?.unconfirmed?.has(one!.fin))
await sendNote(scope, readNote(scope)!, signal)
assert.equal(notes.length, 4)
keepNote(scope, { recipients, text: "Partial" })
assert.equal(readNote(scope)?.text, "Partial")
assert.equal(readNote({ ...scope, thread: "different" }), undefined)
const partial = await sendNote(scope, readNote(scope)!, signal)
assert.equal(partial.accepted.size, 1)
assert.deepEqual(readNote(scope)?.recipients, [two])
keepNote(scope)
assert.equal(readNote(scope), undefined)
const earlier = sendNote(scope, { text: "Earlier note", recipients: [one!] }, signal)
const newer = { text: "New draft after reopening", recipients: [two!] }
keepNote(scope, newer)
assert.equal((await earlier).accepted.size, 1)
assert.equal(readNote(scope)?.text, newer.text, "an old receipt must not clear a newer draft")
console.log("Shiver recovery: read, quota, verification, cleanup, competing edits, lost receipt and partial notes passed")
console.log("Shiver decisions and notes: 60 reordered, 12 partial, restart, cancellation, routing, isolation and 2,000 Fins passed")
