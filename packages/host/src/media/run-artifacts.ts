import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, rm, stat, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"
import mimeTypes from "mime"
import type { Entry } from "@mako/sessions/entries"
import type { AttachmentContent } from "@mako/sessions/content"
import { mediaKind, turnMedia, type MediaCandidate, type MediaKind } from "@mako/sessions/turn-media"
import {
  ARTIFACT_DIFF_MAX_BYTES, ARTIFACT_FILE_MAX_BYTES, ARTIFACT_MANIFEST_MAX, artifactsFit,
  type ArtifactEntry, type ArtifactKeep, type ArtifactKind, type ArtifactManifest, type ArtifactRecordAnswer, type ArtifactSkip, type ArtifactSkipReason,
} from "@mako/protocol/run-artifacts"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { LifecycleWork } from "../contracts/app-lifecycle.js"
import type { MediaCheck } from "../contracts/turn-media.js"
import { recordCheck } from "./conversation-media.js"
import type { TurnMedia } from "./turn-media.js"

/**
 * What a turn produced, copied to the account's durable storage as the turn ends (`@mako/protocol/run-artifacts`), for
 * a Thread that keeps its artifacts: an API run's, by default, or one its person turned it on for. The same path for
 * every harness, read from the turn's records as the transcript reads them (`turnMedia`), never from a harness's own
 * shape: the images a call returned (a browser's or computer use's screenshots), the files a call showed, made or
 * wrote, confirmed against the disk and kept by `TurnMedia` as the transcript keeps them; the images the agent
 * attached to its answer or embedded in it (`![…](/path)`); the files its Fin reports name; and, for a Thread on a
 * branch with commits of its own, its diff against the default branch. A Fin's are copied by the host that runs it, as
 * its own turns end, so they outlast its machine too; the account lists them in its lead's run (`ArtifactKeep.lead`).
 *
 * It runs in the background, one turn at a time, every read a stream: nothing here holds the host's loop. While a
 * turn's copies go up, a cloud machine lists them as its work (`work`), so it isn't paused before they're kept, and
 * says it's idle only once they are. A file past a cap is named in the manifest as skipped, with why; one that
 * couldn't be sent after its tries is named in the host's log.
 */

/** Where a turn's copies go: the account, as this host reaches it, on its machine's credential or its device's token. */
export interface ArtifactAccount {
  /** Whether the Thread keeps its artifacts, and what it holds so far; `parent`, the Thread that started it if it's a Fin. */
  keep(thread: string, parent: string | undefined): Promise<ArtifactKeep>
  /** One file's bytes, unless the account holds them already. */
  send(file: ArtifactFile): Promise<void>
  /** A turn's manifest, once its files are sent. */
  record(manifest: ArtifactManifest): Promise<ArtifactRecordAnswer>
}

export type ArtifactFile = { sha256: string; bytes: number; mime: string; path: string }

/**
 * The turns a copy covers, as its host holds them: their entries alone, from the first prompt not yet copied to the end
 * of the turn that ended (`turn`, named by its prompt's request). Usually one; more when turns ended before the last
 * one's copy ran, as a Fin's turn and the report Mako asks of it do.
 */
export type EndedTurn = { thread: string; conversation: string; turn: string; harness: string; entries: readonly Entry[]; startedAt: number; cwd?: string }

/** A file a Fin's report names (`Report.artifacts`), when its `ref` is a path. */
export type ReportedFile = { path: string; label?: string; kind: "file" | "screenshot" | "test-run" }

export interface RunArtifactSources {
  /** The account, while this host can reach it; undefined signed out, or with no cloud. */
  account(): ArtifactAccount | undefined
  /** The Thread a conversation belongs to, read without its history. */
  thread(conversation: string): string | undefined
  /** The Thread that started this one, when it's a Fin (here or another place's): its artifacts belong to that run too. */
  parent(thread: string): string | undefined
  /** The conversation's turns in `window` (`TurnWindow`); undefined when it has none. */
  turn(conversation: string, window: TurnWindow): Promise<EndedTurn | undefined>
  /** Files the Thread's reports since `since` name. */
  reported(thread: string, since: number): ReportedFile[]
  /** The branch's diff from its default branch, when it has commits of its own. */
  diff(cwd: string): Promise<{ label: string; text: string } | undefined>
}

/** A cloud machine's work while a turn's copies go up: never stopped by a person, and never a wait on one. */
export const ARTIFACTS_WORK: LifecycleWork = { id: "artifacts:copy", token: "artifacts:copy", title: "Keeping what the turn made", provider: "", cwd: "", status: "finishing", stoppable: false }

/** A Thread's answer to whether it keeps its artifacts is asked again after this. */
const KEEP_MS = 5 * 60_000
/** A turn's upload is tried this many times, these apart, before it's given up and said in the log. */
const TRIES = 3
const RETRY_MS = [2_000, 10_000]
const EMBEDDED = /!\[([^\]\n]{0,200})\]\((\/[^)\s]+)\)/g

/** Which turns a copy covers: those after the last copied (`after`, its request), to the one that ended at `endedAt`. */
export type TurnWindow = { after?: string; endedAt: number }

type Found = { path: string; kind: ArtifactKind; label: string; mime: string; digest?: string }

export class RunArtifacts {
  readonly #sources: RunArtifactSources
  readonly #media: Pick<TurnMedia, "confirm">
  readonly #scratch: string
  readonly #keeps = new Map<string, { at: number; keep: ArtifactKeep }>()
  readonly #queue: Array<{ conversation: string; endedAt: number }> = []
  /** Each conversation's last copied turn, so a copy covers the turns since and not one twice. */
  readonly #copied = new Map<string, string>()
  readonly #now: () => number
  readonly #wait: (ms: number) => Promise<void>
  #draining: Promise<void> | undefined

  constructor(options: { sources: RunArtifactSources; media: Pick<TurnMedia, "confirm">; scratch: string; now?: () => number; wait?: (ms: number) => Promise<void> }) {
    this.#sources = options.sources
    this.#media = options.media
    this.#scratch = options.scratch
    this.#now = options.now ?? Date.now
    this.#wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()))
  }

  /** A conversation's turn ended: its artifacts are copied in the background, after any turn's before it. */
  turnEnded(conversation: string): void {
    const thread = this.#sources.thread(conversation)
    if (!thread || !this.#sources.account()) return
    // A Thread the account said keeps nothing isn't asked again until the answer is old.
    if (this.#fresh(thread) && !this.#keeps.get(thread)!.keep.keep) return
    this.#queue.push({ conversation, endedAt: this.#now() })
    this.#draining ??= this.#drain().finally(() => (this.#draining = undefined))
  }

  /** Whether any turn's copies are still going up: a cloud machine's work until they're kept. */
  copying(): boolean {
    return this.#draining !== undefined
  }

  /** Every queued turn's copies, kept or given up. */
  async settled(): Promise<void> {
    while (this.#draining) await this.#draining
  }

  /** Whether `thread` keeps its artifacts, as the account last said; turned on or off, it's asked again. */
  forget(thread: string): void {
    this.#keeps.delete(thread)
  }

  async #drain(): Promise<void> {
    for (let ended = this.#queue.shift(); ended !== undefined; ended = this.#queue.shift()) {
      const { conversation } = ended
      for (let attempt = 1; ; attempt++) {
        try {
          await this.#copy(conversation, ended.endedAt)
          break
        } catch (error) {
          if (attempt >= TRIES) {
            hostWarn("artifacts", "a turn's artifacts weren't kept; they stay where the turn left them", { conversation, tries: attempt, error: errorMessage({ error }) })
            break
          }
          await this.#wait(RETRY_MS[attempt - 1] ?? RETRY_MS.at(-1)!)
        }
      }
    }
  }

  #fresh(thread: string): boolean {
    const kept = this.#keeps.get(thread)
    return kept !== undefined && this.#now() - kept.at < KEEP_MS
  }

  async #keep(account: ArtifactAccount, thread: string): Promise<ArtifactKeep> {
    if (this.#fresh(thread)) return this.#keeps.get(thread)!.keep
    const parent = this.#sources.parent(thread)
    const keep = await account.keep(thread, parent)
    this.#keeps.set(thread, { at: this.#now(), keep })
    hostLog("artifacts", keep.keep ? "a Thread keeps what its turns make" : "a Thread keeps nothing of its turns", { thread, ...(parent && { parent }), ...(keep.by && { by: keep.by }) })
    return keep
  }

  async #copy(conversation: string, endedAt: number): Promise<void> {
    const account = this.#sources.account()
    const thread = this.#sources.thread(conversation)
    if (!account || !thread) return
    const keep = await this.#keep(account, thread)
    if (!keep.keep) return
    const after = this.#copied.get(conversation)
    const turn = await this.#sources.turn(conversation, { ...(after !== undefined && { after }), endedAt })
    if (!turn) return
    // Read once: a turn tried again after a failure is copied whole again, and none is read twice once it's kept.
    if (turn.turn === after) return
    const scratch = join(this.#scratch, crypto.randomUUID())
    try {
      const found = await this.#found(turn, scratch)
      const { files, skipped } = await this.#measured(found, keep)
      if (!files.length && !skipped.length) {
        this.#copied.set(conversation, turn.turn)
        return
      }
      for (const file of files) await account.send(file)
      // The account's name for the Thread, which a cloud machine's own Thread has only from it.
      const manifest: ArtifactManifest = {
        version: 1, thread: keep.thread ?? thread, conversation, turn: turn.turn,
        entries: files.map(({ sha256, bytes, mime, kind, label }) => ({ sha256, bytes, mime, kind, label })),
        skipped,
      }
      let answer = await account.record(manifest)
      // Bytes the account lost or let go between the send and the record (collected as unnamed): sent once more.
      if (answer.missing.length) {
        for (const file of files.filter((each) => answer.missing.includes(each.sha256))) await account.send(file)
        answer = await account.record(manifest)
      }
      this.#keeps.set(thread, { at: this.#now(), keep: { ...keep, keep: answer.keep, used: answer.used } })
      if (answer.missing.length) throw new Error(`the account still lacks ${answer.missing.length} of the turn's files`)
      this.#copied.set(conversation, turn.turn)
      hostLog("artifacts", "a turn's artifacts kept", { thread, turn: turn.turn, kept: answer.kept.length, skipped: answer.skipped.length, usedMB: Math.round(answer.used.bytes / 1_048_576) })
      if (answer.skipped.length) hostWarn("artifacts", "some of a turn's files weren't kept", { thread, turn: turn.turn, skipped: answer.skipped.map((skip) => `${skip.label}: ${skip.why}`).join("; ").slice(0, 500) })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  /** Everything the turn made, each file once, in the order its records name them. */
  async #found(turn: EndedTurn, scratch: string): Promise<Found[]> {
    const found: Found[] = []
    const checks: Array<{ check: MediaCheck; label: string; kind: ArtifactKind }> = []
    const written = async (name: string, bytes: Buffer, mime: string, kind: ArtifactKind, label: string) => {
      await mkdir(scratch, { recursive: true })
      const path = join(scratch, `${found.length}-${basename(name).replace(/[^\w.-]/g, "_").slice(-80) || "file"}`)
      await writeFile(path, bytes)
      found.push({ path, kind, label, mime })
    }
    const attached = async (attachment: AttachmentContent, kind: ArtifactKind, label: string) => {
      if (attachment.source.kind === "inline") await written(attachment.name || "attachment", Buffer.from(attachment.source.data, "base64"), mimeOf(attachment.name, attachment.mimeType), kind, label)
      else if (attachment.source.kind === "file") found.push({ path: attachment.source.path, kind, label, mime: mimeOf(attachment.source.path, attachment.mimeType) })
    }
    for (const candidate of turnMedia(turn.entries, turn.harness)) {
      const kind = kindOf(candidate.kind, candidate.evidence === "attached")
      const label = labelOf(candidate)
      if (candidate.attachment && candidate.evidence === "attached") {
        await attached(candidate.attachment, kind, label)
        continue
      }
      const check = recordCheck(candidate)
      if (check) checks.push({ check, label, kind })
    }
    for (const entry of turn.entries) {
      if (entry.type === "attachment" && entry.attachment.mimeType.startsWith("image/")) await attached(entry.attachment, "image", entry.attachment.name || "An image in the answer")
      if (entry.type !== "text") continue
      for (const [, alt, path] of entry.text.matchAll(EMBEDDED)) {
        const media = path && mediaKind(path)
        if (!path || !media) continue
        const check: MediaCheck = { callId: `embedded:${entry.id}`, path, evidence: "embedded", ...(entry.at !== undefined && { endedAt: Math.round(entry.at) }) }
        checks.push({ check, label: alt?.trim() || basename(path), kind: kindOf(media, false) })
      }
    }
    // Confirmed as the transcript confirms them: made by the turn, kept as it left them.
    const answers = await this.#media.confirm(checks.map((each) => each.check))
    answers.forEach((answer, at) => {
      const { label, kind, check } = checks[at]!
      if (answer.kind === "kept") found.push({ path: answer.media.file, kind, label, mime: answer.media.mimeType, ...(answer.media.digest && { digest: answer.media.digest }) })
      else if (answer.kind === "dropped" && check.evidence !== "named") hostLog("artifacts", "a file the turn named isn't its to keep", { path: check.path, why: answer.reason })
    })
    for (const reported of this.#sources.reported(turn.thread, turn.startedAt)) {
      const media = mediaKind(reported.path)
      const kind: ArtifactKind = reported.kind === "screenshot" ? "screenshot" : reported.kind === "test-run" ? "test-run" : media ? kindOf(media, false) : "file"
      found.push({ path: reported.path, kind, label: reported.label?.trim() || basename(reported.path), mime: mimeOf(reported.path) })
    }
    if (turn.cwd) {
      const diff = await this.#sources.diff(turn.cwd).catch((error: Error) => {
        hostWarn("artifacts", "a branch's diff wasn't read", { cwd: turn.cwd, error: errorMessage({ error }) })
        return undefined
      })
      if (diff) await written("changes.diff", diffText(diff.text), "text/x-diff", "diff", diff.label)
    }
    return found
  }

  /** Each file measured and hashed, the same bytes once; past a cap, named as skipped. */
  async #measured(found: readonly Found[], keep: ArtifactKeep): Promise<{ files: Array<ArtifactFile & Pick<ArtifactEntry, "kind" | "label">>; skipped: ArtifactSkip[] }> {
    const files: Array<ArtifactFile & Pick<ArtifactEntry, "kind" | "label">> = []
    const skipped: ArtifactSkip[] = []
    const seen = new Set<string>()
    const skip = (label: string, why: ArtifactSkipReason, bytes?: number) => {
      if (skipped.length < ARTIFACT_MANIFEST_MAX) skipped.push({ label, why, ...(bytes !== undefined && { bytes }) })
    }
    let used = keep.used
    for (const each of found) {
      const label = each.label.slice(0, 200) || "file"
      const size = await stat(each.path).then((stats) => (stats.isFile() ? stats.size : undefined), () => undefined)
      if (size === undefined || size === 0) {
        skip(label, "unreadable")
        continue
      }
      if (size > ARTIFACT_FILE_MAX_BYTES) {
        skip(label, "file-cap", size)
        continue
      }
      const sha256 = each.digest ?? (await digestOf(each.path).catch(() => undefined))
      if (!sha256) {
        skip(label, "unreadable", size)
        continue
      }
      if (seen.has(sha256)) continue
      seen.add(sha256)
      if (files.length >= ARTIFACT_MANIFEST_MAX) {
        skip(label, "count-cap", size)
        continue
      }
      if (!artifactsFit(used, size, 1)) {
        skip(label, artifactsFit(used, size, 0) ? "count-cap" : "run-cap", size)
        continue
      }
      used = { bytes: used.bytes + size, files: used.files + 1 }
      files.push({ sha256, bytes: size, mime: each.mime, path: each.path, kind: each.kind, label })
    }
    return { files, skipped }
  }
}

/**
 * A conversation's turns in `window`, from its live entries. A turn is its prompt and what followed, named by the
 * prompt's request. It ends at the first prompt sent after `endedAt` (a turn still running isn't this copy's), and
 * starts after the turn `after` names; with none copied yet, or `after` no longer in the entries, at the ended turn alone.
 */
export function turnOf(thread: string, conversation: string, harness: string, entries: readonly Entry[], cwd: string | undefined, window: TurnWindow = { endedAt: Number.POSITIVE_INFINITY }): EndedTurn | undefined {
  const prompts: number[] = []
  for (let at = 0; at < entries.length; at++) if (entries[at]!.type === "user") prompts.push(at)
  const nameOf = (index: number) => {
    const prompt = entries[index]!
    return prompt.type === "user" ? (prompt.requestId ?? prompt.id ?? `at-${prompt.at ?? 0}`) : ""
  }
  const atOf = (index: number) => entries[index]!.at ?? 0
  // The ended turn: the last prompt sent by `endedAt`.
  let last = -1
  for (let each = 0; each < prompts.length; each++) if (atOf(prompts[each]!) <= window.endedAt) last = each
  if (last < 0) return undefined
  const copied = window.after === undefined ? -1 : prompts.findIndex((index) => nameOf(index) === window.after)
  const first = copied >= 0 && copied < last ? copied + 1 : last
  const from = prompts[first]!
  const to = prompts[last + 1] ?? entries.length
  return { thread, conversation, turn: nameOf(prompts[last]!), harness, entries: entries.slice(from + 1, to).filter((entry) => entry.type !== "user"), startedAt: atOf(from), ...(cwd && { cwd }) }
}

function kindOf(kind: MediaKind, attached: boolean): ArtifactKind {
  if (kind === "image") return attached ? "screenshot" : "image"
  return kind === "html" ? "page" : kind
}

function labelOf(candidate: MediaCandidate): string {
  const named = candidate.caption ?? candidate.title ?? (candidate.path ? basename(candidate.path) : candidate.attachment?.name)
  return named?.trim() || (candidate.kind === "image" ? "A screenshot" : `A ${candidate.kind} file`)
}

function mimeOf(path: string, said?: string): string {
  const mime = said && /^[\w.+-]+\/[\w.+-]+$/.test(said) ? said : mimeTypes.getType(path)
  return mime ?? "application/octet-stream"
}

/** A diff summary, at most `ARTIFACT_DIFF_MAX_BYTES`, cut on a line where it passes. */
export function diffText(text: string): Buffer {
  const bytes = Buffer.from(text)
  if (bytes.length <= ARTIFACT_DIFF_MAX_BYTES) return bytes
  const note = Buffer.from("\n… the rest of the diff is past its limit; the branch holds it whole.\n")
  const cut = bytes.subarray(0, ARTIFACT_DIFF_MAX_BYTES - note.length)
  const line = cut.lastIndexOf(0x0a)
  return Buffer.concat([line > 0 ? cut.subarray(0, line) : cut, note])
}

async function digestOf(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}
