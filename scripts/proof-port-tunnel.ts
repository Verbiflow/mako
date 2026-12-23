import { generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { Agent as HttpAgent, createServer, request as httpRequest, type Agent, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import WebSocket, { WebSocketServer } from "ws"
import type { DirectRoute } from "@mako/protocol/direct-routes"
import { DirectRoutesHost } from "@mako/host/transport/direct-network"
import { loopbackOpener } from "@mako/host/transport/port-tunnel"
import { DevicePreviews } from "@mako/host/conversations/device-previews"

/**
 * A port tunnel between two real computers, measured: `device` runs on the computer whose Thread serves an app, `desk`
 * on the one that opens it. Neither signs in anywhere: the device makes its own signing key, serves its keys on its
 * loopback, and prints the route and a token for the desk, which a person (or a script over SSH) passes on.
 *
 *   device: tsx scripts/proof-port-tunnel.ts device --address <its LAN address> --share 5173 [--echo] [--baseline]
 *   desk:   tsx scripts/proof-port-tunnel.ts desk --line <the device's line, as a file> [--port 5173] [--keep]
 *
 * `--echo` adds a WebSocket echo and a file server on the device's loopback, shared too, for round trips and
 * throughput; `--baseline` serves the same on its LAN address, for what the network alone does. The desk prints one
 * JSON report: round trips over a fresh connection and a kept one, a WebSocket's echo, and throughput, through the
 * tunnel and straight to the device. `--port` serves one more of the device's ports here (a dev server), and
 * `--keep` leaves it open for a browser.
 */
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    address: { type: "string" },
    share: { type: "string", multiple: true, default: [] },
    echo: { type: "boolean", default: false },
    baseline: { type: "boolean", default: false },
    line: { type: "string" },
    port: { type: "string" },
    rounds: { type: "string", default: "200" },
    keep: { type: "boolean", default: false },
  },
})

const BIG = randomBytes(64 * 1024 * 1024)

async function listen(server: Server, host: string): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  // SAFETY: a server listening on a TCP port answers `address()` with its AddressInfo.
  return (server.address() as AddressInfo).port
}

/** A file server (`/big.bin`, 64 MiB; anything else a few bytes) and a WebSocket echo, on `host`. */
async function echoServers(host: string): Promise<{ files: number; echo: number }> {
  const files = createServer((request, response) => {
    if (request.url === "/big.bin") return response.writeHead(200, { "content-length": BIG.byteLength, "content-type": "application/octet-stream" }).end(BIG)
    response.writeHead(200, { "content-type": "text/plain" }).end("ok")
  })
  const echo = createServer()
  new WebSocketServer({ server: echo }).on("connection", (socket) => socket.on("message", (data, binary) => socket.send(data, { binary })))
  return { files: await listen(files, host), echo: await listen(echo, host) }
}

async function device(): Promise<void> {
  const address = values.address
  if (!address) throw new Error("--address names the device's LAN address")
  const signing = generateKeyPairSync("ed25519")
  const account = randomUUID()
  const runtimeId = `d-${randomUUID()}`
  const token = (device: string) => {
    const iat = Math.floor(Date.now() / 1000)
    const head = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "k1", typ: "JWT" })).toString("base64url")
    const body = Buffer.from(JSON.stringify({ sub: account, did: device, dkd: "desktop", ent: ["cloud"], iat, exp: iat + 3_600, iss: "mako:proof", aud: "mako:proof:connect" })).toString("base64url")
    return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), signing.privateKey).toString("base64url")}`
  }
  const keys = createServer((request, response) => {
    if (request.url === "/.well-known/jwks.json") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "k1", alg: "EdDSA" }] }))
    response.writeHead(404).end()
  })
  const cloud = new URL(`http://127.0.0.1:${await listen(keys, "127.0.0.1")}`)
  const shared = new Set(values.share.map(Number))
  const extra: Record<string, number> = {}
  if (values.echo) {
    const local = await echoServers("127.0.0.1")
    shared.add(local.files).add(local.echo)
    Object.assign(extra, { filesPort: local.files, echoPort: local.echo })
  }
  if (values.baseline) {
    const lan = await echoServers(address)
    Object.assign(extra, { baselineFiles: `http://${address}:${lan.files}`, baselineEcho: `ws://${address}:${lan.echo}` })
  }
  const dataRoot = await mkdtemp(join(tmpdir(), "mako-tunnel-proof-"))
  const host = new DirectRoutesHost({
    dataRoot,
    cloud: () => cloud,
    ownToken: async () => token(runtimeId.slice(2)),
    handle: async () => { throw new Error("no calls here") },
    tailscale: async () => ({ code: 127, stdout: "" }),
    addresses: () => [address],
    webSockets: () => import("ws"),
    ports: { shared: async () => shared, open: loopbackOpener(async (port) => shared.has(port)) },
  })
  await host.start({ runtimeId, account })
  const route = host.routes().routes.find((each) => each.kind === "lan")
  if (!route) throw new Error("The device didn't listen on its LAN address")
  process.stdout.write(`${JSON.stringify({ runtimeId, route, token: token(randomUUID()), shared: [...shared], ...extra })}\n`)
  const stop = async () => {
    process.stderr.write(`${JSON.stringify({ readings: host.reading().server })}\n`)
    await host.stop("the proof ended")
    await rm(dataRoot, { recursive: true, force: true })
    process.exit(0)
  }
  process.stdin.on("end", () => void stop())
  process.stdin.resume()
  process.on("SIGINT", () => void stop())
  setInterval(() => process.stderr.write(`${JSON.stringify({ readings: host.reading().server })}\n`), 30_000).unref()
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))]! * 100) / 100
}

/** Times in milliseconds, as their median and 95th percentile. */
type Summary = { p50: number; p95: number; n: number }

function summary(samples: number[]): Summary {
  return { p50: percentile(samples, 50), p95: percentile(samples, 95), n: samples.length }
}

function get(url: string, agent: Agent | false): Promise<{ ms: number; bytes: number; status: number }> {
  const started = performance.now()
  return new Promise((resolve, reject) => {
    const asked = httpRequest(url, { agent }, (answer) => {
      let bytes = 0
      answer.on("data", (chunk: Buffer) => (bytes += chunk.byteLength))
      answer.on("end", () => resolve({ ms: performance.now() - started, bytes, status: answer.statusCode ?? 0 }))
      answer.on("error", reject)
    })
    asked.on("error", reject).end()
  })
}

async function roundTrips(base: string, rounds: number): Promise<{ fresh: Summary; kept: Summary }> {
  const fresh: number[] = []
  for (let round = 0; round < rounds; round += 1) fresh.push((await get(`${base}/`, false)).ms)
  const agent = new HttpAgent({ keepAlive: true, maxSockets: 1 })
  await get(`${base}/`, agent)
  const kept: number[] = []
  for (let round = 0; round < rounds; round += 1) kept.push((await get(`${base}/`, agent)).ms)
  agent.destroy()
  return { fresh: summary(fresh), kept: summary(kept) }
}

async function echoRoundTrips(url: string, rounds: number): Promise<Summary & { openMs: number }> {
  const started = performance.now()
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject))
  const openMs = Math.round((performance.now() - started) * 100) / 100
  const samples: number[] = []
  for (let round = 0; round < rounds; round += 1) {
    const sent = performance.now()
    socket.send(`ping ${round}`)
    await new Promise((resolve) => socket.once("message", resolve))
    samples.push(performance.now() - sent)
  }
  socket.close()
  return { ...summary(samples), openMs }
}

async function throughput(url: string): Promise<{ mbPerSecond: number; bytes: number; ms: number }> {
  const best = { mbPerSecond: 0, bytes: 0, ms: 0 }
  for (let round = 0; round < 3; round += 1) {
    const { ms, bytes } = await get(url, false)
    const mbPerSecond = Math.round((bytes / 1_048_576 / (ms / 1000)) * 10) / 10
    if (mbPerSecond > best.mbPerSecond) Object.assign(best, { mbPerSecond, bytes, ms: Math.round(ms) })
  }
  return best
}

/** One way's measurements: round trips over HTTP and a WebSocket, and a download's throughput. */
type Measured = { http?: Awaited<ReturnType<typeof roundTrips>>; websocket?: Awaited<ReturnType<typeof echoRoundTrips>>; download?: Awaited<ReturnType<typeof throughput>> }
/** The desk's report: through the tunnel, straight to the device, and what the previews counted. */
type Report = { tunnel: Measured; baseline?: Measured; readings?: ReturnType<DevicePreviews["readings"]> }

/** What the device printed: its route and a token for the desk, and the servers `--echo` and `--baseline` started. */
type DeviceLine = { runtimeId: string; route: DirectRoute; token: string; filesPort?: number; echoPort?: number; baselineFiles?: string; baselineEcho?: string }

async function desk(): Promise<void> {
  if (!values.line) throw new Error("--line names the file holding the device's line")
  // SAFETY: the file holds the line `device` printed, which is a `DeviceLine`.
  const line = JSON.parse(await readFile(values.line, "utf8")) as DeviceLine
  const { WebSocket: Client } = await import("ws")
  const { Agent: HttpsAgent } = await import("node:https")
  const { X509Certificate } = await import("node:crypto")
  const { subprotocols, portTunnelPath } = await import("@mako/protocol")
  const previews = new DevicePreviews({
    tunnel: async (runtime) => {
      const pinned = new X509Certificate(line.route.cert!).fingerprint256
      const agent = new HttpsAgent({ ca: line.route.cert, checkServerIdentity: (_host, cert) => (cert.fingerprint256 === pinned ? undefined : new Error("not its certificate")) })
      return new Client(new URL(portTunnelPath(runtime), line.route.url), subprotocols(line.token), { agent })
    },
    token: async () => line.token,
    grant: async () => { throw new Error("no gateway in this proof") },
  })
  const rounds = Number(values.rounds)
  const tunnel: Measured = {}
  const report: Report = { tunnel }
  if (line.filesPort !== undefined) {
    const files = await previews.address(line.runtimeId, "proof", line.filesPort)
    tunnel.http = await roundTrips(`http://127.0.0.1:${files.port}`, rounds)
    tunnel.download = await throughput(`http://127.0.0.1:${files.port}/big.bin`)
  }
  if (line.echoPort !== undefined) {
    const echo = await previews.address(line.runtimeId, "proof", line.echoPort)
    tunnel.websocket = await echoRoundTrips(`ws://127.0.0.1:${echo.port}/`, rounds)
  }
  if (line.baselineFiles && line.baselineEcho)
    report.baseline = { http: await roundTrips(line.baselineFiles, rounds), websocket: await echoRoundTrips(line.baselineEcho, rounds), download: await throughput(`${line.baselineFiles}/big.bin`) }
  report.readings = previews.readings()
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (values.port) {
    const app = await previews.address(line.runtimeId, "proof", Number(values.port))
    process.stderr.write(`the device's port ${values.port} is served here at http://${app.host}:${app.port}/\n`)
  }
  if (values.keep) {
    process.stderr.write("kept open; Ctrl-C ends it\n")
    await new Promise(() => undefined)
  }
  await previews.close()
}

if (positionals[0] === "device") await device()
else if (positionals[0] === "desk") await desk()
else throw new Error("proof-port-tunnel: device or desk")
