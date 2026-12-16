import { createHash } from "node:crypto"
import { RETAINED_BYTES, RETAINED_MS, RETAINED_PAGES, RetainedBodySchema, type RetainedBody, type RetainedTarget } from "@mako/protocol/retained-history"
import type { Entry } from "@mako/sessions/entries"
import { COPY_PAGE, copySnapshot, copyThreadPage, type CopyCapture, type CopyConversation, type CopySource } from "../contracts/copy-history.js"
import type { LiveHistoryRead, LiveHistoryChunk } from "../contracts/live-history.js"
import type { CloudAccount } from "../usage/index.js"
import { peerPage, type Earlier, type PeerReadingRow } from "./peer-reading-page.js"
import type { PeerCapture } from "./peer-reading-window.js"

export function retainedDigest(body: RetainedBody) {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex")
}

/** Build one contiguous tail directly from the owner's passive reader. Keep no cursors or files. */
export async function retainedBody(account: string, target: RetainedTarget, read: (input: LiveHistoryRead) => Promise<LiveHistoryChunk>) {
  const row: PeerReadingRow = { ...target, account, device: target.owner, activity: Date.parse(target.activityAt), revision: target.listedAt, online: true }
  let earlier: Earlier | undefined
  let body: RetainedBody | undefined
  do {
    const page = await peerPage(row, earlier, read)
    if (!page?.entries.length) break
    if (!body) {
      if (!page.identity?.epoch) return
      body = { target, epoch: page.identity.epoch, revision: page.identity.revision, pages: [] }
    }
    const start = page.next ? page.next.before.blocks + page.next.before.base : 0
    const entries: RetainedBody["pages"][number]["entries"] = page.entries.map(entry =>
      entry.type === "text" || entry.type === "user" ? { type: entry.type, text: entry.text } : { type: "omitted" })
    body.pages.push({ start, entries })
    if (Buffer.byteLength(JSON.stringify(body)) > RETAINED_BYTES) {
      body.pages.pop()
      break
    }
    earlier = page.next
  } while (earlier && body.pages.length < RETAINED_PAGES)
  return RetainedBodySchema.safeParse(body).data
}

/** Keep the retained answer in this read view only. It cannot certify a roster, seed the peer database or open files. */
export async function retainedCapture(cloud: Pick<CloudAccount, "sessionEnrollment" | "currentDevice" | "retainedHistory" | "sessionAccount"> | undefined, row: PeerReadingRow, conversation: CopyConversation,
  local: PeerCapture | null, authorized: () => boolean): Promise<CopyCapture | null> {
  const target = row.retained
  const current = cloud?.currentDevice?.()
  const state = cloud?.sessionAccount?.().state
  if (state && (state.status !== "signed-in" || state.connection !== "connected")) return local
  if (!target || row.online || row.busy || row.parent || row.rosterOnly || !cloud?.retainedHistory || !current ||
      current.account !== row.account || current.device === row.device || conversation.conversationId !== row.conversation ||
      conversation.harness !== row.harness || target.owner !== row.device || target.session !== row.session ||
      target.thread !== row.thread || target.generation !== row.generation || target.conversation !== row.conversation ||
      target.nativeId !== row.nativeId || target.harness !== row.harness) return local
  const prior = local?.snapshot
  const activity = Date.parse(target.activityAt)
  const fresh = prior?.copy && (target.displayRevision === undefined
    ? prior.copy.at >= Math.max(activity, Date.parse(target.listedAt))
    : local?.journal.revision === target.displayRevision)
  if (fresh && !prior.copy?.partial) return local
  const enrollment = cloud.sessionEnrollment?.()
  const allowed = () => authorized() && !!enrollment && cloud.sessionEnrollment?.() === enrollment &&
    Date.now() <= activity + RETAINED_MS
  if (!allowed()) return local
  const result = await cloud.retainedHistory({ kind: "get", account: row.account, device: current.device, target }).catch(() => undefined)
  if (!allowed()) return null
  if (result?.kind !== "copy") return local
  const { body, digest, at } = result
  if (JSON.stringify(body.target) !== JSON.stringify(target) || retainedDigest(body) !== digest ||
      (local?.journal.epoch === body.epoch && local.journal.revision > body.revision) ||
      (row.live && (body.epoch !== row.live.epoch || body.revision < row.live.revision))) return local
  const entries: Entry[] = body.pages.slice().reverse().flatMap(page => page.entries.map((line, i) => {
    const id = "reading-" + (page.start + i)
    if (line.type === "omitted") return { type: "event" as const, id, label: "Available on the other device" }
    return { type: line.type, id, text: line.text }
  }))
  const total = entries.length
  const partial = !!body.pages.at(-1)?.start
  if (fresh && partial && (prior.base?.total ?? 0) >= total) return local
  const source: CopySource = {
    async page(before = total, limit) {
      if (!allowed() || before <= 0 || before > total) return null
      const start = Math.max(0, before - limit)
      return { header: { copy: 1, harness: row.harness, nativeId: row.nativeId ?? row.conversation, translator: "peer", total, stamp: digest, at },
        entries: entries.slice(start, before), start, total }
    },
  }
  const first = await source.page(total, COPY_PAGE)
  if (!first || !allowed()) return null
  const snapshot = copySnapshot(conversation, copyThreadPage(first, "copy:" + row.conversation))
  if (partial) snapshot.copy = { at, partial: true }
  snapshot.epoch = "reading-" + digest
  return { snapshot, source }
}
