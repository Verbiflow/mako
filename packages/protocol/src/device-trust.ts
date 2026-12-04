import type { webcrypto } from "node:crypto"
import { z } from "zod"
import type { Json } from "./ids.js"

type CryptoKeyPair = webcrypto.CryptoKeyPair

/**
 * Device grants: a Thread elsewhere (in the cloud, or on another of the person's devices) acts on a device only under a
 * grant that device itself signed, and the device checks it on every call. The account carries everything here and
 * can forge none of it:
 *
 * - **Device keys.** Each device holds a P-256 signing key (the Secure Enclave on a Mac that has one, else a software
 *   key in the OS's secret store). The person's devices are a hash-chained list of those keys (`KeyEntry`): the first
 *   device starts it (`genesis`), and every later entry is signed by a key already on it: a device added after a
 *   six-digit code shown on it was typed on a trusted one (`add`, `pairingCode`), a device's own new key (`rotate`), a
 *   device taken off (`remove`). A device pins the list's head it last read, so the account can't fork or roll it back.
 * - **Grants.** What a device lets one Thread (`thread`, at most `THREAD_GRANT_MOST_MS`) or one Apex and its Fins
 *   (`apex`, standing, at most `STANDING_GRANT_MOST_MS`) do there, by capability (`DEVICE_CAPABILITIES`), until it
 *   expires. Only the device itself signs one, so no device approves for any but itself, and only it renews one.
 * - **Revocations.** Any key on the list revokes a grant (`Revoke`); the account tells the device at once
 *   (`device-trust-changed`), and the device's own Settings › Devices revokes it there.
 * - **Runners.** Whoever calls holds a short-lived runner key, endorsed by a certificate (`RunnerCert`, at most
 *   `RUNNER_CERT_MOST_MS`): Mako's cloud signs one for a cloud machine's Thread with its platform key, which each build
 *   pins; a trusted device signs one for itself. Each call carries the grant, the certificate and a request signed by
 *   the runner key over the call's digest, the time and a nonce used once (`DeviceCallAuth`).
 *
 * Every object names the cloud it belongs to (`env`, the gateway's origin) and the account, and is refused elsewhere.
 * Signatures are ECDSA P-256 over SHA-256, raw r‖s (IEEE P1363), base64url; keys are SPKI DER, base64url. Each object
 * is signed as `mako-device-trust/1 <kind>` and its canonical JSON (keys sorted at every depth), without its signatures.
 */

/** Where a desktop reads and adds to its account's device trust: the key list, grants, revocations and pairings. */
export const DEVICE_TRUST_PATH = "/v1/devices/trust"
export const DEVICE_TRUST_KEYS_PATH = "/v1/devices/trust/keys"
export const DEVICE_TRUST_GRANTS_PATH = "/v1/devices/trust/grants"
export const DEVICE_TRUST_REVOKES_PATH = "/v1/devices/trust/revokes"
export const DEVICE_TRUST_PAIRINGS_PATH = "/v1/devices/trust/pairings"
export function deviceTrustPairingPath(id: string, step?: "answer" | "reveal"): string {
  return `${DEVICE_TRUST_PAIRINGS_PATH}/${encodeURIComponent(id)}${step ? `/${step}` : ""}`
}

/** Where a cloud machine's host asks for a certificate on its runner key, for its own Thread. */
export function machineRunnerCertPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/runner-cert`
}

/** Where a cloud machine's host reads the grants the person's devices gave its Thread, or its Apex. */
export function machineDeviceGrantsPath(machine: string): string {
  return `/v1/machines/${encodeURIComponent(machine)}/devices/grants`
}

const DAY_MS = 86_400_000
/** A grant for one Thread lasts at most a week. */
export const THREAD_GRANT_MOST_MS = 7 * DAY_MS
/** A standing grant, for one Apex and its Fins, lasts at most 30 days, and only its device renews it. */
export const STANDING_GRANT_MOST_MS = 30 * DAY_MS
/** A runner's certificate lasts at most an hour. */
export const RUNNER_CERT_MOST_MS = 3_600_000
/** A request is taken within five minutes of when it says it was signed, either way. */
export const REQUEST_SKEW_MS = 5 * 60_000
/** A pairing waits five minutes for its code. */
export const PAIRING_MS = 5 * 60_000
/** The most of a list a device reads: keys ever on it, grants and revocations standing. */
export const TRUST_KEYS_MOST = 256
export const TRUST_GRANTS_MOST = 1_024

/**
 * What a grant lets its Thread do on the device: run commands (`run`), read and write files and folders (`files`),
 * reach its ports and network (`ports`), see and use its screen, apps and browser (`computer`), and copy one of its
 * sign-ins to the cloud (`sign-ins`).
 */
export const DEVICE_CAPABILITIES = ["run", "files", "ports", "computer", "sign-ins"] as const
export const DeviceCapabilitySchema = z.enum(DEVICE_CAPABILITIES)
export type DeviceCapability = z.infer<typeof DeviceCapabilitySchema>

/** How a device holds its key: in the Secure Enclave, sealed by the OS's secret store, or in a file of its own. */
export const KEY_POSTURES = ["secure-enclave", "keychain", "file"] as const
export const KeyPostureSchema = z.enum(KEY_POSTURES)
export type KeyPosture = z.infer<typeof KeyPostureSchema>

/**
 * How a device treats a call from elsewhere: `off`, as before grants (its switch and the Thread's access alone);
 * `observe`, every call checked and one that would fail written down, never refused; `enforce`, refused without a grant.
 */
export const PROTECTION_MODES = ["off", "observe", "enforce"] as const
export const ProtectionModeSchema = z.enum(PROTECTION_MODES)
export type ProtectionMode = z.infer<typeof ProtectionModeSchema>

const B64U = z.string().regex(/^[A-Za-z0-9_-]+$/)
const Sig = B64U.min(80).max(100)
const Spki = B64U.min(80).max(200)
const KeyId = B64U.length(22)
const Ms = z.number().int().nonnegative().safe()
const Env = z.string().min(1).max(200)
const Id = z.string().min(1).max(200)
const Label = z.string().max(200)

/** A device's key as the list holds it. */
export const KeyRecordSchema = z.lazy(() => z.object({
  id: KeyId,
  spki: Spki,
  device: Id,
  name: Label,
  posture: KeyPostureSchema,
}).strict())
export type KeyRecord = z.infer<typeof KeyRecordSchema>

/** One entry of the person's key list. `proof` is the entered key's own signature of its possession (`possession`). */
export const KeyEntrySchema = z.lazy(() => z.object({
  kind: z.literal("key-entry"),
  v: z.literal(1),
  env: Env,
  account: Id,
  seq: z.number().int().nonnegative().max(TRUST_KEYS_MOST * 4),
  prev: z.union([z.literal(""), B64U.length(43)]),
  op: z.enum(["genesis", "add", "rotate", "remove"]),
  key: KeyRecordSchema,
  by: KeyId,
  at: Ms,
  sig: Sig,
  proof: Sig.optional(),
}).strict())
export type KeyEntry = z.infer<typeof KeyEntrySchema>

/** Whom a grant is for: one Thread, or one Apex and every Fin under it. `label` is what the device's person read. */
export const GrantScopeSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("thread"), thread: Id, label: Label }).strict(),
  z.object({ kind: z.literal("apex"), apex: Id, label: Label }).strict(),
]))
export type GrantScope = z.infer<typeof GrantScopeSchema>

/** A device's grant, signed by its own key (`key`). */
export const GrantSchema = z.lazy(() => z.object({
  kind: z.literal("grant"),
  v: z.literal(1),
  id: z.uuid(),
  env: Env,
  account: Id,
  device: Id,
  key: KeyId,
  scope: GrantScopeSchema,
  caps: z.array(DeviceCapabilitySchema).min(1).max(DEVICE_CAPABILITIES.length),
  at: Ms,
  expires: Ms,
  /** The grant this one renews, which it replaces. */
  renews: z.uuid().optional(),
  sig: Sig,
}).strict())
export type Grant = z.infer<typeof GrantSchema>

/** A grant revoked, signed by any key on the person's list. */
export const RevokeSchema = z.lazy(() => z.object({
  kind: z.literal("revoke"),
  v: z.literal(1),
  id: z.uuid(),
  env: Env,
  account: Id,
  device: Id,
  grant: z.uuid(),
  by: KeyId,
  at: Ms,
  sig: Sig,
}).strict())
export type Revoke = z.infer<typeof RevokeSchema>

/**
 * A runner key's certificate: Mako's cloud's for a cloud machine's Thread (`platform`, naming the Thread, and the Apex
 * it is or runs under when the account knows it), or a trusted device's for itself (`device`), whose word on which of
 * its Threads calls, and under which Apex, the request carries.
 */
export const RunnerCertSchema = z.lazy(() => z.object({
  kind: z.literal("runner"),
  v: z.literal(1),
  env: Env,
  account: Id,
  issuer: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("platform"), key: KeyId }).strict(),
    z.object({ kind: z.literal("device"), key: KeyId, device: Id }).strict(),
  ]),
  runner: Spki,
  thread: Id.optional(),
  apex: Id.optional(),
  machine: Id.optional(),
  at: Ms,
  expires: Ms,
  sig: Sig,
}).strict())
export type RunnerCert = z.infer<typeof RunnerCertSchema>

/** What a call's runner signs: the device, who calls, what it does (its action, and the call's digest), when, a nonce. */
export const DeviceRequestSchema = z.lazy(() => z.object({
  device: Id,
  thread: Id,
  apex: Id.optional(),
  action: z.string().min(1).max(64),
  digest: B64U.length(43),
  nonce: B64U.min(22).max(64),
  at: Ms,
}).strict())
export type DeviceRequest = z.infer<typeof DeviceRequestSchema>

/** What every call from elsewhere carries for its device to check. */
export const DeviceCallAuthSchema = z.lazy(() => z.object({
  v: z.literal(1),
  cert: RunnerCertSchema,
  grant: GrantSchema.optional(),
  req: DeviceRequestSchema,
  sig: Sig,
}).strict())
export type DeviceCallAuth = z.infer<typeof DeviceCallAuthSchema>

/**
 * Why a device refused a call, or would have (`observe`). Each is said to the caller and in the device's audit, so a
 * break anywhere in the chain is named.
 */
export const DEVICE_TRUST_REFUSALS = [
  "auth-missing",
  "platform-unpinned",
  "runner-cert-invalid",
  "runner-cert-expired",
  "runner-cert-elsewhere",
  "caller-key-unknown",
  "request-signature-invalid",
  "request-stale",
  "request-replayed",
  "request-mismatch",
  "grant-missing",
  "grant-invalid",
  "grant-other-device",
  "grant-expired",
  "grant-revoked",
  "scope-mismatch",
  "capability-missing",
  "denied",
] as const
export const DeviceTrustRefusalSchema = z.enum(DEVICE_TRUST_REFUSALS)
export type DeviceTrustRefusal = z.infer<typeof DeviceTrustRefusalSchema>

/** A pairing as the new device starts it: its key, its possession proof, and a commitment to its nonce. */
export const PairingStartSchema = z.lazy(() => z.object({
  id: z.uuid(),
  key: KeyRecordSchema,
  proof: Sig,
  commit: B64U.length(43),
}).strict())
export type PairingStart = z.infer<typeof PairingStartSchema>

/** A trusted device's answer: its key and its own nonce. */
export const PairingAnswerSchema = z.lazy(() => z.object({ by: KeyId, spki: Spki, nonce: B64U.length(43), name: Label }).strict())
export type PairingAnswer = z.infer<typeof PairingAnswerSchema>

/** The new device's nonce, revealed once it has the answer. */
export const PairingRevealSchema = z.lazy(() => z.object({ nonce: B64U.length(43) }).strict())
export type PairingReveal = z.infer<typeof PairingRevealSchema>

/** A pairing as the account holds it, step by step. */
export const PairingSchema = z.lazy(() => z.object({
  key: KeyRecordSchema,
  proof: Sig,
  commit: B64U.length(43),
  id: z.uuid(),
  at: Ms,
  expires: Ms,
  answer: PairingAnswerSchema.optional(),
  reveal: PairingRevealSchema.optional(),
}).strict())
export type Pairing = z.infer<typeof PairingSchema>

/** All of an account's device trust, as a desktop reads it; `revision` counts its changes. */
export const DeviceTrustSchema = z.lazy(() => z.object({
  keys: z.array(KeyEntrySchema).max(TRUST_KEYS_MOST * 4),
  grants: z.array(GrantSchema).max(TRUST_GRANTS_MOST),
  revokes: z.array(RevokeSchema).max(TRUST_GRANTS_MOST * 4),
  pairings: z.array(PairingSchema).max(16),
  revision: z.number().int().nonnegative(),
}).strict())
export type DeviceTrust = z.infer<typeof DeviceTrustSchema>

/** The grants a cloud machine's Thread holds, by device, as the account answers it. */
export const MachineGrantsAnswerSchema = z.lazy(() => z.object({ grants: z.array(GrantSchema).max(TRUST_GRANTS_MOST) }).strict())
export type MachineGrantsAnswer = z.infer<typeof MachineGrantsAnswerSchema>

export const RunnerCertAskSchema = z.lazy(() => z.object({ runner: Spki }).strict())
export const RunnerCertAnswerSchema = z.lazy(() => z.object({ cert: RunnerCertSchema }).strict())

/** Why the account refused an object, said to the device that posted it. */
export const TrustPostAnswerSchema = z.lazy(() => z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), revision: z.number().int().nonnegative() }).strict(),
  z.object({ ok: z.literal(false), why: z.string().max(500) }).strict(),
]))
export type TrustPostAnswer = z.infer<typeof TrustPostAnswerSchema>

// ── Encoding ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function toBase64Url(bytes: Uint8Array): string {
  let text = ""
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4))
  const bytes = new Uint8Array(plain.length)
  for (let index = 0; index < plain.length; index += 1) bytes[index] = plain.charCodeAt(index)
  return bytes
}

/** What's signed and digested: JSON, whose objects may leave a field out (`undefined`, never written). */
export type Canonical = Json | undefined | readonly Canonical[] | { readonly [key: string]: Canonical }

/** JSON with keys sorted at every depth and nothing absent written: the same text for the same value, everywhere. */
export function canonicalJson(value: Canonical): string {
  if (Array.isArray(value)) return `[${value.map((each: Canonical) => canonicalJson(each)).join(",")}]`
  if (value instanceof Object)
    return `{${Object.entries(value).filter(([, each]) => each !== undefined).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([key, each]: [string, Canonical]) => `${JSON.stringify(key)}:${canonicalJson(each)}`).join(",")}}`
  return JSON.stringify(value)
}

/** SHA-256 of some bytes, base64url. */
export async function sha256Url(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
}

/** SHA-256 of a text's UTF-8, base64url. */
export function sha256OfText(text: string): Promise<string> {
  return sha256Url(new TextEncoder().encode(text))
}

/** A key's ID: the first 22 characters of its SPKI's SHA-256, base64url (132 bits). */
export async function keyIdOf(spki: string): Promise<string> {
  return (await sha256Url(fromBase64Url(spki))).slice(0, 22)
}

/** The bytes an object is signed as: its kind and its canonical JSON, without the fields that are its signatures. */
export function signedBytes(kind: string, value: { readonly [key: string]: Canonical }, without: readonly string[] = ["sig", "proof"]): Uint8Array<ArrayBuffer> {
  const rest = Object.fromEntries(Object.entries(value).filter(([key]) => !without.includes(key)))
  return new TextEncoder().encode(`mako-device-trust/1 ${kind}\n${canonicalJson(rest)}`)
}

/** What signs: a device's key wherever it's held, or a runner's in memory. */
export interface TrustSigner {
  readonly id: string
  readonly spki: string
  sign(bytes: Uint8Array<ArrayBuffer>): Promise<string>
}

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const

/** A software signer around a WebCrypto key pair: a runner's, or a device's where no enclave holds one. */
export async function softwareSigner(pair: CryptoKeyPair): Promise<TrustSigner> {
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)))
  return {
    id: await keyIdOf(spki),
    spki,
    sign: async (bytes) => toBase64Url(new Uint8Array(await crypto.subtle.sign(SIGN, pair.privateKey, bytes))),
  }
}

/** A new P-256 key pair; `extractable` for a device's software key, which its store keeps. */
export function newKeyPair(extractable = false): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDSA, extractable, ["sign", "verify"])
}

/** Whether `sig` is `spki`'s signature of `bytes`; any malformed part is a no. */
export async function verifySignature(spki: string, sig: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("spki", fromBase64Url(spki), ECDSA, false, ["verify"])
    return await crypto.subtle.verify(SIGN, key, fromBase64Url(sig), bytes)
  } catch {
    return false
  }
}

// ── The key list ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a key signs to say it is held by its device, on the account, in this cloud: an entry's `proof`, a pairing's. */
export function possession(env: string, account: string, key: KeyRecord): Uint8Array<ArrayBuffer> {
  return signedBytes("key-possession", { env, account, key })
}

/** An entry's hash: what the next entry names as `prev`, and what a device pins. */
export function keyEntryHash(entry: KeyEntry): Promise<string> {
  return sha256OfText(canonicalJson(entry))
}

/** An entry, signed by `by` (and proven by `held`, the entered key, for `genesis`, `add` and `rotate`). */
export async function signKeyEntry(body: Omit<KeyEntry, "kind" | "v" | "sig" | "proof" | "by">, by: TrustSigner, held?: TrustSigner): Promise<KeyEntry> {
  const unsigned = { kind: "key-entry" as const, v: 1 as const, ...body, by: by.id }
  const sig = await by.sign(signedBytes("key-entry", unsigned))
  const proof = body.op === "add" || body.op === "rotate" ? await held?.sign(possession(body.env, body.account, body.key)) : undefined
  return { ...unsigned, sig, ...(proof && { proof }) }
}

/** The list read whole: the keys live on it now, its head and its length; or where and why it broke. */
export type KeyListRead =
  | { ok: true; live: ReadonlyMap<string, KeyRecord>; ever: ReadonlySet<string>; head: string; seq: number }
  | { ok: false; seq: number; why: string }

/** Where a device last read the list: it takes only a list that keeps what it read. */
export type KeyListPin = { seq: number; head: string }

/** Reads the person's key list from its start, every entry against the keys live before it, and against `pin`. */
export async function readKeyList(entries: readonly KeyEntry[], expect: { env: string; account: string; pin?: KeyListPin }): Promise<KeyListRead> {
  const live = new Map<string, KeyRecord>()
  const ever = new Set<string>()
  let head = ""
  for (const [seq, entry] of entries.entries()) {
    const broke = (why: string): KeyListRead => ({ ok: false, seq, why })
    if (entry.seq !== seq || entry.prev !== head) return broke("out of order")
    if (entry.env !== expect.env || entry.account !== expect.account) return broke("of another account or cloud")
    if (entry.key.id !== (await keyIdOf(entry.key.spki))) return broke("a key whose ID isn't its own")
    const bytes = signedBytes("key-entry", entry)
    if ((entry.op === "genesis") !== (seq === 0)) return broke("a list starts once, with its first entry")
    const signer = entry.op === "genesis" ? entry.key : live.get(entry.by)
    if (!signer || (entry.op === "genesis" && entry.by !== entry.key.id)) return broke("signed by a key not on the list")
    if (!(await verifySignature(signer.spki, entry.sig, bytes))) return broke("a signature that doesn't verify")
    switch (entry.op) {
      case "genesis":
        live.set(entry.key.id, entry.key)
        break
      case "add":
      case "rotate": {
        if (ever.has(entry.key.id) || live.has(entry.key.id)) return broke("a key that was on the list before")
        if (!entry.proof || !(await verifySignature(entry.key.spki, entry.proof, possession(entry.env, entry.account, entry.key)))) return broke("a key whose holder didn't sign for it")
        if (entry.op === "rotate") {
          if (signer.device !== entry.key.device) return broke("a device's key rotated by another device")
          live.delete(signer.id)
        } else if ([...live.values()].some((each) => each.device === entry.key.device)) return broke("a second key for one device")
        live.set(entry.key.id, entry.key)
        break
      }
      case "remove": {
        const removed = live.get(entry.key.id)
        if (!removed || removed.spki !== entry.key.spki) return broke("a key removed that isn't on the list")
        if (live.size === 1) return broke("the last key removed")
        live.delete(entry.key.id)
        break
      }
    }
    ever.add(entry.key.id)
    head = await keyEntryHash(entry)
    if (expect.pin && expect.pin.seq === seq && expect.pin.head !== head) return broke("a list other than the one this device read before")
  }
  if (expect.pin && entries.length <= expect.pin.seq) return { ok: false, seq: entries.length, why: "a list shorter than the one this device read before" }
  if (!entries.length) return { ok: false, seq: 0, why: "no list yet" }
  return { ok: true, live, ever, head, seq: entries.length - 1 }
}

// ── Grants, revocations, runners ────────────────────────────────────────────────────────────────────────────────────

/** A grant's longest life by its scope. */
export function grantMostMs(scope: GrantScope): number {
  return scope.kind === "thread" ? THREAD_GRANT_MOST_MS : STANDING_GRANT_MOST_MS
}

export async function signGrant(body: Omit<Grant, "kind" | "v" | "sig" | "key">, device: TrustSigner): Promise<Grant> {
  if (body.expires - body.at > grantMostMs(body.scope) || body.expires <= body.at) throw new Error("A grant's life is longer than its scope's most, or none.")
  const unsigned = { kind: "grant" as const, v: 1 as const, ...body, key: device.id }
  return { ...unsigned, sig: await device.sign(signedBytes("grant", unsigned)) }
}

export async function signRevoke(body: Omit<Revoke, "kind" | "v" | "sig" | "by">, by: TrustSigner): Promise<Revoke> {
  const unsigned = { kind: "revoke" as const, v: 1 as const, ...body, by: by.id }
  return { ...unsigned, sig: await by.sign(signedBytes("revoke", unsigned)) }
}

export async function signRunnerCert(body: Omit<RunnerCert, "kind" | "v" | "sig">, issuer: TrustSigner): Promise<RunnerCert> {
  if (body.expires - body.at > RUNNER_CERT_MOST_MS || body.expires <= body.at) throw new Error("A runner's certificate lasts at most an hour.")
  const unsigned = { kind: "runner" as const, v: 1 as const, ...body }
  return { ...unsigned, sig: await issuer.sign(signedBytes("runner", unsigned)) }
}

/** Whether a grant verifies on its own: signed by `key`, the device's, for that device, account and cloud. */
export async function grantSigned(grant: Grant, expect: { env: string; account: string; device: string; key: { id: string; spki: string } }): Promise<boolean> {
  return grant.env === expect.env && grant.account === expect.account && grant.device === expect.device && grant.key === expect.key.id
    && grant.expires - grant.at <= grantMostMs(grant.scope) && await verifySignature(expect.key.spki, grant.sig, signedBytes("grant", grant))
}

/** Whether a revocation verifies: signed by a key live on the person's list, in this account and cloud. */
export async function revokeSigned(revoke: Revoke, expect: { env: string; account: string; live: ReadonlyMap<string, KeyRecord> }): Promise<boolean> {
  const by = expect.live.get(revoke.by)
  return !!by && revoke.env === expect.env && revoke.account === expect.account && await verifySignature(by.spki, revoke.sig, signedBytes("revoke", revoke))
}

/** A call's digest: SHA-256 of its canonical JSON. */
export function callDigest(call: Canonical): Promise<string> {
  return sha256OfText(canonicalJson(call))
}

/** A fresh nonce: 16 random bytes. */
export function newNonce(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
}

/** A runner's request signed: what `verifyDeviceCall` checks. */
export async function signDeviceCall(parts: { cert: RunnerCert; grant?: Grant; req: DeviceRequest }, runner: TrustSigner): Promise<DeviceCallAuth> {
  return { v: 1, cert: parts.cert, ...(parts.grant && { grant: parts.grant }), req: parts.req, sig: await runner.sign(signedBytes("request", parts.req)) }
}

/** Nonces a device took, each kept until its request couldn't be taken anyway. */
export interface NonceBook {
  /** False when `nonce` was used before; otherwise keeps it until `until` and says true. */
  use(nonce: string, until: number): boolean
}

/** A nonce book in memory, its spent nonces dropped once past. */
export class MemoryNonceBook implements NonceBook {
  readonly #until = new Map<string, number>()
  #swept = 0
  constructor(private readonly now: () => number = Date.now) {}
  use(nonce: string, until: number): boolean {
    const now = this.now()
    if (now - this.#swept > 60_000) {
      for (const [each, end] of this.#until) if (end < now) this.#until.delete(each)
      this.#swept = now
    }
    if (this.#until.has(nonce)) return false
    this.#until.set(nonce, until)
    return true
  }
  get size(): number {
    return this.#until.size
  }
}

/** What a device knows to check a call: who it is, its own key, the keys it pinned and the list's, what was revoked. */
export type DeviceTrustContext = {
  env: string
  account: string
  device: string
  own: { id: string; spki: string }
  /** The platform keys this build pins for `env`; none and a cloud runner's call can't be checked. */
  platform: readonly string[]
  /** The person's keys live on the list, as this device last read it. */
  live: ReadonlyMap<string, KeyRecord>
  revoked: (grant: string) => boolean
  nonces: NonceBook
  now: number
}

/** The call as the device read it: which Thread says it calls, what it does, and what that needs. */
export type DeviceCallFacts = { thread?: string; action: string; digest: string; needs: DeviceCapability | undefined }

export type DeviceCallVerdict =
  | { ok: true; grant?: Grant; thread: string; apex?: string; cert: RunnerCert }
  | { ok: false; refusal: DeviceTrustRefusal; why: string; grant?: Grant; thread?: string; apex?: string; cert?: RunnerCert }

/**
 * Checks one call from elsewhere, in order: the runner's certificate (a pinned platform key's, or a live device key's),
 * unexpired, of this cloud and account; the request's signature by the runner, its time and nonce, and that it is this
 * call to this device for the Thread the certificate names; then the grant: this device's own signature, unexpired,
 * unrevoked, for the calling Thread or its Apex, with what the call needs. A call that needs nothing passes without one.
 * A nonce is spent only once the request's signature verified, so a forged call can't burn one.
 */
export async function verifyDeviceCall(auth: DeviceCallAuth | undefined, context: DeviceTrustContext, facts: DeviceCallFacts): Promise<DeviceCallVerdict> {
  if (!auth) return { ok: false, refusal: "auth-missing", why: "The call carries no grant or runner certificate: its caller is a Mako from before device grants." }
  const { cert, req } = auth
  const named = { thread: req.thread, ...(req.apex && { apex: req.apex }), cert, ...(auth.grant && { grant: auth.grant }) }
  const refuse = (refusal: DeviceTrustRefusal, why: string): DeviceCallVerdict => ({ ok: false, refusal, why, ...named })
  if (cert.env !== context.env || cert.account !== context.account) return refuse("runner-cert-elsewhere", "The runner's certificate is for another account or cloud.")
  if (cert.issuer.kind === "platform") {
    const issuer = cert.issuer.key
    const pinned = await Promise.all(context.platform.map(async (spki) => ({ spki, id: await keyIdOf(spki) })))
    if (!pinned.length) return refuse("platform-unpinned", `This build of Mako pins no platform key for ${context.env}, so a cloud runner can't be checked.`)
    const key = pinned.find((each) => each.id === issuer)
    if (!key || !(await verifySignature(key.spki, cert.sig, signedBytes("runner", cert)))) return refuse("runner-cert-invalid", "The runner's certificate isn't signed by Mako's pinned platform key.")
    if (cert.thread === undefined) return refuse("runner-cert-invalid", "The cloud runner's certificate names no Thread.")
  } else {
    const key = context.live.get(cert.issuer.key)
    if (!key || key.device !== cert.issuer.device) return refuse("caller-key-unknown", "The calling device's key isn't on the person's device list: pair it in Settings › Devices.")
    if (!(await verifySignature(key.spki, cert.sig, signedBytes("runner", cert)))) return refuse("runner-cert-invalid", "The runner's certificate isn't signed by the calling device's key.")
  }
  if (context.now >= cert.expires || cert.at - REQUEST_SKEW_MS > context.now || cert.expires - cert.at > RUNNER_CERT_MOST_MS) return refuse("runner-cert-expired", "The runner's certificate expired.")
  if (!(await verifySignature(cert.runner, auth.sig, signedBytes("request", req)))) return refuse("request-signature-invalid", "The request isn't signed by the runner's key.")
  if (Math.abs(context.now - req.at) > REQUEST_SKEW_MS) return refuse("request-stale", "The request was signed more than five minutes from now.")
  if (req.device !== context.device || req.action !== facts.action || req.digest !== facts.digest || (facts.thread !== undefined && cert.issuer.kind === "device" && req.thread !== facts.thread))
    return refuse("request-mismatch", "The request was signed for another call, device or Thread.")
  if (cert.issuer.kind === "platform" && (req.thread !== cert.thread || req.apex !== cert.apex)) return refuse("request-mismatch", "The request names another Thread or Apex than the runner's certificate.")
  if (!context.nonces.use(req.nonce, req.at + REQUEST_SKEW_MS * 2)) return refuse("request-replayed", "The request was made before: its nonce was used.")
  if (!facts.needs) return { ok: true, thread: req.thread, ...(req.apex && { apex: req.apex }), cert, ...(auth.grant && { grant: auth.grant }) }
  const grant = auth.grant
  if (!grant) return refuse("grant-missing", "No grant from this device for this Thread.")
  if (grant.device !== context.device) return refuse("grant-other-device", "The grant is another device's.")
  if (!(await grantSigned(grant, { env: context.env, account: context.account, device: context.device, key: context.own }))) return refuse("grant-invalid", "The grant isn't signed by this device's key.")
  if (context.now >= grant.expires) return refuse("grant-expired", "The grant expired.")
  if (context.revoked(grant.id)) return refuse("grant-revoked", "The grant was revoked.")
  const covers = grant.scope.kind === "thread" ? grant.scope.thread === req.thread : grant.scope.apex === req.apex || grant.scope.apex === req.thread
  if (!covers) return refuse("scope-mismatch", "The grant is for another Thread or Apex.")
  if (!grant.caps.includes(facts.needs)) return refuse("capability-missing", `The grant doesn't let it ${CAPABILITY_WORDS[facts.needs]}.`)
  return { ok: true, grant, thread: req.thread, ...(req.apex && { apex: req.apex }), cert }
}

/** What each capability lets a Thread do, as a sentence's end reads it. */
export const CAPABILITY_WORDS = {
  run: "run commands",
  files: "read and write files",
  ports: "reach its ports and network",
  computer: "see and use its screen, apps and browser",
  "sign-ins": "copy its sign-ins to the cloud",
} as const satisfies Record<DeviceCapability, string>

/**
 * What a control action needs of a grant. `status`, `help` and `capabilities` say only what Mako is, and need none.
 * A program's `dispatch` of a command runs one; any other dispatch drives the screen, as the session's actions do.
 */
export function capabilityOf(action: string, command?: { operation?: { kind?: unknown } }): DeviceCapability | undefined {
  // `approval` reads where the person's answer to one of the caller's own calls stands: it reveals nothing of the device.
  if (action === "status" || action === "help" || action === "capabilities" || action === "approval") return undefined
  if (action === "exec" || action.startsWith("exec-")) return "run"
  if (action === "dispatch") return command?.operation?.kind === "command" ? "run" : "computer"
  if (action === "files" || action.startsWith("xfer-")) return "files"
  if (action.startsWith("net-")) return "ports"
  if (action.startsWith("secret-")) return "sign-ins"
  if (action.startsWith("mako:agents-")) return "run"
  return "computer"
}

// ── Pairing ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A nonce and its commitment, for a pairing's start. */
export async function pairingNonce(): Promise<{ nonce: string; commit: string }> {
  const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  return { nonce, commit: await sha256Url(fromBase64Url(nonce)) }
}

/** Whether a revealed nonce is the one committed to. */
export async function pairingRevealed(commit: string, nonce: string): Promise<boolean> {
  return (await sha256Url(fromBase64Url(nonce))) === commit
}

/**
 * The six digits both devices show: of both keys and both nonces. The new device committed to its nonce before it saw
 * the trusted one's, so whoever sits between can't choose keys that land on the same digits but by a one in a million chance.
 */
export async function pairingCode(parts: { newSpki: string; trustedSpki: string; newNonce: string; trustedNonce: string }): Promise<string> {
  const digest = fromBase64Url(await sha256OfText(`mako-device-pairing/1\n${parts.newSpki}\n${parts.trustedSpki}\n${parts.newNonce}\n${parts.trustedNonce}`))
  const number = ((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0
  return String(number % 1_000_000).padStart(6, "0")
}

/** A grant's or a pairing's time left, as Settings says it. */
export function timeLeftWords(ms: number): string {
  if (ms <= 0) return "expired"
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))} min left`
  if (ms < DAY_MS) return `${Math.round(ms / 3_600_000)} h left`
  return `${Math.round(ms / DAY_MS)} days left`
}
