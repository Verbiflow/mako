import { createHash } from "node:crypto"
import { existsSync, statSync } from "node:fs"
import { isAbsolute } from "node:path"
import { currentLesson } from "./memory-topic.js"
import { ConfigProposals, PROPOSED_NEXT, type ConfigProposalsDeps, type ProposalStore } from "../base/config-proposals.js"
import type { ApexRefused, MemorySaveInput, MemorySaveResult } from "../contracts/apexes.js"
import { MemoryProposalSchema, type MemoryProposal } from "../contracts/memory-proposal.js"
import { ProposalFile } from "../base/proposal-file.js"
import type { ConfigProposalView } from "../contracts/config-proposals.js"
import { sameFolder } from "../base/real-folders.js"
import { lessonSources, withLessonSources } from "../contracts/memory-sources.js"
import { MEMORY_LESSON_CHARS, MERGES_MAX, liveMemory, type Memory, type MemoryKind, type MemoryScope } from "../contracts/memory.js"

/**
 * An agent's merge of the person's lessons (`memory_save` with `merges`): one lesson that dedupes, merges or replaces
 * older ones, which a consolidation run or any agent proposes and only the person approves, on an Inbox card that shows
 * the older lessons struck and the one kept. Approved, the lesson is saved as `memory_save` saves one and each older
 * lesson is kept, marked replaced by it (`supersededBy`): it leaves the note and recall, and forgetting the new one
 * brings it back. Nothing is removed, so a merge that dropped a fact can be undone from Settings › Rules & skills.
 */
export interface MemoryProposalsDeps {
  /** Every lesson kept on this device, replaced ones too. */
  kept(): Memory[]
  /** Saves a lesson as `memory_save` does (`Apexes.saveMemory`), marking each of `merges` replaced by it. */
  save(input: { scope: MemoryScope; topic: string; lesson: string; folder?: string; by?: string; kind?: MemoryKind; quote?: string; merges: readonly string[] }): { id: string } | ApexRefused
  titleOf?(conversation: string): string | undefined
  harnessOf?(conversation: string): string | undefined
  store: ProposalStore<MemoryProposal> & { load(): Promise<void> }
  proposals: ConfigProposalsDeps
}

const STALE_NOTE = "The lessons or the destination topic changed after this was proposed. Nothing was applied."

/** The lessons a merge folds in, as compared: one edited, forgotten or replaced since changes it. */
function fingerprint(lessons: readonly (Pick<Memory, "id" | "topic" | "lesson"> & { supersededBy?: string | undefined })[]): string {
  return createHash("sha256").update(JSON.stringify(lessons.map((each) => [each.id, each.topic, each.lesson, each.supersededBy ?? ""]).sort())).digest("hex")
}

/** Never carry a stored link into another audience, including on a card from an older host. */
function canKeepSources(memory: Memory, scope: MemoryScope, folder: string | undefined): boolean {
  return (memory.scope === scope && (scope === "you" || sameFolder(memory.folder, folder))) || !lessonSources(memory.lesson).size
}

function currentBase(kept: Memory[], proposal: MemoryProposal): string | undefined {
  const target = currentLesson(kept, { scope: proposal.memoryScope, folder: proposal.folder, topic: proposal.topic })
  if (target && !proposal.merges.some((each) => each.id === target.id)) return undefined
  const byId = new Map(kept.map((memory) => [memory.id, memory]))
  const now = proposal.merges.map((each) => byId.get(each.id))
  if (!now.every((memory) => memory !== undefined)) return undefined
  if (!now.every((memory) => canKeepSources(memory, proposal.memoryScope, proposal.folder))) return undefined
  if (withLessonSources(proposal.lesson, now) !== proposal.lesson) return undefined
  return fingerprint(now)
}

/** A lesson as its card's line reads it. */
function line(lesson: Pick<Memory, "topic" | "lesson">): string {
  return `${lesson.topic}: ${lesson.lesson}`
}

function decisionNote(proposal: MemoryProposal): string {
  const what = `your proposal to merge ${proposal.merges.length === 1 ? "a lesson" : `${proposal.merges.length} lessons`} into "${proposal.topic}" (${proposal.id})`
  switch (proposal.status) {
    case "approved":
      return `Mako: the person approved ${what}. It's kept, and the older ones are marked replaced.`
    case "declined":
      return `Mako: the person declined ${what}. Nothing changed.`
    case "expired":
      return `Mako: ${what} expired without a decision. Nothing changed; propose it again if it's still wanted.`
    case "stale":
      return `Mako: ${what} wasn't applied: ${proposal.note ?? "the lessons changed after it was proposed"}.`
    case "pending":
      return `Mako: ${what} still waits on the person.`
  }
}

export class MemoryProposals {
  readonly #deps: MemoryProposalsDeps
  readonly proposals: ConfigProposals<MemoryProposal>

  constructor(deps: MemoryProposalsDeps) {
    this.#deps = deps
    this.proposals = new ConfigProposals<MemoryProposal>({
      name: "memory",
      current: async (proposal) => currentBase(deps.kept(), proposal),
      apply: async (proposal) => {
        if (currentBase(deps.kept(), proposal) !== proposal.base) throw new Error(STALE_NOTE)
        const saved = deps.save({
          scope: proposal.memoryScope, topic: proposal.topic, lesson: proposal.lesson,
          ...(proposal.folder && { folder: proposal.folder }), ...(proposal.thread && { by: proposal.thread }),
          ...(proposal.kind && { kind: proposal.kind }), ...(proposal.quote && { quote: proposal.quote }),
          merges: proposal.merges.map((each) => each.id),
        })
        if ("refused" in saved) throw new Error(saved.why)
      },
      note: decisionNote,
      staleNote: STALE_NOTE,
      changed: () => deps.store.save(),
    }, deps.store, deps.proposals)
  }

  /** Its proposals, read from their file. */
  async ready(): Promise<ConfigProposals<MemoryProposal>> {
    await this.#deps.store.load()
    return this.proposals
  }

  /**
   * `memory_save` with `merges`: the lesson and the older ones it folds in, proposed for the person. Each named lesson
   * must be one this Thread reads, kept on this device and not replaced already.
   * `reads`: the lessons the Thread reads, or another folder's with `folder` (a consolidation run reads every folder's
   * from a folder of its own). Either way it's a proposal.
   */
  async act(conversation: string, at: { thread?: string; folder?: string; reads(folder?: string): readonly Memory[] }, input: MemorySaveInput): Promise<MemorySaveResult> {
    if (input.folder !== undefined) {
      if (input.scope === "you") return { refused: "invalid", why: "folder goes with scope folder or you-folder: scope you is everywhere already." }
      if (!isAbsolute(input.folder) || !existsSync(input.folder) || !statSync(input.folder).isDirectory()) return { refused: "invalid", why: `folder must be an absolute path of an existing folder: ${input.folder} isn't.` }
    }
    return this.#act(conversation, { ...(at.thread && { thread: at.thread }), ...((input.folder ?? at.folder) && { folder: input.folder ?? at.folder }), reads: at.reads(input.folder) }, input)
  }

  async #act(conversation: string, at: { thread?: string; folder?: string; reads: readonly Memory[] }, input: MemorySaveInput): Promise<MemorySaveResult> {
    await this.#deps.store.load()
    const ids = [...new Set(input.merges ?? [])]
    if (!ids.length || ids.length > MERGES_MAX) return { refused: "invalid", why: `merges names 1 to ${MERGES_MAX} lessons by the ids memory_recall gives them.` }
    if (input.rule || input.replaces) return { refused: "invalid", why: "merges goes alone: not with rule or replaces." }
    if (input.scope !== "you" && !at.folder) return { refused: "invalid", why: "This Thread has no folder to keep it in: save it to scope you." }
    const topic = input.topic.trim()
    const draft = input.lesson.trim()
    if (!topic || topic.length > 80 || !draft || draft.length > MEMORY_LESSON_CHARS) return { refused: "invalid", why: "A lesson needs a topic of at most 80 characters and a lesson of at most 600." }
    const folder = input.scope === "you" ? undefined : at.folder
    const lessons = this.#deps.kept()
    const target = currentLesson(lessons, { scope: input.scope, folder, topic })
    if (target && !ids.includes(target.id)) ids.push(target.id)
    const kept = new Map(lessons.map((memory) => [memory.id, memory]))
    const read = new Set(at.reads.map((memory) => memory.id))
    const merges: Memory[] = []
    for (const id of ids) {
      const memory = kept.get(id)
      if (!memory || !read.has(id)) return { refused: "invalid", why: `No lesson this Thread reads has the id ${id}${id.startsWith("account-") ? ": one from the person's account is merged on the device that keeps it" : ""}. memory_recall gives each one's id.` }
      if (!liveMemory(memory)) return { refused: "invalid", why: `The lesson on "${memory.topic}" was replaced already.` }
      if (!canKeepSources(memory, input.scope, folder)) return { refused: "invalid", why: "Merge lessons within one scope and folder so their sources stay there." }
      merges.push(memory)
    }
    const lesson = withLessonSources(draft, merges)
    if (lesson.length > MEMORY_LESSON_CHARS) return { refused: "invalid", why: "The lesson with its sources exceeds 600 characters. Shorten it or leave the lessons separate." }
    const kind = input.kind ?? (merges.some((memory) => memory.kind === "decision") ? "decision" : undefined)
    const title = this.#deps.titleOf?.(conversation)
    const harness = this.#deps.harnessOf?.(conversation)
    const quote = input.quote?.trim()
    const proposal = await this.proposals.offer(conversation, input.clientKey, { ...(title && { title }), ...(harness && { harness }), ...(quote && { why: `"${quote}"` }) },
      () => ({
        change: "update" as const, scope: input.scope === "folder" ? "project" as const : "you" as const, memoryScope: input.scope,
        ...(folder && { folder }), ...(at.thread && { thread: at.thread }), topic, lesson,
        ...(kind && { kind }), ...(quote && { quote }),
        merges: merges.map((memory) => ({ id: memory.id, topic: memory.topic, lesson: memory.lesson })), base: fingerprint(merges),
      }),
      (id) => ({ kind: "proposal", proposal: id, of: "memory", change: "update", target: topic, ...(folder && { cwd: folder }) }))
    return { outcome: "proposed", proposal: proposal.id, status: "pending", expiresAt: new Date(proposal.expiresAt).toISOString(), next: PROPOSED_NEXT }
  }

  /** What its Inbox card shows: the older lessons struck and the one kept in their place. */
  view(proposal: MemoryProposal): ConfigProposalView {
    return {
      of: "memory", id: proposal.id, change: proposal.change, status: proposal.status, scope: proposal.scope, target: proposal.topic,
      ...(proposal.folder && { path: proposal.folder, project: proposal.folder }),
      ...(proposal.why && { why: proposal.why }), ...(proposal.note && { note: proposal.note }),
      form: { fields: [], prose: { unit: "rule", before: proposal.merges.map(line), after: [line(proposal)] } },
    }
  }
}

/** Merge proposals kept in `file` (`<dataRoot>/proposals/memory.json`). */
export function openMemoryProposals(deps: Omit<MemoryProposalsDeps, "store">, file: string): MemoryProposals {
  return new MemoryProposals({ ...deps, store: new ProposalFile(file, MemoryProposalSchema) })
}
