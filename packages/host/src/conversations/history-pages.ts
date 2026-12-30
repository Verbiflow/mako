import { zstdDecompressSync } from "node:zlib"
import { z } from "zod"
import { grantSigned, keyIdOf } from "@mako/protocol/device-trust"
import { CHUNK_MAX_BYTES } from "@mako/protocol/records"
import { recordsOverHttp } from "@mako/protocol/records-http"
import type { ArchivedThread, ListedSession } from "@mako/protocol/thread-listing"
import { CopyReader, type CopyScan } from "@mako/sessions/copy-reader"
import { EntrySchema, type Entry } from "@mako/sessions/entries"
import { LIVE_HISTORY_CHUNK_CHARS, PROJECT_PAGE_FRAMES, LiveHistoryCursorSchema, type LiveHistoryCursor, type LiveHistoryRead, type LiveHistoryChunk } from "../contracts/live-history.js"
import { OwnerUnavailableError } from "../contracts/host-connection.js"
import { PAGE_ITEMS } from "../contracts/history-pages.js"
import type { CloudAccount } from "../usage/index.js"
import type { PlaceLink } from "./agent-places.js"
import { deviceCallArgs } from "./place-link.js"

/** The active account's current list and copy index name the permitted destinations. */
export interface HistoryPlaces {
  cloud(): Pick<CloudAccount, "accountId" | "deviceId" | "cloudOrigin" | "deviceTrust" | "deviceRecords" | "cloudBlocked" | "accountHeard" | "historyPage"> | undefined
  listed(): { account: string; archived: ReadonlyMap<string, ArchivedThread>; rows: Iterable<ListedSession> } | undefined
  link: Pick<PlaceLink, "call">
  projectKey(folder: string): Promise<string>
  paired(device: string, key: string, caller: string, apex: string): boolean
}

export interface HistorySession {
  thread: string
  session: string
  conversation: string
  harness: string
  nativeId?: string
  title?: string
  activity: number
  listed?: ListedSession
  copy?: { device: string; generation: number }
  local?: true
}

export interface HistoryAccess {
  account?: string
  device?: string
  hosted: boolean
  devices: Set<string>
  partial: boolean
}

/** Device reads need the paired device's file grant. Only a machine needs hosted compute. */
export async function access(places: HistoryPlaces | undefined, caller: string, apex: string, selected?: "local" | ReadonlySet<string> | { matchesDevice(id: string): boolean }): Promise<HistoryAccess> {
  const cloud = places?.cloud()
  const account = cloud?.accountId?.()
  const devices = new Set<string>()
  const local = { account, devices, hosted: false, partial: true }
  if (!places || !cloud || !account || places.listed()?.account !== account || !cloud.accountHeard?.()) return local
  const device = await cloud.deviceId().catch(() => undefined)
  if (!device) return local
  if (selected === "local") return { ...local, device, partial: false }
  const wanted = new Set<string>()
  let machine = false
  // The dispatch device may have stopped owning any Session. Check its grant only, without listing or waking it.
  const dispatch = selected !== undefined && "matchesDevice" in selected
  if (!dispatch) for (const row of places.listed()?.rows ?? []) {
    if (selected && !selected.has(row.session)) continue
    if (row.runsOn.kind === "cloud") machine = true
    else if (row.runsOn.deviceId !== device) wanted.add(row.runsOn.deviceId)
  }
  const hosted = machine && !!cloud.cloudBlocked && await cloud.cloudBlocked().catch(() => "signed-out") === undefined
  if (!dispatch && !wanted.size && !cloud.historyPage) return { account, device, hosted, devices, partial: false }
  const env = cloud.cloudOrigin?.()
  const trust = await cloud.deviceTrust?.().catch(() => undefined)
  if (env && trust) {
    const revoked = new Set(trust.revokes.map((each) => each.grant))
    const keys = new Map(trust.keys.map(({ key }) => [key.id, key]))
    for (const grant of trust.grants) {
      if (devices.has(grant.device)) continue
      if (grant.scope.kind === "thread" ? grant.scope.thread !== caller : grant.scope.apex !== apex) continue
      if (revoked.has(grant.id) || grant.expires <= Date.now() || grant.at > Date.now() || !grant.caps.includes("files")) continue
      if (dispatch ? !selected.matchesDevice(grant.device) : !cloud.historyPage && !wanted.has(grant.device)) continue
      const key = keys.get(grant.key)
      if (key?.device !== grant.device || !places.paired(grant.device, key.id, caller, apex)) continue
      if (await keyIdOf(key.spki, key.mldsa?.spki) !== key.id || !await grantSigned(grant, { env, account, device: grant.device, key })) continue
      if (dispatch && (grant.expires <= Date.now() || !places.paired(grant.device, key.id, caller, apex))) continue
      devices.add(grant.device)
    }
  }
  return { account, device, hosted, devices, partial: !trust }
}

export type HistoryPosition = { kind: "view"; token: string; before: LiveHistoryCursor } | { kind: "copy"; scan: CopyScan }
export interface HistorySlice {
  entries: Entry[]
  next?: HistoryPosition
  source: "local" | "device" | "cloud" | "copy"
}

const Frame = z.lazy(() => z.object({
  record: z.uuid(), offset: z.int().nonnegative(), next: z.int().nonnegative().nullable(), data: z.string().max(LIVE_HISTORY_CHUNK_CHARS),
}))
const Page = z.lazy(() => z.object({
  session: z.object({ id: z.string() }).optional(),
  sessionId: z.string().optional(),
  threadId: z.string().optional(),
  blocks: z.array(EntrySchema).max(PAGE_ITEMS),
  base: z.object({ entries: z.array(EntrySchema).max(PAGE_ITEMS) }).nullish(),
  history: z.object({ token: z.uuid(), before: LiveHistoryCursorSchema.nullable() }),
}))

/** A snapshot includes controls. Read only its page and refuse an oversized response. */
async function readView(row: HistorySession, read: (input: LiveHistoryRead) => Promise<LiveHistoryChunk>, cursor?: Extract<HistoryPosition, { kind: "view" }>) {
  let frame = await read(cursor ? { kind: "earlier", passive: "project", token: cursor.token, before: cursor.before } : { kind: "snapshot", passive: "project" })
  if (frame.offset !== 0 || !frame.data.length) throw new Error("Missing history frame.")
  let text = frame.data
  for (let part = 1; frame.next !== null; part++) {
    const { record, next: offset } = frame
    if (part >= PROJECT_PAGE_FRAMES || offset !== text.length) throw new Error("History page too large or incomplete.")
    frame = await read({ kind: "part", record, offset })
    if (frame.record !== record || frame.offset !== offset) throw new Error("History changed.")
    text += frame.data
  }
  const value: unknown = JSON.parse(text)
  if (!value) return null
  const { session, sessionId, threadId, blocks, base, history } = Page.parse(value)
  if (cursor ? history.token !== cursor.token : session?.id !== row.conversation || sessionId !== row.session || threadId !== row.thread)
    throw new Error("History identity changed.")
  const { token, before } = history
  if (before && cursor && before.blocks >= cursor.before.blocks && before.base >= cursor.before.base) throw new Error("History did not advance.")
  return { entries: [...(base?.entries ?? []), ...blocks], ...(before && { next: { kind: "view" as const, token, before } }) }
}

export type LocalHistory = (id: string, input: LiveHistoryRead) => Promise<LiveHistoryChunk>

/** One passive read on any owner. Never wake a machine or switch to a different history partway through. */
export async function historySlice(local: LocalHistory, places: HistoryPlaces | undefined, row: HistorySession, access: HistoryAccess, cursor?: HistoryPosition): Promise<HistorySlice | null> {
  if (row.listed && (!access.account || places?.cloud()?.accountId?.() !== access.account)) return null
  const owner = row.listed?.runsOn
  const target = owner?.kind === "cloud" ? { kind: "cloud" as const, thread: owner.threadId }
    : owner && owner.deviceId !== access.device ? { kind: "device" as const, device: owner.deviceId, name: owner.deviceId } : undefined
  if (cursor?.kind !== "copy" && (target || row.local)) {
    const read = async (input: LiveHistoryRead) => Frame.parse(target
      ? await places!.link.call(target, "mako:live-read", deviceCallArgs([row.conversation, input]), { passive: true })
      : await local(row.conversation, input))
    try {
      const page = await readView(row, read, cursor)
      if (page) return { ...page, source: target?.kind ?? "local" }
    } catch (error) {
      if (!(error instanceof OwnerUnavailableError) || error.unconfirmed) throw error
    }
  }
  if (cursor?.kind === "view") return null
  // Both recent and quiet Sessions read the same backup, even if the local journal has gone.
  const cloud = places?.cloud()
  const device = row.copy?.device ?? (owner?.kind === "device" ? owner.deviceId : undefined)
  if (!cloud || !access.account || cloud.accountId?.() !== access.account || !device || !row.nativeId) return null
  if (device !== access.device && !access.devices.has(device)) return null
  const link = await cloud.deviceRecords(device)
  if (cloud.accountId?.() !== access.account) return null
  const reader = new CopyReader({
    remote: () => recordsOverHttp({ id: link.id, base: link.base, authorization: () => link.authorization }),
    decode: (frame) => zstdDecompressSync(frame, { maxOutputLength: CHUNK_MAX_BYTES }),
  })
  const page = await reader.scan(device, row.harness, row.nativeId, cursor?.scan)
  return page && { entries: page.entries, source: "copy", ...(page.next && { next: { kind: "copy", scan: page.next } }) }
}
