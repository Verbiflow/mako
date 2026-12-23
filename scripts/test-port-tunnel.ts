import assert from "node:assert/strict"
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http"
import { Agent as HttpsAgent } from "node:https"
import { connect as netConnect, type AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import WebSocket, { WebSocketServer } from "ws"
import { decodeTunnelFrame, encodeTunnelFrame, portTunnelPath, subprotocols, TUNNEL_CHUNK_BYTES } from "@mako/protocol"
import type { DirectRoute } from "@mako/protocol/direct-routes"
import { certificateFingerprint } from "@mako/host/transport/direct-cert"
import { DirectRoutesHost } from "@mako/host/transport/direct-network"
import { loopbackOpener } from "@mako/host/transport/port-tunnel"
import { DevicePreviews } from "@mako/host/conversations/device-previews"
import { AgentPorts, agentPorts } from "@mako/host/workspaces/agent-ports"
import type { Row } from "@mako/host/base/process-table"

/*
 * A device's port tunnel, end to end in one process: a device's direct listener (`DirectRoutesHost`) on loopback with
 * its own certificate and a port it shares, a desk's stand-in for the port (`DevicePreviews`) reaching it through the
 * tunnel, and a browser's requests to that stand-in: pages, a dev server's WebSocket, large bodies both ways, a
 * half-closed request, a port that isn't shared, one that stops being shared, and the gateway's way when no direct
 * route reaches the device.
 */
const bounded = { timeout: 30_000 }
setTimeout(() => {
  process.stderr.write("test-port-tunnel: still running after 120 s\n")
  process.exit(1)
}, 120_000).unref()

const account = randomUUID()
const mac = randomUUID()
const desk = randomUUID()
const runtimeId = `d-${mac}`
const signing = generateKeyPairSync("ed25519")

function token(device: string, user = account): string {
  const iat = Math.floor(Date.now() / 1000)
  const head = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "k1", typ: "JWT" })).toString("base64url")
  const body = Buffer.from(JSON.stringify({ sub: user, did: device, dkd: "desktop", ent: ["cloud"], iat, exp: iat + 300, iss: "mako:test", aud: "mako:test:connect" })).toString("base64url")
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), signing.privateKey).toString("base64url")}`
}

async function listening(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  // SAFETY: a server listening on a TCP port answers `address()` with its AddressInfo.
  return (server.address() as AddressInfo).port
}

const cloud = createServer((request, response) => {
  if (request.url === "/.well-known/jwks.json") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "k1", alg: "EdDSA" }] }))
  response.writeHead(404).end()
})
const cloudUrl = new URL(`http://127.0.0.1:${await listening(cloud)}`)

/** The app a Thread serves on the device: a page, an echo of what it's sent, a large body, and a reload socket. */
const big = randomBytes(24 * 1024 * 1024)
const app = createServer((request, response) => {
  if (request.url === "/big") return response.writeHead(200, { "content-length": big.byteLength }).end(big)
  if (request.url === "/hash") {
    const hash = createHash("sha256")
    request.on("data", (chunk: Buffer) => hash.update(chunk))
    request.on("end", () => response.writeHead(200).end(hash.digest("hex")))
    return
  }
  response.writeHead(200, { "content-type": "text/html" }).end(`<p>hello from ${request.headers.host}</p>`)
})
const appSockets = new WebSocketServer({ server: app })
appSockets.on("connection", (socket, request) => {
  socket.send(JSON.stringify({ type: "connected", protocol: socket.protocol, path: request.url }))
  socket.on("message", (data, binary) => socket.send(data, { binary }))
})
const appPort = await listening(app)
const unshared = createServer((_request, response) => response.end("secret"))
const unsharedPort = await listening(unshared)

const shared = new Set([appPort])
const dataRoot = await mkdtemp(join(tmpdir(), "mako-tunnel-"))
const host = new DirectRoutesHost({
  dataRoot,
  cloud: () => cloudUrl,
  ownToken: async () => token(mac),
  handle: async () => { throw new Error("no calls here") },
  tailscale: async () => ({ code: 127, stdout: "" }),
  addresses: () => ["127.0.0.1"],
  webSockets: () => import("ws"),
  ports: { shared: async () => shared, open: loopbackOpener(async (port) => shared.has(port)) },
})
await host.start({ runtimeId, account })
const route = host.routes().routes.find((each) => each.kind === "lan")
assert.ok(route, "the device listens on its local-network route")

function tunnelSocket(direct: DirectRoute, offered: string): WebSocket {
  const pinned = certificateFingerprint(direct.cert!)
  const agent = new HttpsAgent({ ca: direct.cert, checkServerIdentity: (_host, cert) => (cert.fingerprint256 === pinned ? undefined : new Error("not its certificate")) })
  return new WebSocket(`${direct.url}${portTunnelPath(runtimeId)}`, subprotocols(offered), { agent })
}

/** The gateway's preview of the device's port, as the relay reaches it: here, the app itself, marked as relayed. */
const gateway = createServer((request, response) => {
  const proxied = httpRequest({ host: "127.0.0.1", port: appPort, path: request.url, method: request.method, headers: request.headers }, (answer) => {
    response.writeHead(answer.statusCode ?? 502, { ...answer.headers, "x-relayed": "yes" })
    answer.pipe(response)
  })
  request.pipe(proxied)
})
gateway.on("upgrade", (request: IncomingMessage, socket, head) => {
  const upstream = netConnect(appPort, "127.0.0.1", () => {
    upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${Object.entries(request.headers).map(([name, value]) => `${name}: ${String(value)}`).join("\r\n")}\r\n\r\n`)
    upstream.write(head)
    upstream.pipe(socket).pipe(upstream)
  })
})
const gatewayPort = await listening(gateway)

let direct = true
const previews = new DevicePreviews({
  tunnel: async () => (direct ? tunnelSocket(route, token(desk)) : undefined),
  token: async () => token(desk),
  grant: async (deviceId, port) => {
    assert.equal(deviceId, mac)
    assert.equal(port, appPort)
    return { url: `http://127.0.0.1:${gatewayPort}/`, expiresAt: Date.now() + 3_600_000 }
  },
})

after(async () => {
  await previews.close()
  await host.stop("the test ended")
  for (const server of [cloud, app, unshared, gateway]) server.close()
  appSockets.close()
  await rm(dataRoot, { recursive: true, force: true })
})

async function fetchText(url: string, init?: RequestInit): Promise<{ status: number; text: string; headers: Headers }> {
  const response = await fetch(url, init)
  return { status: response.status, text: await response.text(), headers: response.headers }
}

function echoOnce(url: string): Promise<{ hello: unknown; echoed: string }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, ["vite-hmr"])
    let hello: unknown
    socket.on("message", (data) => {
      if (hello === undefined) {
        hello = JSON.parse(String(data))
        socket.send("ping through the tunnel")
        return
      }
      socket.close()
      resolve({ hello, echoed: String(data) })
    })
    socket.on("error", reject)
  })
}

test("frames say what they carry and refuse what isn't one", () => {
  const data = randomBytes(TUNNEL_CHUNK_BYTES)
  for (const frame of [{ kind: "open", stream: 7, port: 5173 }, { kind: "opened", stream: 7 }, { kind: "ack", stream: 1, taken: 2 ** 40 }, { kind: "finish", stream: 2 }, { kind: "end", stream: 3, reason: "gone" }, { kind: "end", stream: 4 }] as const)
    assert.deepEqual(decodeTunnelFrame(encodeTunnelFrame(frame)), frame)
  const decoded = decodeTunnelFrame(encodeTunnelFrame({ kind: "data", stream: 9, data }))
  assert.ok(decoded.kind === "data" && Buffer.from(decoded.data).equals(data))
  assert.throws(() => encodeTunnelFrame({ kind: "data", stream: 1, data: new Uint8Array(TUNNEL_CHUNK_BYTES + 1) }))
  assert.throws(() => decodeTunnelFrame(new Uint8Array([1, 0, 0, 0, 1, 0, 0])), /Not a tunnel frame/)
  assert.throws(() => decodeTunnelFrame(new Uint8Array([99, 0, 0, 0, 1])), /Not a tunnel frame/)
  assert.throws(() => decodeTunnelFrame(new Uint8Array([4, 0, 0, 0, 1])), /Not a tunnel frame/)
})

test("a page and a dev server's reload socket go through the tunnel as they are", bounded, async () => {
  const at = await previews.address(runtimeId, "thread-1", appPort)
  assert.equal(at.host, "thread-1.device.localhost")
  const page = await new Promise<{ status: number; text: string; relayed: unknown }>((resolve, reject) => {
    const asked = httpRequest({ host: "127.0.0.1", port: at.port, path: "/", headers: { host: `${at.host}:${at.port}` } }, (answer) => {
      let text = ""
      answer.on("data", (chunk) => (text += String(chunk)))
      answer.on("end", () => resolve({ status: answer.statusCode ?? 0, text, relayed: answer.headers["x-relayed"] }))
    })
    asked.on("error", reject).end()
  })
  assert.equal(page.status, 200)
  assert.equal(page.text, `<p>hello from ${at.host}:${at.port}</p>`, "the app sees the browser's own Host")
  assert.equal(page.relayed, undefined)
  const { hello, echoed } = await echoOnce(`ws://127.0.0.1:${at.port}/@vite/hmr?token=1`)
  assert.deepEqual(hello, { type: "connected", protocol: "vite-hmr", path: "/@vite/hmr?token=1" })
  assert.equal(echoed, "ping through the tunnel")
  assert.equal(previews.readings().direct >= 2, true)
  assert.equal(previews.readings().relayed, 0)
})

test("large bodies cross whole both ways, paced by the window", bounded, async () => {
  const at = await previews.address(runtimeId, "thread-1", appPort)
  const response = await fetch(`http://127.0.0.1:${at.port}/big`)
  const body = Buffer.from(await response.arrayBuffer())
  assert.equal(body.byteLength, big.byteLength)
  assert.ok(body.equals(big), "the download arrives byte for byte")
  const upload = randomBytes(9 * 1024 * 1024)
  const hashed = await fetchText(`http://127.0.0.1:${at.port}/hash`, { method: "POST", body: upload })
  assert.equal(hashed.text, createHash("sha256").update(upload).digest("hex"), "the upload arrives byte for byte")
})

test("a request whose writer half-closed still reads its answer", bounded, async () => {
  const at = await previews.address(runtimeId, "thread-1", appPort)
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = netConnect(at.port, "127.0.0.1", () => socket.end(`GET / HTTP/1.1\r\nHost: half\r\nConnection: close\r\n\r\n`))
    let text = ""
    socket.on("data", (chunk) => (text += String(chunk)))
    socket.on("end", () => resolve(text))
    socket.on("error", reject)
  })
  assert.match(answer, /^HTTP\/1\.1 200/)
  assert.match(answer, /hello from half/)
})

test("a port no Thread shares isn't reached, and one that stops being shared is closed", bounded, async () => {
  const hidden = await previews.address(runtimeId, "thread-1", unsharedPort)
  await assert.rejects(fetch(`http://127.0.0.1:${hidden.port}/`), "the connection ends unanswered")
  const at = await previews.address(runtimeId, "thread-1", appPort)
  const socket = new WebSocket(`ws://127.0.0.1:${at.port}/`)
  await new Promise((resolve) => socket.once("message", resolve))
  const closed = new Promise<number>((resolve) => socket.once("close", resolve))
  shared.delete(appPort)
  try {
    assert.equal(await closed, 1006, "the stream ends when the port stops being shared")
  } finally {
    shared.add(appPort)
  }
  assert.ok((host.reading().server?.tunnels.refused ?? 0) >= 1, "the unshared port's stream was refused")
})

test("a tunnel asks for the same token as the device's runtime route", bounded, async () => {
  const refused = (offered: string) => new Promise<number>((resolve) => {
    const socket = tunnelSocket(route, offered)
    socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0))
    socket.once("open", () => resolve(101))
  })
  assert.equal(await refused("not-a-token"), 401)
  assert.equal(await refused(token(desk, randomUUID())), 403, "another account's device")
})

test("with no direct route, the browser's connections go through the gateway's preview", bounded, async () => {
  // Its open tunnel goes with the previews; the next connection finds no direct route.
  await previews.close()
  direct = false
  try {
    const at = await previews.address(runtimeId, "thread-2", appPort)
    const page = await fetchText(`http://127.0.0.1:${at.port}/`)
    assert.equal(page.status, 200)
    assert.equal(page.headers.get("x-relayed"), "yes")
    const { echoed } = await echoOnce(`ws://127.0.0.1:${at.port}/hmr`)
    assert.equal(echoed, "ping through the tunnel")
    assert.ok(previews.readings().relayed >= 2)
  } finally {
    direct = true
  }
})

test("a port is an agent's when its process descends from a harness started for a Thread", async () => {
  const row = (pid: number, ppid: number, command: string): Row => ({ pid, ppid, pgid: pid, rssKb: 0, startedMs: 0, command })
  const rows = [
    row(10, 1, "mako-host"),
    row(20, 10, "opencode serve --port 4096"),
    row(21, 20, "pwsh -c npm run dev"),
    row(22, 21, "node C:/work/app/node_modules/vite/bin/vite.js"),
    row(23, 21, "chrome --remote-debugging-port=9222"),
    row(30, 10, "node recipe-web.js"),
    row(40, 1, "postgres"),
    row(50, 99, "node orphan-of-a-gone-shell.js"),
    row(60, 22, "node --inspect=9229 worker.js"),
  ]
  const listening = [{ port: 4096, pid: 20 }, { port: 5173, pid: 22 }, { port: 5173, pid: 22 }, { port: 9222, pid: 23 }, { port: 3000, pid: 30 }, { port: 5432, pid: 40 }, { port: 8080, pid: 50 }, { port: 9229, pid: 60 }]
  const providers = new Map([[20, { thread: "thread-a", session: "s", since: 0 }]])
  assert.deepEqual(agentPorts(rows, listening, providers), [{ port: 5173, pid: 22, command: "node C:/work/app/node_modules/vite/bin/vite.js", thread: "thread-a" }], "the harness's own port, a browser's or debugger's control port, the recipe's, the system's and an orphan's aren't")
  let reads = 0
  let now = 0
  const ports = new AgentPorts({ providers: () => providers, read: async () => { reads += 1; return { rows, listening } }, now: () => now })
  assert.equal((await ports.current()).length, 1)
  now = 1_000
  await ports.current()
  assert.equal(reads, 1, "asks a moment apart share one reading")
  now = 10_000
  await ports.current()
  assert.equal(reads, 2)
  const idle = new AgentPorts({ providers: () => new Map(), read: async () => { throw new Error("read with no harness running") } })
  assert.deepEqual(await idle.current(), [], "with no harness running, nothing is read")
})
