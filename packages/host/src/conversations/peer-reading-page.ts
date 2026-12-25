import { AdmissionRefusedError, PEER_REFUSALS } from "../contracts/host-connection.js"
import type { FinPath } from "../contracts/live-history.js"
import { journalId } from "../contracts/placed-view.js"
import type { RetainedTarget } from "@mako/protocol/retained-history"
import type { Json } from "@mako/protocol"
import { z } from "zod"
import type { AttachmentContent } from "@mako/sessions"
import { EntrySchema, type Entry } from "@mako/sessions/entries"
import { imageReference, toolImages } from "./tool-images.js"
import { hostStopping } from "../base/host-scope.js"
import type { LiveSnapshot } from "../contracts/live-conversations.js"
import { PAGE_ITEMS } from "../contracts/history-pages.js"
import { olderLiveVersion, PAGE_OUTPUT_BYTES, PEER_PAGE_BYTES, PEER_PAGE_FRAMES, type PageOutput, type LiveHistoryChunk, LiveHistoryCursorSchema, SNAPSHOT_CHUNK_CHARS, type LiveHistoryRead } from "../contracts/live-history.js"
import { CHILDREN_BINDING } from "../contracts/native-agents.js"
import { FinDisplay, type OverflowProof } from "./peer-fin-overview.js"
import { type FinLocationSchema, LegacyFinPage } from "./fin-location.js"

/** The authorized owner, including the placement generation that proved a local Fin belongs to this parent. */
export interface PeerReadingKey {
  account: string
  device: string
  generation: number
  thread: string
  session: string
  conversation: string
  harness: string
  nativeId?: string
  finPath?: FinPath
  branch?: boolean
  parent?: { thread: string; session: string; conversation: string }
}

export interface PeerReadingRow extends PeerReadingKey {
  /** The owner's last activity in milliseconds. Neither listing nor reading renews this. */
  activity: number
  revision: string
  displayRevision?: number
  online: boolean
  retained?: RetainedTarget
  /** The owner still reports work or a wait. The original activity time stands. */
  busy?: true
  /** Only the parent's roster is needed to locate its recent Fins. */
  rosterOnly?: true
  /** An individually located Fin outside the compact roster can lack the complete parent proof. */
  overflowAt?: string
  proof?: z.infer<typeof OverflowProof>
  live?: { epoch: string; revision: number }
  /**
   * This desktop missed something and reads the copy again with its owner: its own bookkeeping, not what the owner
   * said. It moves `readingRevision`, never `listedRevision`.
   */
  repair?: string
}

export type PeerLocation = z.infer<typeof FinLocationSchema> & { display?: z.infer<typeof FinDisplay> }

const Index = z.int().nonnegative()
const Page = z.lazy(() => z.object({
  blocks: z.array(EntrySchema).max(PAGE_ITEMS),
  base: z.object({ start: Index, entries: z.array(EntrySchema).max(PAGE_ITEMS) }).nullish(),
  history: z.object({ token: z.uuid(), before: LiveHistoryCursorSchema.nullable(), blockStart: Index, blockEnd: Index }),
}))
const Identity = z.lazy(() => z.object({
  session: z.object({ id: z.string(), harness: z.string(), nativeId: z.string().optional() }),
  sessionId: z.string(),
  threadId: z.string(),
  epoch: z.string().max(512).optional(),
  revision: Index,
}))
const RosterOnly = z.lazy(() => z.object({
  rosterOnly: z.literal(true), blocks: z.never().optional(), base: z.never().optional(), history: z.never().optional(),
}))
const Complete = z.lazy(() => z.object({
  nativeAgents: z.object({ agents: z.array(FinDisplay).max(512), limited: z.literal(false) }),
}))

export type PeerSnapshot = LiveSnapshot | Json | undefined

// No roster evidence is different from a roster that positively reports no Fins.
// One ambiguous same-host edge makes the whole reconciliation inconclusive.
function locations(value: PeerSnapshot, row: PeerReadingRow): PeerLocation[] | undefined {
  const complete = Complete.safeParse(value).data
  if (!complete) return
  const owner = LegacyFinPage.safeParse(value).data
  if (!owner) return
  const threads = new Set([row.thread])
  const sessions = new Set([row.session])
  const conversations = new Set([row.conversation])
  const result: PeerLocation[] = []
  for (const [index, agent] of owner.nativeAgents.agents.entries()) {
    if (agent.bindingId !== CHILDREN_BINDING) continue
    const child = agent.child
    if (child?.place) continue
    if (!child?.conversation || !child.session || threads.has(child.thread) || sessions.has(child.session) || conversations.has(child.conversation)) return
    threads.add(child.thread)
    sessions.add(child.session)
    conversations.add(child.conversation)
    const display = complete.nativeAgents.agents[index]
    result.push({ parent: { thread: row.thread, session: row.session }, agent, ...display && { display } })
  }
  return result
}

/** Keep the readable transcript only. In particular tool payloads, source paths, raw records and control state stay out. */
function readingEntry(entry: Entry): Entry {
  const { id, at } = entry
  switch (entry.type) {
    case "user": return { type: "user", id, at, text: entry.text }
    case "text": return { type: "text", id, at, text: entry.text, phase: entry.phase }
    case "thinking": return { type: "thinking", id, at, text: entry.text }
    case "plan": return { type: "plan", id, at, entries: entry.entries.map(item => ({ ...item })) }
    case "proposed-plan": return { type: "proposed-plan", id: entry.id, at, text: entry.text, status: entry.status }
    case "event": return { type: "event", id, at, label: entry.label, tone: entry.tone }
    case "provider-turn": return { type: "provider-turn", id, at, reason: entry.reason }
    case "unread": return { type: "unread", id, at, reason: entry.reason, kind: entry.kind, rawOmitted: true }
    case "tool": {
      // Keep the position, never the source name or path. Only a verified read can fill this slot.
      const attachments: AttachmentContent[] = []
      for (const { path, mimeType } of toolImages(entry)) {
        attachments.push({ type: "attachment", name: "Image", mimeType, source: { kind: "file", path: imageReference(path) } })
        if (attachments.length === 16) break
      }
      return { type: "tool", id: entry.id, at, name: entry.name, status: entry.status, contentOmitted: true,
        ...attachments.length && { attachments } }
    }
    case "attachment": return { type: "event", id, at, label: "Attachment on the other device" }
  }
}

// Both paths own fresh display entries. Apply the viewer's current mask
// in place without rebuilding tool references or touching the source.
export function maskReadingEntries(entries: Entry[]): void {
  const mask = hostStopping()?.masked
  if (!mask) return
  for (const entry of entries) {
    switch (entry.type) {
      case "user": case "text": case "thinking": case "proposed-plan":
        entry.text = mask(entry.text)
        break
      case "event": entry.label = mask(entry.label); break
      case "provider-turn": entry.reason = mask(entry.reason); break
      case "plan":
        for (const item of entry.entries) item.content = mask(item.content)
        break
    }
  }
}

export type Earlier = Extract<LiveHistoryRead, { kind: "earlier" }>

/** The owner view a saved head was read from. An owner still holding it can answer that nothing changed. */
export interface PeerView { token: string; epoch: string; revision: number }

const Unchanged = z.lazy(() => z.object({ kind: z.literal("unchanged"), token: z.uuid(), revision: Index, epoch: z.string() }))

export interface PeerPage {
  rosterOnly?: true
  entries: Entry[]
  next?: Earlier
  /** The owner view this head came from, kept to ask about it next time. */
  view?: PeerView
  /** The owner still shows exactly the view the viewer named. Nothing came but this. */
  unchanged?: PeerView
  identity?: z.infer<typeof Identity>
  roster?: PeerLocation[]
  outputs?: Array<PageOutput & { bytes?: Buffer }>
}

/** The proof must match an actual completed call on this page. A digest in prose cannot claim a blob. */
function pageOutputs(entries: Entry[], offers: PageOutput[], complete: boolean) {
  const result: NonNullable<PeerPage["outputs"]> = []
  let room = PAGE_OUTPUT_BYTES
  for (const offer of offers) {
    if (offer.size > room) continue
    for (const entry of entries) {
      if (entry.type !== "tool" || entry.status !== "completed" || entry.unfinished) continue
      if (offer.kind === "write") {
        if (!complete || offer.data || offer.mime || entry.historyRest || entry.contentOmitted) continue
        const write = entry.effects?.find(effect => "path" in effect && effect.path === offer.path)
        if (!write || write.kind !== "write" && write.kind !== "create" || write.kind === "create" && write.seen ||
            !write.content || write.content.length > offer.size) continue
        result.push({ ...offer, bytes: Buffer.from(write.content) })
      } else {
        if (!entry.details?.some(detail => detail.type === "media" && detail.via === "show" &&
            detail.files.some(file => file.path === offer.path && file.digest === offer.sha256))) continue
        result.push({ ...offer, bytes: offer.data ? Buffer.from(offer.data, "base64") : undefined })
      }
      room -= offer.size
      break
    }
  }
  return result
}

/** Read one passive display page, with no speculative extra parts or read of an original. */
export async function peerPage(row: PeerReadingRow, earlier: Earlier | undefined, read: (input: LiveHistoryRead) => Promise<LiveHistoryChunk>,
  requestOutputs?: true | string[], held?: PeerView): Promise<PeerPage | undefined> {
  const outputs = !earlier && (row.finPath?.length ?? 0) <= 2 && !row.rosterOnly && !row.busy && (row.overflowAt === undefined || !!row.proof) && requestOutputs
  // An owner that still holds the saved head's view answers "unchanged" instead
  // of sending the same page again. Older owners ignore the field and send the page.
  const current = !earlier && held ? { epoch: held.epoch, ifCurrent: { token: held.token, revision: held.revision } } : undefined
  // Its calls come as this copy keeps them (`leanEntry`), but where it asks what they wrote.
  let request: LiveHistoryRead = earlier ? { ...earlier, passive: "peer", lean: true }
    : { kind: "snapshot", passive: "peer", wide: true, ...outputs ? { outputs } : { lean: true }, ...current }
  let text = ""
  let bytes = 0
  for (let part = 0; part < PEER_PAGE_FRAMES; part++) {
    const frame = await read(row.finPath ? { ...request, via: row.finPath } : request)
    if (row.finPath && !frame.verifiedPath) throw new AdmissionRefusedError(PEER_REFUSALS.placement)
    if (frame.offset !== text.length || (request.kind === "part" && request.record !== frame.record) ||
        !frame.data.length || frame.data.length > SNAPSHOT_CHUNK_CHARS) return
    bytes += Buffer.byteLength(frame.data)
    if (bytes > PEER_PAGE_BYTES) return
    text += frame.data
    if (frame.next === null) {
      if (frame.total !== text.length) return
      const value: Json = JSON.parse(text)
      const same = held && !earlier ? Unchanged.safeParse(value).data : undefined
      if (same && held) {
        // Only the exact view named can come back, never one older than the stream.
        if (same.token !== held.token || same.epoch !== held.epoch || same.revision !== held.revision ||
            row.live && olderLiveVersion(same, row.live) !== false) return
        return { entries: [], unchanged: { token: same.token, epoch: same.epoch, revision: same.revision } }
      }
      if (!earlier && RosterOnly.safeParse(value).success) {
        const identity = peerIdentity(row, value)
        const roster = identity && locations(value, row)
        if (identity && roster) return { identity, roster, rosterOnly: true, entries: [] }
        return
      }
      return peerSnapshot(row, value, earlier, outputs && !part ? frame.outputs : undefined)
    }
    if (frame.next !== text.length || (frame.total !== undefined && frame.total <= text.length)) return
    request = { kind: "part", record: frame.record, offset: frame.next }
  }
}

export function peerIdentity(row: PeerReadingRow, value: PeerSnapshot) {
  const identity = Identity.parse(value)
  if (identity.session.id !== journalId(row.conversation) || identity.session.harness !== row.harness ||
      identity.threadId !== row.thread || identity.sessionId !== row.session ||
      (row.live && (!identity.epoch || olderLiveVersion(identity, row.live) !== false))) return
  if (row.nativeId && identity.session.nativeId && row.nativeId !== identity.session.nativeId) return
  return identity
}

export function peerSnapshot(row: PeerReadingRow, value: PeerSnapshot, earlier?: Earlier, offers?: PageOutput[]): PeerPage | undefined {
  const { history, base, blocks } = Page.parse(value)
  const { token, before, blockStart, blockEnd } = history
  const start = base?.start ?? 0
  const count = base?.entries.length ?? 0
  if (blockStart + blocks.length !== blockEnd || blocks.length + count > PAGE_ITEMS ||
      (before && (before.blocks !== blockStart || before.base !== start || !blocks.length && !count))) return
  const source = row.rosterOnly ? [] : [...base?.entries ?? [], ...blocks]
  const entries = source.map(readingEntry)
  maskReadingEntries(entries)
  const next: Earlier | undefined = before && !row.rosterOnly ? { kind: "earlier", token, before } : undefined
  if (earlier) {
    if (token !== earlier.token || blockEnd !== earlier.before.blocks || start + count !== earlier.before.base) return
    return { entries, next }
  }
  const identity = peerIdentity(row, value)
  if (!identity) return
  const outputs = offers?.length ? pageOutputs(source, offers, !before && !blockStart && !start) : undefined
  const view = identity.epoch ? { token, epoch: identity.epoch, revision: identity.revision } : undefined
  return { entries, next, identity, view, roster: locations(value, row), outputs }
}
