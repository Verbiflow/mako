import type * as NodeCrypto from "node:crypto"
import { z } from "zod"

type Algorithm = NodeCrypto.webcrypto.Algorithm

/*
 * ML-DSA-65 (FIPS 204) for device trust (`device-trust.ts`): keys are SPKI DER and private keys PKCS #8 DER, as the
 * P-256 half's are, and every signature carries a context string. Two runtimes, one format:
 *
 * - Node and Electron sign and verify through `node:crypto`, whose OpenSSL or BoringSSL has ML-DSA and says nothing of it.
 *   Their WebCrypto has it too, but prints an ExperimentalWarning into the host's output the first time it's used.
 * - A runtime without those native operations uses WebCrypto's `ML-DSA-65`.
 *
 * The two meet on the wire only, and each verifies the other's signatures (`packages/protocol/test/device-trust.mjs`).
 */

const NAME = "ML-DSA-65"
const NODE_TYPE = "ml-dsa-65"
/** An ML-DSA-65 public key's bytes, its SPKI's, and a signature's. */
export const ML_DSA_65_PUBLIC_BYTES = 1_952
export const ML_DSA_65_SPKI_BYTES = 1_974
export const ML_DSA_65_SIGNATURE_BYTES = 3_309
/** What every ML-DSA-65 SPKI begins with: its algorithm (2.16.840.1.101.3.4.3.18) and the key's BIT STRING header. */
const SPKI_PREFIX = Uint8Array.from([0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12, 0x03, 0x82, 0x07, 0xa1, 0x00])

/** The optional Node builtin; its presence alone does not mean it supports ML-DSA. */
function nodeCrypto(): typeof NodeCrypto | undefined {
  try {
    return globalThis.process?.getBuiltinModule?.("node:crypto")
  } catch {
    return undefined
  }
}

/** WebCrypto's ML-DSA-65 parameters: its name, and the context (FIPS 204) its signature is under. */
function webParams(context: Uint8Array<ArrayBuffer>): Algorithm {
  // Node's typings know no ML-DSA parameters yet; `context` is WebCrypto's own for ML-DSA (ContextParams).
  const params = { name: NAME, context }
  return params
}

/** What WebCrypto gives of an ML-DSA private key's JWK (`AKP`): its public half, base64url. */
const AkpJwkSchema = z.lazy(() => z.object({ pub: z.string() }))

/** Whether `spki` is an ML-DSA-65 public key's SPKI: its length and its algorithm. */
export function isMlDsa65Spki(spki: Uint8Array): boolean {
  return spki.length === ML_DSA_65_SPKI_BYTES && SPKI_PREFIX.every((byte, index) => spki[index] === byte)
}

/** The SPKI of a raw ML-DSA-65 public key (FIPS 204's encoding), as CryptoKit gives it. */
export function mlDsa65SpkiOfRaw(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  if (raw.length !== ML_DSA_65_PUBLIC_BYTES) throw new Error(`An ML-DSA-65 public key is ${ML_DSA_65_PUBLIC_BYTES} bytes, not ${raw.length}.`)
  const spki = new Uint8Array(ML_DSA_65_SPKI_BYTES)
  spki.set(SPKI_PREFIX)
  spki.set(raw, SPKI_PREFIX.length)
  return spki
}

/** Whether `signature` is `spki`'s ML-DSA-65 signature of `bytes` under `context`; any malformed part is a no. */
export async function mlDsa65Verify(spki: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>, bytes: Uint8Array<ArrayBuffer>, context: Uint8Array<ArrayBuffer>): Promise<boolean> {
  if (!isMlDsa65Spki(spki) || signature.length !== ML_DSA_65_SIGNATURE_BYTES) return false
  const node = nodeCrypto()
  if (node) {
    try {
      const key = node.createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" })
      if (key.asymmetricKeyType !== NODE_TYPE) throw new Error("This builtin doesn't expose an ML-DSA-65 public key.")
      return node.verify(null, bytes, { key, context }, signature)
    } catch {
      // A partial builtin may import the key but lack verification. Try the same algorithm and context in WebCrypto.
    }
  }
  try {
    const key = await crypto.subtle.importKey("spki", spki, { name: NAME }, false, ["verify"])
    return await crypto.subtle.verify(webParams(context), key, signature, bytes)
  } catch {
    return false
  }
}

/** An ML-DSA-65 private key ready to sign: its public half's SPKI, and its signature of any bytes under a context. */
export interface MlDsa65Key {
  readonly spki: Uint8Array<ArrayBuffer>
  sign(bytes: Uint8Array<ArrayBuffer>, context: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>
}

/** A tab needs no private key encoding. Let its WebCrypto own the key for its entire lifetime. */
export async function newWebMlDsa65Key(): Promise<MlDsa65Key> {
  // Node's WebCrypto typings still treat an unlisted algorithm as a symmetric key.
  const generate = (): Promise<NodeCrypto.webcrypto.CryptoKeyPair | NodeCrypto.webcrypto.CryptoKey> =>
    crypto.subtle.generateKey({ name: NAME }, false, ["sign", "verify"])
  const pair = await generate()
  if (!("privateKey" in pair) || pair.privateKey.extractable) throw new Error("This browser cannot hold an ML-DSA-65 key.")
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))
  if (!isMlDsa65Spki(spki)) throw new Error("This browser cannot export the ML-DSA-65 public key.")
  return { spki, sign: async (bytes, context) => new Uint8Array(await crypto.subtle.sign(webParams(context), pair.privateKey, bytes)) }
}

/** An ML-DSA-65 private key from its PKCS #8 (either form: its seed alone, or the seed and the expanded key). */
export async function mlDsa65Key(pkcs8: Uint8Array<ArrayBuffer>): Promise<MlDsa65Key> {
  // A deferred fallback must open the same key even if the caller later reuses its input buffer.
  const encoded = pkcs8.slice()
  const node = nodeCrypto()
  if (node) {
    try {
      const key = node.createPrivateKey({ key: Buffer.from(encoded), format: "der", type: "pkcs8" })
      if (key.asymmetricKeyType !== NODE_TYPE) throw new Error("That isn't an ML-DSA-65 private key.")
      const spki = new Uint8Array(node.createPublicKey(key).export({ type: "spki", format: "der" }))
      if (!isMlDsa65Spki(spki)) throw new Error("That isn't an ML-DSA-65 public key.")
      let fallback: Promise<MlDsa65Key> | undefined
      return { spki, sign: async (bytes, context) => {
        try {
          const signature = new Uint8Array(node.sign(null, bytes, { key, context }))
          if (signature.length !== ML_DSA_65_SIGNATURE_BYTES) throw new Error("This builtin didn't return an ML-DSA-65 signature.")
          return signature
        } catch {
          fallback ??= webKey(encoded)
          return (await fallback).sign(bytes, context)
        }
      } }
    } catch {
      // Key import or public-key export may be unsupported even when the builtin exists.
    }
  }
  return webKey(encoded)
}

/** The same key and context through native WebCrypto when the Node operation is unavailable. */
async function webKey(pkcs8: Uint8Array<ArrayBuffer>): Promise<MlDsa65Key> {
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: NAME }, true, ["sign"])
  // WebCrypto hands out the public half only from a JWK of the private one, whose `pub` it is.
  const jwk = AkpJwkSchema.safeParse(await crypto.subtle.exportKey("jwk", key)).data
  if (!jwk) throw new Error("This runtime's WebCrypto doesn't give an ML-DSA-65 key's public half.")
  const raw = Uint8Array.from(atob(jwk.pub.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0))
  return { spki: mlDsa65SpkiOfRaw(raw), sign: async (bytes, context) => new Uint8Array(await crypto.subtle.sign(webParams(context), key, bytes)) }
}

/** What an ML-DSA-65 private key's PKCS #8 in its seed form (RFC 9881) holds before its 32-byte seed. */
const SEED_PKCS8_PREFIX = Uint8Array.from([0x30, 0x34, 0x02, 0x01, 0x00, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12, 0x04, 0x22, 0x80, 0x20])

/**
 * A new ML-DSA-65 private key, as PKCS #8 in its seed form: what a software device key or a runner keeps. Its seed is
 * 32 random bytes, from which FIPS 204 derives the key, so every runtime makes and reads it alike.
 */
export function newMlDsa65Pkcs8(): Uint8Array<ArrayBuffer> {
  const pkcs8 = new Uint8Array(SEED_PKCS8_PREFIX.length + 32)
  pkcs8.set(SEED_PKCS8_PREFIX)
  pkcs8.set(crypto.getRandomValues(new Uint8Array(32)), SEED_PKCS8_PREFIX.length)
  return pkcs8
}
