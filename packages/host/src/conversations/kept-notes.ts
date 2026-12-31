import { withoutMakoFraming } from "@mako/sessions"
import { readMessage } from "@mako/sessions/context-wire"
import { hostLog } from "../base/host-log.js"
import { pullKey, pullRef, type HeldPull } from "../contracts/agents.js"
import { agentWords } from "../contracts/children.js"
import type { LiveRequest, LiveSnapshot } from "../contracts/live-conversations.js"
import { notesAfterLoss, SHARED_NOTE_CHARS, withoutShared, type SharedNote } from "../contracts/shared-notes.js"
import { delivery, excerpt } from "./handoff-transcript.js"
import type { LeadNotes } from "./lead-notes.js"

/** Words shorter than this decide nothing on their own ("yes", "go on"): what they answered isn't in them. */
const TELLING = 24

export interface KeptNotesDeps {
  notes: LeadNotes
  threadOf(conversation: string): string | undefined
  snapshot(conversation: string): Pick<LiveSnapshot, "requests"> | undefined
  /** Whether a session is of the Thread that leads this one: a sibling's words instruct nobody. */
  ledBy(thread: string, session: string): boolean
  /** The pull requests of the Thread's own branches, as last read. */
  pullsOf(thread: string): readonly HeldPull[]
  stateOf?(key: string): HeldPull["state"] | undefined
  now(): number
}

/**
 * What a Thread was told and made, kept past its harness's compactions. Nothing is written until one happens, so most
 * Threads have no file. Then its notes gain what it was told since, and it hears what they held before (`take`): on its
 * next tool call where Mako answers one, since a compaction nearly always comes in the middle of a turn (201 of 204
 * read), else with its next message.
 */
export class KeptNotes {
  readonly #deps: KeptNotesDeps
  /** What each conversation has still to hear. */
  readonly #due = new Map<string, { thread: string; text: string }>()
  /** The harness each conversation last took a prompt on. */
  readonly #harness = new Map<string, string>()

  /** How each conversation's last compaction was known. */
  readonly #heardOf = new Map<string, "said" | "seen">()

  constructor(deps: KeptNotesDeps) {
    this.#deps = deps
  }

  /**
   * Its harness compacted its context: `said` by it, or only `seen`, as a context that suddenly holds much less. Most
   * say so, and then the drop beside it is the same compaction; one that never does is known by the drop alone.
   */
  compacted(conversation: string, how: "said" | "seen"): void {
    const before = this.#heardOf.get(conversation)
    if (how === "seen" && before === "said") return
    this.#heardOf.set(conversation, how)
    if (how === "said" && before === "seen") return
    this.#keep(conversation, false)
  }

  /** It's about to take a prompt on `harness`: another than its last was handed an excerpt, which holds less than a summary. */
  prompted(conversation: string, harness: string): void {
    const last = this.#harness.get(conversation)
    this.#harness.set(conversation, harness)
    if (last === undefined && !this.#due.has(conversation)) {
      // A fresh host lost the in-memory reminder. Read only this Thread's file, never a cold transcript.
      const thread = this.#deps.threadOf(conversation)
      if (!thread) return
      const file = this.#deps.notes.read(thread)
      if (file) this.#remember(conversation, thread, file, file, true)
    } else if (last !== undefined && last !== harness) this.#keep(conversation, true)
  }

  /** What it has to hear of its notes, once. */
  take(conversation: string): string | undefined {
    const due = this.#due.get(conversation)
    if (due === undefined) return undefined
    this.#due.delete(conversation)
    if (this.#deps.threadOf(conversation) !== due.thread) return undefined
    hostLog("agents", "a Thread heard its notes", { conversation, chars: due.text.length })
    return due.text
  }

  #keep(conversation: string, moved: boolean): void {
    const { notes, threadOf, snapshot, ledBy, pullsOf, now } = this.#deps
    const thread = threadOf(conversation)
    // A move is seen as the message that made it goes, which needs no repeating.
    const requests = snapshot(conversation)?.requests.filter((request) => !moved || request.status !== "dispatching")
    if (!thread || !requests) return
    const before = notes.read(thread)
    notes.add(thread, [...requests.flatMap((request) => toldNote(request, (session) => ledBy(thread, session))), ...pullsOf(thread).map((pull) => pullNote(pull, now()))])
    const after = notes.read(thread)
    this.#remember(conversation, thread, moved ? after : before, after, moved)
  }

  #remember(conversation: string, thread: string, before: string | undefined, after: string | undefined, resumed: boolean): void {
    const { notes, stateOf } = this.#deps
    const text = notesAfterLoss(before, after, notes.path(thread), (ref) => {
      const pull = pullRef(ref)
      return pull && stateOf?.(pullKey(pull))
    }, resumed)
    if (text) this.#due.set(conversation, { thread, text })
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
