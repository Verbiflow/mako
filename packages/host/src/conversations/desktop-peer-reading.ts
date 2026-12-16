import type { ClientSession } from "@mako/protocol"
import { LISTED_FINS, type ListedSession } from "@mako/protocol/thread-listing"
import type { CloudAccount } from "../usage/index.js"
import { hostWarn } from "../base/host-log.js"
import { gatewayHostCalls, sendWithRepeats } from "../contracts/gateway-host-calls.js"
import { LiveHistoryChunkSchema, LiveHistoryReadSchema, SNAPSHOT_CHUNK_CHARS, type LiveHistoryChunk } from "../contracts/live-history.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import type { CopyConversation } from "../contracts/copy-history.js"
import { readingOwner, sameReading } from "./peer-fin-index.js"
import { PeerReadingWindow, type PeerReadingOptions, type PeerReadingKey, type PeerReadingRow } from "./peer-reading-window.js"

interface DesktopOptions {
  folder: string
  account(): CloudAccount | undefined
  connected(): Promise<{ deviceId: string; session: ClientSession }>
  authorized(key: PeerReadingKey): boolean
  roster: NonNullable<PeerReadingOptions["roster"]>
  released(id: string): void
}

type Grant = { current: string; devices: readonly { id: string; kind?: string }[] }
type Head = { row: PeerReadingRow; read: number }
type Pending = Head & { frames: Map<number, LiveHistoryChunk>; bytes: number }

/** The account's full device list grants a desktop access to its other desktops. A machine or an
 * agent's grant to run work is never evidence that a person can read a copy on this profile. */
export class DesktopPeerReading {
  readonly #options: DesktopOptions
  readonly #window: PeerReadingWindow
  readonly #rows = new Map<string, PeerReadingRow>()
  readonly #readers = new Map<string, Set<string>>()
  readonly #pending = new Map<string, Pending>()
  #devices = new Set<string>()
  #account?: string
  #enrollment?: string
  #local?: string
  #gap?: string

  constructor(options: DesktopOptions) {
    this.#options = options
    this.#window = new PeerReadingWindow({
      folder: options.folder,
      authorized: key => this.authorized(key),
      roster: options.roster,
      read: async (key, input, signal) => {
        const { deviceId, session } = await options.connected()
        signal.throwIfAborted()
        if (deviceId !== this.#local || !this.authorized(key)) return
        // Address the owner directly, bypassing route(), captures, retries, follows and copy fallback.
        const runtime = "d-" + key.device
        const send = gatewayHostCalls(session, { runtimeId: runtime, history: true, passive: true,
          actor: { kind: "client", client: "desktop", deviceId } }).call("mako:live-read", [key.conversation, input])
        const value = await sendWithRepeats("mako:live-read", (attempt, deadline) =>
          send(attempt, deadline ? AbortSignal.any([deadline, signal]) : signal), { runtime, passive: true })
        return decodeRuntimeValue(value)
      },
    })
  }

  static open(options: DesktopOptions) {
    try { return new DesktopPeerReading(options) }
    catch { hostWarn("peer-reading", "Could not open the local reading cache.") }
  }

  account(account?: string, device?: string): void {
    const enrollment = this.#options.account()?.sessionEnrollment?.()
    if (account && this.#account === account && this.#local === device && this.#enrollment === enrollment) return
    for (const id of this.#rows.keys()) this.#release(id)
    this.#rows.clear()
    this.#pending.clear()
    this.#devices.clear()
    this.#account = account
    this.#local = device
    this.#enrollment = enrollment
    this.#window.account(account)
  }

  devices(grant: Grant): void {
    const next = new Set(grant.devices.filter(d => d.kind === "desktop" && d.id !== grant.current && grant.current === this.#local).map(d => d.id))
    for (const device of this.#devices) if (!next.has(device)) this.revoke(device)
    this.#devices = next
  }

  revoke(device: string): void {
    this.#devices.delete(device)
    for (const [id, row] of this.#rows) if (row.device === device) {
      this.#release(id)
      this.#rows.delete(id)
    }
    this.#window.revoke(device)
  }

  #granted(key: PeerReadingKey): boolean {
    const account = this.#options.account()
    const current = account?.currentDevice?.()
    return !!current && current.account === key.account && current.account === this.#account && current.device === this.#local &&
      this.#devices.has(key.device) && !!this.#enrollment && account?.sessionEnrollment?.() === this.#enrollment &&
      this.#options.authorized(key)
  }

  authorized(key: PeerReadingKey): boolean {
    const row = this.#rows.get(key.conversation)
    return !!row && sameReading(row, key) && this.#granted(row)
  }

  current(id: string): PeerReadingRow | undefined {
    return this.#rows.get(id)
  }

  /** Withdraw old placements before admitting replacements, even for the same conversation ID. */
  listed(rows: readonly ListedSession[], only: ReadonlySet<string> | undefined, quiet: (device: string) => boolean): void {
    const owners = new Map<string, PeerReadingRow>()
    const activity = new Map<string, number>()
    for (const row of rows) activity.set(row.thread, Math.max(activity.get(row.thread) ?? 0, Date.parse(row.activityAt)))
    for (const row of rows) {
      const owner = this.#account && readingOwner(this.#account, row)
      if (!owner || !this.#granted(owner)) continue
      // A capped roster cannot speak for the Fins it omitted after a new listing.
      const revision = JSON.stringify([row.activityAt, row.changedAt, row.state, row.fins,
        row.fins?.length === LISTED_FINS ? row.listedAt : undefined])
      owners.set(row.conversation, { ...owner, activity: activity.get(row.thread)!, online: !quiet(owner.device), revision })
    }
    for (const row of this.#rows.values()) {
      if (!row.parent && (!only || only.has(row.conversation)) && !owners.has(row.conversation)) this.remove(row)
    }
    for (const row of owners.values()) this.update(row)
  }

  update(input: PeerReadingRow): void {
    if (!this.#granted(input)) return
    const old = this.#rows.get(input.conversation)
    if (old && !sameReading(old, input)) this.remove(old)
    const row = old && sameReading(old, input) && old.live ? { ...input, live: old.live } : input
    if (old && sameReading(old, row) && old.revision === row.revision && old.activity === row.activity && old.online === row.online) return
    this.#publish(row)
  }

  #publish(row: PeerReadingRow): void {
    this.#rows.set(row.conversation, row)
    this.#window.update(this.#gap ? { ...row, revision: row.revision + this.#gap } : row)
  }

  live(id: string, epoch: string | undefined, revision: number): void {
    const row = this.#rows.get(id)
    if (!row || !epoch || row.live?.epoch === epoch && row.live.revision >= revision) return
    this.#publish({ ...row, live: { epoch, revision } })
  }

  gap(id?: string): void {
    if (id) {
      const held = this.#rows.get(id)
      if (held) this.#publish({ ...held, revision: crypto.randomUUID() })
    } else this.#gap = crypto.randomUUID()
  }

  reconnect(device?: string): void {
    this.#window.reconnect(device)
  }

  remove(key: PeerReadingKey): void {
    const row = this.#rows.get(key.conversation)
    if (row && sameReading(row, key)) {
      this.#release(key.conversation)
      this.#rows.delete(key.conversation)
    }
    this.#window.remove(key)
  }

  async capture(row: PeerReadingRow, conversation: CopyConversation, client: string) {
    const copy = await this.#window.capture(row, conversation)
    if (copy && this.authorized(row)) {
      const readers = this.#readers.get(row.conversation) ?? new Set<string>()
      readers.add(client)
      this.#readers.set(row.conversation, readers)
      return copy
    }
    return null
  }

  #release(id: string): void {
    for (const [record, head] of this.#pending) if (head.row.conversation === id) this.#pending.delete(record)
    this.#readers.delete(id)
    this.#options.released(id)
    const row = this.#rows.get(id)
    if (row) this.#window.release(row)
  }

  release(id: string, client?: string): void {
    const readers = this.#readers.get(id)
    if (client && (!readers?.delete(client) || readers.size)) return
    this.#release(id)
  }

  disconnected(client: string): void {
    for (const id of this.#readers.keys()) this.release(id, client)
  }

  close(): void {
    this.#window.close()
    this.#pending.clear()
    this.#rows.clear()
    this.#readers.clear()
  }

  /** Called inside the shared request, once per actual newest read, before any network work. */
  foreground(id: string, channel: string, args: readonly unknown[]) {
    const row = this.#rows.get(id)
    if (!row?.online || !this.authorized(row)) return
    const input = channel === "mako:live-read" ? LiveHistoryReadSchema.parse(args[1]) : undefined
    if (channel !== "mako:live-snapshot" && input?.kind !== "snapshot" && input?.kind !== "part") return
    const head = input?.kind === "part" ? this.#pending.get(input.record) : { row, read: this.#window.beginRead() }
    if (!head || head.row !== row) return
    return (value: EncodedValue) => {
      if (!value || value.length > 2 * 1024 * 1024 || this.#rows.get(id) !== row || !this.authorized(row)) return
      try {
        if (!input) return this.#observe(head, value)
        const chunk = LiveHistoryChunkSchema.parse(decodeRuntimeValue(value))
        if (input.kind === "part" && (chunk.record !== input.record || chunk.offset !== input.offset)) return
        this.#part(head, chunk)
      } catch { /* Older builds can still answer a foreground read without a cacheable page. */ }
    }
  }

  #part(head: Head, frame: LiveHistoryChunk): void {
    if (!frame.data || frame.data.length > SNAPSHOT_CHUNK_CHARS) return
    const { record, offset, next, total, data } = frame
    const end = offset + data.length
    if (next === null ? total !== end : next !== end) return
    if (!offset && next === null) return this.#observe(head, data)
    if (!offset) {
      this.#pending.set(record, { ...head, frames: new Map(), bytes: 0 })
      if (this.#pending.size > 2) this.#pending.delete(this.#pending.keys().next().value!)
    }
    const held = this.#pending.get(record)
    if (!held || held.read !== head.read || held.frames.has(offset)) return
    held.bytes += Buffer.byteLength(data)
    if (held.bytes > 2 * 1024 * 1024 || held.frames.size >= 8) {
      this.#pending.delete(record)
      return
    }
    held.frames.set(offset, frame)
    let text = ""
    for (;;) {
      const part = held.frames.get(text.length)
      if (!part) return
      text += part.data
      if (part.next === null) break
    }
    this.#pending.delete(record)
    this.#observe(head, text)
  }

  #observe(head: Head, text: string): void {
    const { row, read } = head
    if (Buffer.byteLength(text) > 2 * 1024 * 1024) return
    this.#window.observe(this.#gap ? { ...row, revision: row.revision + this.#gap } : row, decodeRuntimeValue(text), read)
  }
}
