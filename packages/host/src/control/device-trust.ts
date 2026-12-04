import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { z } from "zod"
import {
  CAPABILITY_WORDS, DEVICE_CAPABILITIES, DEVICE_TRUST_GRANTS_PATH, DEVICE_TRUST_KEYS_PATH, DEVICE_TRUST_PAIRINGS_PATH, DEVICE_TRUST_REVOKES_PATH,
  GrantSchema, PAIRING_MS, RUNNER_CERT_MOST_MS, STANDING_GRANT_MOST_MS, THREAD_GRANT_MOST_MS,
  deviceTrustPairingPath, keyEntryHash, newKeyPair, newNonce, pairingCode, pairingNonce, pairingRevealed, possession, readKeyList, revokeSigned,
  signDeviceCall, signGrant, signKeyEntry, signRevoke, signRunnerCert, softwareSigner, verifyDeviceCall, verifySignature,
  type DeviceCallAuth, type DeviceCapability, type DeviceTrust, type DeviceTrustRefusal, type Grant, type KeyEntry, type KeyRecord,
  type NonceBook, type Pairing, type ProtectionMode, type RunnerCert, type TrustPostAnswer, type TrustSigner,
} from "@mako/protocol/device-trust"
import type { DeviceGrantPrompt } from "../contracts/desktop-channel.js"
import type { DeviceAskAnswer, DeviceCallAskView, DeviceGrantAskView, DeviceGrantView, DevicePairingView, DeviceTrustAct, DeviceTrustActed, DeviceTrustView } from "../contracts/device-trust.js"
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
 * Apart from grants, a Thread below full access asks before each call that acts here (`approve`): its card shows the
 * exact call and the agent's reason, and the person allows that one call, this Thread (as long as a Thread's grant
 * lasts), every call from elsewhere from now on (the device's `actAlways`, off until they choose it), or none. A call
 * nobody answered in time is said to wait, and its ask stays answerable: allowed once, the same call goes ahead when its
 * Thread makes it again.
 *
 * It also keeps this device on the person's key list: the first device starts the list, a new one pairs with a code
 * shown here and typed on a trusted device; and it signs this device's grants, revocations and runners' certificates.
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
const ANSWERABLE: ReadonlySet<DeviceTrustRefusal> = new Set(["grant-missing", "capability-missing", "grant-expired", "grant-revoked"])
/** A call allowed once after it stopped waiting goes ahead when its Thread makes it again within this long. */
const ONCE_KEPT_MS = ASK_KEPT_MS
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
  platform(env: string): readonly string[]
  /** The person's protection mode here, and its change. */
  mode(): Promise<ProtectionMode>
  setMode(mode: ProtectionMode): Promise<void>
  /** Whether a Thread elsewhere below full access acts here without asking each call (the person's Always), and its change. */
  actsAlways(): Promise<boolean>
  setActAlways(on: boolean): Promise<void>
  prompt?: TrustPrompt
  /** A development host's shorter grant life, for a proof that watches one expire (`MAKO_DEVICE_GRANT_MS`). */
  grantMs?: number
  /** A test's or a proof's shorter wait for the person's answer, to watch a call stop waiting. */
  askWaitMs?: number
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
  /** The caller's Thread as it names itself, its label, and what it carried (`DeviceCallAuth`). */
  thread: string
  label: string
  auth?: DeviceCallAuth
  action: string
  needs: DeviceCapability | undefined
  /** The call's digest (`callDigest`), worked out only when the mode checks it: a large call's takes a moment. */
  digest: () => Promise<string>
  /**
   * The person answers this very call (`approve`, a Thread below full access acting): a grant it lacks isn't asked
   * about, since their answer to the call is that answer. Everything else about the call is checked as ever, first.
   */
  perCall?: boolean
}

/** One call of a Thread below full access that acts here, as its card shows it (`approve`). */
export type ApprovalCall = {
  via: string
  thread: string
  label: string
  apex?: string
  needs: DeviceCapability
  call: DeviceCallAskView
  /** What makes a later call the same one, so an allowed once covers it: its digest (`callDigest`), or a connection's target. */
  same: string
  /** Allowed once, it's allowed again until that answer's time ends, not only the next time: a forward's connections. */
  lasting?: boolean
}

/** How the person answered a call (`approve`): allowed, and by what; or not, and why, with the ask still open when it waits. */
export type ApprovalOutcome = { run: true; by: "once" | "thread" | "always" } | { run: false; why: string; waiting?: { ask: string; device: string } }

/** How a check went: run (granted, issued just now, unchecked, or would have been refused) or refused, and why. */
export type TrustOutcome =
  | { run: true; trust: "granted" | "issued" | "unchecked" | "would-refuse" | "free" | "per-call"; grant?: Grant; refusal?: DeviceTrustRefusal; why?: string }
  | { run: false; refusal: DeviceTrustRefusal; why: string; grant?: Grant }

const StateSchema = z.object({
  pin: z.object({ seq: z.number(), head: z.string() }).optional(),
  issued: z.array(GrantSchema).default([]),
  unpublished: z.array(z.string()).default([]),
  revoked: z.array(z.string()).default([]),
  /** Threads and Apexes refused here until `until`: the person said no (`denied`), or revoked their grant (`revoked`). */
  denied: z.array(z.object({ key: z.string(), until: z.number(), label: z.string().default(""), why: z.enum(["denied", "revoked"]).default("denied") })).default([]),
  /** Threads and Apexes below full access whose calls act here without asking each, until `until`: the person's "this Thread". */
  allowed: z.array(z.object({ key: z.string(), until: z.number(), label: z.string().default("") })).default([]),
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

type Pending = { view: DeviceGrantAskView; scope: { thread: string; apex?: string; via: string; label: string }; needs: DeviceCapability; call?: { same: string; lasting: boolean }; answered: Promise<DeviceAskAnswer | undefined>; answer: (answer: DeviceAskAnswer | undefined) => void; until: number }
type Joining = { id: string; nonce: string; key: KeyRecord; revealed: boolean; code?: string; by?: string; expires: number }
type Answering = { id: string; nonce: string; tries: number }

export class DeviceTrustHost {
  readonly #deps: DeviceTrustDeps
  readonly #statePath: string
  readonly nonces: FileNonceBook
  #state: State = StateSchema.parse({})
  #opened: Promise<void> | undefined
  #saving: Promise<void> = Promise.resolve()
  #trust: DeviceTrust | undefined
  #live: ReadonlyMap<string, KeyRecord> = new Map()
  #listProblem: string | undefined
  #revision = -1
  #lastAsked = 0
  #refreshing: Promise<void> | undefined
  #again = false
  readonly #pending = new Map<string, Pending>()
  /** Per-call asks answered after their call stopped waiting, by ask: what `asked` says of them while they're kept. */
  readonly #settled = new Map<string, { answer: DeviceAskAnswer; until: number }>()
  /** Calls allowed once after they stopped waiting, by digest: the same call goes ahead once when it comes again. */
  readonly #once = new Map<string, number>()
  #joining: Joining | undefined
  readonly #answering = new Map<string, Answering>()
  #runner: { signer: TrustSigner; cert: RunnerCert } | undefined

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
    const key = await this.#key(facts)
    if (!trust.keys.length) {
      // The person's first device on grants starts the list with its own key.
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
      this.#state.pin = { seq: read.seq, head: read.head }
    }
    for (const revoke of trust.revokes)
      if (revoke.device === facts.device && !this.#state.revoked.includes(revoke.grant) && (await revokeSigned(revoke, { env: facts.env, account: facts.account, live: this.#live }))) {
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
    return { id: key.id, spki: key.spki, device: facts.device, name: facts.name.slice(0, 200), posture: key.posture }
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
    const verdict = await verifyDeviceCall(call.auth, {
      env: facts.env,
      account: facts.account,
      device: facts.device,
      own: { id: key.id, spki: key.spki },
      platform: this.#deps.platform(facts.env),
      live: this.#live,
      revoked: (grant) => this.#state.revoked.includes(grant),
      nonces: this.nonces,
      now: this.#now(),
    }, { action: call.action, digest, needs: call.needs, ...(call.via.startsWith("desktop:") && { thread: call.thread }) })
    if (this.#deps.replayProof && call.auth) void this.#replayCheck(call.auth, { env: facts.env, account: facts.account, device: facts.device, own: { id: key.id, spki: key.spki } }, { action: call.action, digest, needs: call.needs })
    if (verdict.ok) return { run: true, trust: verdict.grant ? "granted" : "free", ...(verdict.grant && { grant: verdict.grant }) }
    if (mode === "observe") return { run: true, trust: "would-refuse", refusal: verdict.refusal, why: verdict.why, ...(verdict.grant && { grant: verdict.grant }) }
    // No grant that serves (none, one too narrow, one expired or revoked) is the one fault the person can answer.
    // A call they allowed as it is (`approve`) is answered already, and isn't asked about again.
    if (ANSWERABLE.has(verdict.refusal) && call.perCall) return { run: true, trust: "per-call", refusal: verdict.refusal, why: verdict.why }
    if (ANSWERABLE.has(verdict.refusal) && call.needs) {
      const scope = { thread: verdict.thread ?? call.thread, ...(verdict.apex && { apex: verdict.apex }), via: call.via, label: call.label }
      // A grant this device gave that its caller doesn't carry yet (the account hasn't taken it, or the caller reads its
      // grants again behind its calls): this device's own record of it serves, its request checked all the same.
      const kept = this.#issuedFor(scope, call.needs)
      if (kept) return { run: true, trust: "granted", grant: kept }
      const held = this.#denied(scope)
      if (held?.why === "revoked") return { run: false, refusal: "grant-revoked", why: `The person revoked ${call.label}'s grant on ${facts.name}. It's asked about again only once they allow it again there, in Settings › Devices.` }
      if (held) return { run: false, refusal: "denied", why: `The person said no to ${call.label} on ${facts.name}. They can allow it again there, in Settings › Devices.` }
      const answer = await this.#ask(scope, call, facts)
      if (answer === undefined) return { run: false, refusal: verdict.refusal, why: `${verdict.why} The person was asked on ${facts.name} and hasn't answered yet: try again once they have.` }
      // A grant's ask takes only a grant or no (`#answer`).
      if (answer !== "thread" && answer !== "apex") return { run: false, refusal: "denied", why: `The person didn't allow ${call.label} to use this device.` }
      const grant = await this.#issue(facts, key, scope, answer, call.needs, verdict.grant)
      return { run: true, trust: "issued", grant }
    }
    return { run: false, refusal: verdict.refusal, why: verdict.why, ...(verdict.grant && { grant: verdict.grant }) }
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
  async #replayCheck(auth: DeviceCallAuth, who: { env: string; account: string; device: string; own: { id: string; spki: string } }, facts: { action: string; digest: string; needs: DeviceCapability | undefined }): Promise<void> {
    const again = await verifyDeviceCall(auth, { ...who, platform: this.#deps.platform(who.env), live: this.#live, revoked: (grant) => this.#state.revoked.includes(grant), nonces: this.nonces, now: this.#now() }, facts)
    const line = JSON.stringify({ at: new Date(this.#now()).toISOString(), action: facts.action, nonce: auth.req.nonce, outcome: again.ok ? "taken" : again.refusal })
    await appendFile(join(this.#deps.userRoot, "devices", "replay-checks.jsonl"), `${line}\n`).catch(() => undefined)
  }

  /** Asks the person once for this Thread: natively when a desktop can, and in Settings › Devices either way. */
  async #ask(scope: Pending["scope"], call: TrustCheck, facts: TrustFacts): Promise<DeviceAskAnswer | undefined> {
    const { pending, made } = await this.#pendingAsk(`${scope.via}:${scope.thread}`, scope, call.needs ?? "computer")
    if (made) {
      const { view } = pending
      const prompt = this.#deps.prompt?.({ device: facts.name, label: call.label, from: view.from, place: view.place, needs: view.needs, ...(scope.apex && { apex: scope.apex }), verified: view.verified })
      void prompt?.then((said) => {
        if (said === "thread" || said === "apex" || said === "deny") void this.#answer(view.id, said)
      }, () => undefined)
    }
    return this.#within(pending.answered)
  }

  /** An answer as a call waits on it, inside its own minute; the ask stays answerable from Settings and the Inbox after it. */
  #within(answered: Promise<DeviceAskAnswer | undefined>): Promise<DeviceAskAnswer | undefined> {
    const wait = this.#deps.askWaitMs ?? ASK_WAIT_MS
    return Promise.race([answered, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), wait).unref())])
  }

  /**
   * The ask `key` names, or a new one for `scope`: a call waits on the one already asked, while it's kept. Settings and
   * the Inbox show it either way; a new one is logged.
   */
  async #pendingAsk(key: string, scope: Pending["scope"], needs: DeviceCapability, call?: { view: DeviceCallAskView; same: string; lasting: boolean }): Promise<{ pending: Pending; made: boolean }> {
    const held = this.#pending.get(key)
    if (held && held.until > this.#now()) return { pending: held, made: false }
    const place = scope.via.startsWith("cloud:") ? "the cloud" : await this.#nameOf(scope.via.slice(scope.via.indexOf(":") + 1))
    let answer!: Pending["answer"]
    const answered = new Promise<DeviceAskAnswer | undefined>((resolve) => {
      answer = resolve
    })
    const view: DeviceGrantAskView = {
      id: randomUUID(),
      label: scope.label,
      from: scope.via.startsWith("cloud:") ? "cloud" : "device",
      place,
      needs: CAPABILITY_WORDS[needs],
      ...(scope.apex && { apex: scope.apex }),
      verified: scope.via.startsWith("desktop:"),
      at: this.#now(),
      ...(call && { call: call.view }),
    }
    const pending: Pending = { view, scope, needs, ...(call && { call: { same: call.same, lasting: call.lasting } }), answered, answer, until: this.#now() + ASK_KEPT_MS }
    this.#pending.set(key, pending)
    this.#deps.changed?.()
    this.#log(call ? "asking the person about a call from elsewhere" : "asking the person about a Thread elsewhere", { from: view.from, thread: scope.thread, apex: scope.apex, ...(call && { action: call.view.action }) })
    return { pending, made: true }
  }

  /**
   * One call of a Thread below full access that acts here: allowed by the person's Always, by their "this Thread" while
   * it lasts, by their allowing this very call after it stopped waiting, or asked of them now with the call as it is.
   * A call nobody answered within its wait answers `waiting` with the ask, which stays answerable (`asked`).
   */
  async approve(call: ApprovalCall): Promise<ApprovalOutcome> {
    await this.open()
    if (await this.#deps.actsAlways()) return { run: true, by: "always" }
    const scope = { thread: call.thread, ...(call.apex && { apex: call.apex }), via: call.via, label: call.label }
    if (this.#allowedFor(scope)) return { run: true, by: "thread" }
    const now = this.#now()
    const same = `${call.via}:${call.thread}:${call.same}`
    const once = this.#once.get(same)
    if (once !== undefined) {
      if (!call.lasting || once <= now) this.#once.delete(same)
      if (once > now) return { run: true, by: "once" }
    }
    const { pending } = await this.#pendingAsk(same, scope, call.needs, { view: call.call, same, lasting: call.lasting === true })
    const answer = await this.#within(pending.answered)
    // Answered while this call waited: it's the one that goes, and a call allowed once isn't allowed again.
    if (answer === "once" && !call.lasting) this.#once.delete(same)
    if (answer === undefined) return { run: false, waiting: { ask: pending.view.id, device: (await this.#deps.account.facts())?.name ?? "the device" }, why: "The person hasn't answered yet." }
    if (answer === "deny") return { run: false, why: "The person didn't allow it." }
    return { run: true, by: answer === "once" ? "once" : answer === "always" ? "always" : "thread" }
  }

  /** A per-call ask as its Thread's wait reads it: still waiting, answered, or gone (expired, or never here). */
  asked(id: string): "waiting" | "allowed" | "denied" | "gone" {
    for (const pending of this.#pending.values()) if (pending.view.id === id) return pending.until > this.#now() ? "waiting" : "gone"
    const settled = this.#settled.get(id)
    if (!settled || settled.until <= this.#now()) return "gone"
    return settled.answer === "deny" ? "denied" : "allowed"
  }

  #allowedFor(scope: { thread: string; apex?: string }): boolean {
    const now = this.#now()
    return this.#state.allowed.some((each) => each.until > now && (each.key === `thread:${scope.thread}` || (scope.apex !== undefined && each.key === `apex:${scope.apex}`)))
  }

  async #nameOf(device: string): Promise<string> {
    const named = (await this.#deps.account.devices().catch(() => [])).find((each) => each.id === device)
    return named?.name ?? "another of your devices"
  }

  /**
   * The person's answer to an ask, from the native prompt, Settings or the Inbox: for a Thread's first use, a grant made
   * or a no kept for a day; for one call, that call, its Thread, every call from now on, or not this one.
   */
  async #answer(id: string, answer: DeviceAskAnswer): Promise<string | undefined> {
    const entry = [...this.#pending.entries()].find(([, each]) => each.view.id === id)
    if (!entry) return "That ask isn't waiting any more."
    const [key, pending] = entry
    if (pending.view.call) return this.#answerCall(key, pending, answer)
    if (answer === "once" || answer === "always") return "This ask is for a Thread's use of this device: allow it for the Thread, or don't."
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

  /** The person's answer to one call: kept for the call if it stopped waiting, and for its Thread's wait (`asked`). */
  async #answerCall(key: string, pending: Pending, answer: DeviceAskAnswer): Promise<string | undefined> {
    if (answer === "apex" && !pending.scope.apex) return "That Thread has no Apex here."
    this.#pending.delete(key)
    const now = this.#now()
    if (answer === "always") await this.#deps.setActAlways(true)
    else if (answer === "thread" || answer === "apex") {
      const scope = answer === "apex" ? `apex:${pending.scope.apex}` : `thread:${pending.scope.thread}`
      const until = now + Math.min(this.#deps.grantMs ?? Infinity, answer === "apex" ? STANDING_GRANT_MOST_MS : THREAD_GRANT_MOST_MS)
      this.#state.allowed = [...this.#state.allowed.filter((each) => each.key !== scope && each.until > now), { key: scope, until, label: pending.scope.label }]
      await this.#save()
    } else if (answer === "once" && pending.call) {
      // For the call itself when it comes again (it stopped waiting, or a forward opens its next connection).
      for (const [each, until] of this.#once) if (until <= now) this.#once.delete(each)
      this.#once.set(pending.call.same, now + ONCE_KEPT_MS)
    }
    for (const [each, settled] of this.#settled) if (settled.until <= now) this.#settled.delete(each)
    this.#settled.set(pending.view.id, { answer, until: now + ASK_KEPT_MS })
    this.#log("the person answered a call from elsewhere", { answer, thread: pending.scope.thread, ...(pending.view.call && { action: pending.view.call.action }) })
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
   * certificate this device's key signed, and the request signed by that runner. Undefined while signed out.
   */
  async callerAuth(target: string, call: { thread: string; apex?: string; action: string; digest: string }): Promise<DeviceCallAuth | undefined> {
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
    return signDeviceCall({ cert: runner.cert, ...(grant && { grant }), req: { device: target, thread: call.thread, ...(call.apex && { apex: call.apex }), action: call.action, digest: call.digest, nonce: newNonce(), at: now } }, runner.signer)
  }

  async #ownRunner(facts: TrustFacts): Promise<{ signer: TrustSigner; cert: RunnerCert }> {
    const now = this.#now()
    if (this.#runner && this.#runner.cert.expires - now > RUNNER_RENEW_MS && this.#runner.cert.account === facts.account) return this.#runner
    const key = await this.#key(facts)
    const signer = await softwareSigner(await newKeyPair())
    const cert = await signRunnerCert({ env: facts.env, account: facts.account, issuer: { kind: "device", key: key.id, device: facts.device }, runner: signer.spki, at: now, expires: now + RUNNER_CERT_MOST_MS }, key)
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
        // Its key must be one the list has live: the code the person types covers it.
        const by = this.#live.get(pairing.answer.by)
        if (by && by.spki === pairing.answer.spki) {
          const posted = await this.#deps.account.post(deviceTrustPairingPath(joining.id, "reveal"), { nonce: joining.nonce })
          if (posted.ok) {
            joining.revealed = true
            joining.by = by.name
            joining.code = await pairingCode({ newSpki: key.spki, trustedSpki: by.spki, newNonce: joining.nonce, trustedNonce: pairing.answer.nonce })
          }
        }
      }
    }
    for (const [id] of this.#answering) if (!pairings.some((each) => each.id === id && each.expires > this.#now())) this.#answering.delete(id)
  }

  async #pairStart(facts: TrustFacts, key: DeviceKey): Promise<string | undefined> {
    if (this.#live.has(key.id)) return "This device is on your device list already."
    const record = this.#record(facts, key)
    const { nonce, commit } = await pairingNonce()
    const id = randomUUID()
    const posted = await this.#deps.account.post(DEVICE_TRUST_PAIRINGS_PATH, { id, key: record, proof: await key.sign(possession(facts.env, facts.account, record)), commit })
    if (!posted.ok) return posted.why
    this.#joining = { id, nonce, key: record, revealed: false, expires: this.#now() + PAIRING_MS }
    return undefined
  }

  async #pairAnswer(facts: TrustFacts, key: DeviceKey, id: string): Promise<string | undefined> {
    if (!this.#live.has(key.id)) return "Only a device on your device list lets another join it."
    const { nonce } = await pairingNonce()
    const posted = await this.#deps.account.post(deviceTrustPairingPath(id, "answer"), { by: key.id, spki: key.spki, nonce, name: facts.name.slice(0, 200) })
    if (!posted.ok) return posted.why
    this.#answering.set(id, { id, nonce, tries: 0 })
    return undefined
  }

  /** The code typed here matches the one the joining device shows: its key goes on the list, signed by this one. */
  async #pairConfirm(facts: TrustFacts, key: DeviceKey, id: string, code: string): Promise<string | undefined> {
    const answering = this.#answering.get(id)
    const pairing = this.#trust?.pairings.find((each) => each.id === id)
    if (!answering || !pairing) return "That pairing isn't waiting any more: start it again on the other device."
    if (!pairing.reveal || !(await pairingRevealed(pairing.commit, pairing.reveal.nonce))) return "The other device hasn't shown its code yet."
    if (!(await verifySignature(pairing.key.spki, pairing.proof, possession(facts.env, facts.account, pairing.key)))) return "The other device's key didn't prove itself: start again there."
    const expected = await pairingCode({ newSpki: pairing.key.spki, trustedSpki: key.spki, newNonce: pairing.reveal.nonce, trustedNonce: answering.nonce })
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
    const actAlways = await this.#deps.actsAlways()
    const now = this.#now()
    for (const [each, pending] of this.#pending) if (pending.until < now) this.#pending.delete(each)
    // A call's ask and what's allowed below full access stand without a sign-in: they're this device's own.
    const calls = {
      actAlways,
      asks: [...this.#pending.values()].map((pending) => pending.view),
      allowed: this.#state.allowed.filter((each) => each.until > now).map((each) => ({ key: each.key, label: each.label, until: each.until })),
    }
    const empty: DeviceTrustView = { available: false, mode, devices: [], refused: [], pairings: [], ...calls }
    if (!facts) return empty
    if (!this.#trust) await this.refresh().catch(() => undefined)
    const trust = this.#trust
    if (!trust) return empty
    const key = await this.#key(facts)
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
      return { id, name: id === facts.device ? facts.name : (named.get(id) ?? record?.name ?? "A device"), listed: !!record, ...(record && { posture: record.posture }), you: id === facts.device, grants: own }
    }).sort((left, right) => Number(right.you) - Number(left.you) || left.name.localeCompare(right.name))
    const pairings: DevicePairingView[] = []
    if (this.#joining) pairings.push({ id: this.#joining.id, role: "joining", ...(this.#joining.code && { code: this.#joining.code }), ...(this.#joining.by && { by: this.#joining.by }), expires: this.#joining.expires })
    if (this.#live.has(key.id))
      for (const pairing of trust.pairings)
        if (pairing.key.device !== facts.device && pairing.expires > now && (!pairing.answer || this.#answering.has(pairing.id)))
          pairings.push({ id: pairing.id, role: "trusted", name: pairing.key.name, answered: this.#answering.has(pairing.id), ready: !!pairing.reveal, tries: this.#answering.get(pairing.id)?.tries ?? 0, expires: pairing.expires })
    return {
      available: true,
      mode,
      key: { id: key.id, posture: key.posture, listed: this.#live.has(key.id) },
      ...(this.#listProblem && { listProblem: this.#listProblem }),
      devices,
      ...calls,
      refused: this.#state.denied.filter((each) => each.until > now).map((each) => ({ key: each.key, label: each.label, why: each.why, until: each.until })),
      pairings,
    }
  }

  /** One of the person's changes from this device's own windows. */
  async act(act: DeviceTrustAct): Promise<DeviceTrustActed> {
    const error = await this.#act(act).catch((failure: Error) => failure.message)
    if (act.kind !== "answer" && act.kind !== "mode" && act.kind !== "act-always" && act.kind !== "ask-again") await this.refresh().catch(() => undefined)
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
    if (act.kind === "act-always") {
      await this.#deps.setActAlways(act.on)
      this.#log("calls from elsewhere below full access", { always: act.on })
      return undefined
    }
    if (act.kind === "ask-again") {
      this.#state.allowed = this.#state.allowed.filter((each) => each.key !== act.key)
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
