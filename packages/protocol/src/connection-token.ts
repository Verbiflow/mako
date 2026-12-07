import { z } from "zod"
import { mlDsa65SpkiOfRaw, mlDsa65Verify } from "./ml-dsa.js"

/**
 * A connection token checked away from the gateway that signed it, as a device's direct listener checks the tokens
 * clients offer it (`direct-routes.ts`): the token is a JWT the gateway signs with ML-DSA-65 (or, until it runs out, a
 * retired Ed25519 key), and the gateway publishes every key it still accepts at `CONNECTION_KEYS_PATH`. A token is taken
 * when one of those keys signed it in the algorithm that key verifies (the header can't choose another), it names the
 * gateway's own issuer and audience, and it hasn't run out. Its claims say who it speaks for: the account (`sub`), the
 * device (`did`), the device's kind (`dkd`) and the account's entitlements (`ent`).
 */

/** Where a gateway publishes the public half of every connection key it accepts. */
export const CONNECTION_KEYS_PATH = "/.well-known/jwks.json"

const B64U = z.string().regex(/^[A-Za-z0-9_-]*$/)

/** One published key: ML-DSA-65 (`AKP`) or Ed25519 (`OKP`), by its `kid`. Any other is passed over. */
const ConnectionKeySchema = z.lazy(() => z.discriminatedUnion("kty", [
  z.object({ kty: z.literal("AKP"), alg: z.literal("ML-DSA-65"), pub: B64U.min(1), kid: z.string().min(1) }),
  z.object({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), x: B64U.min(1), kid: z.string().min(1) }),
]))
export type ConnectionKey = z.infer<typeof ConnectionKeySchema>

/** The keys a gateway publishes, each read on its own: one of a kind this build doesn't know is left out. */
export const ConnectionKeysSchema = z.lazy(() => z.object({ keys: z.array(z.unknown()).max(64) }).transform(({ keys }) => keys.flatMap((key) => {
  const read = ConnectionKeySchema.safeParse(key)
  return read.success ? [read.data] : []
})))

const HeaderSchema = z.lazy(() => z.object({ alg: z.string(), kid: z.string() }))
const ClaimsSchema = z.lazy(() => z.object({
  sub: z.string().min(1).max(200),
  did: z.string().min(1).max(200),
  dkd: z.string().min(1).max(40),
  ent: z.array(z.string()).max(64).default([]),
  exp: z.number().int(),
  iat: z.number().int().optional(),
  iss: z.string().min(1).max(200),
  // One audience or several: read as a list either way.
  aud: z.union([z.string().transform((audience) => [audience]), z.array(z.string())]),
}))

const SaidClaimsSchema = z.lazy(() => z.object({ iss: z.string().optional(), sub: z.string().optional(), did: z.string().optional() }))

/**
 * The longest a gateway's connection token lives: the gateway's `CONNECTION_TOKEN_SECONDS`, which an environment may
 * make shorter, never longer. What refuses a device's tokens before they run out holds the refusal at least this long.
 */
export const CONNECTION_TOKEN_LONGEST_MS = 5 * 60_000

/** Who a token speaks for, and until when (seconds since 1970). */
export type ConnectionPrincipal = {
  userId: string
  deviceId: string
  deviceKind: string
  entitlements: string[]
  expiresAt: number
  issuer: string
}

export class ConnectionTokenError extends Error {
  readonly reason: "expired" | "invalid" | "unknown-key"

  constructor(reason: "expired" | "invalid" | "unknown-key", message: string) {
    super(message)
    this.name = "ConnectionTokenError"
    this.reason = reason
  }
}

/** What a token says of itself, unchecked: for a holder reading its own token's issuer, never for trusting one. */
export function connectionTokenClaims(token: string): { iss?: string; sub?: string; did?: string } | undefined {
  try {
    const claims: unknown = JSON.parse(decodeText(token.split(".")[1] ?? ""))
    return SaidClaimsSchema.safeParse(claims).data
  } catch {
    return undefined
  }
}

/**
 * Checks a connection token against a gateway's published keys. `issuer`: the gateway's own (`mako:<env>`), as the
 * checker's own token names it, so a token another cloud signed is refused even were its keys the same; unsaid, any
 * `mako:` issuer is taken with its own audience. Throws `ConnectionTokenError` for anything it doesn't take, with
 * `unknown-key` when no published key has the token's `kid` (the keys may have moved on: read them again).
 */
export async function verifyConnectionToken(token: string, keys: readonly ConnectionKey[], options: { issuer?: string; now?: number } = {}): Promise<ConnectionPrincipal> {
  const parts = token.split(".")
  if (parts.length !== 3 || token.length > 16_384) throw new ConnectionTokenError("invalid", "Not a connection token")
  // SAFETY: checked just above that the token splits into exactly three parts.
  const [head, body, signature] = parts as [string, string, string]
  let header: z.infer<typeof HeaderSchema>
  let claims: z.infer<typeof ClaimsSchema>
  try {
    header = HeaderSchema.parse(JSON.parse(decodeText(head)))
    claims = ClaimsSchema.parse(JSON.parse(decodeText(body)))
  } catch {
    throw new ConnectionTokenError("invalid", "The token can't be read")
  }
  const key = keys.find((each) => each.kid === header.kid)
  if (!key) throw new ConnectionTokenError("unknown-key", "No published key signed this token")
  const signed = new TextEncoder().encode(`${head}.${body}`)
  const bytes = decodeBytes(signature)
  if (!(await verified(key, header.alg, signed, bytes))) throw new ConnectionTokenError("invalid", "The token's signature doesn't verify")
  const audiences = claims.aud
  if (!claims.iss.startsWith("mako:") || (options.issuer !== undefined && claims.iss !== options.issuer) || !audiences.includes(`${claims.iss}:connect`))
    throw new ConnectionTokenError("invalid", "The token is for another cloud")
  if (claims.exp * 1000 <= (options.now ?? Date.now())) throw new ConnectionTokenError("expired", "The token has run out")
  return { userId: claims.sub, deviceId: claims.did, deviceKind: claims.dkd, entitlements: claims.ent, expiresAt: claims.exp, issuer: claims.iss }
}

/** A signature in the one algorithm its key verifies: ML-DSA-65 under JOSE's empty context, or Ed25519. */
async function verified(key: ConnectionKey, alg: string, signed: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>): Promise<boolean> {
  if (key.kty === "AKP") {
    if (alg !== "ML-DSA-65") return false
    try {
      return await mlDsa65Verify(mlDsa65SpkiOfRaw(decodeBytes(key.pub)), signature, signed, new Uint8Array(0))
    } catch {
      return false
    }
  }
  if (alg !== "EdDSA" && alg !== "Ed25519") return false
  try {
    const imported = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: key.x }, { name: "Ed25519" }, false, ["verify"])
    return await crypto.subtle.verify({ name: "Ed25519" }, imported, signature, signed)
  } catch {
    return false
  }
}

function decodeBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/")
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (char) => char.charCodeAt(0))
}

function decodeText(value: string): string {
  return new TextDecoder().decode(decodeBytes(value))
}
