import tls from "node:tls"

/**
 * The key-exchange groups a Mako process offers as a TLS client where its TLS library doesn't offer the hybrid
 * post-quantum one by default: X25519 with ML-KEM-768 (FIPS 203) first, so traffic recorded today can't be read later by
 * breaking X25519 alone, then X25519, P-256 and P-384, BoringSSL's own default list, so no group is dropped.
 *
 * Only Electron's Node needs it: it runs the packaged host and the Cursor SDK child, is built on BoringSSL, and offers
 * `X25519:P-256:P-384` alone unless told otherwise. Given this list, BoringSSL sends a key share for X25519MLKEM768 and
 * one for X25519 in its first ClientHello, so a server without ML-KEM answers at once rather than with a retry
 * (`scripts/test-tls-groups.ts` reads the ClientHello). On 2026-12-03 Electron 43's Node (24.22.1) negotiated `X25519`
 * with a loopback server offering ML-KEM, and `X25519MLKEM768` once these groups were set.
 */
export const POST_QUANTUM_TLS_GROUPS = "X25519MLKEM768:X25519:P-256:P-384"

/**
 * Whether the TLS library's own default already offers X25519MLKEM768. OpenSSL does from 3.5: its default sends key
 * shares for X25519MLKEM768 and X25519 and offers eight groups. Replacing that with a list would send one key share,
 * so a server without ML-KEM would ask for a retry (a round trip), and would drop groups. Electron's BoringSSL reports
 * OpenSSL `0.0.0`.
 */
export function defaultOffersPostQuantumTls(openssl = process.versions.openssl): boolean {
  const [major = 0, minor = 0] = openssl.split(".").map(Number)
  return major > 3 || (major === 3 && minor >= 5)
}

/**
 * What `preferPostQuantumTls` did: left a default that already offers the hybrid group, set the groups, kept a default
 * someone chose, or found a TLS library without them.
 */
export type TlsGroupsOutcome = "default" | "set" | "kept" | "unsupported"

/**
 * Makes this process's TLS connections (`fetch`, WebSockets, `https`) offer X25519MLKEM768, once, where a process
 * starts: the runtime's default where it already does (Node on OpenSSL 3.5 and later), else `POST_QUANTUM_TLS_GROUPS`.
 * Each thread has its own copy of `node:tls`, so a worker that makes connections calls it too. A default someone set on
 * purpose (`--tls-…` or code before this) is kept, and a TLS library that doesn't know the groups keeps its own, so a
 * connection never fails for asking.
 */
export function preferPostQuantumTls(): TlsGroupsOutcome {
  if (tls.DEFAULT_ECDH_CURVE !== "auto") return tls.DEFAULT_ECDH_CURVE === POST_QUANTUM_TLS_GROUPS ? "set" : "kept"
  if (defaultOffersPostQuantumTls()) return "default"
  try {
    tls.createSecureContext({ ecdhCurve: POST_QUANTUM_TLS_GROUPS })
  } catch {
    return "unsupported"
  }
  tls.DEFAULT_ECDH_CURVE = POST_QUANTUM_TLS_GROUPS
  return "set"
}
