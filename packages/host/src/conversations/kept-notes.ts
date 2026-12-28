import { createHash, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { z } from "zod"
import { withoutMakoFraming } from "@mako/sessions"
import { readMessage } from "@mako/sessions/context-wire"
import { publishFileSync } from "../base/published-files.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { pullKey, pullRef, type HeldPull } from "../contracts/agents.js"
import { agentWords } from "../contracts/children.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import { noteLine, notesAfterLoss, parseSharedNotes, SHARED_NOTE_CHARS, withoutShared, type SharedNote } from "../contracts/shared-notes.js"
import { delivery, excerpt } from "./handoff-transcript.js"
import type { LeadNotes } from "./lead-notes.js"

/** Words shorter than this decide nothing on their own ("yes", "go on"): what they answered isn't in them. */
const TELLING = 24

export interface KeptNotesDeps {
  notes: LeadNotes
  threadOf(conversation: string): string | undefined
  snapshot(conversation: string): (Pick<LiveSnapshot, "requests"> & { session: Pick<LiveSnapshot["session"], "nativeRunId" | "status"> }) | undefined
  /** Whether a session is of the Thread that leads this one: a sibling's words instruct nobody. */
  ledBy(thread: string, session: string): boolean
  /** The pull requests of the Thread's own branches, as last read. */
  pullsOf(thread: string): readonly HeldPull[]
  stateOf?(key: string): HeldPull["state"] | undefined
  now(): number
}

// Keep only references beside NOTES.md. Editing or deleting a line must also withdraw it from a pending reminder.
function fingerprint(note: SharedNote): string {
  return createHash("sha256").update(JSON.stringify([note.kind, note.at, note.by, note.text])).digest("hex")
}

const ReminderState = z.lazy(() => z.object({
  harness: z.string().optional(),
  recorded: z.array(z.string()).optional(),
  heardOf: z.enum(["said", "seen"]).optional(),
  pending: z.object({
    revision: z.string(),
    reason: z.enum(["compaction", "switch"]),
    lines: z.array(z.string()),
    attempt: z.string().optional(),
  }).optional(),
}))

interface RecordOfLoss {
  path: string
  thread: string
  state: z.infer<typeof ReminderState>
}

/** A compaction usually happens mid-turn. Offer the reminder on the next tool hook or prompt, whichever comes first. */
export class KeptNotes {
  readonly #deps: KeptNotesDeps
  readonly #records = new Map<string, RecordOfLoss>()

  constructor(deps: KeptNotesDeps) {
    this.#deps = deps
  }

  #record(conversation: string): RecordOfLoss | undefined {
    const thread = this.#deps.threadOf(conversation)
    if (!thread) return undefined
    const cached = this.#records.get(conversation)
    if (cached?.thread === thread) return cached
    const name = createHash("sha256").update(conversation).digest("hex")
    const path = join(dirname(this.#deps.notes.path(thread)), `.kept-${name}.json`)
    const record: RecordOfLoss = { path, thread, state: {} }
    try {
      record.state = ReminderState.parse(JSON.parse(readFileSync(path, "utf8")))
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        hostWarn("agents", "could not read a Thread's reminder state", { thread })
        return undefined
      }
    }
    this.#records.set(conversation, record)
    return record
  }

  #save(record: RecordOfLoss): void {
    try {
      publishFileSync(record.path, JSON.stringify(record.state), { foreignFolder: true, mode: 0o600 })
    } catch {
      hostWarn("agents", "could not keep a Thread's reminder state", { thread: record.thread })
    }
  }

  /** An announcement and the drop beside it count once. Once a harness announces, trust its announcements alone. */
  compacted(conversation: string, how: "said" | "seen"): void {
    const record = this.#record(conversation)
    if (!record) return
    const before = record.state.heardOf
    if (how === "seen" && before === "said") return
    record.state.heardOf = how
    if (!(how === "said" && before === "seen")) this.#keep(conversation, record, "compaction")
    this.#save(record)
  }

  prompted(conversation: string, harness: string): void {
    const record = this.#record(conversation)
    if (!record || record.state.harness === harness) return
    if (record.state.harness !== undefined) {
      delete record.state.heardOf
      this.#keep(conversation, record, "switch")
    }
    record.state.harness = harness
    this.#save(record)
  }

  /** An old run can announce itself again even after the next submission on this binding. */
  #running(conversation: string, binding?: string): string | undefined {
    const snapshot = this.#deps.snapshot(conversation)
    if (!snapshot || snapshot.session.status !== "running") return undefined
    const request = snapshot.requests.find((item) => item.status === "dispatching")
    const delivery = request?.nativeDelivery
    const run = request?.nativeRun
    if (!delivery || !run || run.bindingId !== delivery.bindingId || run.runId !== snapshot.session.nativeRunId) return undefined
    if (binding !== undefined && binding !== run.bindingId) return undefined
    if (delivery.evidence.kind !== "submitted" && delivery.evidence.kind !== "accepted") return undefined
    if (snapshot.requests.some((other) => other !== request && other.nativeRun?.bindingId === run.bindingId && other.nativeRun.runId === run.runId)) return undefined
    return delivery.attemptId
  }

  /** Capture the attempt before any hook waits. A later turn must never inherit the offer. */
  hook(conversation: string, binding: string) {
    const record = this.#records.get(conversation) ?? this.#record(conversation)
    const pending = record?.state.pending
    if (!record || !pending) return undefined
    const attempt = this.#running(conversation, binding)
    if (!attempt || pending.attempt === attempt) return undefined
    return {
      key: JSON.stringify([binding, attempt, pending.revision]),
      take: () => this.#running(conversation, binding) === attempt && record.state.pending === pending ? this.take(conversation, attempt) : undefined,
    }
  }

  take(conversation: string, attempt: string): string | undefined {
    const record = this.#records.get(conversation) ?? this.#record(conversation)
    const pending = record?.state.pending
    if (!record || !pending || pending.attempt === attempt) return undefined
    const { notes, stateOf } = this.#deps
    const file = notes.read(record.thread)
    const lines = new Set(pending.lines)
    const words = notesAfterLoss(file, file, notes.path(record.thread), (ref) => {
      const pull = pullRef(ref)
      return pull && stateOf?.(pullKey(pull))
    }, pending.reason, (note) => lines.has(fingerprint(note)))
    if (!words) return undefined
    pending.attempt = attempt
    this.#save(record)
    return words
  }

  /** A canceled prompt can leave an offer behind. Only its own answer retires it. */
  answered(conversation: string, attempt: string): void {
    // Streaming updates after the first answer need no placement lookup.
    const record = this.#records.get(conversation) ?? this.#record(conversation)
    if (record?.state.pending?.attempt !== attempt || this.#running(conversation) !== attempt) return
    delete record.state.pending
    this.#save(record)
    hostLog("agents", "a Thread answered after its reminder", { conversation })
  }

  #keep(conversation: string, record: RecordOfLoss, reason: "compaction" | "switch"): void {
    const { notes, snapshot, ledBy, pullsOf, now } = this.#deps
    const { thread } = record
    const requests = snapshot(conversation)?.requests.filter((request) => reason !== "switch" || request.status !== "dispatching")
    if (!requests) return
    const before = notes.read(thread)
    // The transcript still holds withdrawn lines. Revisit only requests not yet recorded, including
    // ones that were still queued at the last compaction and new requests repeating the same words.
    const recorded = new Set(record.state.recorded)
    const additions = requests.flatMap((request) => {
      const key = createHash("sha256").update(request.id).digest("hex")
      if (recorded.has(key)) return []
      return toldNote(request, (session) => ledBy(thread, session)).map((note) => ({ key, note }))
    })
    notes.add(thread, [...additions.map(({ note }) => note), ...pullsOf(thread).map((pull) => pullNote(pull, now()))])
    const after = notes.read(thread)
    const written = parseSharedNotes(after ?? "")
    const words = new Set(written.map((note) => note.text))
    for (const { key, note } of additions) if (words.has(noteLine(note.text))) recorded.add(key)
    record.state.recorded = [...recorded]
    const earlier = (reason === "switch" ? written : parseSharedNotes(before ?? "")).filter((note) => note.kind !== "pulls" && note.kind !== "files")
    const pulls = written.filter((note) => note.kind === "pulls")
    const lines = [...earlier, ...pulls].map(fingerprint)
    if (lines.length) record.state.pending = { revision: randomUUID(), reason, lines }
  }
}

/** What the person or its lead told it, in their words with secrets out: no digest of its Fins' reports, no note of Mako's. */
function toldNote(request: LiveRequest, isLead: (session: string) => boolean): SharedNote[] {
  const { actor } = request
  const by = actor?.kind === "person" ? "person" : actor?.kind === "agent" && isLead(actor.session) ? "lead" : undefined
  if (!by || request.digest || request.undone || delivery(request) === "omit") return []
  const { body } = readMessage(withoutMakoFraming(request.text))
  const words = (agentWords(body)?.body ?? withoutShared(body)).trim()
  return words.length < TELLING ? [] : [{ kind: "asked", at: request.createdAt, by, text: excerpt(words, SHARED_NOTE_CHARS) }]
}

function pullNote(pull: HeldPull, at: number): SharedNote {
  return { kind: "pulls", at, by: "mako", text: pull.url }
}
