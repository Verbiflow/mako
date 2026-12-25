import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync, rmSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { z } from "zod"
import { laterEdit, preferenceJsonProblem, PreferencesSchema, splitPreferenceWrites, type PreferenceEntry, type PreferenceRejections, type Preferences } from "@mako/protocol/preferences"
import { publishFileSync } from "../base/published-files.js"
import { isPreferenceName, PREFERENCE_NAMES, readPreference, UNSAID_PREFERENCES, type AccountPreferences, type PreferenceRefusal, type PreferencesAccount, type PreferenceName, type PreferenceValue, type PreferenceSnapshot, type PreferenceValues } from "../contracts/preferences.js"
import type { JsonValue } from "../contracts/json.js"
import type { MethodTable } from "../base/methods.js"

interface PreferenceDeps {
  /** The original local file, shared across profiles that can sign in separately. */
  file: string
  /** The signed-in account's end, or undefined while signed out, or on a host that acts for no person. */
  account?: PreferencesAccount
  /** What's in effect changed: every window, and every part of this host that mirrors one, hears it. */
  announce(values: PreferenceSnapshot): void
  /** The clock edits are stamped by; a test's own. */
  now?(): number
  /**
   * Every sync outcome, one line each: names and edit IDs (`op`), never a value, which can hold what the person typed.
   * An edit's `op` is the same on every device and in the account, so one setting is traced from the window that made
   * it to the other device that heard it; `correlationId` names a request to the account in its log too.
   */
  log?(message: string, fields?: Record<string, string | number | boolean>): void
}

/** Each sent or kept edit's ID by name, where it carries one, so a refusal can say which edit it was. */
const EditIdsSchema = z.lazy(() => z.record(z.string(), z.object({ op: z.string().min(1) }).transform((entry) => entry.op.slice(0, 64)).optional().catch(undefined)))

/** The person's edit was refused where it was made (too large for the account to keep), with why. */
export class PreferenceRefused extends Error {
  readonly preference: PreferenceName
  readonly reason: string
  constructor(preference: PreferenceName, reason: string) {
    super(`${preference} wasn't saved: ${reason}.`)
    this.preference = preference
    this.reason = reason
  }
}

/** The most refusals a snapshot carries; older ones are in the log. */
const REFUSALS_KEPT = 8

const StoredSchema = z.lazy(() => z.object({
  version: z.literal(1),
  /** As the account last said them, at its revision. */
  held: PreferencesSchema.catch({}).default({}),
  revision: z.number().int().nonnegative().optional(),
  account: z.string().min(1).optional(),
  origin: z.string().optional(),
  /**
   * Edits made here (or offered from what this device kept before) that the account hasn't taken yet: each read on its
   * own (`#load`), so one the account can't keep (an older build's, too large) is refused alone, never every one.
   */
  unsent: z.record(z.string(), z.unknown()).catch({}).default({}),
  /** Preferences this device has offered from what it kept before the account kept them: each offered once. */
  offered: z.array(z.string()).catch([]).default([]),
}))
type Stored = { held: Preferences; revision?: number; unsent: Preferences; offered: string[] }

/** What a device kept of some preferences before the account kept them, by name: undefined where it kept nothing. */
export type PreferenceOffers = { [Name in PreferenceName]?: PreferenceValue<Name> | undefined }

const sameEntry = (left: PreferenceEntry | undefined, right: PreferenceEntry | undefined) => left?.op === right?.op && left?.at === right?.at

/** Edits the account already holds, or holds a later edit than: settled, never to be sent. */
const settled = (held: Preferences, unsent: Preferences): Preferences =>
  Object.fromEntries(Object.entries(unsent).filter(([key, entry]) => !sameEntry(held[key], entry) && laterEdit(entry, held[key])))

/** Names, and their edits' IDs, as one log field each: never a value. */
/**
 * What a failed sync is, for the log: its class, and its code or HTTP status where it carries one. Never its message,
 * which can quote a preference's value (an MCP server's definition).
 */
const SyncFailureCodeSchema = z.lazy(() => z.object({ code: z.union([z.string(), z.number()]).optional(), status: z.number().optional() }).loose())
function failureFields(error: Error) {
  // A timed-out or abandoned request says so by name: its numeric code (a DOMException's 23 for a timeout) doesn't.
  if (error.name === "TimeoutError" || error.name === "AbortError") return { reason: error.name === "TimeoutError" ? "timeout" : "aborted", errorClass: error.name }
  const said = SyncFailureCodeSchema.safeParse(error).data
  const code = said?.code ?? said?.status
  return { reason: code === undefined ? "account-unreachable" : String(code).slice(0, 40), errorClass: error.name.slice(0, 40) }
}

/** A move's preferences check that didn't pass, with a code its log can say (`failureFields`). */
const moveCheckFailed = (message: string, code: string) => Object.assign(new Error(message), { code })

/** A promise the next relink settles (`PreferenceStore.#behind`). */
function relinkSignal() {
  let resolve = () => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

const named = (preferences: Preferences) => ({ keys: Object.keys(preferences).join(","), ops: Object.values(preferences).map((entry) => entry.op).join(",") })

/**
 * The preferences that follow the person's account, as this host knows them (`contracts/preferences.ts`). The account
 * owns them: an edit made here is in effect here at once, kept as unsent, and sent; the account's answers and its
 * `preferences-changed` events replace what's held. For each preference the later edit is in effect, by when it was
 * made and then its ID (`laterEdit`), which is how the account settles them too, so this host and the account always
 * agree once they've heard each other. Edits made while signed out stay local.
 *
 * What a device kept before the account kept them (a Mac's Fin settings and harness order) is
 * offered once, stamped with when it was last edited there (the file's modification time where that's all there is):
 * the account keeps it where it holds nothing newer, so a first sync never replaces a later choice made elsewhere.
 */
export class PreferenceStore {
  readonly #deps: PreferenceDeps
  #account: PreferencesAccount | undefined
  #path: string | undefined
  #owner: string | undefined
  #links = 0
  #retry = false
  #stored: Stored = { held: {}, unsent: {}, offered: [] }
  #readAt = -1
  #syncing: Promise<void> = Promise.resolve()
  /** Settles each time the link comes back (`linked`, `bind`): see `#behind`. */
  #relink = relinkSignal()
  /** The link count (`#links`) the last request queued under: the first after a relink doesn't queue behind earlier ones. */
  #syncingLinks = 0
  #queued = false
  #last: string | undefined
  #refused: PreferenceRefusal[] = []
  /** The original shared file was this account's and has been carried into its own: it goes once nothing needs it. */
  #legacyCarried = false

  constructor(deps: PreferenceDeps) {
    this.#deps = deps
    this.#account = deps.account
  }

  /** Switch before announcing a new sign-in. A stalled request from the old enrollment cannot delay the new one. */
  bind(account: PreferencesAccount | undefined): void {
    if (account === this.#account) return
    this.#account = account
    this.#owner = undefined
    this.#path = undefined
    this.#readAt = -1
    this.#retry = false
    this.#stored = { held: {}, unsent: {}, offered: [] }
    this.#syncing = Promise.resolve()
    this.#relinked()
    this.#queued = false
    this.#last = undefined
    this.#refused = []
    this.#legacyCarried = false
    this.#announce()
  }

  /** A background task that reads before an await must still be acting for that enrollment when it writes. */
  bound(): (() => PreferenceStore) | undefined {
    const account = this.#account
    if (!account) return undefined
    return () => {
      if (account !== this.#account) throw new Error("The account changed.")
      return this
    }
  }

  get #file(): string {
    this.#path ??= join(dirname(this.#deps.file), "preferences", this.owner, "preferences.json")
    return this.#path
  }

  /** The old file has no origin. Only the packaged cloud can claim it, with an account and a revision. */
  #load(file: string, legacy = false): void {
    const owner = this.#account
    try {
      const saved = StoredSchema.parse(JSON.parse(readFileSync(file, "utf8")))
      if (saved.account !== owner?.account || saved.origin !== (legacy ? undefined : owner?.origin)) return
      if (owner && legacy && saved.revision === undefined) return
      if (!owner && (saved.revision !== undefined || Object.keys(saved.held).length)) return
      const { writes, rejected } = splitPreferenceWrites({ preferences: saved.unsent })
      // An edit the account holds a later one of (an older build's, written at 1 before it had heard the account) is
      // settled: dropped here, so it isn't sent with every request and passed over every time.
      const unsent = settled(saved.held, writes)
      const dead = Object.keys(writes).filter((key) => !(key in unsent))
      if (dead.length) this.#deps.log?.("preference edits the account already holds a later one of were dropped", { keys: dead.join(","), file: legacy ? "original" : "own" })
      this.#stored = { held: saved.held, unsent, offered: saved.offered, revision: saved.revision }
      if (Object.keys(rejected).length) this.#refuse(rejected, EditIdsSchema.parse(saved.unsent))
      if (legacy && owner) this.#legacyCarried = true
    } catch {
      this.#deps.log?.("the preferences kept here couldn't be read")
    }
  }

  /** Compatibility files are shared across profiles. An older program's edits belong to the owner of the mirror. */
  get owner(): string {
    const account = this.#account
    this.#owner ??= account ? createHash("sha256").update(JSON.stringify([account.origin, account.account])).digest("hex") : "local"
    return this.#owner
  }

  /** Repair a failed request on reconnect, without duplicating a successful startup read. */
  linked(): void {
    this.resumed()
    if (this.#retry) void this.sync()
  }

  /**
   * The link went on after a pause with nothing about it new (a machine's wake that renewed no credential): a request
   * the pause lost holds no later one up (`#behind`), as after a relink. Nothing is read again here. A request that had
   * failed before waits for the next sync; one still in flight that fails afterwards is retried once (`#sync`).
   */
  resumed(): void {
    this.#links++
    this.#relinked()
  }

  #relinked(): void {
    this.#relink.resolve()
    this.#relink = relinkSignal()
  }

  /**
   * What a new read or write waits for: the ones before it, or the link coming back, whichever is first; the first one
   * asked after the link came back waits for none. A request made
   * before a machine paused can hang on its dead connection until it times out (20 s), and a move's check queued behind
   * it would wait as long after the machine resumed. Going on beside it is safe: the account settles edits by their IDs,
   * and an older answer arriving after a newer one is skipped (`heard`).
   */
  #behind(): Promise<void> {
    const behind = this.#syncingLinks === this.#links ? Promise.race([this.#syncing, this.#relink.promise]) : Promise.resolve()
    this.#syncingLinks = this.#links
    return behind
  }

  /** Every preference in effect: for each, the later of the account's and an edit made here it hasn't taken yet. */
  values(): PreferenceValues {
    const stored = this.#read()
    const values: PreferenceValues = {}
    for (const name of PREFERENCE_NAMES) {
      const value = readPreference(name, this.#entry(name, stored)?.value)
      if (value !== undefined) Object.assign(values, { [name]: value })
    }
    // A clear still retires path placements. Its null is absent from the effective snapshot.
    if (this.#entry("rail.projectSlots", stored)) delete values["rail.projectOrder"]
    return values
  }

  /**
   * The file they're kept in, written first when nothing has been kept yet, so there's always one to open. It holds
   * what's in effect (`held`, the account's) and what this Mac changed that the account hasn't taken yet (`unsent`).
   */
  file(): string {
    if (!existsSync(this.#file)) this.#write(this.#read())
    return this.#file
  }

  /** `name` as it's in effect, or undefined for Mako's default. */
  value<Name extends PreferenceName>(name: Name): PreferenceValue<Name> | undefined {
    return readPreference(name, this.#entry(name)?.value)
  }

  /** When the edit in effect for `name` was made, here or on another device; undefined when it has none. */
  editedAt(name: PreferenceName): number | undefined {
    return this.#entry(name)?.at
  }

  /** The person changed `name` here (null: back to the default): in effect at once, and the account's once it takes it. */
  async set<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | null, scope?: string): Promise<PreferenceValues> {
    if (scope !== undefined && scope !== this.owner) throw new Error("The account changed.")
    const account = this.#account
    this.change(name, value)
    await this.#syncing
    return account === this.#account ? this.values() : {}
  }

  /** Wait for the write that change already queued. A pending local value is no receipt from the account. */
  async setAndConfirm<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name>): Promise<boolean> {
    this.change(name, value)
    const account = this.#account
    const edit = this.#read().unsent[name]
    await this.#syncing
    return account === this.#account && edit !== undefined && sameEntry(edit, this.#read().held[name])
  }

  /**
   * The person's own edit of `name`, made now: stamped at the later of this clock and just after the edit in effect, so
   * an edit made after seeing a value always wins over it, whatever this device's clock says. Sent in the background.
   */
  change<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | null): void {
    const reason = value === null ? undefined : preferenceJsonProblem(JSON.stringify(value))
    if (reason) {
      this.#deps.log?.("a preference edit was refused where it was made", { key: name, outcome: "refused", reason })
      throw new PreferenceRefused(name, reason)
    }
    this.edit(name, value, Math.max(this.#now(), (this.#entry(name)?.at ?? 0) + 1))
  }

  /**
   * An edit to `name` made at `at` (another program of this user's, an older Mako, wrote it to its own file then): kept
   * as the person's if it's later than what's in effect, and sent. Answers whether it was.
   */
  edit<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | null, at: number): boolean {
    const entry = this.#later(name, value, at)
    if (!entry) return false
    const stored = this.#read()
    this.#write({ ...stored, unsent: { ...stored.unsent, [name]: entry } })
    this.#deps.log?.("a preference was edited here", { key: name, op: entry.op, outcome: "edited" })
    this.#announce()
    void this.sync()
    return true
  }

  /**
   * What this device kept of `name` before the account kept it, edited at `at`: offered once, and kept where neither
   * the account nor this host holds a later edit. Asked again after it was offered, nothing.
   */
  offer<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | undefined, at: number): void {
    const stored = this.#read()
    if (stored.offered.includes(name)) return
    this.#write({ ...stored, offered: [...stored.offered, name] })
    if (value !== undefined) this.edit(name, value, at)
  }

  /**
   * Several offers at once, in one write: a new host's first start offers every Fin setting its file kept, and a write
   * each (with its two `fsync`s) held the loop 80 ms of the core's start on a Mac, where a cloud machine's first
   * message waits on it.
   */
  offerEach(offers: PreferenceOffers, at: number): void {
    const stored = this.#read()
    const names = PREFERENCE_NAMES.filter((name) => name in offers && !stored.offered.includes(name))
    if (!names.length) return
    const unsent = { ...stored.unsent }
    let edited = false
    for (const name of names) {
      const value = offers[name]
      const reason = value === undefined ? undefined : preferenceJsonProblem(JSON.stringify(value))
      if (reason) this.#deps.log?.("a preference this device kept before was too large to offer", { key: name, outcome: "refused", reason })
      const entry = value === undefined || reason ? undefined : this.#later(name, value, at)
      if (!entry) continue
      unsent[name] = entry
      edited = true
    }
    this.#write({ ...stored, offered: [...stored.offered, ...names], unsent })
    if (!edited) return
    this.#announce()
    void this.sync()
  }

  /**
   * The account said its preferences: all of them (an answer), or those a change touched (a `preferences-changed`
   * event). A whole answer replaces what's held unless this host heard a newer revision; an event is laid over what's
   * held when it's the next revision, and one that skips a revision has the whole set read again.
   */
  heard({ account, preferences, revision }: AccountPreferences, whole: boolean, correlationId?: string): void {
    if (this.#account?.account !== account) return
    const stored = this.#read()
    if (stored.revision !== undefined && revision <= stored.revision && !(whole && revision === stored.revision)) {
      if (!whole) this.#deps.log?.("a preferences change already heard was skipped", { revision, held: stored.revision, outcome: "skipped", ...named(preferences) })
      return
    }
    if (!whole && (stored.revision === undefined || revision !== stored.revision + 1)) {
      this.#deps.log?.("a preferences change skipped a revision; reading them whole", { revision, held: stored.revision ?? -1, outcome: "re-read", ...named(preferences) })
      void this.sync()
      return
    }
    const held = whole ? { ...preferences } : { ...stored.held, ...preferences }
    // An edit here the account now holds, or one it holds a later edit than, is sent.
    const unsent = settled(held, stored.unsent)
    for (const [key, entry] of Object.entries(stored.unsent)) {
      if (key in unsent || sameEntry(held[key], entry)) continue
      // Another device's edit was made later: it's in effect here, and this one is dropped.
      this.#deps.log?.("a preference edit made here lost to a later one", { key, op: entry.op, kept: held[key]?.op ?? "none", outcome: "conflict", ...(correlationId && { correlationId }) })
    }
    const changed = Object.fromEntries(Object.entries(held).filter(([key, entry]) => !sameEntry(stored.held[key], entry)))
    if (Object.keys(changed).length) this.#deps.log?.(whole ? "the account's preferences were read" : "a preferences change was heard from the account", { revision, outcome: "applied", ...named(changed), ...(correlationId && { correlationId }) })
    this.#write({ ...stored, held, revision, unsent })
    this.#retireLegacy()
    this.#announce()
  }

  /**
   * Sends the account what it hasn't taken and reads its preferences back: at start, on signing in, and when its stream
   * may have missed an event. A replay can bring many changes past the same gap before the first answer.
   * They share the next read. Once it starts, a later change can queue another because the answer may miss it.
   */
  sync(): Promise<void> {
    const account = this.#account
    if (!account || this.#queued) return this.#syncing
    this.#queued = true
    this.#syncing = this.#behind().then(() => {
      if (account !== this.#account) return
      this.#queued = false
      return this.#sync(account)
    }).catch((error: Error) => {
      if (account !== this.#account) return
      this.#deps.log?.("the account's preferences couldn't be read or written; kept here until the next sync", { outcome: "failed", ...failureFields(error), ...named(this.#read().unsent) })
    })
    return this.#syncing
  }

  /** Background sync can keep working offline. A move needs a positive answer before warming the destination. */
  syncForMove(): Promise<void> {
    const account = this.#account
    const run = this.#behind().then(() => this.#sync(account, true))
    this.#syncing = run.catch((error: Error) => {
      this.#deps.log?.("the account's preferences couldn't be checked for a move", { outcome: "failed", ...failureFields(error) })
    })
    return run
  }

  async #sync(account: PreferencesAccount | undefined, required = false): Promise<void> {
    if (account !== this.#account) throw moveCheckFailed("The account changed during the move’s preferences check.", "account-changed")
    const links = this.#links
    this.#retry = false
    const correlationId = randomUUID()
    // Each edit is read as the account reads it before it goes: one it would refuse is refused here, by itself, so an
    // account from before per-edit refusals, which refuses a whole request for one, still takes the rest.
    const { unsent } = this.#read()
    let answer: AccountPreferences | undefined
    try {
      if (Object.keys(unsent).length) this.#deps.log?.("preference edits were sent to the account", { outcome: "sent", correlationId, ...named(unsent) })
      answer = Object.keys(unsent).length ? await account?.write(unsent, correlationId) : await account?.read(correlationId)
    } catch (error) {
      if (account === this.#account) {
        this.#retry = true
        // The link may have reopened while the failed request was still in flight.
        if (links !== this.#links) void this.sync()
      }
      throw error
    }
    if (account !== this.#account || (answer && answer.account !== account?.account)) {
      if (required) throw moveCheckFailed("The account changed during the move’s preferences check.", "account-changed")
      return
    }
    if (!answer) {
      if (required) throw moveCheckFailed("The account didn’t answer the move’s preferences check.", "no-answer")
      return
    }
    if (answer.rejected && Object.keys(answer.rejected).length) {
      this.#refuse(answer.rejected, EditIdsSchema.parse(unsent), correlationId)
      this.#write({ ...this.#stored, unsent: Object.fromEntries(Object.entries(this.#read().unsent).filter(([key, entry]) => !sameEntry(entry, unsent[key]) || !answer.rejected?.[key])) })
    }
    this.heard(answer, true, correlationId)
    if (required && this.#read().unsent["mcp.list"]) throw moveCheckFailed("MCP definitions changed during the move’s preferences check.", "mcp-changed")
  }

  /**
   * Edits refused by the account (`correlationId`, the request it answered) or, without one, when the file was read
   * (one too large for the account, which an older build queued): each logged by name and edit with why, and said to every
   * window once. The caller drops them from what's unsent, so the rest keep going.
   */
  #refuse(rejected: PreferenceRejections, ops: Readonly<Record<string, string | undefined>>, correlationId?: string): void {
    for (const [key, reason] of Object.entries(rejected)) {
      const op = ops[key]
      this.#deps.log?.("a preference edit was refused", { key: key.slice(0, 64), reason, outcome: "refused", ...(correlationId ? { correlationId } : { file: "own" }), ...(op && { op }) })
      if (isPreferenceName(key) && op && !UNSAID_PREFERENCES.includes(key)) this.#refused = [...this.#refused, { name: key, reason, op }].slice(-REFUSALS_KEPT)
    }
  }

  /**
   * Both files are here (an older build kept writing the original after this account's own was made): an edit there
   * that's later than what this host holds is carried over as unsent, then the original goes with the next answer.
   */
  #carryLegacy(): void {
    const owner = this.#account
    let saved: z.infer<typeof StoredSchema>
    try {
      if (!owner || !existsSync(this.#deps.file)) return
      saved = StoredSchema.parse(JSON.parse(readFileSync(this.#deps.file, "utf8")))
    } catch {
      return
    }
    if (saved.account !== owner.account || saved.origin !== undefined || saved.revision === undefined) return
    const { writes } = splitPreferenceWrites({ preferences: saved.unsent })
    const carried = Object.fromEntries(Object.entries(writes).filter(([key, entry]) => isPreferenceName(key) && laterEdit(entry, this.#entry(key))))
    if (Object.keys(carried).length) {
      this.#write({ ...this.#stored, unsent: { ...this.#stored.unsent, ...carried } })
      this.#deps.log?.("edits an older build left in the original preferences file were carried over", { outcome: "edited", ...named(carried) })
    }
    this.#legacyCarried = true
  }

  /**
   * The original shared file (`deps.file`) of the account that this host carried into the account's own file: once the
   * account has answered, it holds nothing the account's own file doesn't, and an older build that reads it would show
   * what it held then (another look, an approval since withdrawn) rather than read the account. It's removed.
   */
  #retireLegacy(): void {
    if (!this.#legacyCarried) return
    this.#legacyCarried = false
    try {
      rmSync(this.#deps.file, { force: true })
      this.#deps.log?.("the original preferences file, carried into the account's own, was removed")
    } catch (error) {
      this.#deps.log?.("the original preferences file couldn't be removed", { error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** An edit of `name` to `value` made at `at`, where it's later than the one in effect. */
  #later<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | null, at: number): PreferenceEntry | undefined {
    // SAFETY: `PreferenceValue<Name>` is JSON by `PREFERENCE_SCHEMAS`; null clears it.
    const entry: PreferenceEntry = { value: value as JsonValue | null, at: Math.max(0, Math.round(at)), op: randomUUID() }
    return laterEdit(entry, this.#entry(name)) ? entry : undefined
  }

  #entry(name: PreferenceName, { held, unsent } = this.#read()): PreferenceEntry | undefined {
    const mine = unsent[name]
    return mine && laterEdit(mine, held[name]) ? mine : held[name]
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  snapshot(): PreferenceSnapshot {
    return { ...this.values(), localScope: this.owner, ...(this.#refused.length && { refused: [...this.#refused] }) }
  }

  #announce(): void {
    const values = this.snapshot()
    const said = JSON.stringify(values)
    if (said === this.#last) return
    this.#last = said
    this.#deps.announce(values)
  }

  #read(): Stored {
    let modified: number | undefined
    try {
      modified = statSync(this.#file, { throwIfNoEntry: false })?.mtimeMs
    } catch {
      return this.#stored
    }
    if (modified === undefined) {
      if (this.#readAt === -1) {
        this.#readAt = 0
        // Keep the original intact. Another profile may need it to recover its offline edits.
        if ((!this.#account || this.#account.legacy) && existsSync(this.#deps.file)) this.#load(this.#deps.file, true)
      }
      return this.#stored
    }
    if (modified === this.#readAt) return this.#stored
    const first = this.#readAt === -1
    this.#load(this.#file)
    this.#readAt = modified
    if (first && this.#account?.legacy) this.#carryLegacy()
    // Another host of this user changed them: this one's windows hear what's in effect now.
    this.#announce()
    return this.#stored
  }

  #write(next: Stored): void {
    const owner = this.#account
    publishFileSync(this.#file, `${JSON.stringify({ version: 1, account: owner?.account, origin: owner?.origin, ...next })}\n`)
    this.#stored = next
    this.#readAt = statSync(this.#file).mtimeMs
  }
}

/** The preferences for every window: read, and changed (null: back to the default). */
export function declarePreferenceMethods(methods: MethodTable, store: PreferenceStore): void {
  methods.handle("mako:preferences", () => store.snapshot())
  methods.handle("mako:preference-set", (name: string, value: JsonValue | null, scope?: string) => {
    if (!isPreferenceName(name)) throw new Error(`No preference ${name}`)
    const parsed = value === null ? null : readPreference(name, value)
    if (parsed === undefined) throw new Error(`That isn't a value ${name} takes`)
    return store.set(name, parsed, scope)
  })
  // Settings' Open settings file: where these are kept, made when nothing is yet.
  methods.handle("mako:preferences-file", (): string => store.file())
  // Older clients of the shared host offer their theme at startup to read the full snapshot.
  // A window's unowned settings can only be adopted locally.
  methods.handle("mako:preference-offer", (name: string, value: JsonValue, at: number) => {
    if (!isPreferenceName(name)) throw new Error(`No preference ${name}`)
    if (store.owner === "local") store.offer(name, readPreference(name, value), at)
    return store.values()
  })
}
