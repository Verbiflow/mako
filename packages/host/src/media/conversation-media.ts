import { absolutePath } from "../base/path-style.js"
import type { Entry } from "@mako/sessions/entries"
import { mediaKind, turnMedia, type MediaCandidate } from "@mako/sessions/turn-media"
import { sensitivePath } from "@mako/git"
import type { MediaCheck, MediaConfirmation } from "../contracts/turn-media.js"
import type { TurnMedia } from "./turn-media.js"

/** A conversation's history as its host holds it: the harness it ran on, and every entry, base and live. */
export type ConversationHistory = { harness: string; entries: readonly Entry[] }

/**
 * An answer of an earlier page this host served another device (`LiveHistoryReader.servedAnswers`): its id, when it
 * landed, and the media it embeds or links, read from the host's own records as the page was built.
 */
export type ServedAnswer = { id: string; at?: number; paths: readonly string[] }

/** Said of a check that names no file of this conversation's records. */
export const NOT_THIS_CONVERSATIONS = "This conversation's records don't name that file"

/** A picture an answer embeds by its absolute path, on either system's path style: `![alt](/…)`, `![alt](C:\…)`. */
export const EMBEDDED = /!\[([^\]\n]{0,200})\]\(((?:\/|[A-Za-z]:[\\/])[^)\s]+)\)/g
/** The call a window names an answer's embed by (`landedMedia`): the answer, not a tool call. */
const ANSWER_CALL = "answer:"
/** How the records' embeds are found by path: the newest answer that embeds one is what it's kept as. */
const EMBED_CALL = "embedded"

/**
 * A conversation's turn media, judged by its own records, for another device: what it may have kept
 * (`mako:live-turn-media`) and read (`mako:read-live-file` of a kept copy). A device names files and calls; the host
 * keeps only those its records state (`turnMedia`), with the records' evidence, never the device's, and serves from
 * Mako's media store only the copies those records were kept as. Another conversation's copies, and the rest of the
 * store, stay this Mac's.
 */
export class ConversationMedia {
  readonly #media: TurnMedia
  readonly #history: (conversation: string) => Promise<ConversationHistory | null>
  readonly #served: (conversation: string) => Iterable<ServedAnswer>

  /**
   * `served` is the answers of earlier pages a device scrolled back to, which the history in memory (only its newest
   * page of a long conversation) no longer holds: named as the page was read, so nothing is looked up ahead of it.
   */
  constructor(media: TurnMedia, history: (conversation: string) => Promise<ConversationHistory | null>,
    served: (conversation: string) => Iterable<ServedAnswer> = () => []) {
    this.#media = media
    this.#history = history
    this.#served = served
  }

  /** Each asked check's answer, in order: a file the conversation's records name, confirmed as they state it. */
  async confirm(conversation: string, asked: readonly Pick<MediaCheck, "callId" | "path">[]): Promise<MediaConfirmation[]> {
    const named = await this.#named(conversation)
    // An answer's embed is asked by the answer the window drew; it's kept as the records' own embed of that path.
    const checks = asked.map((check) => named.get(`${check.callId}\0${check.path}`) ??
      (check.callId.startsWith(ANSWER_CALL) ? named.get(`${EMBED_CALL}\0${embedKey(check.path)}`) : undefined))
    // An untimed embed can be copied, but TurnMedia cannot record its grant until the
    // answer lands. Returning its path now would make the following read fail.
    const pending = (check: MediaCheck) => check.evidence === "embedded" && check.endedAt === undefined
    const answers = await this.#media.confirm(checks.flatMap(check => check && !pending(check) ? [check] : []))
    let next = 0
    return checks.map(check => {
      if (!check) return { kind: "dropped", reason: NOT_THIS_CONVERSATIONS }
      return pending(check) ? { kind: "pending" } : answers[next++]!
    })
  }

  /** Whether `real`, a resolved path, is the copy Mako kept of a file this conversation's records name. */
  async kept(conversation: string, real: string): Promise<boolean> {
    // Only a content-addressed file or a page under its digest can be a retained copy.
    if (!/(?:^|[\\/])[a-f0-9]{64}(?:\.|(?:-[a-f0-9]{12})?[\\/])/.test(real)) return false
    return this.#media.hasCopy((await this.#named(conversation)).values(), real)
  }

  /** The checks the conversation's records state, by call and path. */
  async #named(conversation: string): Promise<Map<string, MediaCheck>> {
    const history = await this.#history(conversation)
    const named = new Map<string, MediaCheck>()
    if (!history) return named
    // A newer answer says when an embed landed, but only once it has: the same answer is in a harness's records with its
    // time and, while its turn is held, again as it streamed without one. A copy kept for an untimed answer isn't saved
    // as the conversation's, so its read would be refused.
    const embedded = (path: string, check: MediaCheck) => {
      const key = `${EMBED_CALL}\0${embedKey(path)}`
      if (check.endedAt !== undefined || named.get(key)?.endedAt === undefined) named.set(key, check)
    }
    // An earlier page's answers first, so the history in memory, newer, says when an answer both name embedded it.
    for (const answer of this.#served(conversation))
      for (const path of answer.paths) embedded(path, embeddedBy(answer.id, path, answer.at))
    for (const candidate of turnMedia(history.entries, history.harness)) {
      const check = recordCheck(candidate)
      if (check) named.set(`${check.callId}\0${check.path}`, check)
    }
    // A picture an answer embeds is the answer's, as a file a call made is the call's: kept as the records state it,
    // the newest answer that embeds it saying when (as `runArtifacts` keeps it), never as a window names it.
    for (const entry of history.entries) {
      if (entry.type !== "text") continue
      for (const path of answerMedia(entry.text)) embedded(path, embeddedBy(entry.id, path, entry.at))
    }
    return named
  }
}

/** The check an answer's embed or link of `path` is kept by: the answer's, as it landed. */
function embeddedBy(answer: string | undefined, path: string, at: number | undefined): MediaCheck {
  return { callId: `embedded:${answer}`, path, evidence: "embedded", ...(at !== undefined && { endedAt: Math.round(at) }) }
}

/** One spelling of a drive path, as a window writes it (`markdownFileTarget`) and an answer may not: `C:/a` is `C:\a`. */
function embedKey(path: string): string {
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll("/", "\\") : path
}

/** A path the answer links or names as it is, on either system: `[x](/…)`, `![x](C:\…)`, or `C:/…/shot.png` in prose. */
const LINKED = /\]\(((?:\/|[A-Za-z]:[\\/])[^)\s]+)\)|(?:^|[\s`'"(])((?:\/|[A-Za-z]:[\\/])[^\s`'"()<>]+)/g

/**
 * The pictures, PDFs, recordings and pages an answer embeds, links or names by absolute path: what a window draws in
 * it. Never a hidden or sensitive file: a name in prose is how an answer shows its work, not a way to reach a key.
 */
export function answerMedia(text: string): Set<string> {
  const found = new Set<string>()
  for (const match of text.matchAll(LINKED)) {
    const path = (match[1] ?? match[2])?.replace(/[.,;:!?]+$/, "")
    if (!path || !absolutePath(path) || !mediaKind(path)) continue
    if (sensitivePath(path.toLowerCase().replaceAll("\\", "/")) || path.split(/[\\/]/).some((part) => part.startsWith(".") && part !== ".mako")) continue
    found.add(path)
  }
  return found
}

/** A record's candidate as the check the host keeps it by; none for bytes the call returned itself. */
export function recordCheck(candidate: MediaCandidate): MediaCheck | undefined {
  if (!candidate.path || !absolutePath(candidate.path) || candidate.evidence === "attached") return undefined
  const check: MediaCheck = { callId: candidate.callId, path: candidate.path, evidence: candidate.evidence }
  if (candidate.startedAt !== undefined) check.startedAt = Math.round(candidate.startedAt)
  if (candidate.endedAt !== undefined) check.endedAt = Math.round(candidate.endedAt)
  if (candidate.digest) check.digest = candidate.digest
  if (candidate.pageDigest) check.pageDigest = candidate.pageDigest
  return check
}
