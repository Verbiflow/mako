import type { ReaderApprovals } from "../transport/index.js"
import type { PeerScope } from "../contracts/direct-peer.js"
import { pairingKey, pairingPart, readerCode, type ReaderConfirmation } from "../contracts/reader-pairing.js"
import { signDesktopGit, type DesktopGitScope } from "@mako/protocol/desktop-git"
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { DEVICE_MCP_CHECK_PATH, type DeviceMcpCheck } from "@mako/protocol/device-control"
import { createHash, randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { z } from "zod"
import {
  CAPABILITY_WORDS, DEVICE_CAPABILITIES, DEVICE_TRUST_GRANTS_PATH, DEVICE_TRUST_KEYS_PATH, DEVICE_TRUST_PAIRINGS_PATH, DEVICE_TRUST_REVOKES_PATH,
  GrantSchema, PairingRevealSchema, type PairingAnswer, PAIRING_MS, RUNNER_CERT_MOST_MS, STANDING_GRANT_MOST_MS, THREAD_GRANT_MOST_MS,
  callDigest, carriedAuth, carry, deviceTrustPairingPath, keyEntryHash, newNonce, newRunnerSigner, pairingCode, pairingNonce, pairingRevealed, possessionProof, possessionProven,
  grantSigned, readKeyList, revokeSigned, signDeviceCall, signGrant, signKeyEntry, signRevoke, signRunnerCert, verifyDeviceCall,
  type CarriedAuth, type DeviceCallAuth, type DeviceCapability, type DeviceTrust, type DeviceTrustRefusal, type Grant, type KeyEntry, type KeyRecord,
  type NamedTrustKey, type NonceBook, type Pairing, type PlatformKey, type ProtectionMode, type RetiredKey, type RunnerCert, type TrustPostAnswer, type TrustSigner,
} from "@mako/protocol/device-trust"
import type { DeviceGrantPrompt } from "../contracts/desktop-channel.js"
import type { DeviceAskAnswer, DeviceCallAskView, DeviceGrantAskView, DeviceGrantView, DevicePairingView, DeviceTrustAct, DeviceTrustActed, DeviceTrustView } from "../contracts/device-trust.js"
import type { JsonValue } from "../contracts/json.js"
import type { HostLogFields } from "../base/host-log.js"
import { UnlistedProjectSigner, type ProjectReadProof } from "../base/project-clone.js"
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
/** A call allowed once after it stopped waiting goes ahead when its Thread makes it again within this long. */
const ONCE_KEPT_MS = ASK_KEPT_MS
/** A rotation to a hybrid key the account refused is asked again after this long. */
const UPGRADE_AGAIN_MS = 3_600_000
/**
 * While the account can't be reached, the list this device last verified still names the person's computers for this
 * long. A moment offline doesn't turn their own computers away; a longer outage does, as a revocation can't be heard.
 */
const RETAINED_LIST_MS = 3_600_000
/** After a failed read, the account is read again after these waits, the last repeated until a read succeeds. */
const READ_AGAIN_MS = [2_000, 5_000, 15_000, 30_000, 60_000] as const
/** A desktop this device doesn't know is refused only after the list is read again, waited on this long at most. */
const READ_BEFORE_REFUSING_MS = 5_000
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

type DeviceTrustDeps = {
  userRoot: string
  keys: DeviceKeys
  account: TrustAccount
  /** The platform keys this build pins for a cloud (`pinnedPlatformKeys`). */
  platform(env: string): readonly PlatformKey[]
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
  /** A test's end of a call's wait for the person's answer, in place of `askWaitMs` on the clock: it ends it when it means to. */
  askWaitEnds?: () => Promise<void>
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
  /**
   * The person answers this very call (`approve`, a Thread below full access acting): a grant it lacks isn't asked
   * about, since their answer to the call is that answer. Everything else about the call is checked as ever, first.
   */
  perCall?: boolean
  /** A passive read may use only a verified carried grant. Never ask or issue one. */
  existingOnly?: boolean
  /** A named MCP share checks the signed caller without asking for a general device grant. */
  deviceTool?: boolean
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

export type CloudTool = Omit<DeviceMcpCheck, "id"> & { runner: string }

/** How a check went: run (granted, issued just now, unchecked, or would have been refused) or refused, and why. */
export type TrustOutcome =
  | { run: true; trust: "granted" | "issued" | "unchecked" | "would-refuse" | "free" | "per-call"; cloudTool?: { sender: CloudTool; owner: string; expires: number }; grant?: Grant; refusal?: DeviceTrustRefusal; why?: string }
  | { run: false; refusal: DeviceTrustRefusal; why: string; grant?: Grant }

/**
 * The correlation id of a signed call: a UUID worked out from its request's nonce, so the line the caller logs as it
 * signs and the line the device logs as it decides match without the call carrying anything new.
 */
function callCorrelation(carried: CarriedAuth | undefined): string | undefined {
  const nonce = (carried?.hybrid ?? carried?.auth)?.req.nonce
  if (!nonce) return undefined
  const hex = createHash("sha256").update(`device-call:${nonce}`).digest("hex")
  const variant = (8 | (Number.parseInt(hex[16]!, 16) & 3)).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const StateSchema = z.lazy(() => z.object({
  pin: z.object({ seq: z.number(), head: z.string() }).optional(),
  issued: z.array(GrantSchema).default([]),
  unpublished: z.array(z.string()).default([]),
  revoked: z.array(z.string()).default([]),
  /** Threads and Apexes refused here until `until`: the person said no (`denied`), or revoked their grant (`revoked`). */
  denied: z.array(z.object({ key: z.string(), until: z.number(), label: z.string().default(""), why: z.enum(["denied", "revoked"]).default("denied") })).default([]),
  /** Threads and Apexes below full access whose calls act here without asking each, until `until`: the person's "this Thread". */
  allowed: z.array(z.object({ key: z.string(), until: z.number(), label: z.string().default("") })).default([]),
  /**
   * The person's own paired devices whose Threads this device grants its usual capabilities without asking for each
   * Thread (`#standing`): each device that joined the person's list, and every device already on it when a build that
   * knows this first read the list (`pairedFrom`). Signing in again elsewhere isn't among them.
   */
  paired: z.array(z.object({ device: z.string(), since: z.number(), how: z.enum(["paired", "migrated"]) })).default([]),
  /** Paired devices the person told this one to ask about each Thread again, in Settings › Devices. */
  unpaired: z.array(z.string()).default([]),
  /** When this device first allowed the devices already on the list; unset until it has. */
  pairedFrom: z.number().optional(),
}))
type State = z.infer<typeof StateSchema>

/** A nonce book kept across restarts: a request can't be replayed to a host that restarted inside its window. */
class FileNonceBook implements NonceBook {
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
/** Who signed a call's runner certificate: a device of the person's, or the platform. */
type CarriedIssuer = NonNullable<ReturnType<typeof carriedAuth>>["cert"]["issuer"]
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
  #workspace?: { account: string; local: string; grants: Map<string, Grant> }
  #live: ReadonlyMap<string, KeyRecord> = new Map()
  /** Keys rotated out of the list: what each signed before its rotation still stands (`revokeSigned`). */
  #retired: ReadonlyMap<string, RetiredKey> = new Map()
  #listProblem: string | undefined
  #checkedKey?: { env: string; account: string; device: string; id: string }
  #revision = -1
  #readerTrust = new AbortController()
  #lastAsked = 0
  #refreshing: Promise<void> | undefined
  #again = false
  /** Since when every read of the account's device trust has failed; undefined once one succeeds. */
  #unreadSince: number | undefined
  #readAgain: ReturnType<typeof setTimeout> | undefined
  #failedReads = 0
  readonly #pending = new Map<string, Pending>()
  /** Per-call asks answered after their call stopped waiting, by ask: what `asked` says of them while they're kept. */
  readonly #settled = new Map<string, { answer: DeviceAskAnswer; until: number }>()
  /** Calls allowed once after they stopped waiting, by digest: the same call goes ahead once when it comes again. */
  readonly #once = new Map<string, number>()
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
    if (revision !== undefined && revision <= this.#revision && this.#checkedKey) return
    // Without the account's word, read again at most every few seconds, however many calls ask.
    if (revision === undefined && this.#now() - this.#lastAsked < 2_000) return
    this.#lastAsked = this.#now()
    void this.refresh().catch(() => undefined)
  }

  /**
   * Reads the account's device trust again, and does what it calls for here; one at a time, the last ask kept. Every
   * caller during a read shares it, and a failed read is logged here once, not by each caller that waited on it.
   */
  refresh(): Promise<void> {
    if (this.#refreshing) {
      this.#again = true
      return this.#refreshing
    }
    // Reader permissions never survive a trust refresh, including one that cannot reach the account.
    this.#readerTrust.abort()
    this.#readerTrust = new AbortController()
    this.#refreshing = (async () => {
      try {
        do {
          this.#again = false
          await this.#refreshOnce()
        } while (this.#again)
        this.#unreadSince = undefined
        this.#failedReads = 0
      } catch (error) {
        // Nothing was learned: what this device verified before stands (`#current`), and it reads again soon.
        this.#unreadSince ??= this.#now()
        this.#log("device trust wasn't read again", { op: "device-trust", stage: "read", outcome: "failed", error: error instanceof Error ? error.message : String(error), failedReads: this.#failedReads + 1 })
        this.#readSoon()
        throw error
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
    const trust = facts && await this.#deps.account.read()
    const previous = this.#workspace
    if (!facts || !trust) {
      this.#checkedKey = undefined
      this.#trust = undefined
      this.#workspace = undefined
      return
    }
    this.#trust = trust
    this.#revision = Math.max(this.#revision, trust.revision)
    let key = await this.#key(facts)
    if (!trust.keys.length) {
      this.#checkedKey = undefined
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
      this.#checkedKey = { env: facts.env, account: facts.account, device: facts.device, id: key.id }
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
    this.#workspace = undefined
    if (!this.#listProblem && this.#live.get(key.id)?.device === facts.device) {
      const grants = new Map<string, Grant>()
      const revoked = new Set(trust.revokes.map(revoke => revoke.grant))
      for (const grant of trust.grants) {
        if (grant.account !== facts.account || grant.env !== facts.env || grant.scope.kind !== "thread" ||
            grant.expires <= this.#now() || revoked.has(grant.id) || this.#live.get(grant.key)?.device !== grant.device) continue
        const id = JSON.stringify([grant.device, grant.scope.thread])
        if ((grants.get(id)?.expires ?? 0) < grant.expires) grants.set(id, grant)
      }
      for (const [id, grant] of grants) {
        if (JSON.stringify(previous?.grants.get(id)) === JSON.stringify(grant)) continue
        const signer = this.#live.get(grant.key)
        if (!grant.caps.includes("files") || !signer || !await grantSigned(grant, { env: facts.env, account: facts.account, device: grant.device, key: signer }))
          grants.delete(id)
      }
      this.#workspace = { account: facts.account, local: facts.device, grants }
    }
    if (!this.#listProblem && this.#live.get(key.id)?.device === facts.device) this.#followPaired(facts)
    await this.#pairingSteps(key, trust.pairings)
    await this.#save()
  }

  /**
   * The person's paired devices, kept in step with the verified list: a device that joined it is allowed here, the
   * first read after this build allows every device already on it, and a device taken off it goes. Before this,
   * pairing set up no grants at all, so every call from the person's other device was one enforcement would refuse.
   */
  #followPaired(facts: TrustFacts): void {
    const now = this.#now()
    const listed = new Set([...this.#live.values()].map((record) => record.device).filter((device) => device !== facts.device))
    const migrating = this.#state.pairedFrom === undefined
    const kept = this.#state.paired.filter((each) => listed.has(each.device))
    const known = new Set(kept.map((each) => each.device))
    const added: string[] = []
    for (const device of listed) {
      if (known.has(device) || this.#state.unpaired.includes(device)) continue
      kept.push({ device, since: now, how: migrating ? "migrated" : "paired" })
      added.push(device)
    }
    const removed = this.#state.paired.length + added.length - kept.length
    this.#state.paired = kept
    this.#state.unpaired = this.#state.unpaired.filter((device) => listed.has(device))
    this.#state.pairedFrom ??= now
    if (added.length || removed)
      this.#log("the person's paired devices act here", { op: "device-trust", outcome: "paired", added: added.join(",") || undefined, removed: removed || undefined, how: migrating ? "migrated" : "paired" })
  }

  /** Whether a paired device's Thread gets `needs` here without asking: never a harness's sign-ins. */
  #standing(device: string, needs: DeviceCapability): boolean {
    return needs !== "sign-ins" && USUAL_CAPS.includes(needs) && this.#state.paired.some((each) => each.device === device) &&
      !this.#state.unpaired.includes(device) && [...this.#live.values()].some((record) => record.device === device)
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

  async operationIdentity(): Promise<TrustFacts | undefined> {
    return this.#deps.account.facts()
  }

  /** Compare the same code as device pairing, but never sign a key addition or issue a device grant. */
  async approveReader(readers: ReaderApprovals, reader: string, scope: PeerScope, commitment: PairingAnswer,
    confirmation: ReaderConfirmation, lost: AbortSignal) {
    if (lost.aborted || !reader || this.#refreshing || !this.#checkedKey || this.#listProblem || !this.#current(false)) return
    const revoked = AbortSignal.any([lost, this.#readerTrust.signal])
    const start = structuredClone(commitment)
    const browser = await pairingKey(start)
    if (!browser?.mldsa || revoked.aborted) return
    const facts = await this.#deps.account.facts()
    if (!facts || revoked.aborted) return
    const signer = await this.#key(facts)
    if (!signer.mldsa || !this.#listed(facts, signer) || signer.id === browser.id || revoked.aborted) return
    const { nonce } = await pairingNonce()
    return readers.approve({
      env: facts.env, account: facts.account, desktop: facts.device, signer, browser, reader, revoked,
      expiresAt: Date.now() + 60_000,
    }, scope, async (permission, signal) => {
      const reveal = await confirmation.reveal(pairingPart(signer, facts.name, nonce), signal)
      if (signal.aborted || !PairingRevealSchema.safeParse({ nonce: reveal }).success || !await pairingRevealed(start.nonce, reveal)) return false
      const expected = await readerCode(browser, signer, reveal, nonce)
      if (signal.aborted) return false
      const entered = await confirmation.enterCode(permission, signal)
      return entered === expected && !signal.aborted && this.#listed(facts, signer)
    })
  }

  /** Sharing a signed-in tool also stops when the sending device leaves the trusted list. */
  deviceToolCaller(device: string, key: string, thread: string, apex?: string): string | undefined {
    const source = this.#live.get(key)
    return this.pairedCaller(device, key) && !this.#denied({ thread, apex }) ? source?.name : undefined
  }

  /**
   * Whether this device is on the list it last verified, for acting on that list. Changing the list (pairing, taking a
   * device off, revoking) needs a read that just succeeded. Telling a caller's key (`retained`) may use one from before
   * a failed read for `RETAINED_LIST_MS`.
   */
  #listed(facts: TrustFacts, key: DeviceKey, retained = false): boolean {
    const own = this.#checkedKey
    return !!own && own.env === facts.env && own.account === facts.account && own.device === facts.device &&
      own.id === key.id && !this.#listProblem && this.#live.get(key.id)?.device === facts.device && this.#current(retained)
  }

  /** The last read succeeded, or (`retained`) the account has been out of reach for less than `RETAINED_LIST_MS`. */
  #current(retained: boolean): boolean {
    return this.#unreadSince === undefined || (retained && this.#now() - this.#unreadSince < RETAINED_LIST_MS)
  }

  /** After a failed read, the next on a backoff, until one succeeds: a moment offline mends itself. */
  #readSoon(): void {
    if (this.#readAgain) return
    const wait = READ_AGAIN_MS[Math.min(this.#failedReads, READ_AGAIN_MS.length - 1)]
    this.#failedReads += 1
    this.#readAgain = setTimeout(() => {
      this.#readAgain = undefined
      void this.refresh().catch(() => undefined)
    }, wait)
    this.#readAgain.unref?.()
  }

  /** Whether another desktop's call comes from a key on the list this device verified, or kept through a failed read. */
  #knowsDesktop(facts: TrustFacts, key: DeviceKey, issuer: CarriedIssuer | undefined): boolean {
    return issuer?.kind === "device" && this.#listed(facts, key, true) && issuer.device !== facts.device &&
      this.#live.get(issuer.key)?.device === issuer.device
  }

  /** The list read again before a desktop is refused, at most every few seconds and for a few seconds. */
  async #readBeforeRefusing(): Promise<void> {
    if (!this.#refreshing && this.#now() - this.#lastAsked < 2_000) return
    this.#lastAsked = this.#now()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      this.refresh().catch(() => undefined),
      new Promise<void>((done) => { timer = setTimeout(done, READ_BEFORE_REFUSING_MS) }),
    ]).finally(() => clearTimeout(timer))
  }

  /** A retained list can still describe a device after a failed refresh, and authorize its calls for a while (`#current`). */
  pairedCaller(device: string, key: string): boolean {
    const own = this.#checkedKey
    return !!own && !!this.#trust && !this.#listProblem && this.#current(true) && own.device !== device &&
      this.#live.get(own.id)?.device === own.device && this.#live.get(key)?.device === device
  }

  /** Project mail needs standing permission in addition to a signed request. */
  projectDevice(device: string, thread: string): string | undefined {
    if (this.#state.unpaired.includes(device) || !this.#state.paired.some(row => row.device === device)) return
    for (const key of this.#live.values()) {
      if (key.device === device) return this.deviceToolCaller(device, key.id, thread)
    }
    return undefined
  }

  cloudToolAllowed({ thread, apex, key }: CloudTool): boolean {
    return this.#live.has(key) && !this.#denied({ thread, apex })
  }

  async cloudToolCurrent({ thread, apex, key, runtime }: CloudTool, id: string): Promise<boolean> {
    const answer = await this.#deps.account.post(DEVICE_MCP_CHECK_PATH, { thread, ...(apex && { apex }), key, runtime, id })
    return answer.ok
  }

  /** A local approval can outlast a grant, or the person can revoke it while answering. */
  operationAllowed(grant: Grant): boolean {
    return grant.expires > this.#now() && !this.#state.revoked.includes(grant.id)
  }

  /**
   * One call from elsewhere, checked under the protection mode. The switch and the Thread's access were held before;
   * this is the grant. Only a call whose one fault is that no grant covers it asks the person, and only in `enforce`.
   */
  async check(call: TrustCheck): Promise<TrustOutcome> {
    const mode = await this.#deps.mode()
    const outcome = await this.#decide(call, mode)
    if (outcome.run && outcome.trust === "unchecked") return outcome
    // One line for each decision, matched on the calling device by its correlation id (`callCorrelation`).
    this.#log("decided a call from elsewhere", {
      op: "device-trust", stage: "decide", outcome: outcome.run ? outcome.trust : "refused", refusal: outcome.refusal, mode,
      via: call.via, action: call.action, needs: call.needs, thread: call.thread, grant: outcome.grant?.id,
      ...(callCorrelation(call.carried) && { correlationId: callCorrelation(call.carried) }),
    })
    return outcome
  }

  async #decide(call: TrustCheck, mode: ProtectionMode): Promise<TrustOutcome> {
    const desktop = call.via.startsWith("desktop:")
    const skipGrant = mode === "off" && !call.existingOnly && !call.deviceTool
    if (!desktop && skipGrant) return { run: true, trust: "unchecked" }
    await this.open()
    const facts = await this.#deps.account.facts()
    if (!facts) {
      const why = "This device isn't signed in to Mako, so it can't check the call's grant."
      return desktop || call.existingOnly || mode === "enforce" ? { run: false, refusal: "auth-missing", why } : { run: true, trust: "would-refuse", refusal: "auth-missing", why }
    }
    let key = await this.#key(facts)
    const digest = await call.digest()
    const platform = this.#deps.platform(facts.env)
    const auth = carriedAuth(call.carried ?? {}, platform)
    const issuer = auth?.cert.issuer
    if (desktop && (issuer?.kind !== "device" || call.via !== "desktop:" + issuer.device || (call.carried?.auth && call.carried.hybrid)))
      return { run: false, refusal: issuer ? "request-mismatch" : "auth-missing", why: "The request must be signed by the device that sent it." }
    if (desktop && !this.#knowsDesktop(facts, key, issuer)) {
      await this.#readBeforeRefusing()
      key = await this.#key(facts)
    }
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
    }, { action: call.action, digest, needs: skipGrant ? undefined : call.needs, ...(desktop && { thread: call.thread }) })
    if (desktop) {
      // Grant protection can be optional. Authentication of the sending desktop never is.
      if (!this.#knowsDesktop(facts, key, issuer))
        return { run: false, refusal: "caller-key-unknown", why: this.#current(true)
          ? "Check both computers in Settings → Devices & sync → Trusted devices."
          : `${facts.name} hasn't reached your Mako account for over an hour, so it can't check your device list; it keeps trying.` }
      if (!verdict.ok && !ANSWERABLE.has(verdict.refusal) && !(mode === "enforce" && KEPT_SERVES.has(verdict.refusal)))
        return { run: false, refusal: verdict.refusal, why: verdict.why }
      if (skipGrant) return { run: true, trust: "free" }
    }
    if (this.#deps.replayProof && auth) void this.#replayCheck(auth, { env: facts.env, account: facts.account, device: facts.device, own: this.#ownKey(key) }, { action: call.action, digest, needs: call.needs })
    if (call.deviceTool && verdict.ok) {
      if (mode !== "enforce" || !this.#live.has(key.id)) return { run: false, refusal: "auth-missing", why: "MCP sharing requires a paired device enforcing access." }
      const { cert, thread, apex } = verdict
      if (cert.issuer.kind === "platform") {
        if (call.via !== `cloud:${thread}` || call.thread !== thread || !cert.machine || this.#denied({ thread, apex }))
          return { run: false, refusal: "denied", why: "That runner cannot use a shared MCP tool here." }
        const runner = await callDigest([cert.issuer.key, cert.runner, cert.runnerMldsa ?? ""])
        const sender = { thread, ...(apex && { apex }), runtime: cert.machine, runner, key: key.id }
        const owner = await callDigest([facts.env, facts.account, facts.device])
        return { run: true, trust: "free", cloudTool: { sender, owner, expires: cert.expires } }
      }
      // No capability was requested. The verifier has authenticated the request, not any attached grant.
      return { run: true, trust: "free" }
    }
    if (verdict.ok) return { run: true, trust: verdict.grant ? "granted" : "free", ...(verdict.grant && { grant: verdict.grant }) }
    if (call.deviceTool || call.existingOnly) return { run: false, refusal: verdict.refusal, why: verdict.why }
    // A Thread on one of the person's paired devices: this device signs its grant itself, the first time, in every mode,
    // so a call is granted and enforcement leaves the person's own devices working. A revoked grant or a no stands.
    if (desktop && call.needs && issuer?.kind === "device" && (verdict.refusal === "grant-missing" || verdict.refusal === "grant-expired" ||
        verdict.refusal === "capability-missing") && this.#standing(issuer.device, call.needs)) {
      const scope = { thread: verdict.thread ?? call.thread, ...(verdict.apex && { apex: verdict.apex }), via: call.via, label: call.label }
      if (!this.#denied(scope)) {
        const kept = this.#issuedFor(scope, call.needs)
        const grant = kept ?? await this.#issue(facts, key, scope, "thread", call.needs, verdict.grant)
        return { run: true, trust: kept ? "granted" : "issued", grant }
      }
    }
    if (mode === "observe") return { run: true, trust: "would-refuse", refusal: verdict.refusal, why: verdict.why, ...(verdict.grant && { grant: verdict.grant }) }
    // No grant that serves (none, one too narrow, one expired or revoked) is the one fault the person can answer.
    // A call they allowed as it is (`approve`) is answered already, and isn't asked about again.
    if (ANSWERABLE.has(verdict.refusal) && call.perCall) return { run: true, trust: "per-call", refusal: verdict.refusal, why: verdict.why }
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
      if (answer === undefined) return { run: false, refusal: verdict.refusal, why: `${verdict.why} The person was asked on ${facts.name} and hasn't answered yet: try again once they have.` }
      // A grant's ask takes only a grant or no (`#answer`).
      if (answer !== "thread" && answer !== "apex") return { run: false, refusal: "denied", why: `The person didn't allow ${call.label} to use this device.` }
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
    const ends = this.#deps.askWaitEnds?.() ?? new Promise<void>((resolve) => setTimeout(resolve, wait).unref())
    return Promise.race([answered, ends.then(() => undefined)])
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
      needs: call?.view.action === "mcp-call" ? "a shared MCP tool" : CAPABILITY_WORDS[needs],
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
    const cloudTool = call.via.startsWith("cloud:") && call.call.action === "mcp-call"
    if (!cloudTool && await this.#deps.actsAlways()) return { run: true, by: "always" }
    const scope = { thread: call.thread, ...(call.apex && { apex: call.apex }), via: call.via, label: call.label }
    if (!cloudTool && this.#allowedFor(scope)) return { run: true, by: "thread" }
    const now = this.#now()
    const same = `${call.via}:${call.thread}:${call.same}`
    const once = this.#once.get(same)
    if (once !== undefined) {
      if (!call.lasting || once <= now) this.#once.delete(same)
      if (once > now) return { run: true, by: "once" }
    }
    if (cloudTool && this.#pending.size >= 32) {
      for (const [id, pending] of this.#pending) if (pending.until <= now) this.#pending.delete(id)
      if (this.#pending.size >= 32 && !this.#pending.has(same)) return { run: false, why: "Too many pending approvals." }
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
    if (pending.view.call?.action === "mcp-call" && answer !== "once" && answer !== "deny") return "Allow just this MCP call or decline it."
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

  workspaceKnown(account: string, local: string) {
    return this.#workspace?.account === account && this.#workspace.local === local && !this.#listProblem
  }

  /** Match the exact Thread and both live devices before signing a passive workspace read. */
  workspaceGrant(account: string, local: string, owner: string, thread: string) {
    const workspace = this.#workspace
    if (!workspace || !this.workspaceKnown(account, local)) return
    const grant = workspace.grants.get(JSON.stringify([owner, thread]))
    return grant?.caps.includes("files") && this.operationAllowed(grant) ? grant : undefined
  }

  /** Only a synced project can use proof of GitHub approval on this enrollment.
   * Signing never changes the key list or asks for a refresh that could start one. */
  async desktopGit(scope: DesktopGitScope, project?: ProjectReadProof) {
    if (project && this.#refreshing) await this.#refreshing
    const facts = await this.#deps.account.facts()
    const { account, device, githubId } = scope
    if (!facts || facts.account !== account || facts.device !== device || this.#listProblem || (!project && !this.#trust)) return
    const key = await this.#key(facts)
    const id = key.id
    const checked = () => this.#checkedKey?.env === facts.env && this.#checkedKey.account === account && this.#checkedKey.device === device && this.#checkedKey.id === id
    const listed = () => this.#listed(facts, key)
    if (listed()) return signDesktopGit(scope, facts.env, key, this.#now())
    if (!project) return
    const unlisted = () => !this.#listProblem && (!this.#checkedKey || checked()) &&
      !this.#live.has(id) && !this.#retired.has(id) && !this.#trust?.keys.some(entry => entry.op === "remove" && entry.key.id === id)
    if (!unlisted() || !project.current()) return
    if (!project.verified) {
      // An older gateway makes no assertion. Wait only for a known unlisted key in that case.
      if (project.verified === undefined && !this.#checkedKey) return
      throw new UnlistedProjectSigner(githubId, () => project.current() &&
        (listed() || (unlisted() && project.eligible())), project.verified === false)
    }
    const grant = await signDesktopGit(scope, facts.env, key, this.#now())
    if (unlisted() && project.current() && project.eligible()) return { grant, key: this.#record(facts, key) }
  }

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
    const carried = carry(await signDeviceCall({ cert: runner.cert, ...(grant && { grant }), req: { device: target, thread: call.thread, ...(call.apex && { apex: call.apex }), action: call.action, digest: call.digest, nonce: newNonce(), at: now } }, runner.signer))
    this.#log("signed a call to another device", { op: "device-trust", stage: "sign", target, action: call.action, thread: call.thread, grant: grant?.id ?? "none", correlationId: callCorrelation(carried) })
    return carried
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
    if (!this.#listed(facts, key)) return "Only a device on your device list lets another join it."
    const { nonce } = await pairingNonce()
    const posted = await this.#deps.account.post(deviceTrustPairingPath(id, "answer"), { by: key.id, spki: key.spki, ...(key.mldsa && { mldsa: key.mldsa.spki }), nonce, name: facts.name.slice(0, 200) })
    if (!posted.ok) return posted.why
    this.#answering.set(id, { id, nonce, tries: 0, key: { spki: key.spki, ...(key.mldsa && { mldsa: key.mldsa.spki }) } })
    return undefined
  }

  /** The code typed here matches the one the joining device shows: its key goes on the list, signed by this one. */
  async #pairConfirm(facts: TrustFacts, key: DeviceKey, id: string, code: string): Promise<string | undefined> {
    if (!this.#listed(facts, key)) return "Only a device on your device list lets another join it."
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
      const paired = this.#state.paired.find((each) => each.device === id)
      const standing = id === facts.device || !record ? undefined
        : paired && !this.#state.unpaired.includes(id) ? { since: paired.since, how: paired.how } : null
      return { id, name: id === facts.device ? facts.name : (named.get(id) ?? record?.name ?? "A device"), listed: !!record, ...(record && { posture: record.posture }), ...(record?.mldsa && { quantum: record.mldsa.posture }), you: id === facts.device, grants: own, ...(standing !== undefined && { standing }) }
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
      key: { id: key.id, posture: key.posture, ...(key.mldsa && { quantum: key.mldsa.posture }), listed: this.#live.has(key.id) },
      ...(this.#listProblem && { listProblem: this.#listProblem }),
      devices,
      ...calls,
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
    if (act.kind !== "answer" && act.kind !== "mode" && act.kind !== "act-always" && act.kind !== "ask-again" && act.kind !== "paired") await this.refresh().catch(() => undefined)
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
    if (act.kind === "paired") {
      if (![...this.#live.values()].some((record) => record.device === act.device)) return "That device isn't on your device list."
      this.#state.unpaired = act.on ? this.#state.unpaired.filter((device) => device !== act.device) : [...new Set([...this.#state.unpaired, act.device])]
      if (act.on && !this.#state.paired.some((each) => each.device === act.device)) this.#state.paired.push({ device: act.device, since: this.#now(), how: "paired" })
      await this.#save()
      this.#log("a paired device's Threads", { op: "device-trust", device: act.device, outcome: act.on ? "allowed" : "ask-each" })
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
        } else if (!this.#listed(facts, key)) return "Only a device on your device list revokes another's grants: pair this one first."
        if (grant.scope.kind === "thread" && this.#workspace?.grants.delete(JSON.stringify([grant.device, grant.scope.thread]))) this.#deps.changed?.()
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
        if (!this.#listed(facts, key)) return "Only a device on your device list takes another off it."
        const pin = this.#state.pin
        if (!pin) return "This device hasn't read the list yet."
        const entry = await signKeyEntry({ env: facts.env, account: facts.account, seq: pin.seq + 1, prev: pin.head, op: "remove", key: record, at: this.#now() }, key)
        const posted = await this.#deps.account.post(DEVICE_TRUST_KEYS_PATH, entry)
        return posted.ok ? undefined : posted.why
      }
    }
  }
}
