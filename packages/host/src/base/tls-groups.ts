import tls from "node:tls"

/**
 * The key-exchange groups a Mako process offers as a TLS client, the hybrid post-quantum one first: X25519 with
 * ML-KEM-768 (FIPS 203), so traffic recorded today can't be read later by breaking X25519 alone. X25519, P-256 and
 * P-384 follow for servers that don't speak it yet, which answer with a retry and cost one round trip.
 *
 * Node 24 on OpenSSL 3.5 already offers it by default. Electron's Node, which runs the packaged host and the Cursor
 * SDK child, is built on BoringSSL and offers X25519 alone unless told otherwise: on 2026-12-02 Electron 43's Node
 * (24.22.1) negotiated `X25519` with a TLS endpoint, and `X25519MLKEM768` once these groups were set.
 */
export const POST_QUANTUM_TLS_GROUPS = "X25519MLKEM768:X25519:P-256:P-384"

/** What `preferPostQuantumTls` did: set the groups, kept a default someone chose, or found a TLS library without them. */
export type TlsGroupsOutcome = "set" | "kept" | "unsupported"

/**
 * Makes `POST_QUANTUM_TLS_GROUPS` this process's default for every TLS connection it makes (`fetch`, WebSockets,
 * `https`), once, where a process starts. Each thread has its own copy of `node:tls`, so a worker that makes
 * connections calls it too. A default someone set on purpose (`--tls-…` or code before this) is kept, and a TLS library
 * that doesn't know the groups keeps its own, so a connection never fails for asking.
 */
export function preferPostQuantumTls(): TlsGroupsOutcome {
  if (tls.DEFAULT_ECDH_CURVE !== "auto") return tls.DEFAULT_ECDH_CURVE === POST_QUANTUM_TLS_GROUPS ? "set" : "kept"
  try {
    tls.createSecureContext({ ecdhCurve: POST_QUANTUM_TLS_GROUPS })
  } catch {
    return "unsupported"
  }
  tls.DEFAULT_ECDH_CURVE = POST_QUANTUM_TLS_GROUPS
  return "set"
}
