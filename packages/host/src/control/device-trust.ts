import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { z } from "zod"
import {
  CAPABILITY_WORDS, DEVICE_CAPABILITIES, DEVICE_TRUST_GRANTS_PATH, DEVICE_TRUST_KEYS_PATH, DEVICE_TRUST_PAIRINGS_PATH, DEVICE_TRUST_REVOKES_PATH,
  GrantSchema, PAIRING_MS, RUNNER_CERT_MOST_MS, STANDING_GRANT_MOST_MS, THREAD_GRANT_MOST_MS,
  carriedAuth, carry, deviceTrustPairingPath, keyEntryHash, newNonce, newRunnerSigner, pairingCode, pairingNonce, pairingRevealed, possessionProof, possessionProven,
  readKeyList, revokeSigned, signDeviceCall, signGrant, signKeyEntry, signRevoke, signRunnerCert, verifyDeviceCall,
  type CarriedAuth, type DeviceCallAuth, type DeviceCapability, type DeviceTrust, type DeviceTrustRefusal, type Grant, type KeyEntry, type KeyRecord,
  type NamedTrustKey, type NonceBook, type Pairing, type PlatformKey, type ProtectionMode, type RetiredKey, type RunnerCert, type TrustPostAnswer, type TrustSigner,
} from "@mako/protocol/device-trust"
import type { DeviceGrantPrompt } from "../contracts/desktop-channel.js"
import type { DeviceGrantAskView, DeviceGrantView, DevicePairingView, DeviceTrustAct, DeviceTrustActed, DeviceTrustView } from "../contracts/device-trust.js"
import type { JsonValue } from "../contracts/json.js"
import type { HostLogFields } from "../base/host-log.js"
import type { DeviceKey, DeviceKeys } from "./device-key.js"

/*
 * Device grants on this device (`@mako/protocol/device-trust`): every call a Thread elsewhere makes here is checked
 * against a grant this device signed, under the person's protection mode, before anything runs.
 *
 * - `off`: nothing is checked, as before grants.
 * - `observe` (this build's default): every call is checked and runs; one that would have been refused is written
 *   down with why, so turning `enforce` on later changes nothing the person relies on.
 * - `enforce`: a call without a valid grant is refused, said with its reason. A Thread's first use, with nothing else
 *   wrong, asks the person once, natively: allow it for this Thread (7 days), for its Apex and its Fins (30 days), or
 *   not. A Thread the person said no to isn't asked about again for a day; calls that arrive while one is asked wait on
 *   that one answer.
 *
 * It also keeps this device on the person's key list: the first device starts the list, a new one pairs with a code
 * shown here and typed on a trusted device; and it signs this device's grants, revocations and runners' certificates.
 *
 * Its key is hybrid, ECDSA P-256 and ML-DSA-65 (`device-key.ts`). A device whose key is P-256 alone, made before hybrid
 * keys, moves to a hybrid one as it next reads the list (`#upgrade`): it rotates to it on the list, signed by its old
 * key, then gives again, under the new key, each grant it gave under the old one, and revokes the old. A cloud that
 * doesn't take the rotation (one from before hybrid keys) leaves it on P-256, asked again at most hourly, as it was.
 */

const DAY_MS = 86_400_000
/** A Thread the person refused isn't asked about again for this long. */
const DENIED_MS = DAY_MS
/** How long a call waits on the person's answer, inside its own minute. */
const ASK_WAIT_MS = 45_000
/** An ask nobody answered stays answerable from Settings for this long. */
const ASK_KEPT_MS = 10 * 60_000
/** A pairing's code may be typed wrong this many times before the pairing ends. */
const PAIRING_TRIES = 3
/** A runner certificate is made again when this little of it is left. */
const RUNNER_RENEW_MS = 10 * 60_000
/** The refusals the person's answer settles: everything else about the call checked out. */
const ANSWERABLE_LIST: readonly DeviceTrustRefusal[] = ["grant-missing", "capability-missing", "grant-expired", "grant-revoked"]
const ANSWERABLE: ReadonlySet<DeviceTrustRefusal> = new Set(ANSWERABLE_LIST)
/** A rotation to a hybrid key the account refused is asked again after this long. */
const UPGRADE_AGAIN_MS = 3_600_000
/** The refusals this device's own record of a grant it gave settles: no grant that serves, or one its old key signed. */
const KEPT_SERVES: ReadonlySet<DeviceTrustRefusal> = new Set([...ANSWERABLE_LIST, "grant-invalid"])
/** What a prompt grants: everything but copying sign-ins, which is granted when a call needs it. */
const USUAL_CAPS: DeviceCapability[] = ["run", "files", "ports", "computer"]

export type TrustFacts = { env: string; account: string; device: string; name: string }

/** What this device reads and posts of its account's device trust (`CloudAccount.deviceTrust`). */
export interface TrustAccount {
  facts(): Promise<TrustFacts | undefined>
  read(): Promise<DeviceTrust | null>
  post(path: string, body: JsonValue, method?: "POST" | "DELETE"): Promise<TrustPostAnswer>
  /** The account's devices, for their names. */
  devices(): Promise<Array<{ id: string; name: string }>>
}

/** The native prompt, when a desktop is attached to answer it; undefined when none is, or it didn't answer. */
export type TrustPrompt = (prompt: DeviceGrantPrompt) => Promise<"thread" | "apex" | "deny" | "dismissed" | undefined>

export type DeviceTrustDeps = {
  userRoot: string
  keys: DeviceKeys
  account: TrustAccount
  /** The platform keys this build pins for a cloud (`pinnedPlatformKeys`). */
  platform(env: string): readonly PlatformKey[]
  /** The person's protection mode here, and its change. */
  mode(): Promise<ProtectionMode>
  setMode(mode: ProtectionMode): Promise<void>
  prompt?: TrustPrompt
  /** A development host's shorter grant life, for a proof that watches one expire (`MAKO_DEVICE_GRANT_MS`). */
  grantMs?: number
  /** A proof's host checks each call's request a second time, as a cloud replaying it would, and writes down how it went. */
  replayProof?: boolean
  /** Settings › Devices should read the view again. */
  changed?(): void
  log?(message: string, fields?: HostLogFields): void
  now?(): number
}

/** One call from elsewhere, as `RemoteControlHost` read it. */
export type TrustCheck = {
  /** How it came: `cloud:<cloud Thread>` from the account, `desktop:<device>` from another device. */
  via: string
  /** The caller's Thread as it names itself, its label, and what it carried (`CarriedAuth`): checked by what this device pins (`carriedAuth`). */
  thread: string
  label: string
  carried?: CarriedAuth
  action: string
  needs: DeviceCapability | undefined
  /** The call's digest (`callDigest`), worked out only when the mode checks it: a large call's takes a moment. */
  digest: () => Promise<string>
}

/** How a check went: run (granted, issued just now, unchecked, or would have been refused) or refused, and why. */
export type TrustOutcome =
  | { run: true; trust: "granted" | "issued" | "unchecked" | "would-refuse" | "free"; grant?: Grant; refusal?: DeviceTrustRefusal; why?: string }
  | { run: false; refusal: DeviceTrustRefusal; why: string; grant?: Grant }

const StateSchema = z.object({
  pin: z.object({ seq: z.number(), head: z.string() }).optional(),
  issued: z.array(GrantSchema).default([]),
  unpublished: z.array(z.string()).default([]),
  revoked: z.array(z.string()).default([]),
  /** Threads and Apexes refused here until `until`: the person said no (`denied`), or revoked their grant (`revoked`). */
  denied: z.array(z.object({ key: z.string(), until: z.number(), label: z.string().default(""), why: z.enum(["denied", "revoked"]).default("denied") })).default([]),
})
type State = z.infer<typeof StateSchema>

/** A nonce book kept across restarts: a request can't be replayed to a host that restarted inside its window. */
export class FileNonceBook implements NonceBook {
  readonly #path: string
  readonly #until = new Map<string, number>()
  #writing: Promise<void> = Promise.resolve()
  readonly #now: () => number

  constructor(path: string, now: () => number = Date.now) {
    this.#path = path
    this.#now = now
  }

  async open(): Promise<void> {
    const now = this.#now()
    const text = await readFile(this.#path, "utf8").catch(() => "")
    for (const line of text.split("\n")) {
      const [nonce, until] = line.split(" ")
      if (nonce && Number(until) > now) this.#until.set(nonce, Number(until))
    }
    // Written again with only what's still in its window.
    await mkdir(dirname(this.#path), { recursive: true })
    await writeFile(this.#path, [...this.#until].map(([nonce, until]) => `${nonce} ${until}\n`).join(""))
  }

  use(nonce: string, until: number): boolean {
    const now = this.#now()
    if (this.#until.has(nonce)) return false
    if (this.#until.size > 4096) for (const [each, end] of this.#until) if (end < now) this.#until.delete(each)
    this.#until.set(nonce, until)
    this.#writing = this.#writing.then(() => appendFile(this.#path, `${nonce} ${until}\n`)).catch(() => undefined)
    return true
  }
}

type Pending = { view: DeviceGrantAskView; scope: { thread: string; apex?: string; via: string; label: string }; needs: DeviceCapability; answered: Promise<"thread" | "apex" | "deny" | undefined>; answer: (answer: "thread" | "apex" | "deny" | undefined) => void; until: number }
type Joining = { id: string; nonce: string; key: KeyRecord; revealed: boolean; code?: string; by?: string; expires: number }
/** A pairing this device answered, and the key it answered with: the code covers that key, whatever this device holds by the time it's typed. */
type Answering = { id: string; nonce: string; tries: number; key: { spki: string; mldsa?: string } }
/** The person's acts that run a pairing: no rotation starts while one runs (`#upgrade`). */
const PAIRING_ACTS: ReadonlySet<DeviceTrustAct["kind"]> = new Set(["pair-start", "pair-answer", "pair-confirm"])

export class DeviceTrustHost {
  readonly #deps: DeviceTrustDeps
  readonly #statePath: string
  readonly nonces: FileNonceBook
  #state: State = StateSchema.parse({})
  #opened: Promise<void> | undefined
  #saving: Promise<void> = Promise.resolve()
  #trust: DeviceTrust | undefined
  #live: ReadonlyMap<string, KeyRecord> = new Map()
  /** Keys rotated out of the list: what each signed before its rotation still stands (`revokeSigned`). */
  #retired: ReadonlyMap<string, RetiredKey> = new Map()
  #listProblem: string | undefined
  #revision = -1
  #lastAsked = 0
  #refreshing: Promise<void> | undefined
  #again = false
  readonly #pending = new Map<string, Pending>()
  #joining: Joining | undefined
  readonly #answering = new Map<string, Answering>()
  #runner: { signer: TrustSigner; cert: RunnerCert } | undefined
  /** When this device last asked the account to take its hybrid key. */
  #upgradeAsked = Number.NEGATIVE_INFINITY
  /** A rotation to a hybrid key waits for a pairing to end: it goes on as the pairing does. */
  #upgradeWaits = false
  /** A rotation under way: a pairing act waits for it, so it answers with the key the list has. */
  #rotating: Promise<unknown> | undefined
  /** The person's pairing acts running now. */
  #pairingActs = 0

  constructor(deps: DeviceTrustDeps) {
    this.#deps = deps
    this.#statePath = join(deps.userRoot, "devices", "trust.json")
    this.nonces = new FileNonceBook(join(deps.userRoot, "devices", "nonces.log"), () => this.#now())
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  #log(message: string, fields?: HostLogFields): void {
    this.#deps.log?.(message, fields)
  }

  open(): Promise<void> {
    this.#opened ??= (async () => {
      const text = await readFile(this.#statePath, "utf8").catch(() => undefined)
      try {
        this.#state = StateSchema.parse(text === undefined ? {} : JSON.parse(text))
      } catch {
        this.#log("this device's trust record couldn't be read; it starts again from the account's")
      }
      await this.nonces.open()
    })()
    return this.#opened
  }

  #save(): Promise<void> {
    const state = JSON.stringify(this.#state)
    this.#saving = this.#saving.then(async () => {
      await mkdir(dirname(this.#statePath), { recursive: true })
      await writeFile(`${this.#statePath}.part`, state)
      await rename(`${this.#statePath}.part`, this.#statePath)
    }).catch((error: Error) => this.#log("this device's trust record wasn't written", { error: error.message }))
    return this.#saving
  }

  async #key(facts: TrustFacts): Promise<DeviceKey> {
    return this.#deps.keys.key(facts.device)
  }

  // ── The account's word ────────────────────────────────────────────────────────────────────────────────────────────

  /** The account said its trust changed: read it again when past what this device holds. */
  heard(revision?: number): void {
    if (revision !== undefined && revision <= this.#revision) return
    // Without the account's word, read again at most every few seconds, however many calls ask.
    if (revision === undefined && this.#now() - this.#lastAsked < 2_000) return
    this.#lastAsked = this.#now()
    void this.refresh().catch((error: Error) => this.#log("device trust wasn't read again", { error: error.message }))
  }

  /** Reads the account's device trust again, and does what it calls for here; one at a time, the last ask kept. */
  refresh(): Promise<void> {
    if (this.#refreshing) {
      this.#again = true
      return this.#refreshing
    }
    this.#refreshing = (async () => {
      try {
        do {
          this.#again = false
          await this.#refreshOnce()
        } while (this.#again)
      } finally {
        this.#refreshing = undefined
        this.#deps.changed?.()
      }
    })()
    return this.#refreshing
  }

  async #refreshOnce(): Promise<void> {
    await this.open()
    const facts = await this.#deps.account.facts()
    if (!facts) return
    const trust = await this.#deps.account.read()
    if (!trust) {
      this.#trust = undefined
      return
    }
    this.#trust = trust
    this.#revision = Math.max(this.#revision, trust.revision)
    let key = await this.#key(facts)
    if (!trust.keys.length) {
      // The person's first device on grants starts the list with its own key: hybrid, made so now if it was P-256.
      if (!key.mldsa) key = await this.#replaced(facts)
      const record = this.#record(facts, key)
      const genesis = await signKeyEntry({ env: facts.env, account: facts.account, seq: 0, prev: "", op: "genesis", key: record, at: this.#now() }, key)
      const posted = await this.#deps.account.post(DEVICE_TRUST_KEYS_PATH, genesis)
      this.#log(posted.ok ? "started the person's device key list" : "the account didn't take this device's key list", posted.ok ? { key: key.id } : { why: posted.why })
      if (posted.ok) this.#again = true
      return
    }
    const read = await readKeyList(trust.keys, { env: facts.env, account: facts.account, ...(this.#state.pin && { pin: this.#state.pin }) })
    if (!read.ok) {
      // Kept to the side: what this device read before stands, and the account's list isn't acted on.
      this.#listProblem = `The account's device list breaks at entry ${read.seq}: ${read.why}.`
      this.#log("the account's device key list doesn't verify; this device keeps what it read before", { seq: read.seq, why: read.why })
    } else {
      this.#listProblem = undefined
      this.#live = read.live
      this.#retired = read.retired
      this.#state.pin = { seq: read.seq, head: read.head }
      key = await this.#upgrade(facts, key)
    }
    for (const revoke of trust.revokes)
      if (revoke.device === facts.device && !this.#state.revoked.includes(revoke.grant) && (await revokeSigned(revoke, { env: facts.env, account: facts.account, live: this.#live, retired: this.#retired }))) {
        this.#revoked(revoke.grant)
        this.#log("a grant was revoked", { grant: revoke.grant, by: revoke.by })
      }
    // Grants given here while the account couldn't be reached go to it now.
    for (const id of this.#state.unpublished) {
      const grant = this.#state.issued.find((each) => each.id === id)
      if (!grant || (await this.#deps.account.post(DEVICE_TRUST_GRANTS_PATH, grant)).ok) this.#state.unpublished = this.#state.unpublished.filter((each) => each !== id)
    }
    this.#state.issued = this.#state.issued.filter((grant) => grant.expires > this.#now() - DAY_MS)
    this.#state.denied = this.#state.denied.filter((each) => each.until > this.#now())
    await this.#pairingSteps(key, trust.pairings)
    await this.#save()
  }

  #record(facts: TrustFacts, key: DeviceKey): KeyRecord {
    return { id: key.id, spki: key.spki, device: facts.device, name: facts.name.slice(0, 200), posture: key.posture, ...(key.mldsa && { mldsa: { spki: key.mldsa.spki, posture: key.mldsa.posture } }) }
  }

  /** A hybrid key in place of this device's P-256 one, where nothing on the list vouches for the old: made and kept here. */
  async #replaced(facts: TrustFacts): Promise<DeviceKey> {
    const next = (await this.#deps.keys.pending(facts.device)) ?? (await this.#deps.keys.fresh(facts.device))
    await next.commit()
    this.#log("this device's key is hybrid now (ECDSA P-256 and ML-DSA-65)", { key: next.key.id, listed: false })
    return next.key
  }

  /**
   * Moves this device from a P-256 key to a hybrid one, once it has read the list. Listed, it rotates on the list: the
   * entry signed by its old key, proven by both halves of the new, which is kept aside (`DeviceKeys.fresh`) until the
   * account takes it, so a stop in between goes on with the same key. Not listed (never paired, or taken off), nothing
   * vouches for the old key, and the new one simply takes its place. Joining or answering a pairing, it waits until the
   * pairing ends: the code both devices show covers this device's key.
   */
  async #upgrade(facts: TrustFacts, key: DeviceKey): Promise<DeviceKey> {
    if (key.mldsa) return key
    if (this.#pairing()) {
      this.#upgradeWaits = true
      return key
    }
    this.#upgradeWaits = false
    const rotating = this.#rotate(facts, key)
    this.#rotating = rotating
    try {
      return await rotating
    } finally {
      if (this.#rotating === rotating) this.#rotating = undefined
    }
  }

  /** Whether a pairing runs here: one this device is joining by, answered, or an act of the person's starting one. */
  #pairing(): boolean {
    const now = this.#now()
    return (this.#joining !== undefined && this.#joining.expires > now) || this.#answering.size > 0 || this.#pairingActs > 0
  }

  async #rotate(facts: TrustFacts, key: DeviceKey): Promise<DeviceKey> {
    const pending = await this.#deps.keys.pending(facts.device)
    if (pending && this.#live.has(pending.key.id)) {
      // The account took the rotation before this device kept its new key.
      await pending.commit()
      this.#log("this device's key is hybrid now (ECDSA P-256 and ML-DSA-65)", { key: pending.key.id, listed: true })
      await this.#reissue(facts, key, pending.key)
      return pending.key
    }
    if (!this.#live.has(key.id)) return this.#replaced(facts)
    const pin = this.#state.pin
    if (!pin || this.#now() - this.#upgradeAsked < UPGRADE_AGAIN_MS) return key
    this.#upgradeAsked = this.#now()
    const next = pending ?? (await this.#deps.keys.fresh(facts.device))
    const entry = await signKeyEntry({ env: facts.env, account: facts.account, seq: pin.seq + 1, prev: pin.head, op: "rotate", key: this.#record(facts, next.key), at: this.#now() }, key, next.key)
    const posted = await this.#deps.account.post(DEVICE_TRUST_KEYS_PATH, entry)
    if (!posted.ok) {
      this.#log("the account didn't take this device's hybrid key; it signs with its P-256 key and asks again later", { why: posted.why })
      return key
    }
    await next.commit()
    const old = this.#live.get(key.id)
    if (old) this.#retired = new Map([...this.#retired, [key.id, { key: old, at: entry.at }]])
    this.#live = new Map([...this.#live].filter(([id]) => id !== key.id).concat([[next.key.id, entry.key]]))
    this.#state.pin = { seq: entry.seq, head: await keyEntryHash(entry) }
    this.#log("this device's key is hybrid now (ECDSA P-256 and ML-DSA-65)", { key: next.key.id, listed: true, from: key.id })
    await this.#reissue(facts, key, next.key)
    this.#again = true
    return next.key
  }

  /**
   * Each grant this device gave under its old key, standing, given again under its new one for the rest of its life
   * (`renews`), and the old one revoked, so callers carry the one that checks. A call that still carries an old one is
   * served by this device's own record of the new (`check`).
   */
  async #reissue(facts: TrustFacts, old: DeviceKey, next: DeviceKey): Promise<void> {
    const now = this.#now()
    for (const grant of this.#state.issued.filter((each) => each.key === old.id && each.expires > now && !this.#state.revoked.includes(each.id))) {
      const renewed = await signGrant({ id: randomUUID(), env: facts.env, account: facts.account, device: facts.device, scope: grant.scope, caps: grant.caps, at: now, expires: grant.expires, renews: grant.id }, next)
      this.#state.issued.push(renewed)
      this.#state.unpublished.push(renewed.id)
      await this.#publish(renewed)
      // Revoked as this device's own word, never as the person's: its Thread isn't refused for it.
      this.#state.revoked.push(grant.id)
      const revoke = await signRevoke({ id: randomUUID(), env: facts.env, account: facts.account, device: facts.device, grant: grant.id, at: now }, next)
      await this.#deps.account.post(DEVICE_TRUST_REVOKES_PATH, revoke).catch(() => undefined)
    }
    await this.#save()
  }

  // ── Calls from elsewhere ──────────────────────────────────────────────────────────────────────────────────────────

  /**
   * One call from elsewhere, checked under the protection mode. The switch and the Thread's access were held before;
   * this is the grant. Only a call whose one fault is that no grant covers it asks the person, and only in `enforce`.
   */
  async check(call: TrustCheck): Promise<TrustOutcome> {
    const mode = await this.#deps.mode()
    if (mode === "off") return { run: true, trust: "unchecked" }
    await this.open()
    const facts = await this.#deps.account.facts()
    if (!facts) {
      const why = "This device isn't signed in to Mako, so it can't check the call's grant."
      return mode === "enforce" ? { run: false, refusal: "auth-missing", why } : { run: true, trust: "would-refuse", refusal: "auth-missing", why }
    }
    const key = await this.#key(facts)
    const digest = await call.digest()
    const platform = this.#deps.platform(facts.env)
    const auth = carriedAuth(call.carried ?? {}, platform)
    const verdict = await verifyDeviceCall(auth, {
      env: facts.env,
      account: facts.account,
      device: facts.device,
      own: this.#ownKey(key),
      platform,
      live: this.#live,
      revoked: (grant) => this.#state.revoked.includes(grant),
      nonces: this.nonces,
      now: this.#now(),
    }, { action: call.action, digest, needs: call.needs, ...(call.via.startsWith("desktop:") && { thread: call.thread }) })
    if (this.#deps.replayProof && auth) void this.#replayCheck(auth, { env: facts.env, account: facts.account, device: facts.device, own: this.#ownKey(key) }, { action: call.action, digest, needs: call.needs })
    if (verdict.ok) return { run: true, trust: verdict.grant ? "granted" : "free", ...(verdict.grant && { grant: verdict.grant }) }
    if (mode === "observe") return { run: true, trust: "would-refuse", refusal: verdict.refusal, why: verdict.why, ...(verdict.grant && { grant: verdict.grant }) }
    // No grant that serves (none, one too narrow, one expired or revoked) is the one fault the person can answer.
    if (KEPT_SERVES.has(verdict.refusal) && call.needs) {
      const scope = { thread: verdict.thread ?? call.thread, ...(verdict.apex && { apex: verdict.apex }), via: call.via, label: call.label }
      // A grant this device gave that its caller doesn't carry yet (the account hasn't taken it, the caller reads its
      // grants again behind its calls, or carries the one this device's old key signed before it became hybrid): this
      // device's own record of it serves, its runner and request checked all the same.
      const kept = this.#issuedFor(scope, call.needs)
      if (kept) return { run: true, trust: "granted", grant: kept }
    }
    if (ANSWERABLE.has(verdict.refusal) && call.needs) {
      const scope = { thread: verdict.thread ?? call.thread, ...(verdict.apex && { apex: verdict.apex }), via: call.via, label: call.label }
      const held = this.#denied(scope)
      if (held?.why === "revoked") return { run: false, refusal: "grant-revoked", why: `The person revoked ${call.label}'s grant on ${facts.name}. It's asked about again only once they allow it again there, in Settings › Devices.` }
      if (held) return { run: false, refusal: "denied", why: `The person said no to ${call.label} on ${facts.name}. They can allow it again there, in Settings › Devices.` }
      const answer = await this.#ask(scope, call, facts)
      if (answer === "deny") return { run: false, refusal: "denied", why: `The person didn't allow ${call.label} to use this device.` }
      if (answer === undefined) return { run: false, refusal: verdict.refusal, why: `${verdict.why} The person was asked on ${facts.name} and hasn't answered yet: try again once they have.` }
      const grant = await this.#issue(facts, key, scope, answer, call.needs, verdict.grant)
      return { run: true, trust: "issued", grant }
    }
    return { run: false, refusal: verdict.refusal, why: verdict.why, ...(verdict.grant && { grant: verdict.grant }) }
  }

  /** This device's key as a verifier reads it: both halves of a hybrid one. */
  #ownKey(key: DeviceKey): NamedTrustKey {
    return { id: key.id, spki: key.spki, ...(key.mldsa && { mldsa: { spki: key.mldsa.spki } }) }
  }

  #denied(scope: { thread: string; apex?: string }): State["denied"][number] | undefined {
    const now = this.#now()
    return this.#state.denied.find((each) => each.until > now && (each.key === `thread:${scope.thread}` || (scope.apex !== undefined && each.key === `apex:${scope.apex}`)))
  }

  #issuedFor(scope: { thread: string; apex?: string }, needs: DeviceCapability): Grant | undefined {
    const now = this.#now()
    return this.#state.issued.find((grant) => grant.expires > now && !this.#state.revoked.includes(grant.id) && grant.caps.includes(needs)
      && (grant.scope.kind === "thread" ? grant.scope.thread === scope.thread : grant.scope.apex === scope.apex))
  }

  /** A grant of this device's revoked: its Thread or Apex isn't asked about again until the person allows it again. */
  #revoked(grant: string): void {
    if (!this.#state.revoked.includes(grant)) this.#state.revoked.push(grant)
    const issued = this.#state.issued.find((each) => each.id === grant)
    if (!issued) return
    const key = issued.scope.kind === "thread" ? `thread:${issued.scope.thread}` : `apex:${issued.scope.apex}`
    this.#state.denied = [...this.#state.denied.filter((each) => each.key !== key), { key, until: issued.expires, label: issued.scope.label, why: "revoked" }]
  }

  /** A proof's second look at a request it just took, as a replay would come: written down beside the audit. */
  async #replayCheck(auth: DeviceCallAuth, who: { env: string; account: string; device: string; own: NamedTrustKey }, facts: { action: string; digest: string; needs: DeviceCapability | undefined }): Promise<void> {
    const again = await verifyDeviceCall(auth, { ...who, platform: this.#deps.platform(who.env), live: this.#live, revoked: (grant) => this.#state.revoked.includes(grant), nonces: this.nonces, now: this.#now() }, facts)
    const line = JSON.stringify({ at: new Date(this.#now()).toISOString(), action: facts.action, nonce: auth.req.nonce, outcome: again.ok ? "taken" : again.refusal })
    await appendFile(join(this.#deps.userRoot, "devices", "replay-checks.jsonl"), `${line}\n`).catch(() => undefined)
  }

  /** Asks the person once for this Thread: natively when a desktop can, and in Settings › Devices either way. */
  async #ask(scope: Pending["scope"], call: TrustCheck, facts: TrustFacts): Promise<"thread" | "apex" | "deny" | undefined> {
    const key = `${scope.via}:${scope.thread}`
    const held = this.#pending.get(key)
    // The call waits inside its own minute; the ask stays answerable from Settings after it.
    const within = (answered: Promise<"thread" | "apex" | "deny" | undefined>) => Promise.race([answered, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ASK_WAIT_MS).unref())])
    if (held && held.until > this.#now()) return within(held.answered)
    const place = call.via.startsWith("cloud:") ? "the cloud" : await this.#nameOf(call.via.slice(call.via.indexOf(":") + 1))
    let answer!: Pending["answer"]
    const answered = new Promise<"thread" | "apex" | "deny" | undefined>((resolve) => {
      answer = resolve
    })
    const view: DeviceGrantAskView = {
      id: randomUUID(),
      label: call.label,
      from: call.via.startsWith("cloud:") ? "cloud" : "device",
      place,
      needs: CAPABILITY_WORDS[call.needs ?? "computer"],
      ...(scope.apex && { apex: scope.apex }),
      verified: call.via.startsWith("desktop:"),
      at: this.#now(),
    }
    const pending: Pending = { view, scope, needs: call.needs ?? "computer", answered, answer, until: this.#now() + ASK_KEPT_MS }
    this.#pending.set(key, pending)
    this.#deps.changed?.()
    this.#log("asking the person about a Thread elsewhere", { from: view.from, thread: scope.thread, apex: scope.apex })
    const prompt = this.#deps.prompt?.({ device: facts.name, label: call.label, from: view.from, place, needs: view.needs, ...(scope.apex && { apex: scope.apex }), verified: view.verified })
    void prompt?.then((said) => {
      if (said === "thread" || said === "apex" || said === "deny") void this.#answer(view.id, said)
    }, () => undefined)
    return within(answered)
  }

  async #nameOf(device: string): Promise<string> {
    const named = (await this.#deps.account.devices().catch(() => [])).find((each) => each.id === device)
    return named?.name ?? "another of your devices"
  }

  /** The person's answer to an ask, from the native prompt or Settings: a grant made, or a no kept for a day. */
  async #answer(id: string, answer: "thread" | "apex" | "deny"): Promise<string | undefined> {
    const entry = [...this.#pending.entries()].find(([, each]) => each.view.id === id)
    if (!entry) return "That ask isn't waiting any more."
    const [key, pending] = entry
    this.#pending.delete(key)
    const facts = await this.#deps.account.facts()
    if (answer === "deny") {
      this.#state.denied.push({ key: `thread:${pending.scope.thread}`, until: this.#now() + DENIED_MS, label: pending.scope.label, why: "denied" })
      await this.#save()
    } else if (facts && !(answer === "apex" && !pending.scope.apex)) {
      // Made here too, so an answer given after the call stopped waiting still stands for the next call.
      const grant = await this.#issue(facts, await this.#key(facts), pending.scope, answer, pending.needs)
      pending.answer(answer)
      this.#deps.changed?.()
      return grant ? undefined : "The grant wasn't made."
    }
    pending.answer(answer)
    this.#deps.changed?.()
    return undefined
  }

  /** A grant signed here, kept, and given to the account so its callers carry it; one made for this scope just now is reused. */
  async #issue(facts: TrustFacts, key: DeviceKey, scope: Pending["scope"], answer: "thread" | "apex", needs: DeviceCapability, renews?: Grant): Promise<Grant> {
    const now = this.#now()
    const standing = answer === "apex" && scope.apex !== undefined
    const caps = needs === "sign-ins" || renews?.caps.includes("sign-ins") ? [...DEVICE_CAPABILITIES] : USUAL_CAPS
    const made = this.#state.issued.find((grant) => grant.expires > now && !this.#state.revoked.includes(grant.id) && grant.at > now - 60_000
      && (standing ? grant.scope.kind === "apex" && grant.scope.apex === scope.apex : grant.scope.kind === "thread" && grant.scope.thread === scope.thread)
      && caps.every((cap) => grant.caps.includes(cap)))
    if (made) return made
    const grant = await signGrant({
      id: randomUUID(),
      env: facts.env,
      account: facts.account,
      device: facts.device,
      scope: standing ? { kind: "apex", apex: scope.apex!, label: scope.label } : { kind: "thread", thread: scope.thread, label: scope.label },
      caps,
      at: now,
      expires: now + Math.min(this.#deps.grantMs ?? Infinity, standing ? STANDING_GRANT_MOST_MS : THREAD_GRANT_MOST_MS),
      ...(renews && renews.device === facts.device && { renews: renews.id }),
    }, key)
    this.#state.issued.push(grant)
    this.#state.unpublished.push(grant.id)
    await this.#publish(grant)
    this.#log("granted a Thread elsewhere use of this device", { grant: grant.id, scope: grant.scope.kind, expires: new Date(grant.expires).toISOString() })
    return grant
  }

  async #publish(grant: Grant): Promise<void> {
    try {
      const posted = await this.#deps.account.post(DEVICE_TRUST_GRANTS_PATH, grant)
      if (posted.ok) this.#state.unpublished = this.#state.unpublished.filter((each) => each !== grant.id)
      else this.#log("the account didn't take a grant; it's sent again later", { grant: grant.id, why: posted.why })
    } catch (error) {
      this.#log("a grant wasn't sent to the account; it's sent again later", { grant: grant.id, error: String(error) })
    }
    await this.#save()
  }

  // ── Calling another device ────────────────────────────────────────────────────────────────────────────────────────

  /**
   * What this device's call to `target` carries: the grant `target` gave the calling Thread (or its Apex), a runner
   * certificate this device's key signed, and the request signed by that runner, under the name the call carries it by
   * (`CarriedAuth`: `hybrid` once this device's key is). Undefined while signed out.
   */
  async callerAuth(target: string, call: { thread: string; apex?: string; action: string; digest: string }): Promise<CarriedAuth | undefined> {
    const facts = await this.#deps.account.facts()
    if (!facts) return undefined
    if (!this.#trust) await this.refresh().catch(() => undefined)
    const runner = await this.#ownRunner(facts)
    const now = this.#now()
    const revoked = new Set(this.#trust?.revokes.map((revoke) => revoke.grant))
    const grant = (this.#trust?.grants ?? [])
      .filter((each) => each.device === target && each.expires > now && !revoked.has(each.id)
        && (each.scope.kind === "thread" ? each.scope.thread === call.thread : each.scope.apex === call.apex || each.scope.apex === call.thread))
      .sort((left, right) => (left.scope.kind === right.scope.kind ? right.expires - left.expires : left.scope.kind === "thread" ? -1 : 1))[0]
    // None: the target may have just granted it, so the account's grants are read again for the next call.
    if (!grant) this.heard()
    return carry(await signDeviceCall({ cert: runner.cert, ...(grant && { grant }), req: { device: target, thread: call.thread, ...(call.apex && { apex: call.apex }), action: call.action, digest: call.digest, nonce: newNonce(), at: now } }, runner.signer))
  }

  /** This device's runner and its certificate, an hour at most: hybrid when its key is, as a hybrid key certifies no other. */
  async #ownRunner(facts: TrustFacts): Promise<{ signer: TrustSigner; cert: RunnerCert }> {
    const now = this.#now()
    const key = await this.#key(facts)
    if (this.#runner && this.#runner.cert.expires - now > RUNNER_RENEW_MS && this.#runner.cert.account === facts.account && this.#runner.cert.issuer.key === key.id) return this.#runner
    const signer = await newRunnerSigner(key.mldsa !== undefined)
    const cert = await signRunnerCert({ env: facts.env, account: facts.account, issuer: { kind: "device", key: key.id, device: facts.device }, runner: signer.spki, ...(signer.mldsa && { runnerMldsa: signer.mldsa.spki }), at: now, expires: now + RUNNER_CERT_MOST_MS }, key)
    this.#runner = { signer, cert }
    return this.#runner
  }

  // ── Pairing ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async #pairingSteps(key: DeviceKey, pairings: readonly Pairing[]): Promise<void> {
    const joining = this.#joining
    if (joining) {
      const pairing = pairings.find((each) => each.id === joining.id)
      if (this.#live.has(key.id)) {
        this.#log("this device is on the person's device list now")
        this.#joining = undefined
      } else if (!pairing || pairing.expires < this.#now()) this.#joining = undefined
      else if (pairing.answer && !joining.revealed) {
        // Its key must be one the list has live, or one its device rotated out since it answered: the code the person
        // types covers it, and the entry that adds this device is signed by that device's key on the list.
        const by = this.#live.get(pairing.answer.by) ?? this.#rotatedOut(pairing.answer.by)
        if (by && by.spki === pairing.answer.spki && by.mldsa?.spki === pairing.answer.mldsa) {
          const posted = await this.#deps.account.post(deviceTrustPairingPath(joining.id, "reveal"), { nonce: joining.nonce })
          if (posted.ok) {
            joining.revealed = true
            joining.by = by.name
            joining.code = await pairingCode({ newSpki: key.spki, newMldsa: key.mldsa?.spki, trustedSpki: by.spki, trustedMldsa: by.mldsa?.spki, newNonce: joining.nonce, trustedNonce: pairing.answer.nonce })
          }
        }
      }
    }
    for (const [id] of this.#answering) if (!pairings.some((each) => each.id === id && each.expires > this.#now())) this.#answering.delete(id)
    // The pairing over, a rotation that waited for it goes on.
    if (this.#upgradeWaits && !this.#pairing()) this.#again = true
  }

  /** A key rotated out whose device still has one on the list. */
  #rotatedOut(id: string): KeyRecord | undefined {
    const retired = this.#retired.get(id)?.key
    return retired && [...this.#live.values()].some((each) => each.device === retired.device) ? retired : undefined
  }

  async #pairStart(facts: TrustFacts, key: DeviceKey): Promise<string | undefined> {
    if (this.#live.has(key.id)) return "This device is on your device list already."
    const record = this.#record(facts, key)
    const { nonce, commit } = await pairingNonce()
    const id = randomUUID()
    const posted = await this.#deps.account.post(DEVICE_TRUST_PAIRINGS_PATH, { id, key: record, proof: await possessionProof(facts.env, facts.account, record, key), commit })
    if (!posted.ok) return posted.why
    this.#joining = { id, nonce, key: record, revealed: false, expires: this.#now() + PAIRING_MS }
    return undefined
  }

  async #pairAnswer(facts: TrustFacts, key: DeviceKey, id: string): Promise<string | undefined> {
    if (!this.#live.has(key.id)) return "Only a device on your device list lets another join it."
    const { nonce } = await pairingNonce()
    const posted = await this.#deps.account.post(deviceTrustPairingPath(id, "answer"), { by: key.id, spki: key.spki, ...(key.mldsa && { mldsa: key.mldsa.spki }), nonce, name: facts.name.slice(0, 200) })
    if (!posted.ok) return posted.why
    this.#answering.set(id, { id, nonce, tries: 0, key: { spki: key.spki, ...(key.mldsa && { mldsa: key.mldsa.spki }) } })
    return undefined
  }

  /** The code typed here matches the one the joining device shows: its key goes on the list, signed by this one. */
  async #pairConfirm(facts: TrustFacts, key: DeviceKey, id: string, code: string): Promise<string | undefined> {
    const answering = this.#answering.get(id)
    const pairing = this.#trust?.pairings.find((each) => each.id === id)
    if (!answering || !pairing) return "That pairing isn't waiting any more: start it again on the other device."
    if (!pairing.reveal || !(await pairingRevealed(pairing.commit, pairing.reveal.nonce))) return "The other device hasn't shown its code yet."
    if (!(await possessionProven(facts.env, facts.account, pairing.key, pairing.proof))) return "The other device's key didn't prove itself: start again there."
    if (key.mldsa && !pairing.key.mldsa) return "The other device's Mako is from before hybrid device keys: update it, then pair it."
    // Of the key this device answered with: the one the joining device's code covers, should this one have rotated since.
    const expected = await pairingCode({ newSpki: pairing.key.spki, newMldsa: pairing.key.mldsa?.spki, trustedSpki: answering.key.spki, trustedMldsa: answering.key.mldsa, newNonce: pairing.reveal.nonce, trustedNonce: answering.nonce })
    if (expected !== code) {
      answering.tries += 1
      if (answering.tries >= PAIRING_TRIES) {
        this.#answering.delete(id)
        await this.#deps.account.post(deviceTrustPairingPath(id), {}, "DELETE").catch(() => undefined)
        return "That code didn't match three times, so the pairing ended. Start it again on the other device."
      }
      return "That code doesn't match the one on the other device. Check it and type it again."
    }
    // A device that lost its key comes back under a new one: its old one goes first, signed by this device.
    const entries: KeyEntry[] = []
    let seq = this.#state.pin?.seq ?? -1
    let prev = this.#state.pin?.head ?? ""
    for (const old of [...this.#live.values()].filter((each) => each.device === pairing.key.device)) {
      const remove = await signKeyEntry({ env: facts.env, account: facts.account, seq: seq + 1, prev, op: "remove", key: old, at: this.#now() }, key)
      entries.push(remove)
      seq += 1
      prev = await keyEntryHash(remove)
    }
    const add = await signKeyEntry({ env: facts.env, account: facts.account, seq: seq + 1, prev, op: "add", key: pairing.key, at: this.#now() }, key)
    entries.push({ ...add, proof: pairing.proof })
    for (const entry of entries) {
      const posted = await this.#deps.account.post(DEVICE_TRUST_KEYS_PATH, entry)
      if (!posted.ok) return posted.why
    }
    this.#answering.delete(id)
    return undefined
  }

  // ── Settings ──────────────────────────────────────────────────────────────────────────────────────────────────────

  async view(): Promise<DeviceTrustView> {
    await this.open()
    const mode = await this.#deps.mode()
    const facts = await this.#deps.account.facts()
    const empty: DeviceTrustView = { available: false, mode, devices: [], asks: [], refused: [], pairings: [] }
    if (!facts) return empty
    if (!this.#trust) await this.refresh().catch(() => undefined)
    const trust = this.#trust
    if (!trust) return empty
    const key = await this.#key(facts)
    const now = this.#now()
    const revoked = new Set([...trust.revokes.map((revoke) => revoke.grant), ...this.#state.revoked])
    const named = new Map((await this.#deps.account.devices().catch(() => [])).map((device) => [device.id, device.name]))
    const listed = [...this.#live.values()]
    const grants = new Map<string, Grant>()
    for (const grant of [...trust.grants, ...this.#state.issued]) grants.set(grant.id, grant)
    const ids = new Set<string>([facts.device, ...named.keys(), ...listed.map((each) => each.device)])
    const devices = [...ids].map((id) => {
      const record = listed.find((each) => each.device === id)
      const own: DeviceGrantView[] = [...grants.values()].filter((grant) => grant.device === id && grant.expires > now - DAY_MS && record?.id === grant.key).map((grant) => ({
        id: grant.id,
        device: id,
        scope: grant.scope.kind,
        label: grant.scope.label,
        caps: grant.caps,
        at: grant.at,
        expires: grant.expires,
        revoked: revoked.has(grant.id),
        mine: id === facts.device,
      })).sort((left, right) => right.at - left.at)
      return { id, name: id === facts.device ? facts.name : (named.get(id) ?? record?.name ?? "A device"), listed: !!record, ...(record && { posture: record.posture }), ...(record?.mldsa && { quantum: record.mldsa.posture }), you: id === facts.device, grants: own }
    }).sort((left, right) => Number(right.you) - Number(left.you) || left.name.localeCompare(right.name))
    const pairings: DevicePairingView[] = []
    if (this.#joining) pairings.push({ id: this.#joining.id, role: "joining", ...(this.#joining.code && { code: this.#joining.code }), ...(this.#joining.by && { by: this.#joining.by }), expires: this.#joining.expires })
    if (this.#live.has(key.id))
      for (const pairing of trust.pairings)
        if (pairing.key.device !== facts.device && pairing.expires > now && (!pairing.answer || this.#answering.has(pairing.id)))
          pairings.push({ id: pairing.id, role: "trusted", name: pairing.key.name, answered: this.#answering.has(pairing.id), ready: !!pairing.reveal, tries: this.#answering.get(pairing.id)?.tries ?? 0, expires: pairing.expires })
    for (const [each, pending] of this.#pending) if (pending.until < now) this.#pending.delete(each)
    return {
      available: true,
      mode,
      key: { id: key.id, posture: key.posture, ...(key.mldsa && { quantum: key.mldsa.posture }), listed: this.#live.has(key.id) },
      ...(this.#listProblem && { listProblem: this.#listProblem }),
      devices,
      asks: [...this.#pending.values()].map((pending) => pending.view),
      refused: this.#state.denied.filter((each) => each.until > now).map((each) => ({ key: each.key, label: each.label, why: each.why, until: each.until })),
      pairings,
    }
  }

  /** One of the person's changes from this device's own windows. */
  async act(act: DeviceTrustAct): Promise<DeviceTrustActed> {
    const pairing = PAIRING_ACTS.has(act.kind)
    if (pairing) {
      this.#pairingActs += 1
      // A rotation under way finishes first, so the pairing names the key the list has.
      await this.#rotating?.catch(() => undefined)
    }
    const error = await this.#act(act).catch((failure: Error) => failure.message).finally(() => {
      if (pairing) this.#pairingActs -= 1
    })
    if (act.kind !== "answer" && act.kind !== "mode") await this.refresh().catch(() => undefined)
    return { view: await this.view(), ...(error && { error }) }
  }

  async #act(act: DeviceTrustAct): Promise<string | undefined> {
    if (act.kind === "mode") {
      await this.#deps.setMode(act.mode)
      this.#log("protection mode set", { mode: act.mode })
      return undefined
    }
    if (act.kind === "answer") return this.#answer(act.ask, act.answer)
    if (act.kind === "refresh") return undefined
    if (act.kind === "allow-again") {
      this.#state.denied = this.#state.denied.filter((each) => each.key !== act.key)
      await this.#save()
      return undefined
    }
    const facts = await this.#deps.account.facts()
    if (!facts) return "Sign this device in to Mako first."
    const key = await this.#key(facts)
    switch (act.kind) {
      case "revoke": {
        const grant = [...(this.#trust?.grants ?? []), ...this.#state.issued].find((each) => each.id === act.grant)
        if (!grant) return "No such grant."
        if (grant.device === facts.device && !this.#state.revoked.includes(grant.id)) {
          this.#revoked(grant.id)
          await this.#save()
        } else if (!this.#live.has(key.id)) return "Only a device on your device list revokes another's grants: pair this one first."
        const revoke = await signRevoke({ id: randomUUID(), env: facts.env, account: facts.account, device: grant.device, grant: grant.id, at: this.#now() }, key)
        const posted = await this.#deps.account.post(DEVICE_TRUST_REVOKES_PATH, revoke)
        this.#log("revoked a grant", { grant: grant.id, device: grant.device, sent: posted.ok })
        return posted.ok || grant.device === facts.device ? undefined : posted.why
      }
      case "renew": {
        const grant = [...(this.#trust?.grants ?? []), ...this.#state.issued].find((each) => each.id === act.grant)
        if (!grant || grant.device !== facts.device) return "Only the device a grant is for renews it."
        if (grant.scope.kind !== "apex") return "A Thread's grant isn't renewed: its Thread asks again."
        const renewed = await this.#issue(facts, key, { thread: "", apex: grant.scope.apex, via: "", label: grant.scope.label }, "apex", grant.caps.includes("sign-ins") ? "sign-ins" : "run", grant)
        return renewed ? undefined : "It wasn't renewed."
      }
      case "pair-start":
        return this.#pairStart(facts, key)
      case "pair-answer":
        return this.#pairAnswer(facts, key, act.pairing)
      case "pair-confirm":
        return this.#pairConfirm(facts, key, act.pairing, act.code)
      case "pair-cancel":
        if (this.#joining?.id === act.pairing) this.#joining = undefined
        this.#answering.delete(act.pairing)
        await this.#deps.account.post(deviceTrustPairingPath(act.pairing), {}, "DELETE").catch(() => undefined)
        return undefined
      case "remove-key": {
        const record = [...this.#live.values()].find((each) => each.device === act.device)
        if (!record) return "That device isn't on your device list."
        if (!this.#live.has(key.id)) return "Only a device on your device list takes another off it."
        const pin = this.#state.pin
        if (!pin) return "This device hasn't read the list yet."
        const entry = await signKeyEntry({ env: facts.env, account: facts.account, seq: pin.seq + 1, prev: pin.head, op: "remove", key: record, at: this.#now() }, key)
        const posted = await this.#deps.account.post(DEVICE_TRUST_KEYS_PATH, entry)
        return posted.ok ? undefined : posted.why
      }
    }
  }
}
