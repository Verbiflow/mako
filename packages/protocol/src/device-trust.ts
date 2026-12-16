import type { webcrypto } from "node:crypto"
import { z } from "zod"
import type { Json } from "./ids.js"
import { mlDsa65Key, mlDsa65SpkiOfRaw, mlDsa65Verify, newMlDsa65Pkcs8 } from "./ml-dsa.js"

export { ML_DSA_65_PUBLIC_BYTES, ML_DSA_65_SIGNATURE_BYTES, ML_DSA_65_SPKI_BYTES } from "./ml-dsa.js"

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
 *
 * **Signatures.** A key is P-256 alone (every key made before hybrid signatures) or hybrid: a P-256 key and an ML-DSA-65
 * key (FIPS 204) together (`KeyRecord.mldsa`, a runner's `runnerMldsa`, a pinned `PlatformKey.mldsa`), whose ID is the
 * hash of both halves, so neither can be dropped from it. What a key signs it signs its own way, and it verifies only
 * that way (`seal`, `sealed`):
 *
 * - P-256 alone: ECDSA over SHA-256, raw r‖s (IEEE P1363), base64url, of `mako-device-trust/1 <kind>\n` and the object's
 *   canonical JSON (keys sorted at every depth) without its signatures. The `sig` is that string.
 * - Hybrid: both halves of the same bytes, `mako-device-trust/2 <kind>\n` and the canonical JSON, the ML-DSA half under
 *   the context `mako-device-trust/2 ecdsa-p256+ml-dsa-65`; the `sig` is `{p256, mldsa}`, and it verifies only when
 *   both do. A hybrid key's object signed P-256 alone is refused (the downgrade), and neither half verifies in a P-256
 *   context: its bytes start `/2`, which no P-256 signature here signs.
 *
 * So forging anything a hybrid key signs takes breaking both ECDSA P-256 and ML-DSA-65. Keys are SPKI DER, base64url,
 * both halves. An object that carries any hybrid part (a hybrid key, or a hybrid signature) is `v: 2`, and only such
 * an object is: one a P-256 key signed about P-256 keys stays `v: 1`, byte for byte as before, so builds from before
 * read it. A build from before reads no `v: 2` object: its schemas are strict, so a list, grant or certificate holding
 * one fails to parse whole there. A call carries a hybrid auth in `hybrid` beside `auth` (`CarriedAuth`), which such a
 * build drops unread, and it reads the call as one from before grants.
 *
 * A device on P-256 alone moves to a hybrid key by the list's `rotate`, signed by its old key, with the new key's
 * hybrid proof of possession (`signKeyEntry`); after it the old key signs nothing the list takes, though a revocation it
 * signed before its rotation still stands (`RetiredKey`). A hybrid key never vouches for one without an ML-DSA half
 * (`add`, `rotate`). A cloud whose pinned platform keys include a hybrid one is held to hybrid certificates on hybrid
 * runners (`verifyDeviceCall`); one pinned by P-256 keys alone is checked by its P-256 certificates (`carriedAuth`).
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
 * The most of one object's JSON a device posts to its account (a list entry, a grant, a revocation, a pairing's step).
 * A hybrid key's entry is the largest: an ML-DSA-65 key (2,632 characters) and two hybrid signatures (about 4,500
 * each), some 12 KB.
 */
export const DEVICE_TRUST_OBJECT_BYTES = 16 * 1024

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
/** An ML-DSA-65 key's SPKI (1,974 bytes) and signature (3,309 bytes), base64url. */
const MlDsaSpki = B64U.length(2_632)
const MlDsaSig = B64U.length(4_412)
const KeyId = B64U.length(22)
const Ms = z.number().int().nonnegative().safe()
const Env = z.string().min(1).max(200)
const Id = z.string().min(1).max(200)
const Label = z.string().max(200)
const Version = z.lazy(() => z.union([z.literal(1), z.literal(2)]))

/** A hybrid key's signature: its P-256 half's and its ML-DSA-65 half's, of the same bytes. */
export const HybridSigSchema = z.lazy(() => z.object({ p256: Sig, mldsa: MlDsaSig }).strict())
export type HybridSig = z.infer<typeof HybridSigSchema>
/** A signature as an object carries it: P-256 alone, a string, from a key without an ML-DSA half; else hybrid. */
export const TrustSig = z.lazy(() => z.union([Sig, HybridSigSchema]))
export type TrustSig = z.infer<typeof TrustSig>

/** Whether a value carries any hybrid part: an ML-DSA key, or a hybrid signature. Exactly such an object is `v: 2`. */
export function carriesHybrid(value: Canonical): boolean {
  if (Array.isArray(value)) return value.some((each) => carriesHybrid(each))
  if (!(value instanceof Object)) return false
  return Object.entries(value).some(([key, each]) => each !== undefined
    && ((key === "mldsa" || key === "runnerMldsa") || ((key === "sig" || key === "proof") && each instanceof Object) || carriesHybrid(each)))
}

const VERSION_WORDS = "An object is v2 exactly when it carries an ML-DSA key or a hybrid signature."
function versioned<T extends { v: 1 | 2 }>(value: T): boolean {
  return (value.v === 2) === carriesHybrid(value)
}

/** A device's key as the list holds it; `mldsa`, a hybrid key's ML-DSA-65 half and how it's held. */
export const KeyRecordSchema = z.lazy(() => z.object({
  id: KeyId,
  spki: Spki,
  device: Id,
  name: Label,
  posture: KeyPostureSchema,
  mldsa: z.object({ spki: MlDsaSpki, posture: KeyPostureSchema }).strict().optional(),
}).strict())
export type KeyRecord = z.infer<typeof KeyRecordSchema>

/** One entry of the person's key list. `proof` is the entered key's own signature of its possession (`possession`). */
export const KeyEntrySchema = z.lazy(() => z.object({
  kind: z.literal("key-entry"),
  v: Version,
  env: Env,
  account: Id,
  seq: z.number().int().nonnegative().max(TRUST_KEYS_MOST * 4),
  prev: z.union([z.literal(""), B64U.length(43)]),
  op: z.enum(["genesis", "add", "rotate", "remove"]),
  key: KeyRecordSchema,
  by: KeyId,
  at: Ms,
  sig: TrustSig,
  proof: TrustSig.optional(),
}).strict().refine(versioned, VERSION_WORDS))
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
  v: Version,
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
  sig: TrustSig,
}).strict().refine(versioned, VERSION_WORDS))
export type Grant = z.infer<typeof GrantSchema>

/** A grant revoked, signed by any key on the person's list. */
export const RevokeSchema = z.lazy(() => z.object({
  kind: z.literal("revoke"),
  v: Version,
  id: z.uuid(),
  env: Env,
  account: Id,
  device: Id,
  grant: z.uuid(),
  by: KeyId,
  at: Ms,
  sig: TrustSig,
}).strict().refine(versioned, VERSION_WORDS))
export type Revoke = z.infer<typeof RevokeSchema>

/**
 * A runner key's certificate: Mako's cloud's for a cloud machine's Thread (`platform`, naming the Thread, and the Apex
 * it is or runs under when the account knows it), or a trusted device's for itself (`device`), whose word on which of
 * its Threads calls, and under which Apex, the request carries. `runnerMldsa`: a hybrid runner key's ML-DSA-65 half,
 * which a hybrid issuer certifies every runner with.
 */
export const RunnerCertSchema = z.lazy(() => z.object({
  kind: z.literal("runner"),
  v: Version,
  env: Env,
  account: Id,
  issuer: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("platform"), key: KeyId }).strict(),
    z.object({ kind: z.literal("device"), key: KeyId, device: Id }).strict(),
  ]),
  runner: Spki,
  runnerMldsa: MlDsaSpki.optional(),
  thread: Id.optional(),
  apex: Id.optional(),
  machine: Id.optional(),
  at: Ms,
  expires: Ms,
  sig: TrustSig,
}).strict().refine(versioned, VERSION_WORDS))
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

/** What every call from elsewhere carries for its device to check: `v: 2` when any part of it is hybrid. */
export const DeviceCallAuthSchema = z.lazy(() => z.object({
  v: Version,
  cert: RunnerCertSchema,
  grant: GrantSchema.optional(),
  req: DeviceRequestSchema,
  sig: TrustSig,
}).strict().refine(versioned, VERSION_WORDS))
export type DeviceCallAuth = z.infer<typeof DeviceCallAuthSchema>

/**
 * What a call carries to be checked, by the names builds read it under. `auth` holds a `v: 1` auth alone, P-256 through
 * and through, as every build since grants reads it; `hybrid` holds a `v: 2` one, which a build from before hybrid
 * signatures drops unread (its strict schemas would refuse the whole call over it in `auth`), so to it the call is one
 * from before grants. A call may carry both: a cloud's certificate for older devices beside its hybrid one. Which one a
 * device checks follows what it pins for the cloud (`carriedAuth`): pinning a hybrid platform key, `hybrid` whenever
 * it's there, never falling back to `auth` when it fails; pinning P-256 keys alone, a cloud's `auth`, as before hybrid
 * certificates, since it can't check the hybrid platform key's.
 */
export const CarriedAuthSchema = z.lazy(() => z.object({
  auth: DeviceCallAuthSchema.refine((auth) => auth.v === 1, "auth holds a P-256 auth alone; a hybrid one goes in hybrid").optional(),
  hybrid: DeviceCallAuthSchema.refine((auth) => auth.v === 2, "hybrid holds a hybrid auth").optional(),
}).strict())
export type CarriedAuth = z.infer<typeof CarriedAuthSchema>

/** Each auth under the name a call carries it by: `v: 1` in `auth`, `v: 2` in `hybrid`. */
export function carry(...auths: ReadonlyArray<DeviceCallAuth | undefined>): CarriedAuth {
  const carried: CarriedAuth = {}
  for (const auth of auths) if (auth) carried[auth.v === 2 ? "hybrid" : "auth"] = auth
  return carried
}

/**
 * The auth a device checks of what a call carries, by the platform keys it pins for the call's cloud (`platform`):
 *
 * - Pinning a hybrid key: the hybrid auth whenever there is one, never the P-256 one beside it (the downgrade), and the
 *   P-256 one alone only to be refused (`verifyDeviceCall`).
 * - Pinning P-256 keys alone (production's pins before the cloud's hybrid key ships): a cloud's P-256 auth, the
 *   certificate it can check, as before hybrid certificates. A device's hybrid grant can't ride in a `v: 1` auth, so a
 *   runner carries it in the hybrid one, and it's taken from there: a grant verifies on its own (`grantSigned`).
 * - A runner certificate a device signed is checked against the person's list, which says whether its key is hybrid:
 *   the hybrid auth whenever there is one.
 *
 * One carried is that one.
 */
export function carriedAuth(carried: { auth?: DeviceCallAuth | undefined; hybrid?: DeviceCallAuth | undefined }, platform: readonly PlatformKey[]): DeviceCallAuth | undefined {
  const { auth, hybrid } = carried
  if (!auth || !hybrid || platform.some((key) => isHybrid(key)) || hybrid.cert.issuer.kind === "device") return hybrid ?? auth
  return auth.grant || !hybrid.grant ? auth : { ...auth, v: hybrid.grant.v, grant: hybrid.grant }
}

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
  proof: TrustSig,
  commit: B64U.length(43),
}).strict())
export type PairingStart = z.infer<typeof PairingStartSchema>

/** A trusted device's answer: its key (both halves of a hybrid one) and its own nonce. */
export const PairingAnswerSchema = z.lazy(() => z.object({ by: KeyId, spki: Spki, mldsa: MlDsaSpki.optional(), nonce: B64U.length(43), name: Label }).strict())
export type PairingAnswer = z.infer<typeof PairingAnswerSchema>

/** The new device's nonce, revealed once it has the answer. */
export const PairingRevealSchema = z.lazy(() => z.object({ nonce: B64U.length(43) }).strict())
export type PairingReveal = z.infer<typeof PairingRevealSchema>

/** A pairing as the account holds it, step by step. */
export const PairingSchema = z.lazy(() => z.object({
  key: KeyRecordSchema,
  proof: TrustSig,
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

/** A runner key to certify: its P-256 half, and its ML-DSA-65 half when it's hybrid. */
export const RunnerCertAskSchema = z.lazy(() => z.object({ runner: Spki, mldsa: MlDsaSpki.optional() }).strict())
export type RunnerCertAsk = z.infer<typeof RunnerCertAskSchema>
/**
 * The certificate on it; and, from a cloud that signs hybrid ones, `legacy`: a `v: 1` certificate on the runner's
 * P-256 half alone, signed by its P-256 platform key, which builds from before hybrid signatures check (`auth`). A
 * device that pins a hybrid key for the cloud refuses it.
 */
export const RunnerCertAnswerSchema = z.lazy(() => z.object({ cert: RunnerCertSchema, legacy: RunnerCertSchema.refine((cert) => cert.v === 1, "legacy is a v1 certificate").optional() }).strict())
export type RunnerCertAnswer = z.infer<typeof RunnerCertAnswerSchema>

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

/** The domain each scheme's signed bytes start with: P-256 alone, and hybrid. */
const P256_DOMAIN = "mako-device-trust/1"
const HYBRID_DOMAIN = "mako-device-trust/2"
/** The context (FIPS 204) every ML-DSA-65 half here signs under: the hybrid scheme's name. */
export const ML_DSA_CONTEXT = "mako-device-trust/2 ecdsa-p256+ml-dsa-65"

/**
 * A key's ID, 22 characters of base64url (132 bits): of a P-256 key, its SPKI's SHA-256; of a hybrid one, the SHA-256
 * of both halves under the hybrid domain, so the same P-256 half with or without an ML-DSA one is two keys.
 */
export async function keyIdOf(spki: string, mldsa?: string): Promise<string> {
  const digest = mldsa === undefined ? await sha256Url(fromBase64Url(spki)) : await sha256OfText(`${HYBRID_DOMAIN} key\n${spki}\n${mldsa}`)
  return digest.slice(0, 22)
}

/** The bytes a P-256 key signs an object as: its kind and its canonical JSON, without the fields that are its signatures. */
export function signedBytes(kind: string, value: { readonly [key: string]: Canonical }, without: readonly string[] = ["sig", "proof"]): Uint8Array<ArrayBuffer> {
  return domainBytes(P256_DOMAIN, kind, value, without)
}

/** The bytes both halves of a hybrid key sign an object as: as `signedBytes`, under the hybrid domain. */
export function hybridBytes(kind: string, value: { readonly [key: string]: Canonical }, without: readonly string[] = ["sig", "proof"]): Uint8Array<ArrayBuffer> {
  return domainBytes(HYBRID_DOMAIN, kind, value, without)
}

function domainBytes(domain: string, kind: string, value: { readonly [key: string]: Canonical }, without: readonly string[]): Uint8Array<ArrayBuffer> {
  const rest = Object.fromEntries(Object.entries(value).filter(([key]) => !without.includes(key)))
  return new TextEncoder().encode(`${domain} ${kind}\n${canonicalJson(rest)}`)
}

/** A hybrid key's ML-DSA-65 half, wherever it's held: its SPKI, and its signature of bytes under a context. */
export interface MlDsaHalf {
  readonly spki: string
  sign(bytes: Uint8Array<ArrayBuffer>, context: Uint8Array<ArrayBuffer>): Promise<string>
}

/** What signs: a device's key wherever it's held, or a runner's in memory. `sign` is its P-256 half's; `mldsa`, a hybrid key's other. */
export interface TrustSigner {
  readonly id: string
  readonly spki: string
  readonly mldsa?: MlDsaHalf
  sign(bytes: Uint8Array<ArrayBuffer>): Promise<string>
}

/** A key as a verifier reads it, as the list holds one (`KeyRecord`): its P-256 SPKI, and its ML-DSA-65 half's when it's hybrid. */
export type TrustKey = { readonly spki: string; readonly mldsa?: { readonly spki: string } | undefined }

/** A key a verifier names by its ID too: a device's own, as it checks its grants by it. */
export type NamedTrustKey = TrustKey & { readonly id: string }

/** Whether a key is hybrid. */
export function isHybrid(key: TrustKey | TrustSigner): boolean {
  return key.mldsa !== undefined
}

/** `signer`'s signature of an object, its own way: P-256 alone, or both halves of the same bytes (`HybridSig`). */
export async function seal(signer: TrustSigner, kind: string, unsigned: { readonly [key: string]: Canonical }): Promise<TrustSig> {
  if (!signer.mldsa) return signer.sign(signedBytes(kind, unsigned))
  const bytes = hybridBytes(kind, unsigned)
  const [p256, mldsa] = await Promise.all([signer.sign(bytes), signer.mldsa.sign(bytes, new TextEncoder().encode(ML_DSA_CONTEXT))])
  return { p256, mldsa }
}

/**
 * Whether `sig` is `key`'s signature of an object, the key's own way: a P-256 key's P-256 alone; a hybrid key's both
 * halves of the hybrid bytes, each verifying. A hybrid key's object signed P-256 alone is a no, as is anything malformed.
 */
export async function sealed(key: TrustKey, sig: TrustSig | undefined, kind: string, value: { readonly [key: string]: Canonical }, without?: readonly string[]): Promise<boolean> {
  const hybrid = HybridSigSchema.safeParse(sig).data
  if (!key.mldsa) {
    const p256 = Sig.safeParse(sig).data
    return p256 !== undefined && verifySignature(key.spki, p256, signedBytes(kind, value, without))
  }
  // A hybrid key's signature is both halves, or none.
  if (!hybrid) return false
  const bytes = hybridBytes(kind, value, without)
  const [p256, pq] = await Promise.all([verifySignature(key.spki, hybrid.p256, bytes), verifyMlDsa(key.mldsa.spki, hybrid.mldsa, bytes)])
  return p256 && pq
}

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const

/** A software ML-DSA-65 half from its PKCS #8, base64url: a device's software key's, a runner's, a platform key's. */
export async function mlDsaHalf(pkcs8: string): Promise<MlDsaHalf> {
  const key = await mlDsa65Key(fromBase64Url(pkcs8))
  return { spki: toBase64Url(key.spki), sign: async (bytes, context) => toBase64Url(await key.sign(bytes, context)) }
}

/** The SPKI, base64url, of a raw ML-DSA-65 public key (FIPS 204's encoding, as CryptoKit gives it), base64url. */
export function mlDsaSpkiOfRaw(raw: string): string {
  return toBase64Url(mlDsa65SpkiOfRaw(fromBase64Url(raw)))
}

/** A new ML-DSA-65 private key, PKCS #8, base64url: what a store keeps of a software key's ML-DSA half. */
export async function newMlDsaPkcs8(): Promise<string> {
  return toBase64Url(newMlDsa65Pkcs8())
}

/** A software signer around a WebCrypto P-256 key pair, and an ML-DSA-65 half for a hybrid one: a runner's, or a device's where no enclave holds one. */
export async function softwareSigner(pair: CryptoKeyPair, mldsa?: MlDsaHalf): Promise<TrustSigner> {
  const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)))
  return {
    id: await keyIdOf(spki, mldsa?.spki),
    spki,
    ...(mldsa && { mldsa }),
    sign: async (bytes) => toBase64Url(new Uint8Array(await crypto.subtle.sign(SIGN, pair.privateKey, bytes))),
  }
}

/** A new P-256 key pair; `extractable` for a device's software key, which its store keeps. */
export function newKeyPair(extractable = false): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDSA, extractable, ["sign", "verify"])
}

/** A new runner key in memory: hybrid unless asked for P-256 alone (a runner whose issuer is a P-256 key). */
export async function newRunnerSigner(hybrid = true): Promise<TrustSigner> {
  return softwareSigner(await newKeyPair(), hybrid ? await mlDsaHalf(await newMlDsaPkcs8()) : undefined)
}

/** Whether `sig` is `spki`'s P-256 signature of `bytes`; any malformed part is a no. */
export async function verifySignature(spki: string, sig: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("spki", fromBase64Url(spki), ECDSA, false, ["verify"])
    return await crypto.subtle.verify(SIGN, key, fromBase64Url(sig), bytes)
  } catch {
    return false
  }
}

/** Whether `sig` is `spki`'s ML-DSA-65 signature of `bytes` under the hybrid context; any malformed part is a no. */
export async function verifyMlDsa(spki: string, sig: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  try {
    return await mlDsa65Verify(fromBase64Url(spki), fromBase64Url(sig), bytes, new TextEncoder().encode(ML_DSA_CONTEXT))
  } catch {
    return false
  }
}

// ── The key list ────────────────────────────────────────────────────────────────────────────────────────────────────

/** What a P-256 key signs to say it is held by its device, on the account, in this cloud: an entry's `proof`, a pairing's. */
export function possession(env: string, account: string, key: KeyRecord): Uint8Array<ArrayBuffer> {
  return signedBytes("key-possession", { env, account, key })
}

/** A key's proof that it is held by its device, on the account, in this cloud: signed its own way (`seal`). */
export function possessionProof(env: string, account: string, key: KeyRecord, held: TrustSigner): Promise<TrustSig> {
  return seal(held, "key-possession", { env, account, key })
}

/** Whether `proof` is `key`'s own proof of its possession, its own way: both halves of a hybrid key. */
export function possessionProven(env: string, account: string, key: KeyRecord, proof: TrustSig | undefined): Promise<boolean> {
  return sealed(key, proof, "key-possession", { env, account, key })
}

/** An object's version: 2 when any part of it is hybrid. */
function versionOf(...hybrid: boolean[]): 1 | 2 {
  return hybrid.some(Boolean) ? 2 : 1
}

/** An entry's hash: what the next entry names as `prev`, and what a device pins. */
export function keyEntryHash(entry: KeyEntry): Promise<string> {
  return sha256OfText(canonicalJson(entry))
}

/**
 * An entry, signed by `by` (and proven by `held`, the entered key, for `add` and `rotate`), each its own way. A device
 * on a P-256 key moves to a hybrid one by `rotate`: signed by its old key, proven by both halves of its new one.
 */
export async function signKeyEntry(body: Omit<KeyEntry, "kind" | "v" | "sig" | "proof" | "by">, by: TrustSigner, held?: TrustSigner): Promise<KeyEntry> {
  const proving = body.op === "add" || body.op === "rotate" ? held : undefined
  const unsigned = { kind: "key-entry" as const, v: versionOf(isHybrid(by), body.key.mldsa !== undefined, proving !== undefined && isHybrid(proving)), ...body, by: by.id }
  const sig = await seal(by, "key-entry", unsigned)
  const proof = proving && (await possessionProof(body.env, body.account, body.key, proving))
  return { ...unsigned, sig, ...(proof && { proof }) }
}

/**
 * A key rotated out (`rotate`): it signs nothing new, but what it signed up to its rotation's time (`at`) stands, so a
 * revocation it signed before reaches a device that was offline through both.
 */
export type RetiredKey = { key: KeyRecord; at: number }

/** The list read whole: the keys live on it now, those rotated out, its head and its length; or where and why it broke. */
export type KeyListRead =
  | { ok: true; live: ReadonlyMap<string, KeyRecord>; retired: ReadonlyMap<string, RetiredKey>; ever: ReadonlySet<string>; head: string; seq: number }
  | { ok: false; seq: number; why: string }

/** Where a device last read the list: it takes only a list that keeps what it read. */
export type KeyListPin = { seq: number; head: string }

/** Reads the person's key list from its start, every entry against the keys live before it, and against `pin`. */
export async function readKeyList(entries: readonly KeyEntry[], expect: { env: string; account: string; pin?: KeyListPin }): Promise<KeyListRead> {
  const live = new Map<string, KeyRecord>()
  const retired = new Map<string, RetiredKey>()
  const ever = new Set<string>()
  let head = ""
  for (const [seq, entry] of entries.entries()) {
    const broke = (why: string): KeyListRead => ({ ok: false, seq, why })
    if (entry.seq !== seq || entry.prev !== head) return broke("out of order")
    if (entry.env !== expect.env || entry.account !== expect.account) return broke("of another account or cloud")
    if (entry.key.id !== (await keyIdOf(entry.key.spki, entry.key.mldsa?.spki))) return broke("a key whose ID isn't its own")
    if ((entry.op === "genesis") !== (seq === 0)) return broke("a list starts once, with its first entry")
    const signer = entry.op === "genesis" ? entry.key : live.get(entry.by)
    if (!signer && retired.has(entry.by)) return broke("signed by a key rotated out")
    if (!signer || (entry.op === "genesis" && entry.by !== entry.key.id)) return broke("signed by a key not on the list")
    // A hybrid key's entry carries both halves of its signature: one signed P-256 alone doesn't verify (`sealed`).
    if (!(await sealed(signer, entry.sig, "key-entry", entry))) return broke("a signature that doesn't verify")
    switch (entry.op) {
      case "genesis":
        live.set(entry.key.id, entry.key)
        break
      case "add":
      case "rotate": {
        if (ever.has(entry.key.id) || live.has(entry.key.id)) return broke("a key that was on the list before")
        if (!(await possessionProven(entry.env, entry.account, entry.key, entry.proof))) return broke("a key whose holder didn't sign for it")
        if (signer.mldsa && !entry.key.mldsa) return broke("a key with an ML-DSA half vouching for one without")
        if (entry.op === "rotate") {
          if (signer.device !== entry.key.device) return broke("a device's key rotated by another device")
          live.delete(signer.id)
          retired.set(signer.id, { key: signer, at: entry.at })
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
  return { ok: true, live, retired, ever, head, seq: entries.length - 1 }
}

// ── Grants, revocations, runners ────────────────────────────────────────────────────────────────────────────────────

/** A grant's longest life by its scope. */
export function grantMostMs(scope: GrantScope): number {
  return scope.kind === "thread" ? THREAD_GRANT_MOST_MS : STANDING_GRANT_MOST_MS
}

export async function signGrant(body: Omit<Grant, "kind" | "v" | "sig" | "key">, device: TrustSigner): Promise<Grant> {
  if (body.expires - body.at > grantMostMs(body.scope) || body.expires <= body.at) throw new Error("A grant's life is longer than its scope's most, or none.")
  const unsigned = { kind: "grant" as const, v: versionOf(isHybrid(device)), ...body, key: device.id }
  return { ...unsigned, sig: await seal(device, "grant", unsigned) }
}

export async function signRevoke(body: Omit<Revoke, "kind" | "v" | "sig" | "by">, by: TrustSigner): Promise<Revoke> {
  const unsigned = { kind: "revoke" as const, v: versionOf(isHybrid(by)), ...body, by: by.id }
  return { ...unsigned, sig: await seal(by, "revoke", unsigned) }
}

/** A runner's certificate, signed by `issuer` its own way. A hybrid issuer certifies only a hybrid runner (`runnerMldsa`). */
export async function signRunnerCert(body: Omit<RunnerCert, "kind" | "v" | "sig">, issuer: TrustSigner): Promise<RunnerCert> {
  if (body.expires - body.at > RUNNER_CERT_MOST_MS || body.expires <= body.at) throw new Error("A runner's certificate lasts at most an hour.")
  if (isHybrid(issuer) && body.runnerMldsa === undefined) throw new Error("A hybrid key certifies only a hybrid runner key.")
  const unsigned = { kind: "runner" as const, v: versionOf(isHybrid(issuer), body.runnerMldsa !== undefined), ...body }
  return { ...unsigned, sig: await seal(issuer, "runner", unsigned) }
}

/** Whether a grant verifies on its own: signed by `key`, the device's, its own way, for that device, account and cloud. */
export async function grantSigned(grant: Grant, expect: { env: string; account: string; device: string; key: NamedTrustKey }): Promise<boolean> {
  return grant.env === expect.env && grant.account === expect.account && grant.device === expect.device && grant.key === expect.key.id
    && grant.expires - grant.at <= grantMostMs(grant.scope) && await sealed(expect.key, grant.sig, "grant", grant)
}

/**
 * Whether a revocation verifies: signed, its own way, in this account and cloud, by a key live on the person's list, or
 * by one rotated out since (`retired`) as of before its rotation. A device that was offline while another revoked one
 * of its grants and then moved to a hybrid key still honours the revocation; the old key signs none after it.
 */
export async function revokeSigned(revoke: Revoke, expect: { env: string; account: string; live: ReadonlyMap<string, KeyRecord>; retired?: ReadonlyMap<string, RetiredKey> }): Promise<boolean> {
  const retired = expect.retired?.get(revoke.by)
  const by = expect.live.get(revoke.by) ?? (retired && revoke.at <= retired.at ? retired.key : undefined)
  return !!by && revoke.env === expect.env && revoke.account === expect.account && await sealed(by, revoke.sig, "revoke", revoke)
}

/** A call's digest: SHA-256 of its canonical JSON. */
export function callDigest(call: Canonical): Promise<string> {
  return sha256OfText(canonicalJson(call))
}

/** A fresh nonce: 16 random bytes. */
export function newNonce(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
}

/** A runner's request signed, its own way: what `verifyDeviceCall` checks. `v: 2` when any part of it is hybrid. */
export async function signDeviceCall(parts: { cert: RunnerCert; grant?: Grant; req: DeviceRequest }, runner: TrustSigner): Promise<DeviceCallAuth> {
  const sig = await seal(runner, "request", parts.req)
  const auth = { cert: parts.cert, ...(parts.grant && { grant: parts.grant }), req: parts.req, sig }
  return { v: versionOf(carriesHybrid(auth)), ...auth }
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

/** A platform key a build pins for a cloud: its P-256 SPKI, and its ML-DSA-65 half's when it's hybrid. */
export type PlatformKey = { spki: string; mldsa?: { spki: string } }

/** What a device knows to check a call: who it is, its own key, the keys it pinned and the list's, what was revoked. */
export type DeviceTrustContext = {
  env: string
  account: string
  device: string
  own: NamedTrustKey
  /**
   * The platform keys this build pins for `env`; none and a cloud runner's call can't be checked. Once one of them is
   * hybrid, the cloud's certificates must be hybrid too, on hybrid runners.
   */
  platform: readonly PlatformKey[]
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
  let issuer: TrustKey
  if (cert.issuer.kind === "platform") {
    const named = cert.issuer.key
    const pinned = await Promise.all(context.platform.map(async (key) => ({ ...key, id: await keyIdOf(key.spki, key.mldsa?.spki) })))
    if (!pinned.length) return refuse("platform-unpinned", `This build of Mako pins no platform key for ${context.env}, so a cloud runner can't be checked.`)
    const key = pinned.find((each) => each.id === named)
    if (!key || !(await sealed(key, cert.sig, "runner", cert))) return refuse("runner-cert-invalid", "The runner's certificate isn't signed by Mako's pinned platform key.")
    if (!key.mldsa && pinned.some((each) => each.mldsa)) return refuse("runner-cert-invalid", `This build pins a hybrid platform key (ECDSA P-256 and ML-DSA-65) for ${context.env}, and the runner's certificate is signed by P-256 alone.`)
    if (cert.thread === undefined) return refuse("runner-cert-invalid", "The cloud runner's certificate names no Thread.")
    issuer = key
  } else {
    const key = context.live.get(cert.issuer.key)
    if (!key || key.device !== cert.issuer.device) return refuse("caller-key-unknown", "The calling device's key isn't on the person's device list: pair it in Settings › Devices.")
    if (!(await sealed(key, cert.sig, "runner", cert))) return refuse("runner-cert-invalid", "The runner's certificate isn't signed by the calling device's key.")
    issuer = key
  }
  // A hybrid chain ends in a hybrid runner: a P-256 runner key would be its one link a quantum computer breaks.
  if (isHybrid(issuer) && cert.runnerMldsa === undefined) return refuse("runner-cert-invalid", "A hybrid key certified a runner key without an ML-DSA half.")
  if (context.now >= cert.expires || cert.at - REQUEST_SKEW_MS > context.now || cert.expires - cert.at > RUNNER_CERT_MOST_MS) return refuse("runner-cert-expired", "The runner's certificate expired.")
  if (!(await sealed({ spki: cert.runner, ...(cert.runnerMldsa && { mldsa: { spki: cert.runnerMldsa } }) }, auth.sig, "request", req))) return refuse("request-signature-invalid", "The request isn't signed by the runner's key.")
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
export async function pairingCode(parts: { newSpki: string; trustedSpki: string; newNonce: string; trustedNonce: string; newMldsa?: string | undefined; trustedMldsa?: string | undefined }): Promise<string> {
  // A hybrid key's code covers its ML-DSA half too.
  const keys = parts.newMldsa === undefined && parts.trustedMldsa === undefined
    ? `mako-device-pairing/1\n${parts.newSpki}\n${parts.trustedSpki}`
    : `mako-device-pairing/2\n${parts.newSpki}\n${parts.newMldsa ?? ""}\n${parts.trustedSpki}\n${parts.trustedMldsa ?? ""}`
  const digest = fromBase64Url(await sha256OfText(`${keys}\n${parts.newNonce}\n${parts.trustedNonce}`))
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
