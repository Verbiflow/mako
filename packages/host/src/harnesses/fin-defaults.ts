import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "../base/host-client.js"
import { randomUUID } from "node:crypto"
import { LimitPolicySchema, noFallback, type LimitApproval } from "../contracts/limit-policy.js"
import type { CloudFinLimits } from "../contracts/fin-tuning.js"
import { readFileSync, statSync } from "node:fs"
import { publishFileSync } from "../base/published-files.js"
import { hostLog } from "../base/host-log.js"
import { z } from "zod"
import { SessionSettingsSchema, type SessionSettings } from "@mako/sessions/settings"
import { FinDefaultSchema, type FinDefault, FinPolicySchema, FinRuleSchema, FinTargetSchema, ROLE_RULES_CHARS, RunOutSchema, movesOnByItself, runOutOf, type RunOut, type FinCapacityReading, type FinChoicesReading, type FinDefaults, type FinPolicy, ROLE_RULES, type RoleRules } from "../contracts/fin-tuning.js"
import type { MethodTable } from "../base/methods.js"
import type { JsonObject } from "../contracts/json.js"
import { ROLE_PREFERENCE, type PreferenceName, type PreferenceValue } from "../contracts/preferences.js"
import type { PreferenceOffers } from "./preferences.js"

/** The preferences that follow the person's account (`PreferenceStore`), as the Fin settings read and change them. */
interface FinPreferences {
  value<Name extends PreferenceName>(name: Name): PreferenceValue<Name> | undefined
  readonly owner: string
  /** When the edit in effect was made; 0 or undefined when that isn't known. */
  editedAt?(name: PreferenceName): number | undefined
  /** The person's own edit, made now. */
  change<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | null): void
  /** An edit made at `at` rather than now; kept if it's later than the one in effect. */
  edit<Name extends PreferenceName>(name: Name, value: PreferenceValue<Name> | null, at: number): boolean
  /** What this device kept before the account kept it, each offered once, in one write. */
  offerEach(offers: PreferenceOffers, at: number): void
}

/** The Fin settings that follow the account, in the shape `followAccount` compares. */
type Synced = { chosen: FinDefaults; rules: Pick<FinPolicy, "rules" | "otherwise">; onRunOut?: RunOut } & Partial<Record<RoleRules, string>>

const HarnessSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
/** One entry a newer Mako wrote in a shape this build doesn't read is left out, never a reason the others aren't. */
const SettingsByHarness = z.lazy(() => z.record(z.string(), SessionSettingsSchema.optional().catch(undefined)))
const RoleRulesText = z.string().trim().max(ROLE_RULES_CHARS)
/** What a newer Mako wrote that this build doesn't read or an older one's retired field (`limit` and `ceiling`, the Fins at once the person set until 2026-12-21), kept as JSON and written back as it was. */
const Unread = z.json()
const StoredSchema = z.lazy(() => z
  .object({
    version: z.literal(1),
    chosen: z.record(z.string(), FinDefaultSchema.optional().catch(undefined)).default({}),
    used: SettingsByHarness.default({}),
    /** Each rule read alone: one in a shape a newer Mako wrote is left out, never the others. */
    policy: z
      .object({
        rules: z.array(FinRuleSchema.optional().catch(undefined)).catch([]),
        otherwise: FinTargetSchema.optional().catch(undefined),
        forFins: RoleRulesText.optional().catch(undefined),
        forLeads: RoleRulesText.optional().catch(undefined),
        forApexes: RoleRulesText.optional().catch(undefined),
      })
      .catchall(Unread)
      .default({ rules: [] }),
    /** When a plan runs out mid-work, once the person chose (`RunOut`). */
    onRunOut: RunOutSchema.optional().catch(undefined),
    /** What builds before `onRunOut` wrote: false held work (ask). Read only to offer it once (`offerFromFile`). */
    moveOnLimit: z.literal(false).optional().catch(undefined),
    /**
     * Written by builds from 2026-11-14 until this one, which copied the account's Fin settings into this file for builds
     * before them and read any difference back as an edit. Only whether it's there is read now: a file with it was
     * already offered to the account (`offerFromFile`). Kept as found, with the settings beside it, so such a build
     * sharing this file sees no difference to send.
     */
    preferencesMirror: z.string().optional().catch(undefined),
  })
  .catchall(Unread))
const ROLES = z.enum(ROLE_RULES)

/** The roles' standing rules that have words, by role. */
function roleTexts(from: Partial<Record<RoleRules, string>>): Partial<Record<RoleRules, string>> {
  return Object.fromEntries(ROLE_RULES.flatMap((role) => (from[role] ? [[role, from[role]]] : [])))
}

/** What the file holds: `other` and `policyOther` are the fields beside and in the policy this build doesn't read, so a save here never drops them. */
type Stored = { chosen: FinDefaults; used: Record<string, SessionSettings>; policy: FinPolicy; onRunOut?: RunOut; moveOnLimit?: false; mirrored?: string; other: JsonObject; policyOther: JsonObject }

function kept(entries: Readonly<Record<string, SessionSettings | undefined>>): Record<string, SessionSettings> {
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, SessionSettings] => entry[1] !== undefined))
}

/** A policy as kept: an `otherwise` or rules for a role only when there is one, so an empty field reads as none. */
function withoutEmpty(policy: FinPolicy): FinPolicy {
  return { rules: policy.rules, ...(policy.otherwise && { otherwise: policy.otherwise }), ...roleTexts(policy) }
}

const same = <Value>(left: Value, right: Value) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null)

/**
 * The person's model choices for Fins, by harness (`contracts/fin-tuning.ts`): what they chose for them in Settings ›
 * Fins, and the model they last started or sent with on each harness themselves, which "what I use" means there. One
 * file in the user root, so every host of this person (the app, its profiles) reads the same, and the web app reads it
 * through this Mac. Each save changes only what it names and keeps the rest of the file as it was.
 */
export class FinDefaultsStore {
  readonly #file: string
  readonly #preferences: FinPreferences | undefined
  #stored: Stored = { chosen: {}, used: {}, policy: { rules: [] }, other: {}, policyOther: {} }
  #readAt = -1
  #lastSynced: { owner: string; values: string } | undefined

  /**
   * With `preferences`, the person's Fin settings follow their account: they're read from it and every change goes to
   * it, and this file keeps only what's this device's own: the model it last used on each harness. What it kept of them before the account did is offered once (`offerFromFile`), and left as it was.
   */
  constructor(file: string, preferences?: FinPreferences) {
    this.#file = file
    this.#preferences = preferences
  }

  /** Kept outside synced preferences. Only the desktop editor can grant this device permission. */
  limitApproval(edit?: LimitApproval): LimitApproval {
    const owner = this.#preferences?.owner
    if (!owner || !/^[a-f0-9]{64}$/.test(owner)) {
      if (edit) throw new Error("Sign in to Mako to approve automatic moves.")
      return noFallback
    }
    const file = this.#file + ".limits-" + owner
    let current = noFallback
    try {
      current = LimitPolicySchema.extend({ revision: z.uuid() }).parse(JSON.parse(readFileSync(file, "utf8")))
    } catch (error) {
      if (edit && !(error instanceof Error && "code" in error && error.code === "ENOENT"))
        throw new Error("Couldn’t read the last approval. Reopen Settings and try again.", { cause: error })
    }
    if (!edit) return current
    if (current.revision !== edit.revision) throw new Error("These choices changed. Reopen Settings to review them.")
    const next = { ...LimitPolicySchema.parse({ interchangeable: edit.interchangeable, fins: edit.fins }), revision: randomUUID() }
    if (new Set(next.fins.map(item => item.harness)).size !== next.fins.length) throw new Error("Choose one model and login per harness.")
    publishFileSync(file, JSON.stringify(next))
    return next
  }

  reading(): FinChoicesReading {
    const { used } = this.#read()
    const synced = this.#synced()
    const { chosen, rules, onRunOut } = synced
    const policy = withoutEmpty({ ...rules, ...roleTexts(synced) })
    const runOut = runOutOf(onRunOut)
    // When each role's rules were written, where the account knows it (an edit offered from an older file is at 0).
    const roleRulesAt = Object.fromEntries(ROLE_RULES.flatMap((role) => {
      const at = synced[role] ? this.#preferences?.editedAt?.(ROLE_PREFERENCE[role]) : undefined
      return at ? [[role, at]] : []
    }))
    return { chosen: { ...chosen }, used: { ...used }, policy, onRunOut: runOut.choice, ...(runOut.chosen && { onRunOutChosen: true as const }), ...(Object.keys(roleRulesAt).length && { roleRulesAt }) }
  }

  /**
   * What this file kept of the synced settings before the account kept them, offered once. When each was chosen isn't
   * known (the file is written whenever the person starts a session, so its time says nothing of them), so each is
   * offered at 0 and only fills what the account holds nothing for (`PreferenceStore.offer`): a choice made since on
   * another Mac is never replaced by an older one kept here.
   */
  offerFromFile(): void {
    const preferences = this.#preferences
    if (!preferences || this.#read().mirrored !== undefined) return
    const file = this.#fileSynced()
    const offers: PreferenceOffers = {
      "fins.chosen": Object.keys(file.chosen).length ? file.chosen : undefined,
      "fins.rules": file.rules.rules.length || file.rules.otherwise ? file.rules : undefined,
      "limits.onRunOut": file.onRunOut,
    }
    for (const role of ROLE_RULES) offers[ROLE_PREFERENCE[role]] = file[role]
    preferences.offerEach(offers, 0)
  }

  /**
   * Calls `changed` when the Fin settings the account holds for this host's owner changed, so every window reads them
   * again. Nothing is written: the file no longer mirrors them, and nothing in it is read back as an edit.
   */
  followAccount(changed: () => void): void {
    const preferences = this.#preferences
    if (!preferences) return
    const owner = preferences.owner
    const wanted = JSON.stringify(this.#synced())
    if (this.#lastSynced && owner === this.#lastSynced.owner && wanted === this.#lastSynced.values) return
    this.#lastSynced = { owner, values: wanted }
    changed()
  }

  /** The account's, once preferences are in use: never the file's, which may be another profile's. */
  #synced(): Synced {
    const preferences = this.#preferences
    if (!preferences) return this.#fileSynced()
    const onRunOut = preferences.value("limits.onRunOut")
    return {
      chosen: preferences.value("fins.chosen") ?? {},
      rules: preferences.value("fins.rules") ?? { rules: [] },
      ...roleTexts(Object.fromEntries(ROLE_RULES.map((role) => [role, preferences.value(ROLE_PREFERENCE[role])]))),
      ...(onRunOut && { onRunOut }),
    }
  }

  /** The synced settings as this file keeps them. */
  #fileSynced(): Synced {
    const { chosen, policy, onRunOut, moveOnLimit } = this.#read()
    const { rules, otherwise } = policy
    // A file from before the three-way choice that held work (`moveOnLimit: false`) reads as ask.
    const runOut = onRunOut ?? (moveOnLimit === false ? "ask" : undefined)
    return { chosen, rules: { rules, ...(otherwise && { otherwise }) }, ...roleTexts(policy), ...(runOut && { onRunOut: runOut }) }
  }

  /**
   * When a plan runs out mid-work (`RunOut`): the Settings › Models row's, on the desk or the web. Kept as chosen even
   * when it's the default, so an older build's question isn't asked again. `continue`, which an older web client may
   * still send, is ask. This preference grants no permission to move.
   */
  chooseRunOut(choice: RunOut): FinChoicesReading {
    const parsed: RunOut = RunOutSchema.parse(choice) === "wait" ? "wait" : "ask"
    if (this.#preferences) {
      const before = this.reading()
      const synced = this.#synced()
      if (before.onRunOut !== parsed || !before.onRunOutChosen || synced.onRunOut !== parsed) this.#preferences.change("limits.onRunOut", parsed)
      return this.reading()
    }
    const stored = this.#read()
    if (stored.onRunOut !== parsed) this.#write({ ...stored, onRunOut: parsed })
    return this.reading()
  }

  /**
   * At the host's start and whenever the account's settings change: `continue`, which builds from before 2026-12-03 act
   * on by moving work themselves, becomes `ask`. Written as an edit just after the one it replaces, never as the
   * person's own of now: a choice the account hasn't brought here yet, made later on another device, still wins. Builds
   * from before the three-way choice read `fins.moveOnLimit`, which every account that ran a build since 2026-12-03
   * already holds as false (hold the work); nothing here writes or reads it any more.
   */
  retireContinue(): void {
    const { onRunOut } = this.#synced()
    if (!movesOnByItself(onRunOut)) return
    const preferences = this.#preferences
    if (preferences) preferences.edit("limits.onRunOut", "ask", (preferences.editedAt?.("limits.onRunOut") ?? 0) + 1)
    else this.#write({ ...this.#read(), onRunOut: "ask" })
    hostLog("fins", "work is held at a limit from now on: Mako no longer moves it by itself", { was: "continue", now: "ask" })
  }

  /** Fins on `harness` run on `settings`, or with none, on what the person uses there. */
  choose(harness: string, settings: FinDefault | null): FinChoicesReading {
    HarnessSchema.parse(harness)
    const parsed = settings === null ? undefined : FinDefaultSchema.parse(settings)
    if (parsed && !parsed.model && !parsed.account) throw new Error("A Fins default names a model.")
    if (this.#preferences) {
      const before = this.#synced().chosen
      if (!same(before[harness], parsed)) {
        const chosen = { ...before }
        if (parsed) chosen[harness] = parsed
        else delete chosen[harness]
        this.#preferences.change("fins.chosen", Object.keys(chosen).length ? chosen : null)
      }
      return this.reading()
    }
    const stored = this.#read()
    if (!same(stored.chosen[harness], parsed)) {
      const chosen = { ...stored.chosen }
      if (parsed) chosen[harness] = parsed
      else delete chosen[harness]
      this.#write({ ...stored, chosen })
    }
    return this.reading()
  }

  /**
   * The person's rules for which work goes where, whole, as Settings › Models saved them: in their order, each id once,
   * and where the rest go. Their standing rules for each role are saved on their own (`saveRoleRules`) and kept here.
   */
  savePolicy(policy: FinPolicy): FinChoicesReading {
    const { rules, otherwise } = FinPolicySchema.parse(policy)
    const ids = new Set(rules.map((rule) => rule.id))
    if (ids.size !== rules.length) throw new Error("Each rule has an id of its own.")
    const roles = rules.flatMap((rule) => (rule.role ? [rule.role] : []))
    if (new Set(roles).size !== roles.length) throw new Error("A role has one rule at most.")
    for (const target of [...rules.map((rule) => rule.target), ...(otherwise ? [otherwise] : [])]) {
      HarnessSchema.parse(target.harness)
      if (target.settings && !target.settings.model) throw new Error("A rule's model is named, or left to what the person uses.")
    }
    if (this.#preferences) {
      const next = { rules, ...(otherwise && { otherwise }) }
      if (!same(this.#synced().rules, next)) this.#preferences.change("fins.rules", next.rules.length || next.otherwise ? next : null)
      return this.reading()
    }
    const stored = this.#read()
    const next = withoutEmpty({ ...stored.policy, rules, otherwise })
    if (!same(stored.policy, next)) this.#write({ ...stored, policy: next })
    return this.reading()
  }

  /** The person's standing rules for every agent of `role`, in their own words; empty is none. Nothing else changes. */
  saveRoleRules(role: RoleRules, text: string): FinChoicesReading {
    const field = ROLES.parse(role)
    const words = RoleRulesText.parse(text)
    if (this.#preferences) {
      if ((this.#synced()[field] ?? "") !== words) this.#preferences.change(ROLE_PREFERENCE[field], words || null)
      return this.reading()
    }
    const stored = this.#read()
    const next = withoutEmpty({ ...stored.policy, [field]: words })
    if (!same(stored.policy, next)) this.#write({ ...stored, policy: next })
    return this.reading()
  }

  /** The desktop captured this owner before editing. Older clients omit it. */
  forScope(scope: string | undefined): this {
    if (scope !== undefined && scope !== this.#preferences?.owner) throw new Error("The account changed.")
    return this
  }

  /** The person started or sent on `harness` with `settings`: what they use there now. */
  use(harness: string, settings: SessionSettings | undefined): void {
    if (!settings?.model || !HarnessSchema.safeParse(harness).success) return
    const stored = this.#read()
    if (same(stored.used[harness], settings)) return
    this.#write({ ...stored, used: { ...stored.used, [harness]: settings } })
  }

  #read(): Stored {
    let modified: number
    try {
      modified = statSync(this.#file).mtimeMs
    } catch {
      return this.#stored
    }
    if (modified === this.#readAt) return this.#stored
    try {
      const { chosen, used, policy, onRunOut, moveOnLimit, preferencesMirror, ...other } = StoredSchema.parse(JSON.parse(readFileSync(this.#file, "utf8")))
      const { rules, otherwise, forFins, forLeads, forApexes, ...policyOther } = policy
      this.#stored = {
        chosen: kept(chosen),
        used: kept(used),
        policy: withoutEmpty({ rules: rules.filter((rule) => rule !== undefined), otherwise, forFins, forLeads, forApexes }),
        ...(onRunOut && { onRunOut }),
        ...(moveOnLimit === false && { moveOnLimit }),
        ...(preferencesMirror !== undefined && { mirrored: preferencesMirror }),
        other,
        policyOther,
      }
    } catch {
      // A file this build can't read is replaced at the next choice; until then Fins run on what the person uses.
    }
    this.#readAt = modified
    return this.#stored
  }

  #write(next: Stored): void {
    this.#stored = next
    const { chosen, used, policy, onRunOut, moveOnLimit, mirrored, other, policyOther } = next
    publishFileSync(this.#file, `${JSON.stringify({ ...other, version: 1, chosen, used, policy: { ...policyOther, ...policy }, ...(onRunOut && { onRunOut }), ...(moveOnLimit === false && { moveOnLimit }), ...(mirrored !== undefined && { preferencesMirror: mirrored }) })}\n`)
    this.#readAt = statSync(this.#file).mtimeMs
  }
}

/** Settings › Models on every window and the web app's Macs: read, with how many Fins this device and the cloud run at once, and chosen. */
export function declareFinDefaultMethods(methods: MethodTable, store: FinDefaultsStore, capacity?: () => FinCapacityReading | undefined, cloud?: () => CloudFinLimits, desktop = false): void {
  methods.handle("mako:limit-approval", (scope: string, edit?: LimitApproval) => {
    if (!scope || !desktop || hostClient().startsWith(GATEWAY_CLIENT) || hostSocketCall()?.sessionProof) throw new Error("Choose automatic moves on this device.")
    return store.forScope(scope).limitApproval(edit)
  })

  const read = (reading: FinChoicesReading): FinChoicesReading => {
    const held = capacity?.()
    return { ...reading, ...(held && { capacity: held }), ...(cloud && { cloud: cloud() }) }
  }
  methods.handle("mako:fin-defaults", () => read(store.reading()))
  methods.handle("mako:fin-default-choose", (harness: string, settings: FinDefault | null, scope?: string) => read(store.forScope(scope).choose(harness, settings)))
  methods.handle("mako:fin-policy-save", (policy: FinPolicy, scope?: string) => read(store.forScope(scope).savePolicy(policy)))
  methods.handle("mako:fin-role-rules-save", (role: RoleRules, text: string, scope?: string) => read(store.forScope(scope).saveRoleRules(role, text)))
  methods.handle("mako:fin-on-run-out", (choice: RunOut, scope?: string) => read(store.forScope(scope).chooseRunOut(choice)))
}
