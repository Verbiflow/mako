import { z } from "zod"
import { peerIdentity } from "./peer-reading-page.js"
import { journalId } from "../contracts/placed-view.js"
import { retainedTarget } from "@mako/protocol/retained-history"
import { retainedCapture } from "./retained-pages.js"
import type { ClientSession } from "@mako/protocol"
import { LISTED_FINS, LISTED_PER_OWNER, type ListedSession } from "@mako/protocol/thread-listing"
import type { CloudAccount } from "../usage/index.js"
import { hostCorrelation } from "../base/host-client.js"
import { foregroundRead, type ForegroundRead } from "./peer-reading-diagnostics.js"
import { hostWarn } from "../base/host-log.js"
import { sendWithRepeats } from "../contracts/gateway-host-calls.js"
import { gatewayHostCalls } from "../transport/index.js"
import { AdmissionRefusedError, PEER_REFUSALS, type PeerRefusal } from "../contracts/host-connection.js"
import { olderLiveVersion, LiveHistoryChunkSchema, LiveHistoryReadSchema, SNAPSHOT_CHUNK_CHARS, type LiveHistoryChunk } from "../contracts/live-history.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import type { CopyConversation } from "../contracts/copy-history.js"
import { busyRow, newerSession, threadActivity } from "./session-report.js"
import { syncTier } from "./sync-window.js"
import { readingOwner, sameReading } from "./peer-fin-index.js"
import { readingId, ReportedOutput } from "./peer-reading-store.js"
import { PeerReadingWindow, type PeerReadingOptions, type PeerReadingKey, type PeerReadingRow } from "./peer-reading-window.js"

interface DesktopOptions {
  folder: string
  account(): CloudAccount | undefined
  connected(): Promise<{ deviceId: string; session: ClientSession }>
  authorized(key: PeerReadingKey): boolean
  roster: NonNullable<PeerReadingOptions["roster"]>
  released(id: string, resumed: boolean): void
  accessChanged(id: string, refusal: PeerRefusal | null): void
  busyRefreshMs?: PeerReadingOptions["busyRefreshMs"]
}

type Viewers = Map<string, "offline" | "recovering" | "preview">
type Grant = { current: string; devices: readonly { id: string; kind?: string }[] }
type Head = { observation: ForegroundRead; row: PeerReadingRow; read: number; current?: () => boolean; prior?: Confirmed; restored?: () => boolean }
type Confirmed = { token: string; epoch: string; revision: number; current(): boolean }
const OwnerPage = z.lazy(() => z.object({ copy: z.never().optional(), blocks: z.array(z.unknown()), requests: z.array(z.unknown()) }))
const WatchedPage = z.lazy(() => z.object({ history: z.object({ token: z.uuid() }) }))
const Unchanged = z.lazy(() => z.object({
  kind: z.literal("unchanged"), token: z.uuid(), epoch: z.string(), revision: z.int().nonnegative(),
}))
type Pending = Head & { frames: Map<number, LiveHistoryChunk>; bytes: number }

/** The account's full device list grants a desktop access to its other desktops. A machine or an
 * agent's grant to run work is never evidence that a person can read a copy on this profile. */
export class DesktopPeerReading {
  readonly #options: DesktopOptions
  readonly #window: PeerReadingWindow
  readonly #rows = new Map<string, PeerReadingRow>()
  readonly #answers = new WeakMap<PeerReadingRow, { count: number; issued?: number }>()
  readonly #readers = new Map<string, Viewers>()
  readonly #confirmed = new WeakMap<PeerReadingRow, Confirmed>()
  /**
   * What a file answer is fenced by. A batch, a relist or a repaired gap republishes the same reading as a new row; only a
   * refusal, a withdrawal or another owner starts a new lineage, since only those retire what the owner already answered.
   */
  readonly #lineage = new WeakMap<PeerReadingRow, object>()
  readonly #pending = new Map<string, Pending>()
  #devices = new Set<string>()
  #members?: Set<string>
  #restoring = true
  #retained = false
  #account?: string
  #enrollment?: string
  #local?: string
  #gap?: string
  #repair = false
  #repairs = 0

  constructor(options: DesktopOptions) {
    this.#options = options
    this.#window = new PeerReadingWindow({
      folder: options.folder,
      enrollment: () => this.#enrollment,
      authorized: key => this.authorized(key),
      refusable: key => this.refusable(key),
      roster: options.roster,
      ...options.busyRefreshMs !== undefined && { busyRefreshMs: options.busyRefreshMs },
      accessChanged: (key, refusal) => {
        const row = this.current(key.conversation)
        if (refusal) this.#closeViews(key.conversation)
        else if (row) this.answers(row).count++
        options.accessChanged(key.conversation, refusal)
      },
      read: async (key, input, signal, correlationId) => {
        const { deviceId, session } = await options.connected()
        signal.throwIfAborted()
        if (deviceId !== this.#local || !this.authorized(key)) return
        // Address the owner directly, bypassing route(), captures, retries, follows and copy fallback.
        const runtime = "d-" + key.device
        // live-read already returns a page. It needs no second request to page a whole result.
        const send = gatewayHostCalls(session, { runtimeId: runtime, passive: true,
          actor: { kind: "client", client: "desktop", deviceId } }).call("mako:live-read", [key.conversation, input], correlationId)
        const value = await sendWithRepeats("mako:live-read", (attempt, deadline) =>
          send(attempt, deadline ? AbortSignal.any([deadline, signal]) : signal), { runtime, passive: true })
        return decodeRuntimeValue(value)
      },
    })
  }

  /**
   * Opens the desktop's reading. A store that can't open leaves its cache closed rather than this (the window says
   * why), so membership still gates reads; only a fault here leaves the desktop without it.
   */
  static open(options: DesktopOptions) {
    try { return new DesktopPeerReading(options) }
    catch {
      hostWarn("peer-reading", "Could not open the local reading cache.", {
        correlationId: null, op: "peer-reading", stage: "open", outcome: "failed",
      })
    }
  }

  sameProfile(account: string, device: string): boolean {
    return this.#account === account && this.#local === device && !!this.#enrollment &&
      this.#options.account()?.sessionEnrollment?.() === this.#enrollment
  }

  account(account?: string, device?: string): void {
    if (account && device && this.sameProfile(account, device)) return
    this.#gap = undefined
    this.#repair = false
    for (const id of this.#rows.keys()) this.#release(id)
    this.#rows.clear()
    this.#pending.clear()
    this.#devices.clear()
    this.#members = undefined
    this.#restoring = true
    this.#retained = false
    if (!account || this.#account) this.#window.account(undefined)
    this.#account = account
    this.#local = device
    this.#enrollment = this.#options.account()?.sessionEnrollment?.()
  }

  devices(grant: Grant): string[] {
    if (!this.#account || grant.current !== this.#local || !this.sameProfile(this.#account, grant.current)) return []
    // Wait for authority before starting expiry. A cold restore can still discover busy rows.
    this.#window.account(this.#account)
    this.#members = new Set(grant.devices.map(device => device.id))
    const next = new Set(grant.devices.filter(d => d.kind === "desktop" && d.id !== grant.current).map(d => d.id))
    const removed = [...this.#devices].filter(device => !next.has(device))
    this.#devices = next
    return removed
  }

  get known(): boolean {
    return !!this.#members
  }

  member(device: string): boolean | undefined {
    return this.#members?.has(device)
  }

  /** A cold restore cannot infer a withdrawal from an incomplete list. Stage the exact placements
   * before admitting jobs so the scheduler's cap never shortens the set retained on disk. */
  restored(rows: readonly ListedSession[], complete: boolean, suspended: Iterable<PeerReadingKey>): void {
    if (this.#retained || !this.#members || !this.#account || !this.#local || !this.sameProfile(this.#account, this.#local)) return
    if (complete) {
      const counts = new Map<string, number>()
      for (const row of rows) if (row.runsOn.kind === "device" && row.runsOn.deviceId !== this.#local) {
        const device = row.runsOn.deviceId
        counts.set(device, (counts.get(device) ?? 0) + 1)
      }
      if (![...counts.values()].some(count => count >= LISTED_PER_OWNER)) {
        this.#window.retain(this.#rows.values(), suspended)
        this.#retained = true
      }
    }
    if (!this.#restoring) return
    this.#restoring = false
    if (!this.#repair) for (const row of this.#rows.values()) this.#window.update(row)
  }

  revoke(device: string): void {
    this.#members?.delete(device)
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
    const state = account?.sessionAccount?.().state
    if (state && (state.status !== "signed-in" || state.device.kind !== "desktop" || state.kept === "fixture")) return false
    return !!current && current.account === key.account && current.account === this.#account && current.device === this.#local &&
      this.#devices.has(key.device) && !!this.#enrollment && account?.sessionEnrollment?.() === this.#enrollment &&
      this.#options.authorized(key)
  }

  authorized(key: PeerReadingKey): boolean {
    return !this.#repair && this.refusable(key)
  }

  /**
   * Whether an owner's refusal of `key` is one for the reading this desktop holds and may read: as `authorized`, and
   * during a repair too. A refusal only hides what it names, so the repair's uncertainty is no reason to drop it: once
   * the owner is off, the copy would be served.
   */
  refusable(key: PeerReadingKey): boolean {
    const row = this.#rows.get(key.conversation)
    return !!row && sameReading(row, key) && this.#granted(row)
  }

  current(id: string): PeerReadingRow | undefined {
    return this.#rows.get(id)
  }

  /** Withdraw old placements before admitting replacements, even for the same conversation ID. */
  listed(rows: readonly ListedSession[], only: ReadonlySet<string> | undefined, quiet: (device: string) => boolean, project?: (row: ListedSession) => ListedSession): void {
    const owners = new Set<string>()
    const activity = threadActivity(rows)
    const projected = project ? rows.map(project) : rows
    // A late collision changes the window address, never the disk identity. Retire
    // callbacks before the replacement job can read the same verified page.
    if (project) for (const row of projected) {
      const id = journalId(row.conversation)
      if (id === row.conversation) continue
      const held = this.current(id)
      if (held && held.session === row.session) this.suspend(held)
    }
    const now = Date.now()
    // The owner can put the same compact roster on every Session. Consult it once per expired
    // Thread, using an already running Session where possible. A new Fin cannot renew its parent.
    const discovery = new Map<string, ListedSession>()
    for (const row of projected) {
      if (!row.fins?.length || syncTier(Date.parse(activity.get(row.thread) ?? row.activityAt), false, now)) continue
      const owner = this.#account && readingOwner(this.#account, row)
      if (!owner || !this.#granted(owner)) continue
      const previous = discovery.get(row.thread)
      if (!previous || (busyRow(previous) !== busyRow(row) ? busyRow(row) : newerSession(row, previous)))
        discovery.set(row.thread, row)
    }
    for (const row of projected) {
      const at = Date.parse(activity.get(row.thread) ?? row.activityAt)
      const busy = busyRow(row) || undefined
      const rosterOnly = !busy && discovery.get(row.thread) === row ? true : undefined
      const old = this.#rows.get(row.conversation)
      if (only && !only.has(journalId(row.conversation)) && old?.activity === at && old.busy === busy && old.rosterOnly === rosterOnly) continue
      const owner = this.#account && readingOwner(this.#account, row)
      if (!owner || !this.#granted(owner)) continue
      // A capped roster cannot speak for the Fins it omitted after a new listing.
      // Older cached parent pages predate path proofs. Refresh those heads once
      // after upgrade, without reloading every saved child.
      const revision = JSON.stringify([row.activityAt, row.changedAt, row.state, row.fins,
        ...row.fins?.length ? ["fin-path-v1"] : [],
        row.fins?.length === LISTED_FINS ? row.listedAt : undefined,
        ...row.displayRevision === undefined ? [] : [row.displayRevision]])
      owners.add(row.conversation)
      this.update({ ...owner, displayRevision: row.displayRevision, activity: at, online: !quiet(owner.device), revision, retained: retainedTarget(project ? { ...row, conversation: journalId(row.conversation) } : row),
        ...busy && { busy }, ...rosterOnly && { rosterOnly } })
    }
    for (const row of this.#rows.values()) {
      if (!row.parent && (!only || only.has(journalId(row.conversation))) && !owners.has(row.conversation)) this.remove(row)
    }
  }

  update(input: PeerReadingRow): void {
    if (!this.#granted(input)) return
    const old = this.#rows.get(input.conversation)
    if (old && sameReading(old, input)) {
      if (old.revision === input.revision && old.activity === input.activity && old.online === input.online &&
          old.busy === input.busy && old.rosterOnly === input.rosterOnly && old.retained?.listedAt === input.retained?.listedAt) return
      if (input.rosterOnly && !old.rosterOnly) this.#release(input.conversation)
      // A repair of this conversation's own (`gap(id)`) holds until the owner says something new: a listing that only
      // says it woke or slept would otherwise drop it before its copy is checked again. (A Session's state, `moving`
      // too, is part of the revision; only a listed `move` is busy with the same one, and keeps the mark too.)
      this.#publish({ ...input, live: old.live, ...old.revision === input.revision && old.repair && { repair: old.repair } })
    } else {
      if (old) this.remove(old)
      this.#publish(input)
    }
  }

  #publish(row: PeerReadingRow): void {
    // A relist retires the subscription proof. Remember which token the owner can
    // confirm for this same journal so an unchanged answer can establish a new proof.
    const previous = this.#rows.get(row.conversation)
    const known = previous && this.#confirmed.get(previous)
    if (previous && known && sameReading(previous, row) && previous.online && row.online)
      this.#confirmed.set(row, { ...known, current: () => false })
    // Callers remove another reading before they publish its replacement; checking here keeps the lineage its own anyway.
    this.#lineage.set(row, (previous && sameReading(previous, row) && this.#lineage.get(previous)) || {})
    this.#rows.set(row.conversation, row)
    if (!this.#repair && !this.#restoring) this.#window.update(this.#effective(row))
  }

  #effective(row: PeerReadingRow) {
    return this.#gap ? { ...row, repair: (row.repair ?? "") + this.#gap } : row
  }

  /** Only a history answer can supersede another window's refusal. Share the counter across
   * stream frames, never across a relist, repaired gap or a change of owner. */
  answers(row: PeerReadingRow) {
    const previous = this.#answers.get(row)
    if (previous) return previous
    const answers = { count: 0, issued: undefined }
    this.#answers.set(row, answers)
    return answers
  }

  live(id: string, epoch: string | undefined, revision: number): void {
    const row = this.#rows.get(id)
    if (!row || !epoch) return
    const live = { epoch, revision }
    if (row.live && olderLiveVersion(row.live, live) === false) return
    const next = { ...row, live }
    const answers = this.#answers.get(row)
    if (answers && (!row.live || row.live.epoch === epoch)) this.#answers.set(next, answers)
    this.#publish(next)
  }

  gap(id?: string): void {
    this.#window.diagnostics.transition("gap")
    if (id) {
      const held = this.#rows.get(id)
      if (held) this.#publish({ ...held, repair: crypto.randomUUID() })
    } else {
      this.#repair = true
      this.#repairs++
      this.#pending.clear()
      for (const row of this.#rows.values()) this.#window.update({ ...row, online: false })
    }
  }

  /** The account said `device` linked again (`PeerReadingWindow.linked`). */
  linked(device: string): void {
    this.#window.linked(device)
  }

  /** Whether reads from `device` wait for a sign it's back (`PeerReadingWindow.paused`). */
  paused(device: string): boolean {
    return this.#window.paused(device)
  }

  reconnect(device?: string): void {
    if (!device && this.#repair) {
      this.#repair = false
      this.#gap = crypto.randomUUID()
      for (const row of this.#rows.values()) this.#publish({ ...row })
    }
    this.#window.reconnect(device)
  }

  /** The listing is being read again after it missed something: until it is, no reading can say it's authorized. */
  get repairing(): boolean {
    return this.#repair
  }

  /** How many repairs have begun: a read that sees it move had one begin, and perhaps end, while it read. */
  get repairs(): number {
    return this.#repairs
  }

  #withdraw(key: PeerReadingKey): void {
    const row = this.#rows.get(key.conversation)
    if (row && sameReading(row, key)) {
      this.#release(key.conversation)
      this.#rows.delete(key.conversation)
    }
  }

  /** An uncertain Fin has no active route, even while its disk copy awaits confirmation. */
  suspend(key: PeerReadingKey): void {
    this.#withdraw(key)
    this.#window.suspend(key)
  }

  remove(key: PeerReadingKey): void {
    this.#withdraw(key)
    this.#window.remove(key)
  }

  recovering(id: string, client: string): boolean {
    const held = this.#readers.get(id)?.get(client)
    return held === "recovering" || held === "preview"
  }

  previewing(id: string, client: string): void {
    this.#remember(id, client, "preview")
  }

  *interrupted(device?: string) {
    for (const [id, readers] of this.#readers) {
      const row = this.#rows.get(id)
      if (row?.online && (!device || row.device === device) && this.authorized(row) &&
          [...readers.values()].includes("recovering")) yield id
    }
  }

  /** A listing reports only direct, current placements. It never opens a page or follows a Fin. */
  listedRefusals(ids: readonly string[]): Map<string, PeerRefusal> {
    const addresses = new Map<string, string>()
    for (const id of ids) {
      const row = this.current(id)
      if (row && !row.parent && this.authorized(row)) addresses.set(readingId(row), id)
    }
    const found = new Map<string, PeerRefusal>()
    for (const [key, reason] of this.#window.refusals([...addresses.keys()]))
      found.set(addresses.get(key)!, reason)
    return found
  }

  denied(id: string): boolean {
    const row = this.current(id)
    return !row || !!this.#window.refusal(row)
  }

  checkRefusal(id: string): void {
    const row = this.current(id)
    const reason = row && this.#window.refusal(row)
    if (reason) throw new AdmissionRefusedError(PEER_REFUSALS[reason])
  }

  refused(row: PeerReadingRow, client: string, reason: PeerRefusal): void {
    if (this.current(row.conversation) !== row || !this.refusable(row)) return
    try { this.#window.refused(row, reason) }
    finally {
      // A repeated refusal has no listing event but still fences an older foreground answer, whatever the store did.
      if (this.current(row.conversation) === row) this.#closeViews(row.conversation)
      this.#remember(row.conversation, client, "recovering")
    }
  }

  #closeViews(id: string): void {
    const readers = this.#readers.get(id)
    this.#release(id)
    // Invalidate heads and file reads issued against the old row even when it had no background job.
    const row = this.current(id)
    if (row) {
      const next = { ...row }
      this.#lineage.set(next, {})
      this.#rows.set(id, next)
    }
    // Only remember who needs a fresh read. The refused pages and all their handles are gone.
    if (readers) {
      for (const viewer of readers.keys()) readers.set(viewer, "recovering")
      this.#readers.set(id, readers)
    }
  }

  #remember(id: string, client: string, state: "offline" | "recovering" | "preview"): void {
    const readers: Viewers = this.#readers.get(id) ?? new Map()
    readers.set(client, state)
    this.#readers.set(id, readers)
  }

  /** A cache hit is evidence for display only. Never open the retained service or acquire
   * a history handle while the renderer is asking for a live view. */
  async preview(row: PeerReadingRow, conversation: CopyConversation) {
    if (!this.#eligible(row)) return
    const captured = await this.#window.capture(row, conversation, true).catch(() => null)
    if (!captured?.snapshot.copy || !this.#eligible(row)) return
    const { snapshot } = captured
    snapshot.copy = { ...captured.snapshot.copy, recovering: true, preview: true }
    return snapshot
  }

  #eligible(row: PeerReadingRow): boolean {
    if (!row.online || row.rosterOnly || this.current(row.conversation) !== row || !this.authorized(row) || this.#window.refusal(row)) return false
    if (!row.parent) return row.displayRevision !== undefined
    const parent = this.current(row.parent.conversation)
    return !!parent && parent.displayRevision !== undefined && parent.online && this.authorized(parent) && !this.#window.refusal(parent)
  }

  confirmed(id: string) {
    const row = this.current(id)
    const proof = row && this.#confirmed.get(row)
    if (proof?.current() && row && this.#eligible(row) && this.#window.current(this.#effective(row), proof)) return proof
  }

  async capture(row: PeerReadingRow, conversation: CopyConversation, client: string, recovering = false) {
    // Only fresh owner evidence can clear a refusal. A saved page may predate it. The same reading relisted meanwhile
    // still has this copy; a repair under way is waited out and judged by its caller (`CloudConversations`).
    const current = () => {
      const now = this.#rows.get(row.conversation)
      return !!now && sameReading(now, row) && this.#granted(now) && !this.#window.refusal(row)
    }
    if (!current()) return null
    const local = await this.#window.capture(row, conversation)
    const copy = await retainedCapture(this.#options.account(), row, conversation, local, current)
    if (copy && current()) {
      this.#remember(row.conversation, client, recovering ? "recovering" : "offline")
      if (recovering && copy.snapshot.copy) copy.snapshot.copy.recovering = true
      return copy
    }
    return null
  }

  #release(id: string, live = false): void {
    if (!live) for (const [record, head] of this.#pending) if (head.row.conversation === id) this.#pending.delete(record)
    this.#readers.delete(id)
    this.#options.released(id, live)
    const row = this.#rows.get(id)
    if (row) this.#window.release(row)
  }

  /** A returning owner may still be streaming a multipart answer. Release only the old copy. */
  resumed(id: string, client: string, channel: string, value: EncodedValue): void {
    const readers = this.#readers.get(id)
    if (!readers || !this.recovering(id, client)) return
    // A listed Session can return no page. Its saved display is still draft-only.
    if (!value || value === "null") return
    if (channel === "mako:live-read") {
      const first = LiveHistoryChunkSchema.safeParse(decodeRuntimeValue(value)).data
      if (!first?.data || first.data === "null") return
    }
    if (readers.get(client) === "preview") {
      readers.delete(client)
      if (!readers.size) this.#readers.delete(id)
    } else if (readers.delete(client) && !readers.size) this.#release(id, true)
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

  /** Recheck the actual producer before giving a response to either the window or the cache.
   * The owner only names it in the reply. Use the same admission clock as pending history.
   * A file is the owner's answer whatever its history did meanwhile: a batch heard as a watcher catches up
   * republishes the row, and must not turn a loaded picture into "This Session has changed". */
  beginOutput(row: PeerReadingRow) {
    const read = this.#window.beginRead()
    const lineage = this.#lineage.get(row)
    return (value: EncodedValue) => {
      const current = this.current(row.conversation)
      if (!current || !lineage || this.#lineage.get(current) !== lineage) return false
      if (!value) return true
      const { reportedBy } = ReportedOutput.parse(decodeRuntimeValue(value))
      if (!reportedBy) return true
      const child = this.current(reportedBy.conversation)
      return !!child && child.thread === reportedBy.thread && child.session === reportedBy.session &&
        !!this.#window.producer(current, readingId(child), read)
    }
  }

  output(row: PeerReadingRow, path: string, value?: string, preview = false) {
    if (!this.#enrollment || this.#rows.get(row.conversation) !== row || !this.authorized(row)) return
    return this.#window.output(this.#effective(row), this.#enrollment, path, id => this.#rows.get(id), value, preview)
  }

  /** Called inside the shared request, once per actual newest read, before any network work. */
  foreground(id: string, channel: string, args: readonly unknown[], current?: () => boolean, restored?: () => boolean) {
    const row = this.#rows.get(id)
    if (!row || (!row.online && !restored) || !this.authorized(row)) return
    const input = channel === "mako:live-read" ? LiveHistoryReadSchema.parse(args[1]) : undefined
    if (channel !== "mako:live-snapshot" && input?.kind !== "snapshot" && input?.kind !== "part") return
    // A new subscription cannot reuse this answer on its own. An owner response
    // confirming the exact token can bind it to the new subscription again.
    const prior = input?.kind === "snapshot" && input.ifCurrent ? this.#confirmed.get(row) : undefined
    const head = input?.kind === "part" ? this.#pending.get(input.record) : {
      row, read: this.#window.beginRead(), current, prior, restored, observation: foregroundRead(hostCorrelation(), !input),
    }
    if (head && input?.kind !== "part") {
      this.answers(row).issued = head.read
      this.#confirmed.delete(row)
    }
    if (!head) return
    const observe = (value: EncodedValue) => {
      const latest = this.#rows.get(id)
      if (!value || value.length > 2 * 1024 * 1024 || !latest || !this.authorized(latest)) return this.#window.diagnostics.count("dropped")
      // A stream frame can reach us before its page. Only a read for the same
      // listing can still prove delivery, and the page must cover that frame.
      if (latest !== head.row && (!head.restored || this.answers(head.row) !== this.answers(latest))) return this.#window.diagnostics.count("superseded")
      try {
        if (!input) return this.#observe(head, value)
        const chunk = LiveHistoryChunkSchema.parse(decodeRuntimeValue(value))
        if (input.kind === "part" && (chunk.record !== input.record || chunk.offset !== input.offset)) return
        this.#part(head, chunk)
      } catch { this.#window.diagnostics.count("dropped") }
    }
    return { observe, resume: this.#window.deferHead(row) }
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
    const { row, read, current } = head
    if (Buffer.byteLength(text) > 2 * 1024 * 1024) return
    const snapshot = decodeRuntimeValue(text)
    // A quiet listing pauses cache work. Only a complete, current owner page can
    // override that notice, even if the passive check succeeded for a sibling.
    if (head.restored) {
      this.#window.diagnostics.count("restore")
      const latest = this.current(row.conversation)
      if (!latest || this.answers(row).issued !== read || !OwnerPage.safeParse(snapshot).success ||
          !peerIdentity(latest, snapshot)?.epoch || !head.restored()) return
      if (this.#window.refusal(latest)) this.#window.confirmAccess(latest)
      return
    }
    const same = head.prior && Unchanged.safeParse(snapshot).data
    if (!same) this.#window.observe(this.#effective(row), snapshot, read, head.observation)
    else this.#window.diagnostics.count("unchanged")
    if (!current?.() || this.answers(row).issued !== read || !this.#eligible(row)) return
    if (same && head.prior) {
      if (same.token === head.prior.token && same.revision === head.prior.revision && same.epoch === head.prior.epoch &&
          (row.displayRevision === undefined || row.displayRevision === same.revision) &&
          (!row.live || olderLiveVersion(same, row.live) === false))
        this.#confirmed.set(row, { ...head.prior, current })
      return
    }
    const page = WatchedPage.safeParse(snapshot).data
    const identity = page && peerIdentity(row, snapshot)
    if (!page || !identity?.epoch || row.displayRevision !== undefined && row.displayRevision !== identity.revision) return
    this.#confirmed.set(row, { current, token: page.history.token, revision: identity.revision, epoch: identity.epoch })
  }
}
