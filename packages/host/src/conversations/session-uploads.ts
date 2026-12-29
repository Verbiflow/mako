import { displayBinding } from "./copy-binding.js"
import { readFile } from "node:fs/promises"
import type { SyncRecorder } from "../contracts/sync-readings.js"
import { join } from "node:path"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { BACKFILL_PROGRESS, BackfillProgressSchema } from "@mako/sessions/record-backfill"
import { isJournalRecords } from "@mako/sessions/journal-records"
import type { RecordsLink } from "@mako/sessions/record-sync"
import { SYNC_SCOPE_MOST, SYNC_TIERS, longestFailing, type CatalogSyncStatus, type SyncFailure, type SyncScope, type SyncTier } from "@mako/sessions/scoped-uploads"
import { hostLog, hostWarn, logOutcome } from "../base/host-log.js"
import { syncArea } from "../base/sync-areas.js"
import { LogFold } from "../base/log-fold.js"
import type { MethodTable } from "../base/methods.js"
import type { PowerReading } from "../base/power.js"
import type { SyncStatus } from "../contracts/sync-status.js"
import { finActivity, hasOwnerRoster, type FinActivity } from "./fin-window.js"
import { busyRow, nextSyncChange, threadActivity, type ArchiveSource } from "./session-report.js"
import { syncTier } from "./sync-window.js"

/** Catching up waits below this battery percentage, and in Low Power Mode; a Session at work goes up as it's written regardless. */
export const UPLOAD_BATTERY_FLOOR = 20
/** How often the power is read: a change of power source isn't worth a process a second. */
const POWER_EVERY_MS = 60_000

/** Where this device's two forms go in the account, its reading copies and its originals; or why nothing goes. */
export type UploadLinks = { state: "on"; owner?: { account: string; device: string }; copies: RecordsLink; originals: RecordsLink } | { state: "off"; reason: "signed-out" | "no-cloud" }

type FinLookup = (parent: string, harness: string, nativeId: string) => { threadId: string; sessionId?: string; path: string } | undefined

/** What uploads read of the host: the Sessions the account lists of it, where they go, its power, and the catalog's sync. */
type UploadSources = {
  /** The Sessions the account lists of this host (`SessionPublisher.listed`); undefined until they're known. */
  rows(): readonly ReportedSession[] | undefined
  unlisted?(): readonly ReportedSession[]
  archive?(): readonly ArchiveSource[]
  enrollment?(): string | undefined
  natives?(): ReadonlyMap<string, string>
  /** Where the catalog reads a native session, by its harness and ID; undefined for one it doesn't list. */
  path(harness: string, nativeId: string): string | undefined
  /**
   * Every Thread's children, by their harness Sessions (`ThreadStore.childSessions`): no row of their own, they go up
   * with their parent, so another device reads each under it as this one shows it. Read once a tick.
   */
  agents?(): ReadonlyMap<string, readonly { harness: string; nativeId?: string }[]>
  /** The catalog placement and path of an unarchived Fin, with archive keys read once for the scope. */
  fins?(): FinLookup
  /**
   * What moves when anything else the scope is made from does: the store `agents` reads, as a new child has no row of
   * its own, and what `path` knows. Without one, a tick always works the scope out.
   */
  scopeVersion?(): string | undefined
  /** A conversation's journal (`<conversation>.sqlite`) while this device keeps it: a copy's source when no harness file is. */
  journal?(conversation: string): string | undefined
  /** Where this device's copies and originals go in the account, while it's signed in with the cloud; else why not. */
  links(): Promise<UploadLinks>
  power(): Promise<PowerReading>
  /** The catalog's sync (`HostCatalog.scopeSync`, `syncCopies`, `syncOriginals`, `syncStatus`). */
  scope(scope: SyncScope): Promise<void>
  copies(link: RecordsLink | null): Promise<void>
  originals(link: RecordsLink | null): Promise<void>
  status(): Promise<CatalogSyncStatus | null>
  /** Takes the Session at `path` into the record store now (`HostCatalog.hold`): whether the store then holds it. */
  hold?(path: string): Promise<boolean>
  /** The record store's backfill, as its last pass wrote it beside the store; undefined before the first. */
  backfill(): Promise<Backfill | undefined>
  now(): number
  /** The status changed (`SessionUploads.status`): what follows it hears so, rather than asking on a timer. */
  statusChanged?(status: SyncStatus): void
}

/** Sessions newly held back said one by one in a look; past this, the counts say the rest. */
const WITHHELD_SAID = 30

type Inventory = {
  owner?: { account: string; device: string }
  enrollment?: string
  natives: ReadonlyMap<string, string>
  copies: string
  originals: string
  unlisted: readonly ReportedSession[]
  archive?: readonly ArchiveSource[]
  /** A conversation's journal, when this device keeps it (`UploadSources.journal`). */
  journal?(conversation: string): string | undefined
}

/** Why a Session this device knows isn't sent to the account: the account's records hold only what its person owns here. */
export const WITHHELD = {
  /** Its Thread has no owner recorded here: it waits for the review of Sessions on this computer. */
  unowned: "unowned",
  /** A Fin whose Session has no owner recorded here: it goes once its parent's Session is reviewed. */
  fin: "fin",
} as const
type WithheldReason = (typeof WITHHELD)[keyof typeof WITHHELD]
/** How many Sessions are held back from the account, by why. */
interface HeldCounts {
  unowned: number
  fin: number
}
/** The Sessions `uploadScope` left out of the account's inventory, by key, each with its Thread and why. */
export type Withheld = Map<string, { thread: string; why: WithheldReason }>

/**
 * The owner ranks work before trimming the window. A Fin belongs under its parent but has its own clock. With
 * `withheld`, each Session left out for its owner is said there, with why.
 */
export function uploadScope(
  rows: readonly ReportedSession[],
  power: PowerReading,
  pathOf: (harness: string, nativeId: string) => string | undefined,
  now: number,
  agents: ReadonlyMap<string, readonly { harness: string; nativeId?: string }[]> = new Map(),
  finOf?: FinLookup,
  inventory?: Inventory,
  withheld?: Withheld,
): SyncScope {
  const threads = threadActivity(rows)
  const ranked: { row?: ReportedSession; key: string; at: number; moved: number; path?: string; tier?: SyncTier; thread: string; harness: string; nativeId: string; journal?: true }[] = []
  const rosters = new Map<string, ReportedSession>()
  const parents = new Map<string, number>()
  const listed = new Set(rows.map(row => row.session))
  const owned = inventory ? [...rows, ...inventory.unlisted] : rows
  for (const row of owned) {
    if (row.fins || hasOwnerRoster(row)) rosters.set(row.thread, row)
    // A journal's backup is a record in the originals, not a Session: the inventory never lists it.
    if (!row.nativeId || isJournalRecords(row.harness)) continue
    const key = `${row.harness}\n${row.nativeId}`
    if (inventory && inventory.natives.get(key) !== row.session) {
      // One another of Mako's Sessions owns goes with that one; only a Session no one owns here is held back.
      if (!inventory.natives.has(key)) withheld?.set(key, { thread: row.thread, why: WITHHELD.unowned })
      continue
    }
    const moved = Date.parse(row.activityAt)
    const at = Date.parse(threads.get(row.thread) ?? row.activityAt)
    const tier = listed.has(row.session) ? syncTier(at, busyRow(row), now) : undefined
    const native = row.capture?.path ?? pathOf(row.harness, row.nativeId)
    if (tier && native) parents.set(row.thread, at)
    // A journal-backed Session whose harness file is gone is read from its journal: a copy only, never an original.
    const journal = !native && !row.capture ? inventory?.journal?.(row.conversation) : undefined
    ranked.push({ row, key, harness: row.harness, nativeId: row.nativeId, thread: row.thread, path: native ?? journal, tier, at, moved, ...journal && { journal: true as const } })
  }
  // The Thread store remembers every binding of a Fin. Only its current work may use the live lane.
  const earlier = new Set<string>()
  for (const row of inventory?.archive ?? []) if (row.parent && row.readingPath && row.nativeId)
    earlier.add(`${row.harness}\n${row.nativeId}`)
  for (const thread of new Set([...parents.keys(), ...rosters.keys()])) {
    const children = agents.get(thread)
    if (!children) continue
    const roster = rosters.get(thread)
    const complete = roster && hasOwnerRoster(roster)
    const fins = new Map<string, FinActivity>((roster ? finActivity(roster) ?? [] : []).map(fin => [fin.thread, fin]))
    for (const { harness, nativeId } of children) {
      if (!nativeId || isJournalRecords(harness)) continue
      const key = `${harness}\n${nativeId}`
      if (earlier.has(key)) continue
      const ref = finOf?.(thread, harness, nativeId)
      if (inventory && (!inventory.natives.has(key) || (finOf && inventory.natives.get(key) !== ref?.sessionId))) {
        if (!inventory.natives.has(key)) withheld?.set(key, { thread: ref?.threadId ?? thread, why: WITHHELD.fin })
        continue
      }
      const fin = ref && fins.get(ref.threadId)
      if (!fin && complete) continue
      // A legacy roster may have no activity for this child. It can follow a recent parent, never inherit busy.
      const at = fin?.at ?? parents.get(thread)
      if (at === undefined) continue
      const tier = syncTier(at, fin?.busy ?? false, now)
      const path = finOf ? ref?.path : pathOf(harness, nativeId)
      ranked.push({ key, harness, nativeId, path, thread, tier, at, moved: at })
    }
  }
  // A nested Fin, older binding or standalone Session may have no rail row of its own.
  // Check the current placement again because the archive only refreshes on a whole report.
  if (inventory?.archive?.length) {
    const known = new Set(ranked.map(row => row.key))
    const journals = new Map(owned.map(row => [row.session, row]))
    for (const { session, harness, nativeId, thread, activityAt, parent, readingPath, conversation, generation, kind } of inventory.archive) {
      if (!nativeId || isJournalRecords(harness)) continue
      const key = `${harness}\n${nativeId}`
      if (known.has(key) || inventory.natives.get(key) !== session) continue
      if (readingPath && !parent) {
        const held = journals.get(session)
        if (!held || held.conversation !== conversation || held.generation !== generation || held.thread !== thread ||
            held.move || held.state === "moving") continue
      }
      const fin = parent && finOf?.(parent.thread, harness, nativeId)
      if (parent && (fin?.threadId !== thread || fin.sessionId !== session)) continue
      const native = parent ? fin?.path : pathOf(harness, nativeId)
      const journal = !native && !readingPath && kind === "journal" ? inventory.journal?.(conversation) : undefined
      const path = native ?? journal
      const at = Date.parse(activityAt)
      if (!path || (readingPath && path !== readingPath) || !Number.isFinite(at)) continue
      ranked.push({ key, harness, nativeId, thread, path, at, moved: at, ...journal && { journal: true as const } })
    }
  }
  const priority = (tier?: SyncTier) => tier ? SYNC_TIERS.indexOf(tier) : SYNC_TIERS.length
  ranked.sort((a, b) => priority(a.tier) - priority(b.tier) || b.at - a.at || b.moved - a.moved)
  const sessions: SyncScope["sessions"] = []
  const readings: { key: string; path: string }[] = []
  const keys = new Set<string>()
  for (const { key, path, harness, nativeId, thread, tier, journal, row } of ranked) {
    if (keys.has(key)) continue
    keys.add(key)
    if (!path) continue
    if (tier && !journal && sessions.length < SYNC_SCOPE_MOST) sessions.push({
      harness, nativeId, path, thread, busy: tier === "now", tier,
      ...row && inventory?.owner && listed.has(row.session) && !row.move && row.state !== "moving" &&
        { display: displayBinding(inventory.owner.account, inventory.owner.device, row) },
    })
    else if (inventory) readings.push({ key, path })
  }
  const paused = power.lowPower || (power.onBattery && (power.percent ?? 100) < UPLOAD_BATTERY_FLOOR)
  const history = power.onBattery || power.lowPower ? "paused" : "on"
  if (!inventory) return { sessions, paused, history }
  // A claimed original can outlive its catalog row. Keep it after dated work without inventing a reading path.
  for (const key of inventory.natives.keys()) keys.add(key)
  if (withheld) {
    // A Fin of an older Thread, out of every tier, is still one this device holds back: said with the rest.
    for (const [thread, children] of agents) for (const { harness, nativeId } of children) {
      const key = nativeId && `${harness}\n${nativeId}`
      if (key && !keys.has(key) && !withheld.has(key)) withheld.set(key, { thread, why: WITHHELD.fin })
    }
    for (const key of keys) withheld.delete(key)
  }
  // Older readers must never see an unrestricted history request.
  return { sessions, paused, inventory: { ...inventory.enrollment && { enrollment: inventory.enrollment }, copies: inventory.copies, originals: inventory.originals, keys: [...keys], history, readings } }
}

/**
 * Keeps this device's Sessions in the account, in `uploadScope`'s order: each as Mako draws it (its reading copy, for
 * any device to read) and as its harness wrote it (its originals, for continuing it anywhere), both pushed by the
 * catalog from stores that keep what the account holds. Said again on each tick only when something changed; the
 * scope goes before the links. Nothing leaves the Mac without the cloud. Its status is read from the catalog on each
 * tick, and a failure the catalog's process keeps is logged here once, with the gateway's correlation ID.
 */
export class SessionUploads {
  readonly #sources: UploadSources
  #scopeKey: string | undefined
  #enrollment?: string
  #links: string | undefined
  #paused: boolean | undefined
  #power: { reading: PowerReading; at: number } | undefined
  #status: SyncStatus = { state: "off", reason: "signed-out" }
  #statusText = JSON.stringify(this.#status)
  /** The held-back counts last reported, so a change to them alone reaches the sending area's facts. */
  #heldText = ""
  /** The catalog's status as it last answered: a read that fails, as one the catalog's process is too busy to answer in time, shows and hides nothing. */
  #catalog: CatalogSyncStatus | null = null
  /** The scope as last worked out, with what it was made from. */
  #looked: { at: number; until: number; scope: SyncScope; rows: readonly ReportedSession[]; power: PowerReading; version: string; natives?: ReadonlyMap<string, string>; archive?: readonly ArchiveSource[] } | undefined
  /**
   * Failures already logged, by when they began and what: the catalog keeps each Session's newest until it's pushed,
   * and one tried again keeps when it began (`since`), so it's logged once rather than at every try.
   */
  readonly #logged = new Set<string>()
  /** The Sessions the last scope held back, by key, with why (`uploadScope`'s `withheld`). */
  #withheld: Withheld = new Map()

  /** The last look left something undone (`needsRetry`): a throw, or links the catalog didn't take. */
  #retry = false

  constructor(sources: UploadSources) {
    this.#sources = sources
  }

  /** How this device's sync stands, as of the last tick. */
  status(): SyncStatus {
    return this.#status
  }

  /**
   * Reads a Session this Mac couldn't read into its records again, now, as the person asks from Settings: whether it
   * was read, and the status said again either way, so a Session read is no longer said as not synced.
   */
  async readAgain(harness: string, nativeId: string): Promise<boolean> {
    const path = this.#sources.path(harness, nativeId)
    const held = path && this.#sources.hold ? await this.#sources.hold(path).catch(() => false) : false
    hostLog("sync", held ? "a Session was read into its records again" : "a Session still couldn't be read into its records", { harness, nativeId })
    await this.tick().catch(() => undefined)
    return held
  }

  /** Whether the last look left something undone (a link the catalog didn't take): it's looked at again on a backoff. */
  needsRetry(): boolean {
    return this.#retry
  }

  async tick(): Promise<void> {
    // A look that throws (the account's links unreadable, the catalog gone) leaves it to be retried.
    this.#retry = true
    await this.#tick()
  }

  async #tick(): Promise<void> {
    const enrollment = this.#sources.enrollment?.()
    const current = () => enrollment === this.#sources.enrollment?.()
    const links = await this.#sources.links()
    if (!current()) return
    if (links.state === "off" || enrollment !== this.#enrollment) {
      this.#looked = undefined
      this.#catalog = null
      this.#enrollment = undefined
      if (this.#scopeKey !== undefined || this.#links) {
        this.#links = undefined
        await Promise.all([this.#sources.copies(null), this.#sources.originals(null)])
        this.#scopeKey = undefined
      }
      if (!current()) return
    }
    if (links.state === "off") {
      this.#said({ state: "off", reason: links.reason })
      this.#retry = false
      return
    }
    const rows = this.#sources.rows()
    // No list yet: nothing undone, and the list's first report looks again.
    if (!rows) {
      this.#retry = false
      return
    }
    // Once a scope was given, the links go first, whatever the scope does: a scope the catalog's process was too busy
    // to take in time once kept every renewed token from it, and its pushes went with an expired one.
    if (this.#scopeKey !== undefined) await this.#give(links)
    if (!current()) return
    const scope = await this.#scope(rows, links, enrollment, current)
    if (!scope || !current()) return
    this.#enrollment = enrollment
    await this.#give(links)
    if (!current()) return
    await this.#read(scope, rows)
    // Done but for the links, if the catalog didn't take them (`#give` leaves `#links` unset then).
    this.#retry = this.#links === undefined
  }

  /**
   * The scope, worked out again only when something it's made from moved. It's all known here: the rows, the power,
   * read afresh each minute, the next tier change and `scopeVersion` for the rest.
   */
  async #scope(rows: readonly ReportedSession[], links: Extract<UploadLinks, { state: "on" }>, enrollment: string | undefined, current: () => boolean): Promise<SyncScope | undefined> {
    const power = await this.#reading()
    if (!current()) return
    const version = this.#sources.scopeVersion?.()
    const looked = this.#looked
    const now = this.#sources.now()
    const natives = this.#sources.natives?.()
    const archive = this.#sources.archive?.()
    if (looked && now >= looked.at && now < looked.until && version !== undefined && looked.rows === rows &&
        looked.power === power && looked.version === version && looked.natives === natives && looked.archive === archive &&
        (!natives || (looked.scope.inventory?.enrollment === enrollment && looked.scope.inventory?.copies === links.copies.id && looked.scope.inventory.originals === links.originals.id))) return looked.scope
    const withheld: Withheld = new Map()
    const scope = uploadScope(rows, power, (harness, nativeId) => this.#sources.path(harness, nativeId), now, this.#sources.agents?.(), this.#sources.fins?.(),
      natives && { natives, owner: links.owner, enrollment, copies: links.copies.id, originals: links.originals.id, unlisted: this.#sources.unlisted?.() ?? [], archive, journal: (conversation) => this.#sources.journal?.(conversation) }, withheld)
    this.#heldBack(withheld)
    const scopeKey = JSON.stringify(scope)
    if (scopeKey !== this.#scopeKey) {
      await this.#sources.scope(scope)
      if (!current()) return
      this.#scopeKey = scopeKey
      if (scope.paused !== this.#paused) {
        this.#paused = scope.paused
        hostLog("sync", scope.paused ? "catching up waits: on a low battery or in Low Power Mode" : "catching up goes on", { sessions: scope.sessions.length })
      }
    }
    this.#looked = version === undefined ? undefined : { at: now, until: nextSyncChange(rows, now, true), scope, rows, power, version, natives, archive }
    return scope
  }

  /** The Sessions held back from the account, counted by why: facts of the sending area. */
  #heldCounts(): HeldCounts {
    const counts: HeldCounts = { unowned: 0, fin: 0 }
    for (const { why } of this.#withheld.values()) counts[why]++
    return counts
  }

  /** Each Session newly held back is said once, with why; the counts are said whenever they change. */
  #heldBack(withheld: Withheld): void {
    const before = this.#withheld
    this.#withheld = withheld
    let said = 0
    for (const [key, { thread, why }] of withheld) {
      if (before.get(key)?.why === why) continue
      if (said++ >= WITHHELD_SAID) continue
      const [harness, nativeId] = key.split("\n")
      logOutcome({ area: "session-uploads", op: "hold session", outcome: "held", reason: why, ids: { thread, session: nativeId }, fields: { harness } })
    }
    if (said || withheld.size !== before.size)
      logOutcome({ area: "session-uploads", op: "hold sessions", outcome: "held", reason: "no-owner", fields: { sessions: withheld.size, ...this.#heldCounts(), ...said > WITHHELD_SAID && { unsaid: said - WITHHELD_SAID } } })
  }

  /** The catalog's process says a link is due or was refused (`ThreadCatalog.onLinkDue`): the links go now, renewed. */
  async renew(): Promise<void> {
    const enrollment = this.#enrollment
    if (this.#scopeKey === undefined || enrollment !== this.#sources.enrollment?.()) return
    const links = await this.#sources.links()
    if (links.state === "on" && this.#scopeKey !== undefined && enrollment === this.#enrollment && enrollment === this.#sources.enrollment?.()) await this.#give(links)
  }

  /** Gives the catalog the links where they changed: each on its own, so one it was too slow to take holds back neither. */
  async #give(links: Extract<UploadLinks, { state: "on" }>): Promise<void> {
    const linksKey = JSON.stringify([links.copies.id, links.copies.authorization, links.originals.id, links.originals.authorization])
    if (linksKey === this.#links) return
    const first = this.#links === undefined
    const given = await Promise.allSettled([this.#sources.copies(links.copies), this.#sources.originals(links.originals)])
    const failed = given.flatMap((result) => (result.status === "rejected" ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : []))
    // Asked again at the next tick; a link given late is still taken, since the catalog's process reads every request.
    if (failed.length) return hostWarn("sync", "the catalog didn't take this device's links in time", { error: failed.join("; ") })
    this.#links = linksKey
    if (first) hostLog("sync", "this device's Sessions go to the account")
  }

  async #read(scope: SyncScope, rows: readonly ReportedSession[]): Promise<void> {
    const [catalog, backfill] = await Promise.all([
      this.#sources.status().catch((error: Error) => {
        hostWarn("sync", "the catalog's sync status couldn't be read", { error: error.message })
        return this.#catalog
      }),
      this.#sources.backfill().catch(() => undefined),
    ])
    this.#catalog = catalog
    for (const [form, status] of [["copies", catalog?.copies], ["originals", catalog?.originals]] as const)
      for (const failure of status?.failures ?? []) this.#logFailure(form, failure)
    this.#said(syncStatusOf(scope, catalog, backfill, sessionTitles(rows)))
  }

  #said(status: SyncStatus): void {
    this.#status = status
    const text = JSON.stringify(status)
    const held = this.#heldCounts()
    const heldText = JSON.stringify(held)
    if (text === this.#statusText && heldText === this.#heldText) return
    this.#heldText = heldText
    if (text !== this.#statusText) this.#sources.statusChanged?.(status)
    this.#statusText = text
    reportSending(status, held)
  }

  #logFailure(form: "copies" | "originals", failure: SyncFailure): void {
    const key = `${form}\n${failure.since ?? failure.at}\n${failure.harness}\n${failure.nativeId}`
    if (this.#logged.has(key)) return
    this.#logged.add(key)
    if (this.#logged.size > 200) this.#logged.delete(this.#logged.values().next().value ?? key)
    hostWarn("sync", failure.conflict ? "records went on in two places; the account's stand" : form === "copies" ? "a Session's copy didn't go to the account" : "a Session's records didn't go to the account", {
      harness: failure.harness, nativeId: failure.nativeId, error: failure.message, ...failure.correlationId && { correlationId: failure.correlationId },
    })
  }

  async #reading(): Promise<PowerReading> {
    const now = this.#sources.now()
    if (!this.#power || now < this.#power.at || now - this.#power.at >= POWER_EVERY_MS) this.#power = { reading: await this.#sources.power(), at: now }
    return this.#power.reading
  }
}

const sending = syncArea("session-uploads", "Sessions sent to the account")

/** Where this device's sending stands, said to the sync areas' registry (and the log) each time it changes. */
function reportSending(status: SyncStatus, held: HeldCounts): void {
  if (status.state === "off") return sending.stands({ op: "send sessions", outcome: "held", reason: status.reason })
  if (status.state === "starting") return sending.stands({ op: "send sessions", outcome: "pending", reason: "reading", fields: { sessions: status.sessions } })
  const fields = { sessions: status.sessions, sending: status.sending, stale: status.stale, notSynced: status.notSynced ?? status.failures.length, retrying: status.retrying ?? 0, ...held }
  const pending = status.stale + status.sending
  if (status.unreachableSince !== undefined) return sending.stands({ op: "send sessions", outcome: "failed", reason: "account-unreachable", pending, fields })
  if (status.state === "failing") return sending.stands({ op: "send sessions", outcome: "failed", reason: status.failures[0]?.kind ?? "failed", pending, fields })
  if (status.state === "paused") return sending.stands({ op: "send sessions", outcome: "held", reason: "power", pending, fields })
  sending.stands({ op: "send sessions", outcome: status.state === "synced" ? "ok" : "pending", pending, fields })
}

/** What a person calls each listed Session, by its harness and native ID: its Thread's title, else its own. */
export function sessionTitles(rows: readonly ReportedSession[]): ReadonlyMap<string, string> {
  const titles = new Map<string, string>()
  for (const row of rows) {
    const title = (row.threadTitle ?? row.title)?.trim()
    if (row.nativeId && title) titles.set(`${row.harness}\n${row.nativeId}`, title)
  }
  return titles
}

/**
 * The status the window shows, from the catalog's two forms: a Session is in the cloud once both are whole there, its
 * copy current and its records pushed through their last capture. Counted by tier; Threads by the Sessions' Threads.
 * A Session not synced is named by `titles` (`sessionTitles`), where it has one.
 */
export function syncStatusOf(scope: SyncScope, catalog: CatalogSyncStatus | null, backfill: Backfill | undefined, titles: ReadonlyMap<string, string> = new Map()): SyncStatus {
  if (!catalog?.copies && !catalog?.originals) return { state: "starting", sessions: scope.sessions.length }
  const tiers = SYNC_TIERS.map((tier) => ({ tier, ...catalog.tiers[tier] }))
  // One line a Session, its copy's or its records' (whichever began failing first), the longest failing first.
  const bySession = new Map<string, SyncFailure>()
  for (const failure of [...(catalog.copies?.failures ?? []), ...(catalog.originals?.failures ?? [])].sort(longestFailing)) {
    const key = `${failure.harness}\n${failure.nativeId}`
    if (!bySession.has(key)) bySession.set(key, failure)
  }
  const notSynced = [...bySession.values()]
  const failures = notSynced.slice(0, FAILURES_SHOWN)
  const retrying = (catalog.copies?.retrying ?? 0) + (catalog.originals?.retrying ?? 0)
  const lastSuccessAt = Math.max(catalog.copies?.lastSuccessAt ?? 0, catalog.originals?.lastSuccessAt ?? 0)
  const unreachableSince = unansweredSince(catalog)
  const status: SyncStatus = {
    state: failures.length || unreachableSince !== undefined ? "failing" : scope.paused ? "paused" : "syncing",
    sessions: scope.sessions.length,
    tiers,
    sending: [...(catalog.copies?.sending ?? []), ...(catalog.originals?.sending ?? [])].length,
    stale: catalog.stale,
    failures: failures.map(({ at, harness, nativeId, message, correlationId, kind, since }) => {
      const title = titles.get(`${harness}\n${nativeId}`)
      return { at, harness, nativeId, ...title && { title }, message, ...correlationId && { correlationId }, ...kind && { kind }, ...since !== undefined && { since } }
    }),
    ...notSynced.length > failures.length && { notSynced: notSynced.length },
    ...retrying > 0 && { retrying },
    ...unreachableSince !== undefined && { unreachableSince },
    ...lastSuccessAt > 0 && { lastSuccessAt },
    ...backfill && { backfill },
    ...catalog.originals?.history && { history: catalog.originals.history },
  }
  if (status.state === "syncing" && tiers.every((tier) => tier.inCloud === tier.sessions)) status.state = "synced"
  return status
}

/** The Sessions not synced the status names; `notSynced` counts the rest. */
const FAILURES_SHOWN = 5

/**
 * Since when the account hasn't answered, as both forms' uploads heard it: one form's unanswered requests count only
 * while nothing either form sent was answered after them, and the episode begins no earlier than the last answer.
 * Undefined while the account answers.
 */
function unansweredSince(catalog: CatalogSyncStatus): number | undefined {
  const answeredAt = Math.max(catalog.copies?.answeredAt ?? 0, catalog.originals?.answeredAt ?? 0)
  const current = [catalog.copies?.unreachable, catalog.originals?.unreachable].flatMap((each) => (each && each.at > answeredAt ? [each.since] : []))
  return current.length ? Math.max(answeredAt, Math.min(...current)) : undefined
}

type Backfill = NonNullable<Extract<SyncStatus, { tiers: unknown }>["backfill"]>

/**
 * The record store's backfill as its last pass wrote it beside the store (`backfill.json`), whichever process ran it:
 * how many of this Mac's sessions it has taken; undefined before the first pass.
 */
export async function readBackfill(records: string): Promise<Backfill | undefined> {
  const text = await readFile(join(records, BACKFILL_PROGRESS), "utf8").catch(() => undefined)
  const parsed = text === undefined ? undefined : BackfillProgressSchema.safeParse(JSON.parse(text))
  if (!parsed?.success) return undefined
  const { sessions, done, startedAt, endedAt } = parsed.data
  return { sessions, done, startedAt, ...endedAt !== undefined && { endedAt } }
}

/**
 * How this device's Sessions stand in the account, for Settings (`SessionUploads.status`), off where nothing uploads;
 * and how its sync goes, for Diagnostics (`SyncRecorder.readings`).
 */
export function declareSyncMethods(methods: MethodTable, uploads: Pick<SessionUploads, "status" | "readAgain"> | undefined, readings: Pick<SyncRecorder, "readings">): void {
  methods.handle("mako:sync-status", () => uploads?.status() ?? { state: "off", reason: "signed-out" })
  methods.handle("mako:sync-read-again", (harness: string, nativeId: string) => uploads?.readAgain(harness, nativeId) ?? false)
  methods.handle("mako:sync-readings", () => readings.readings())
}

/** What `SessionUploadLooks` runs and reads: the look, whether it left something undone, and where its failure is said. */
type UploadLookOptions = {
  look(): Promise<void>
  /** The last look left something undone (`SessionUploads.needsRetry`). */
  needsRetry(): boolean
  /** Runs `work` as the host's named work (`shell.work.run`). */
  run?(work: () => Promise<void>): Promise<void>
  /** Where a look's failure is said; the same failure is folded (`LogFold`) before it gets here. */
  warn(message: string, repeats: number): void
  /** The first retry's wait; each after waits twice as long, up to `mostMs`. */
  retryMs: number
  mostMs: number
  fold?: LogFold
}

/**
 * The looks at this device's Sessions (`SessionUploads.tick`), one at a time: a look asked for while one runs goes after
 * it, and one that left something undone goes again on a backoff, doubling to `mostMs`. A look that failed waits out its
 * backoff even when more was asked for meanwhile: the catalog's process too busy to answer (its loop held 12 s at a time
 * on 2026-12-03) was asked again the moment each ask timed out, every 6 to 12 s, and each said so in the log. The same
 * failure is said once a minute at most, with how many times it came.
 */
export class SessionUploadLooks {
  readonly #options: UploadLookOptions
  readonly #fold: LogFold
  #looking: Promise<void> | undefined
  #again = false
  #retryMs: number
  #retry: ReturnType<typeof setTimeout> | undefined
  #stopped = false

  constructor(options: UploadLookOptions) {
    this.#options = options
    this.#fold = options.fold ?? new LogFold()
    this.#retryMs = options.retryMs
  }

  look(): Promise<void> {
    if (this.#looking) {
      this.#again = true
      return this.#looking
    }
    if (this.#retry) clearTimeout(this.#retry)
    this.#retry = undefined
    let failed = false
    const run = this.#options.run ?? ((work) => work())
    const looking = run(() => this.#options.look()).catch((error: Error) => {
      failed = true
      const message = error.message
      const said = this.#fold.say(message)
      if (said) this.#options.warn(message, said.repeats)
    }).finally(() => {
      this.#looking = undefined
      if (this.#again && !failed) {
        this.#again = false
        void this.look()
      } else if ((failed || this.#options.needsRetry()) && !this.#stopped) {
        // What was asked for meanwhile goes with the retry.
        this.#again = false
        this.#retry = setTimeout(() => void this.look(), this.#retryMs)
        this.#retry.unref?.()
        this.#retryMs = Math.min(this.#retryMs * 2, this.#options.mostMs)
      } else this.#retryMs = this.#options.retryMs
    })
    this.#looking = looking
    return looking
  }

  /** A retry armed never runs, and none is armed after this; a look asked for still goes. */
  stop(): void {
    this.#stopped = true
    if (this.#retry) clearTimeout(this.#retry)
    this.#retry = undefined
  }
}
