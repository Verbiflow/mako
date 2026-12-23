import { createHash } from "node:crypto"
import type { Borrower, Grant, Kind, Lease, SourceAnswer, SourceAsk } from "@mako/protocol/borrow"
import { LocalBorrowing, type LocalBorrowingOptions, type SourceFn } from "./local-borrowing.js"
import { DEVICE_ACCOUNT, SECRET_KINDS, secretGrantId, type Lent, type SecretKind, type SecretListing, type SecretRecord, type Secrets, type SecretWrite, type SecretCondition } from "./secrets.js"

/**
 * The host's secrets as borrowing's vault on this device: every saved record stands as a grant of the device's own
 * broker, given by the person when they saved it and ended when they delete or replace it, and a Thread on this
 * device takes a value only under a lease (`lend`), which the device's lease log records by name and version, never
 * by value. The device reading its own store (signing in, refreshing a harness's sign-in) is the source at work, not
 * a borrow, and reads as before.
 */
const SECRET_DEVICE = "this-device"

export function secretRef(kind: SecretKind, name: string): string {
  return `${kind}/${name}`
}

/** The version a lease names: the SHA-256 of the record's own version, which is never derived from its value. */
export function secretVersion(record: Pick<SecretListing, "version">): string {
  return createHash("sha256").update(record.version).digest("hex")
}

function secretGrant(record: SecretListing, at: number): Grant {
  const grant: Grant = {
    id: secretGrantId(record),
    resource: { kind: "credential", ref: secretRef(record.kind, record.name) },
    source: { kind: "device", device: SECRET_DEVICE },
    scope: { level: "account", account: DEVICE_ACCOUNT },
    within: "source-device",
    mode: "copy",
    access: "read",
    lifetime: record.expiresAt ? { until: "expires", at: Date.parse(record.expiresAt) } : { until: "revoked" },
    ask: "never",
    secret: true,
    label: secretRef(record.kind, record.name),
    grantedBy: { kind: "person", account: DEVICE_ACCOUNT },
    grantedAt: Date.parse(record.savedAt) || at,
    version: 1,
  }
  return grant
}

/** Leases lent and kept to answer their need again: one a grant's server and value, so a few at a time. */
const HELD_LIMIT = 64
/** How long a kept lease answers before the broker is asked again, so a value isn't held in memory for good. */
const HELD_MS = 5 * 60_000

/**
 * How many days' leases a need walks past to find its current one: a host that started since only knows the first. An
 * ended lease's answer is kept a week (`RETIRE_MS`), so a walk never needs more than about eight.
 */
const DAYS_WALK = 16
/** Needs whose current lease isn't their first day's, kept for: one a launch's value, so a few at a time. */
const DAYS_LIMIT = 1024

/** A need's correlation on its `day`th lease: the first keeps the one it was asked with. */
function dayCorrelation(correlationId: string, day: number): string {
  return day === 0 ? correlationId : `${correlationId}~day${day}`
}

/** A lease lent, the record it lent, and the borrowing state it was lent over (`LocalBorrowing.stamp`). */
interface Held {
  stamp: string
  lease: Lease
  record: SecretRecord
  at: number
}

export class GrantedSecrets implements Secrets {
  readonly broker: LocalBorrowing
  readonly #inner: Secrets
  #seeded: Promise<void> | undefined
  /** By need: kind, name, borrower and `correlationId`. */
  readonly #held = new Map<string, Held>()
  /** By need as `#held`: which day's lease it's on, when past its first (`dayCorrelation`). */
  readonly #days = new Map<string, number>()
  /**
   * The leases this store lent, by need as `#held`, until released (`releaseLent`) or past their time: a borrower that
   * never releases (a model connection's launch) leaves its lease to expire, and it's forgotten here then.
   */
  readonly #lent = new Map<string, { thread: string; correlationId: string; lease: string; expiresAt: number }>()

  /**
   * The broker over the folder saved keys were lent in before they had their own (`formerly`): the device's shared one,
   * where an older build still lends them. A revoke or a release made here reaches the leases it holds there too, while
   * it holds any (`#former`).
   */
  readonly #formerly: LocalBorrowing | undefined
  /** The stamp of `#formerly`'s state when it last held no lease of a saved value: while it stands, it holds none. */
  #formerlyQuiet: string | undefined

  /**
   * `more`: the sources of any other broker sharing `folder`, so either answers what the other asks. `formerly`: the
   * folder saved keys were lent in before `folder`, the device's shared one. Kept apart, a lend steps and writes only
   * the saved keys' leases, not the thousands of files the worktrees carry, and never waits for their hourly renewal.
   */
  constructor(inner: Secrets, folder?: string, more: Partial<Record<Kind, SourceFn>> = {}, formerly?: string) {
    this.#inner = inner
    const options: LocalBorrowingOptions = { device: SECRET_DEVICE, account: DEVICE_ACCOUNT, sources: { ...more, credential: (ask: SourceAsk) => this.#source(ask) } }
    if (folder) options.folder = folder
    this.broker = new LocalBorrowing(options)
    // It answers nothing there: an older build's broker over that folder is the source of what it lends.
    if (folder && formerly && formerly !== folder) this.#formerly = new LocalBorrowing({ device: SECRET_DEVICE, account: DEVICE_ACCOUNT, sources: {}, folder: formerly })
  }

  /**
   * The broker over `formerly` while a lease of a saved value stands there. Once it holds none it's read again only
   * after its state changes: an older build lending there again moves the stamp, and is heard at the next revoke.
   */
  async #former(): Promise<LocalBorrowing | undefined> {
    const former = this.#formerly
    if (!former) return undefined
    // Read before the leases: a lend between moves it past what's kept, so the next call reads again.
    const stamp = await former.stamp()
    // A folder with no state holds no lease, and reading it would make one.
    if (stamp === this.#formerlyQuiet || stamp === "missing") return undefined
    if ((await former.leases({ kind: "credential" })).length) return former
    this.#formerlyQuiet = stamp
    return undefined
  }

  /** Lets go of both brokers' handles, after their queued work. */
  async close(): Promise<void> {
    await Promise.all([this.broker.close(), this.#formerly?.close()])
  }

  durable(): Promise<boolean> {
    return this.#inner.durable()
  }

  read(kind: SecretKind, name: string): Promise<SecretRecord | null> {
    return this.#inner.read(kind, name)
  }

  list(kind: SecretKind): Promise<SecretListing[]> {
    return this.#inner.list(kind)
  }

  async write(kind: SecretKind, name: string, value: string, options?: SecretWrite): Promise<SecretRecord> {
    await this.seed(options?.signal)
    options?.signal?.throwIfAborted()
    const record = await this.#inner.write(kind, name, value, options)
    await this.#end(kind, name, record.version, options?.signal)
    await this.broker.grant(secretGrant(record, Date.now()), options?.signal)
    return record
  }

  async delete(kind: SecretKind, name: string, condition?: SecretCondition): Promise<void> {
    await this.seed()
    await this.#inner.delete(kind, name, condition)
    await this.#end(kind, name)
  }

  /** A grant for every record saved before grants were kept, once; one the person ended stays ended. */
  seed(signal?: AbortSignal): Promise<void> {
    this.#seeded ??= (async () => {
      for (const kind of SECRET_KINDS)
        for (const record of await this.#inner.list(kind).catch((): SecretListing[] => []))
          if (record.version !== "legacy") await this.broker.grant(secretGrant(record, Date.now()), signal)
    })().catch((error) => { this.#seeded = undefined; throw error })
    return this.#seeded
  }

  /**
   * A saved value for a Thread on this device, under a lease: the device's grant decides, the log records it, and a
   * value replaced or deleted since ends the lease. `correlationId` makes one launch one lease.
   */
  async lend(kind: SecretKind, name: string, borrower: Omit<Borrower, "account" | "place">, why: string, correlationId: string): Promise<Lent> {
    await this.seed()
    // The same need again (each request a grant makes to a server on Mako's list) is the lease it already holds. While
    // the state stands as it was when that was lent, nothing ended or replaced it, here or in another host over the
    // folder: answered without the broker's lock and a pass over its whole state, megabytes on a Mac with worktrees.
    const key = JSON.stringify([kind, name, borrower.thread, borrower.repository ?? null, correlationId])
    const stamp = await this.broker.stamp()
    const now = Date.now()
    const held = this.#held.get(key)
    if (held && held.stamp === stamp && now - held.at < HELD_MS && held.lease.expiresAt > now)
      return { lease: structuredClone(held.lease), record: { ...held.record } }
    this.#held.delete(key)
    // A lease lasts a day (`LEASE_TTL_MS`) and a launch can go on longer. Once one expires, its need's answer stays
    // "expired" for good, so the next day's is lent under a correlation of its own; a revoke or a replaced value still
    // refuses, and a record whose own time has passed isn't lent again.
    let day = this.#days.get(key) ?? 0
    let lent = await this.#lend(kind, name, borrower, why, dayCorrelation(correlationId, day))
    while ("refusal" in lent && lent.refusal.refused === "expired" && day < DAYS_WALK && !(await this.#lapsed(kind, name))) {
      day += 1
      lent = await this.#lend(kind, name, borrower, why, dayCorrelation(correlationId, day))
    }
    if ("lease" in lent && day > 0) {
      this.#days.delete(key)
      if (this.#days.size >= DAYS_LIMIT) for (const oldest of this.#days.keys()) { this.#days.delete(oldest); break }
      this.#days.set(key, day)
    }
    if ("lease" in lent) {
      for (const [each, known] of this.#lent) if (known.expiresAt <= now) this.#lent.delete(each)
      this.#lent.set(key, { thread: borrower.thread, correlationId, lease: lent.lease.id, expiresAt: lent.lease.expiresAt })
      for (const [each, kept] of this.#held) if (now - kept.at >= HELD_MS || this.#held.size >= HELD_LIMIT) this.#held.delete(each)
      // The stamp read before the borrow: a change since, its own included, makes the next one ask again.
      this.#held.set(key, { stamp, lease: structuredClone(lent.lease), record: { ...lent.record }, at: now })
    }
    return lent
  }

  /**
   * Ends, as released, the leases lent to `thread` under a `correlationId` starting with `correlationPrefix`: one
   * grant's, as it closes. Released, a lease is no longer live in the borrowing state, and the log says so. Only that
   * prefix's: another launch's leases, of the same Thread and value too, have their own correlation and stay.
   */
  async releaseLent(thread: string, correlationPrefix: string): Promise<void> {
    const leases: string[] = []
    for (const [key, lent] of this.#lent)
      if (lent.thread === thread && lent.correlationId.startsWith(correlationPrefix)) {
        leases.push(lent.lease)
        this.#lent.delete(key)
        this.#held.delete(key)
        this.#days.delete(key)
      }
    await this.broker.releaseAll(leases)
    // An older build's leases of the same need, lent in the shared folder before this build had its own.
    const former = await this.#former()
    if (former) await former.releaseAll((await former.leases({ kind: "credential", borrower: { thread }, correlation: correlationPrefix })).map((lease) => lease.id))
  }

  async #lend(kind: SecretKind, name: string, borrower: Omit<Borrower, "account" | "place">, why: string, correlationId: string): Promise<Lent> {
    const answer = await this.broker.borrow({
      kind: "credential",
      ref: secretRef(kind, name),
      for: { ...borrower, account: DEVICE_ACCOUNT, place: { kind: "device", device: SECRET_DEVICE } },
      why,
      correlationId,
      mode: "copy",
    })
    if ("refusal" in answer) return answer
    if (!("lease" in answer)) return { refusal: { refused: "unavailable", reason: "error" } }
    const record = await this.#inner.read(kind, name)
    if (!record || secretVersion(record) !== answer.lease.version) {
      await this.broker.release(answer.lease.id)
      return { refusal: { refused: "unavailable", reason: "changed" } }
    }
    return { lease: answer.lease, record }
  }

  /** Whether a saved record's own expiry has passed: its grant lapsed with it, and no new day's lease is lent. */
  async #lapsed(kind: SecretKind, name: string): Promise<boolean> {
    const listed = (await this.#inner.list(kind).catch((): SecretListing[] => [])).find((record) => record.name === name)
    return !listed || (!!listed.expiresAt && Date.parse(listed.expiresAt) <= Date.now())
  }

  /** Every grant of a record's earlier versions ends, revoked by the person who replaced or deleted it. */
  async #end(kind: SecretKind, name: string, keep?: string, signal?: AbortSignal): Promise<void> {
    const ref = secretRef(kind, name)
    const kept = keep ? secretGrantId({ kind, name, version: keep }) : undefined
    const former = await this.#former()
    for (const broker of former ? [this.broker, former] : [this.broker])
      for (const grant of await broker.grants(signal))
        if (grant.resource.kind === "credential" && grant.resource.ref === ref && grant.id !== kept)
          await broker.revoke(grant.id, { kind: "person", account: DEVICE_ACCOUNT }, signal)
  }

  /**
   * The version a lease of a saved record names now (`secretVersion`), from its listing alone: never its value.
   * Undefined for a record that isn't saved, or one saved before records had versions.
   */
  async version(kind: SecretKind, name: string): Promise<string | undefined> {
    const listed = (await this.#inner.list(kind).catch((): SecretListing[] => [])).find((record) => record.name === name)
    return listed && listed.version !== "legacy" ? secretVersion(listed) : undefined
  }

  async #source(ask: SourceAsk): Promise<SourceAnswer> {
    const [kind, ...rest] = ask.ref.split("/")
    const found = SECRET_KINDS.find((known) => known === kind)
    if (!found) return { answer: "unavailable", reason: "not-found" }
    const version = await this.version(found, rest.join("/"))
    return version ? { answer: "yes", version } : { answer: "unavailable", reason: "not-found" }
  }
}
