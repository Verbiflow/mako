import { peerReferences } from "@/state/peer-references"
import { peerReference, savedReference } from "@mako/host/contracts/cloud-history"
import { coldHistoryRow } from "@mako/host/contracts/thread-list"
import { getMako } from "@/lib/bridge"
import {
  parseThreadToken,
  tokenize,
} from "@/lib/mentions"
import type { ThreadRef } from "@/lib/types"
import { threadLabel } from "@/lib/chip-label"
import {
  findThreadReference,
  prepareThreadTokens,
  threadToken,
  type ConversationContext,
  type PreparedThreadReference,
  type ThreadTokenUse,
} from "@mako/sessions/thread-references"

export { findThreadReference, type PreparedThreadReference }

/**
 * One heading of a sent prompt's appendix, read back. `token` is the
 * conversation the placeholder stood for and is what lets the transcript
 * draw the chip again and a reused prompt reference again; a prompt sent
 * before headings carried it has only the title and harness to show.
 */
export interface ThreadAppendixEntry {
  number: number
  title: string
  harness?: string
  token?: { harness: string; id: string }
}

export interface ParsedThreadAppendix {
  /** The prompt without its appendix, placeholders still in place. */
  body: string
  references: ThreadAppendixEntry[]
}

const RULE = "\n---\n"
const APPENDIX_MARK = `${RULE}[Referenced conversation `
const HEADING = /^\[Referenced conversation (\d+)\] (.*)$/gm
const TOKEN_TRAILER = / — (@thread:\S+)$/
const HARNESS_TRAILER = / \(([^()\s]+)\)$/


function threadTokens(text: string): ThreadTokenUse[] {
  return tokenize(text).flatMap((segment) => (segment.kind === "thread" ? [segment] : []))
}

/** Neither a token nor a label holds it: tokens are URI-encoded and labels flatten whitespace. */
const LABEL_SEPARATOR = "\u0000"

/**
 * The composer's label for each conversation token in `text`, as token and
 * label pairs in one string, so a selector over the catalog changes only when
 * a label does. `findThreadReference` decides, as it does for the send.
 */
export function threadLabelKey(
  text: string,
  threads: ThreadRef[],
  loaded = true,
  name: (ref: ThreadRef) => string | undefined = (ref) => ref.title,
  peers?: ReturnType<typeof peerReferences>,
): string {
  const pairs = new Map<string, string>()
  for (const segment of tokenize(text)) {
    if (segment.kind !== "thread" || pairs.has(segment.raw)) continue
    if (peerReference(segment.id)) {
      const peer = peers?.get(segment.id)
      pairs.set(segment.raw, threadLabel(peer?.harness === segment.harness ? peer.title : "Remote conversation").replaceAll(LABEL_SEPARATOR, ""))
      continue
    }
    if (savedReference(segment.id)) {
      pairs.set(segment.raw, threadLabel("Saved copy · " + segment.id.slice(9, 17)))
      continue
    }
    const thread = findThreadReference(threads, segment.harness, segment.id)
    // Until the catalog has loaded, a restored draft's conversation is a chip
    // without its title, not 50 characters of id; once it has, a token that
    // names nothing shows as typed.
    if (thread) pairs.set(segment.raw, threadLabel(name(thread)).replaceAll(LABEL_SEPARATOR, ""))
    else if (!loaded) pairs.set(segment.raw, "@Conversation")
  }
  return [...pairs].flat().join(LABEL_SEPARATOR)
}

export function threadLabelMap(key: string): ReadonlyMap<string, string> {
  const parts = key ? key.split(LABEL_SEPARATOR) : []
  const labels = new Map<string, string>()
  for (let index = 0; index + 1 < parts.length; index += 2) labels.set(parts[index]!, parts[index + 1]!)
  return labels
}

/**
 * Read a sent prompt's appendix back into what each placeholder meant. The
 * body keeps its placeholders; `restoreThreadReferences` puts the tokens
 * back where they are known. Headings must count up from one: an earlier
 * build sent a whole transcript inline, which may itself quote a heading,
 * and a number out of sequence is that quote, not a reference.
 */
export function parseThreadReferenceAppendix(text: string): ParsedThreadAppendix {
  const at = text.lastIndexOf(APPENDIX_MARK)
  if (at === -1) return { body: text, references: [] }
  const references: ThreadAppendixEntry[] = []
  for (const match of text.slice(at + RULE.length).matchAll(HEADING)) {
    if (Number(match[1]) !== references.length + 1) continue
    let rest = match[2]!
    const trailer = TOKEN_TRAILER.exec(rest)
    const token = trailer ? parseThreadToken(trailer[1]!.slice(1)) : null
    if (trailer) rest = rest.slice(0, trailer.index)
    const named = HARNESS_TRAILER.exec(rest)
    // The harness in parentheses is stripped from the title only when it is
    // the harness: with a token that is a known answer, without one (an
    // older prompt) every heading that had a harness wrote it there.
    const harness = token?.harness ?? named?.[1]
    const title =
      named && (!token || named[1] === token.harness)
        ? rest.slice(0, named.index)
        : rest
    const entry: ThreadAppendixEntry = { number: references.length + 1, title }
    if (harness) entry.harness = harness
    if (token) entry.token = token
    references.push(entry)
  }
  return { body: text.slice(0, at).trimEnd(), references }
}

// The host caches the file. Keep only an in-flight read of this exact catalog row
// here. A move can change the note while leaving the native record untouched.
const pending = new WeakMap<ThreadRef, Promise<ConversationContext | null>>()

function contextBatch(threads: ThreadRef[]): Promise<Array<ConversationContext | null>> {
  const missing = threads.filter((thread) => !coldHistoryRow(thread) && !pending.has(thread))
  if (missing.length) {
    const request = getMako().threadContexts(missing.map((thread) => thread.path))
    missing.forEach((thread, index) => {
      pending.set(thread, request.then((items) => items[index] ?? null, () => null).finally(() => pending.delete(thread)))
    })
  }
  return Promise.all(threads.map((thread) => coldHistoryRow(thread) ? null : pending.get(thread)!))
}

export interface PreparedReference extends PreparedThreadReference {
  savedTitle?: string
  peerTitle?: string
  unavailable?: true
}

function localToken(token: ThreadTokenUse) {
  return !savedReference(token.id) && !peerReference(token.id)
}

export async function prepareThreadReferences(
  text: string,
  threads: ThreadRef[],
  name?: (ref: ThreadRef) => string | undefined,
): Promise<Map<string, PreparedReference>> {
  const tokens = threadTokens(text)
  const prepared: Map<string, PreparedReference> = await prepareThreadTokens(tokens.filter(localToken), (harness, id) => findThreadReference(threads, harness, id), contextBatch)
  // Only a send checks the Cloud head. A draft or a hover should never fetch a transcript.
  for (const [raw, { id, harness }] of new Map(tokens.map(token => [token.raw, token]))) {
    if (peerReference(id)) {
      const peer = peerReferences().get(id)
      const ready = peer?.harness === harness && !peer.blocked
      prepared.set(raw, { ref: raw.slice(1), context: null, ...ready ? { peerTitle: peer.title } : { unavailable: true } })
      continue
    }
    const row = prepared.get(raw)?.thread
    if (!savedReference(id) && !(row && coldHistoryRow(row))) continue
    const native = row?.sessionId && row.threadId ? { session: row.sessionId, thread: row.threadId } : undefined
    const answer = row && !native ? undefined : await getMako().cloudHistory?.({ kind: "reference", id, harness, native }).catch(() => undefined)
    if (answer?.kind === "reference" && (!row || (answer.id && savedReference(answer.id)))) {
      prepared.set(raw, { ref: threadToken(harness, answer.id ?? id).slice(1), context: null, savedTitle: answer.title })
    } else prepared.set(raw, { ref: raw.slice(1), context: null, unavailable: true })
  }
  // A rename can land during preparation. Only label what this catalog resolved.
  if (!name) return prepared
  for (const entry of prepared.values()) {
    if (!entry.thread) continue
    const title = name(entry.thread)
    if (!title) continue
    if (entry.context) entry.context = { ...entry.context, title }
    else entry.thread = { ...entry.thread, title }
  }
  return prepared
}

export function prefetchThreadReferences(
  text: string,
  threads: ThreadRef[]
): void {
  const local = threadTokens(text).filter(localToken)
  if (local.length) void prepareThreadTokens(local, (harness, id) => findThreadReference(threads, harness, id), contextBatch)
}

export function stripThreadReferenceAppendix(text: string): string {
  const at = text.lastIndexOf(APPENDIX_MARK)
  return at === -1 ? text : text.slice(0, at).trimEnd()
}

