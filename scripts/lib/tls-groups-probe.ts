// Run by `test-tls-groups.ts` in each runtime under test: what a client offers and negotiates with loopback servers,
// before and after `preferPostQuantumTls`. A tap between client and server reads the client's plaintext ClientHellos, so
// the probe sees the groups offered, the key shares sent in the first flight, and whether the server asked for a retry
// (a HelloRetryRequest makes the client send a second ClientHello). Prints one line of JSON.
import { readFileSync } from "node:fs"
import { connect as connectTcp, createServer as createTcpServer } from "node:net"
import { join } from "node:path"
import tls from "node:tls"
import { z } from "zod"
import { preferPostQuantumTls } from "@mako/host/base/tls-groups"
import type { Handshake, ProbeResult } from "./tls-groups-result.ts"

const ListeningSchema = z.object({ port: z.number() })
/** `getEphemeralKeyInfo` on a client: the group's name, or null before a handshake. */
const KeyInfoSchema = z.object({ name: z.string().optional() }).nullable()

const folder = process.argv[2]!
const credentials = { key: readFileSync(join(folder, "key.pem")), cert: readFileSync(join(folder, "cert.pem")) }

/** IANA TLS supported-group code points this probe names. */
const GROUP_NAMES = new Map<number, string>([
  [0x0017, "P-256"], [0x0018, "P-384"], [0x0019, "P-521"], [0x001d, "X25519"], [0x001e, "X448"],
  [0x0100, "ffdhe2048"], [0x0101, "ffdhe3072"], [0x0102, "ffdhe4096"], [0x0103, "ffdhe6144"], [0x0104, "ffdhe8192"],
  [0x11eb, "SecP256r1MLKEM768"], [0x11ec, "X25519MLKEM768"], [0x11ed, "SecP384r1MLKEM1024"], [0x6399, "X25519Kyber768Draft00"],
])
/** BoringSSL's GREASE values (RFC 8701), which say nothing about the groups chosen. */
const grease = (group: number) => (group & 0x0f0f) === 0x0a0a && group >> 8 === (group & 0xff)
const groupName = (group: number) => GROUP_NAMES.get(group) ?? `0x${group.toString(16).padStart(4, "0")}`

interface ClientHello { keyShares: string[]; supportedGroups: string[] }

/** The groups and key shares a ClientHello's body carries. */
function readClientHello(body: Buffer): ClientHello {
  let at = 2 + 32
  at += 1 + body.readUInt8(at)
  at += 2 + body.readUInt16BE(at)
  at += 1 + body.readUInt8(at)
  const end = at + 2 + body.readUInt16BE(at)
  at += 2
  const hello: ClientHello = { keyShares: [], supportedGroups: [] }
  while (at < end) {
    const type = body.readUInt16BE(at)
    const data = body.subarray(at + 4, at + 4 + body.readUInt16BE(at + 2))
    at += 4 + data.length
    if (type === 10) {
      for (let i = 2; i < 2 + data.readUInt16BE(0); i += 2) {
        const group = data.readUInt16BE(i)
        if (!grease(group)) hello.supportedGroups.push(groupName(group))
      }
    } else if (type === 51) {
      for (let i = 2; i < 2 + data.readUInt16BE(0); i += 4 + data.readUInt16BE(i + 2)) {
        const group = data.readUInt16BE(i)
        if (!grease(group)) hello.keyShares.push(groupName(group))
      }
    }
  }
  return hello
}

/** Reads the client's side of a connection: every plaintext handshake message, so every ClientHello it sends. */
function clientTap() {
  let pending = Buffer.alloc(0)
  let handshake = Buffer.alloc(0)
  const hellos: ClientHello[] = []
  return {
    hellos,
    push(chunk: Buffer) {
      pending = Buffer.concat([pending, chunk])
      const fragments = [handshake]
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt16BE(3)) {
        const length = pending.readUInt16BE(3)
        // Plaintext handshake records only: once keys are agreed the client's handshake travels as application data.
        if (pending[0] === 22) fragments.push(pending.subarray(5, 5 + length))
        pending = pending.subarray(5 + length)
      }
      handshake = Buffer.concat(fragments)
      while (handshake.length >= 4 && handshake.length >= 4 + handshake.readUIntBE(1, 3)) {
        const size = handshake.readUIntBE(1, 3)
        if (handshake[0] === 1) hellos.push(readClientHello(handshake.subarray(4, 4 + size)))
        handshake = handshake.subarray(4 + size)
      }
    },
  }
}

const listening = (server: tls.Server | ReturnType<typeof createTcpServer>) =>
  new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve(ListeningSchema.parse(server.address()).port)))

/** A fresh client connection to a server offering `serverGroups`, through the tap. */
async function handshake(serverGroups: string): Promise<Handshake> {
  const server = tls.createServer({ ...credentials, ecdhCurve: serverGroups, minVersion: "TLSv1.3" }, (socket) => socket.end())
  const serverPort = await listening(server)
  const tap = clientTap()
  const proxy = createTcpServer((inbound) => {
    const outbound = connectTcp(serverPort, "127.0.0.1")
    inbound.on("data", (chunk: Buffer) => {
      tap.push(chunk)
      outbound.write(chunk)
    })
    inbound.on("end", () => outbound.end())
    outbound.pipe(inbound)
    inbound.on("error", () => outbound.destroy())
    outbound.on("error", () => inbound.destroy())
  })
  const proxyPort = await listening(proxy)
  try {
    const group = await new Promise<string>((resolve, reject) => {
      const client = tls.connect({ host: "127.0.0.1", port: proxyPort, servername: "localhost", ca: credentials.cert, rejectUnauthorized: true, minVersion: "TLSv1.3" }, () => {
        const info = KeyInfoSchema.parse(client.getEphemeralKeyInfo())
        client.end()
        resolve(info?.name ?? "unknown")
      })
      client.on("error", reject)
    })
    const first = tap.hellos[0]
    return { group, clientHellos: tap.hellos.length, keyShares: first?.keyShares ?? [], supportedGroups: first?.supportedGroups ?? [] }
  } finally {
    proxy.close()
    server.close()
  }
}

const HYBRID_SERVER = "X25519MLKEM768:X25519"
const CLASSICAL_SERVER = "X25519"

const before = { hybrid: await handshake(HYBRID_SERVER), classicalOnly: await handshake(CLASSICAL_SERVER) }
const outcome = preferPostQuantumTls()
const againOutcome = preferPostQuantumTls()
const defaultAfter = tls.DEFAULT_ECDH_CURVE
const after = { hybrid: await handshake(HYBRID_SERVER), classicalOnly: await handshake(CLASSICAL_SERVER) }
tls.DEFAULT_ECDH_CURVE = "P-256"
const chosenElsewhere = preferPostQuantumTls()
const result: ProbeResult = {
  version: `${process.versions.electron ? `electron ${process.versions.electron}, ` : ""}node ${process.versions.node}, openssl ${process.versions.openssl}`,
  before, outcome, againOutcome, defaultAfter, after, chosenElsewhere,
}
console.log(JSON.stringify(result))
