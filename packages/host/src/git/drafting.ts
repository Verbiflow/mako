import { z } from "zod"
import { commitDraft, commitEvidenceBytes, draftCommit, DraftSummaries, keepCommitDraft, readCommitEvidence, writeCommitMessage, type CommitDraft, type CommitEvidence, type DraftOptions, type Git } from "@mako/git"
import type { CommitDraftKept, CommitEvidenceAnswer, CommitEvidenceRequest, CommitGenerationInput, CommitGenerationResult } from "../contracts/utility-models.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import { utilityModelName } from "../contracts/utility-work.js"
import { UtilityModelError } from "./utility-model-error.js"
import type { UtilityModel, UtilityWork } from "./utility-work.js"
import { hostWarn } from "../base/host-log.js"
import { localWords } from "@mako/protocol/computer-words"
import { HelperTally, type RecordHelperRun } from "./helper-tally.js"

const mode = z.enum(["fast", "deep"]).default("fast")
const commitInput = z.lazy(() => z.object({ mode, requestId: z.string().uuid(), cwd: z.string().min(1).max(4_096), prompt: z.string().max(12_000).optional(), model: z.string().max(400).optional() }))

/** A whole draft, every summary and inspection round included. */
const DRAFT_TIMEOUT_MS = 120_000

/** The most evidence a cloud folder's machine sends this Mac for one draft, under a call's answer through the account. */
const ELSEWHERE_EVIDENCE_BYTES = 4 * 1024 * 1024

/** A machine's answer to `mako:git-draft-evidence` (`CommitEvidenceAnswer`). */
const EvidenceAnswerSchema = z.lazy(() => z.object({
  scope: z.enum(["staged", "working-tree"]),
  files: z.array(z.object({ path: z.string(), change: z.string(), bytes: z.number(), withheld: z.string().optional() })),
  patches: z.array(z.string()),
  inputBytes: z.number(),
  warnings: z.array(z.string()),
}))

/** A folder on another computer, asked through its conversation's route (`ElsewhereFolder`). */
export type DraftingElsewhere = {
  call(channel: string, args: readonly unknown[]): Promise<{ value: EncodedValue } | "here">
}

/** Refusals of a machine from before it handed its changes to be drafted here. */
const OLDER_MACHINE = /no such call|own windows make this call/i

function draftKey(client: string, cwd: string): string {
  return JSON.stringify([client, cwd])
}

/**
 * Commit messages, written by the API connection `UtilityWork` picks for
 * task `commit`. One draft at a time per window; a draft is kept so that
 * committing it commits exactly what it describes.
 */
export class GitDrafting {
  private readonly active = new Map<string, { id: string; controller: AbortController }>()
  private readonly drafts = new Map<string, CommitDraft>()
  /** On a cloud machine: what each window's draft describes while this Mac's model writes it, by `draftKey`. */
  private readonly reading = new Map<string, { requestId: string; read: CommitEvidence }>()
  /** What every draft's summaries were, so a retry or a second draft of the same changes asks the model less. */
  private readonly summaries = new DraftSummaries()
  private readonly git: Git
  private readonly work: Pick<UtilityWork, "resolve">
  private readonly record?: RecordHelperRun

  constructor(git: Git, work: Pick<UtilityWork, "resolve">, record?: RecordHelperRun) {
    this.git = git
    this.work = work
    this.record = record
  }

  private async draft<T>(client: string, requestId: string, cwd: string, requested: string | undefined, write: (model: UtilityModel, options: Omit<DraftOptions, "model" | "mode" | "style">) => Promise<T>): Promise<T> {
    if (this.active.has(client)) throw new Error("A draft is already being written in this window.")
    const controller = new AbortController()
    this.active.set(client, { id: requestId, controller })
    let signal = controller.signal
    let model: UtilityModel | undefined
    // Every draft is a helper run in the usage ledger, its calls summed, whether it finished or not.
    const tally = new HelperTally()
    let outcome: "completed" | "failed" | "cancelled" = "failed"
    try {
      const resolved = await this.work.resolve("commit", requested, tally.add)
      if (resolved.kind === "unavailable") throw new Error(resolved.reason)
      model = resolved.model
      signal = AbortSignal.any([controller.signal, AbortSignal.timeout(DRAFT_TIMEOUT_MS)])
      const result = await write(model, { signal, summaries: this.summaries, tooLong: (error) => error instanceof UtilityModelError && error.kind === "context" })
      outcome = "completed"
      return result
    } catch (error) {
      if (controller.signal.aborted) {
        outcome = "cancelled"
        throw new UtilityModelError("timeout", "Generation cancelled.")
      }
      if (signal.aborted) {
        hostWarn("git-drafting", "draft timed out", { model: model?.id })
        throw new UtilityModelError("timeout", "Generation timed out. Completed summaries are reused on retry.")
      }
      hostWarn("git-drafting", "draft failed", { model: model?.id, kind: error instanceof UtilityModelError ? error.kind : undefined, message: error instanceof Error ? error.message : String(error) })
      throw error
    } finally {
      if (this.active.get(client)?.controller === controller) this.active.delete(client)
      if (model) this.record?.(tally.run({ purpose: "commit-message", trigger: "Generate commit message", connection: model.id, cwd, outcome }))
    }
  }

  async commitMessage(client: string, input: CommitGenerationInput): Promise<CommitGenerationResult> {
    const parsed = commitInput.safeParse(input)
    if (!parsed.success) throw new Error("Invalid commit-generation request. Keep custom instructions under 12,000 characters.")
    const request = parsed.data
    const key = draftKey(client, request.cwd)
    this.drafts.delete(key)
    return this.draft(client, request.requestId, request.cwd, request.model, async (model, options) => {
      const repository = await this.git.openRepository(request.cwd, options.signal)
      if (!repository) throw new Error("This folder is not a Git repository")
      const draft = await draftCommit(repository, { ...options, model, mode: request.mode, style: request.prompt })
      this.drafts.set(key, draft)
      return { message: draft.message, model: model.id, modelLabel: utilityModelName(model), scope: draft.snapshot.scope, files: draft.files, warnings: draft.warnings, requests: draft.calls }
    })
  }

  /**
   * A cloud folder's draft, written by this Mac's model from what its machine reads of its changes: machines have no
   * model connection of the person's, which stays here. The machine keeps what the message describes, so its Commit
   * commits exactly that.
   */
  async commitMessageFrom(client: string, input: CommitGenerationInput, folder: DraftingElsewhere): Promise<CommitGenerationResult> {
    const parsed = commitInput.safeParse(input)
    if (!parsed.success) throw new Error("Invalid commit-generation request. Keep custom instructions under 12,000 characters.")
    const request = parsed.data
    return this.draft(client, request.requestId, request.cwd, request.model, async (model, options) => {
      const writing = { ...options, model, mode: request.mode, style: request.prompt }
      const limit = Math.min(commitEvidenceBytes(writing), ELSEWHERE_EVIDENCE_BYTES)
      const read = EvidenceAnswerSchema.parse(decodeRuntimeValue(await ask(folder, "mako:git-draft-evidence", { requestId: request.requestId, cwd: request.cwd, limit } satisfies CommitEvidenceRequest)))
      const evidence = { files: read.files, patches: read.patches.map((patch) => Buffer.from(patch, "base64")), inputBytes: read.inputBytes, warnings: read.warnings }
      // What it describes is weighed on the machine as it keeps the draft (`keep`), where the changes are.
      const written = await writeCommitMessage(evidence, read.scope, writing, async () => {})
      await ask(folder, "mako:git-draft-keep", { requestId: request.requestId, cwd: request.cwd, ...written } satisfies CommitDraftKept)
      return { message: written.message, model: model.id, modelLabel: utilityModelName(model), scope: read.scope, files: read.files.length, warnings: read.warnings, requests: written.calls }
    })
  }

  /** On a cloud machine: a window's changes read for a draft another computer's model writes (`commitMessageFrom`). */
  async evidence(client: string, request: CommitEvidenceRequest): Promise<CommitEvidenceAnswer> {
    const repository = await this.git.openRepository(request.cwd)
    if (!repository) throw new Error("This folder is not a Git repository")
    const key = draftKey(client, request.cwd)
    this.drafts.delete(key)
    const read = await readCommitEvidence(repository, Math.min(request.limit, ELSEWHERE_EVIDENCE_BYTES), AbortSignal.timeout(DRAFT_TIMEOUT_MS))
    this.reading.set(key, { requestId: request.requestId, read })
    const { files, patches, inputBytes, warnings } = read.evidence
    return { scope: read.snapshot.scope, files, patches: patches.map((patch) => patch.toString("base64")), inputBytes, warnings }
  }

  /** On a cloud machine: the message written for what `evidence` read, kept as the window's draft if nothing moved. */
  async keep(client: string, kept: CommitDraftKept): Promise<void> {
    const key = draftKey(client, kept.cwd)
    const reading = this.reading.get(key)
    if (reading?.requestId !== kept.requestId) throw new Error("This draft's changes were read again since. Generate a fresh draft.")
    this.reading.delete(key)
    const repository = this.git.knownRepository(kept.cwd) ?? await this.git.openRepository(kept.cwd)
    if (!repository) throw new Error("This folder is not a Git repository")
    this.drafts.set(key, await keepCommitDraft(repository, reading.read, kept))
  }

  cancel(client: string, requestId: string): void {
    const request = this.active.get(client)
    if (request?.id === requestId) {
      request.controller.abort()
      this.active.delete(client)
    }
  }

  /**
   * Commits `message`: what this window's draft described when it has one,
   * else what is staged (everything when nothing is). A draft is used once,
   * so after a refusal the next Commit commits what is there now.
   */
  async commit(client: string, cwd: string, message: string): Promise<void> {
    const key = draftKey(client, cwd)
    const reviewed = this.drafts.get(key)
    this.drafts.delete(key)
    const repository = this.git.knownRepository(cwd) ?? await this.git.openRepository(cwd)
    if (!repository) throw new Error("This folder is not a Git repository")
    if (reviewed && reviewed.root === repository.root) await commitDraft(repository, reviewed, message)
    else await repository.commit({ message })
  }
}

/** One call to a cloud folder's machine; one on a Mako from before drafting here is said as what it is. */
async function ask(folder: DraftingElsewhere, channel: string, input: CommitEvidenceRequest | CommitDraftKept): Promise<EncodedValue> {
  let answered: Awaited<ReturnType<DraftingElsewhere["call"]>>
  try {
    answered = await folder.call(channel, [input])
  } catch (error) {
    if (error instanceof Error && OLDER_MACHINE.test(error.message)) throw new Error(localWords("Its cloud machine runs an older Mako, which can't hand its changes to this Mac to draft from yet. Ask its agent to commit, or write the message."), { cause: error })
    throw error
  }
  if (answered === "here") throw new Error(localWords("This Thread is back on this Mac. Draft again."))
  return answered.value
}
