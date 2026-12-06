import { generateKeyPairSync, sign, X509Certificate, randomBytes } from "node:crypto"

/**
 * The certificate a device's local-network listener (`direct-network.ts`) serves: its own, self-signed, on a P-256 key
 * that never leaves its data folder. Nothing on the network vouches for it, and nothing needs to: a client learns it
 * from the device itself, through the account's authenticated path (`mako:direct-routes`), and trusts it on that one
 * route alone, so a machine on the same Wi-Fi can't stand in for the device.
 *
 * Node makes keys but not certificates, so the certificate is written here as DER (RFC 5280): version 3, a random
 * serial, the device's runtime as subject and issuer, ECDSA with SHA-256, and a basic-constraints extension marking it
 * its own authority, which is what lets a client hold it as the only trust anchor of the route.
 */

/** A certificate lasts a year, and is made again a month before it ends. */
export const DIRECT_CERT_DAYS = 365
export const DIRECT_CERT_RENEW_DAYS = 30
const DAY_MS = 86_400_000

export type DirectCertificate = { key: string; cert: string; notAfter: number }

export function makeDirectCertificate(commonName: string, now = Date.now()): DirectCertificate {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const spki = publicKey.export({ type: "spki", format: "der" })
  const name = seq(set(seq(oid(OID_COMMON_NAME), tlv(0x0c, Buffer.from(commonName.slice(0, 64), "utf8")))))
  const notBefore = now - DAY_MS
  const notAfter = now + DIRECT_CERT_DAYS * DAY_MS
  // A positive serial of 16 random bytes: the top bit cleared so its DER INTEGER needs no padding byte.
  const serial = randomBytes(16)
  serial[0] = serial[0]! & 0x7f | 0x01
  const algorithm = seq(oid(OID_ECDSA_SHA256))
  const extensions = tlv(0xa3, seq(seq(oid(OID_BASIC_CONSTRAINTS), tlv(0x01, Buffer.from([0xff])), tlv(0x04, seq(tlv(0x01, Buffer.from([0xff])))))))
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([0x02]))),
    tlv(0x02, serial),
    algorithm,
    name,
    seq(time(notBefore), time(notAfter)),
    name,
    spki,
    extensions,
  )
  const signature = sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" })
  const der = seq(tbs, algorithm, tlv(0x03, Buffer.concat([Buffer.from([0x00]), signature])))
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: pem("CERTIFICATE", der),
    notAfter,
  }
}

/** Whether a kept certificate is still good to serve for a while: its own, parseable, and not near its end. */
export function directCertificateCurrent(kept: DirectCertificate, now = Date.now()): boolean {
  try {
    const cert = new X509Certificate(kept.cert)
    return Date.parse(cert.validTo) - now > DIRECT_CERT_RENEW_DAYS * DAY_MS
  } catch {
    return false
  }
}

/** A certificate's SHA-256 fingerprint as Node's TLS reports a peer's (`fingerprint256`). */
export function certificateFingerprint(cert: string): string {
  return new X509Certificate(cert).fingerprint256
}

const OID_COMMON_NAME = "2.5.4.3"
const OID_ECDSA_SHA256 = "1.2.840.10045.4.3.2"
const OID_BASIC_CONSTRAINTS = "2.5.29.19"

function tlv(tag: number, value: Buffer): Buffer {
  const length = value.length
  const head = length < 0x80 ? Buffer.from([tag, length]) : length < 0x100 ? Buffer.from([tag, 0x81, length]) : Buffer.from([tag, 0x82, length >> 8, length & 0xff])
  return Buffer.concat([head, value])
}

function seq(...parts: Buffer[]): Buffer {
  return tlv(0x30, Buffer.concat(parts))
}

function set(...parts: Buffer[]): Buffer {
  return tlv(0x31, Buffer.concat(parts))
}

function oid(dotted: string): Buffer {
  const [first, second, ...rest] = dotted.split(".").map(Number)
  const bytes = [first! * 40 + second!]
  for (const arc of rest) {
    const chunk = [arc & 0x7f]
    for (let value = arc >> 7; value > 0; value >>= 7) chunk.unshift((value & 0x7f) | 0x80)
    bytes.push(...chunk)
  }
  return tlv(0x06, Buffer.from(bytes))
}

/** UTCTime before 2050, GeneralizedTime from then (RFC 5280 §4.1.2.5). */
function time(at: number): Buffer {
  const iso = new Date(at).toISOString().replace(/[-:T]/g, "").slice(0, 14)
  return iso < "20500101000000" ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${iso}Z`))
}

function pem(label: string, der: Buffer): string {
  const body = der.toString("base64").replace(/.{64}/g, "$&\n").trimEnd()
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`
}
