import { laterEdit, PREFERENCES_PATH, PreferencesAnswerSchema, PreferencesSchema, preferenceJsonProblem, splitPreferenceWrites, type PreferenceEntry, type PreferencesAnswer } from "@mako/protocol/preferences"
import { PREFERENCE_NAMES, readPreference, type PreferenceName, type PreferenceValue, type PreferenceValues } from "@mako/host/contracts/preferences"
import type { JsonValue } from "@mako/host/contracts/json"
import { toast } from "sonner"
import { z } from "zod"
import { createHook, createStore } from "@/state/store"
import type { Gateway } from "./gateway"

/**
 * The preferences that follow the person's account (`@mako/protocol/preferences`), read from it directly: the phone
 * shows the person's theme, Fin settings and harness order with every Mac asleep. An edit made here is in effect here
 * at once and sent; one the account can't take yet (offline) is kept in this browser and sent at the next read. For
 * each preference the later edit is in effect, as the account settles them (`laterEdit`).
 */
export interface WebPreferencesState {
  values: PreferenceValues
  /** Whether each preference has an edit at all, here or in the account: one cleared back to the default counts. */
  held: ReadonlySet<PreferenceName>
  /** Whether the account's preferences were read this visit: until then, a preference not held may only be unread. */
  read: boolean
}

export const webPreferencesStore = createStore<WebPreferencesState>({ values: {}, held: new Set(), read: false })
export const useWebPreferences = createHook(webPreferencesStore)

// Each unsent edit is read alone: one the account can't keep (too large) is dropped by itself, never every one.
const KeptSchema = z.object({
  held: PreferencesSchema.catch({}),
  revision: z.number().int().nonnegative().optional(),
  unsent: z.record(z.string(), z.unknown()).catch({}).transform((unsent) => splitPreferenceWrites({ preferences: unsent }).writes),
})
type Kept = z.infer<typeof KeptSchema>

export class WebPreferences {
  readonly #gateway: Pick<Gateway, "rest">
  readonly #key: string
  #kept: Kept
  #syncing: Promise<void> = Promise.resolve()
  #queued = false
  #closed = false

  constructor(gateway: Pick<Gateway, "rest">, accountId: string) {
    this.#gateway = gateway
    this.#key = `mako:web:preferences:${accountId}`
    this.#kept = this.#load()
    this.#publish(false)
  }

  /** An old account's late answers and queued edits must never reach the next page. */
  stop(): void {
    if (this.#closed) return
    this.#closed = true
    webPreferencesStore.set({ values: {}, held: new Set(), read: false })
  }

  /** The person changed `name` here (null: back to the default): in effect at once, and sent. */
  set<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | null): Promise<void> {
    if (this.#closed) return Promise.resolve()
    // One the account can't keep is refused here, alone, rather than holding back every edit sent with it: never in
    // effect, so the page keeps showing what the account holds, and the person hears why.
    const reason = value === null ? undefined : preferenceJsonProblem(JSON.stringify(value))
    if (reason) {
      console.warn(`[mako] a preference edit was refused where it was made ${JSON.stringify({ key: name, reason })}`)
      toast.error("That setting couldn't be saved", { description: reason })
      this.#publish(webPreferencesStore.get().read)
      return Promise.resolve()
    }
    // The later of this clock and just after the edit in effect: an edit made after seeing a value always wins over it.
    const at = Math.max(Date.now(), (effective(this.#kept.held[name], this.#kept.unsent[name])?.at ?? 0) + 1)
    // SAFETY: `PreferenceValue<Name>` is JSON by `PREFERENCE_SCHEMAS`; null clears it.
    const entry: PreferenceEntry = { value: value as JsonValue | null, at, op: crypto.randomUUID() }
    this.#keep({ ...this.#kept, unsent: { ...this.#kept.unsent, [name]: entry } })
    return this.sync()
  }

  /** The account's stream said which changed, at its revision: the next revision is laid over, a skipped one read whole. */
  heard(answer: PreferencesAnswer): void {
    if (this.#closed) return
    const { revision } = this.#kept
    if (revision !== undefined && answer.revision <= revision) return
    if (revision === undefined || answer.revision !== revision + 1) {
      void this.sync()
      return
    }
    this.#take({ preferences: { ...this.#kept.held, ...answer.preferences }, revision: answer.revision })
  }

  /** Sends what's kept here unsent and reads the account's preferences back: as the list is read, and after an edit. */
  sync(): Promise<void> {
    // A replay can bring many events past the same gap. Keep one refresh behind the active request.
    if (this.#closed || this.#queued) return this.#syncing
    this.#queued = true
    this.#syncing = this.#syncing.then(() => {
      this.#queued = false
      if (!this.#closed) return this.#sync()
    }).catch(() => console.warn("[mako] the account's preferences weren't read; kept here until the next read"))
    return this.#syncing
  }

  async #sync(): Promise<void> {
    const sending = this.#kept.unsent
    const answer = Object.keys(sending).length
      ? await this.#gateway.rest("PATCH", PREFERENCES_PATH, { preferences: sending })
      : await this.#gateway.rest("GET", PREFERENCES_PATH)
    this.#take(PreferencesAnswerSchema.parse(answer), sending)
  }

  /**
   * The account's whole set: what's held, and an edit here it took, or holds a later one than, no longer sent; one it
   * refused (`rejected`) isn't sent again either, and the console says why.
   */
  #take({ preferences, revision, rejected = {} }: PreferencesAnswer, sent: PreferencesAnswer["preferences"] = {}): void {
    if (this.#closed || (this.#kept.revision !== undefined && revision < this.#kept.revision)) return
    for (const [key, reason] of Object.entries(rejected)) console.warn(`[mako] the account refused a preference edit ${JSON.stringify({ key, reason, op: sent[key]?.op })}`)
    const unsent = Object.fromEntries(Object.entries(this.#kept.unsent).filter(([key, entry]) => preferences[key]?.op !== entry.op && laterEdit(entry, preferences[key]) && !(rejected[key] && sent[key]?.op === entry.op)))
    this.#keep({ held: preferences, revision, unsent }, true)
  }

  #keep(next: Kept, read = webPreferencesStore.get().read): void {
    this.#kept = next
    localStorage.setItem(this.#key, JSON.stringify(next))
    this.#publish(read)
  }

  #load(): Kept {
    try {
      const raw = localStorage.getItem(this.#key)
      if (raw) return KeptSchema.parse(JSON.parse(raw))
    } catch {
      // Kept by a build this one can't read: read again from the account.
    }
    return { held: {}, unsent: {} }
  }

  #publish(read: boolean): void {
    const values: PreferenceValues = {}
    const held = new Set<PreferenceName>()
    for (const name of PREFERENCE_NAMES) {
      const entry = effective(this.#kept.held[name], this.#kept.unsent[name])
      if (!entry) continue
      held.add(name)
      const value = readPreference(name, entry.value)
      if (value !== undefined) Object.assign(values, { [name]: value })
    }
    webPreferencesStore.set({ values, held, read })
  }
}

/** The later of the account's edit and one made here it hasn't taken. */
function effective(held: PreferenceEntry | undefined, mine: PreferenceEntry | undefined): PreferenceEntry | undefined {
  return mine && laterEdit(mine, held) ? mine : held
}

/** A preference as it's in effect on this browser now, or undefined for the default. */
export function webPreference<Name extends PreferenceName>(name: Name): PreferenceValue<Name> | undefined {
  // SAFETY: `values` holds each name's value as `readPreference` parsed it for that name.
  return webPreferencesStore.get().values[name] as PreferenceValue<Name> | undefined
}
