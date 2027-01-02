import { isDeepStrictEqual } from "node:util"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { hostOperationHandler } from "@mako/host/transport/gateway"
import { HostMethods } from "@mako/host/transport/methods"
import { declareDirectPeer } from "@mako/host/usage/direct-peer"
import assert from "node:assert/strict"
import { generateKeyPairSync, randomUUID, sign } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:http"
import { Agent as HttpsAgent } from "node:https"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, beforeEach, test } from "node:test"
import WebSocket, { WebSocketServer } from "ws"
import { DeviceTrustHost } from "@mako/host/control/device-trust"
import { DeviceKeys } from "@mako/host/control/device-key"
import { openPeer } from "../src/web-client/direct-peer"
import { beginReader } from "../src/web-client/reader-pairing"
import { newBrowserSigner, newRunnerSigner, KeyEntrySchema, type KeyEntry } from "@mako/protocol/device-trust"
import { desktopAnswer, readerOffer, singleReaderJournal, verifiedAnswer } from "@mako/host/contracts/reader-permission"
import { ReaderApprovals } from "@mako/host/transport/reader-approvals"
import { candidateAddress, peerReads, PeerAnswerSchema, type PeerOffer } from "@mako/host/contracts/direct-peer"
import { hostCallInput } from "@mako/host/contracts/host-operations"
import {
  CLOSE_CODES,
  ACTION_PATCH_LIVE_FORM,
  BASE_PATCH_LIVE_FORM,
  COMPACT_LIVE_FORM,
  ROSTER_LIVE_FORM,
  Inbox,
  PING,
  PONG,
  LINK_VERSION,
  PROTOCOL_VERSION,
  Payload,
  RouteMovedError,
  WHOLE_LIVE_FORM,
  decodeGatewayClientFrame,
  encodeClientFrame,
  sessionStream,
  subprotocols,
  type ClientSessionOverSockets,
  type EventFrame,
  type GatewayClientFrame,
  type LiveForm,
  type MessageSocket,
  type Operation,
  type Reply,
  type Subscription,
} from "@mako/protocol"
import { ConnectionKeysSchema, ConnectionTokenError, verifyConnectionToken } from "@mako/protocol/connection-token"
import { PeerSocket, DIRECT_FRAME_BYTES, DIRECT_LIVE_FORM, DIRECT_SEQ_BASE, directRoutedSession, resumeOn, type DirectRoute, type DirectRoutes } from "@mako/protocol/direct-routes"
import { LINGER_MS, StreamCursor, readStreamNotice, streamNoticeText } from "@mako/protocol/live-tail"
import { certificateFingerprint } from "@mako/host/transport/direct-cert"
import { DIRECT_TAIL_BYTES, DirectServer, DirectWatchers, type DirectReader } from "@mako/host/transport/direct-server"
import { DIRECT_KEPT, GATEWAY_KEPT, KeptUpdates } from "@mako/host/transport/kept-updates"
import { directTailAnswer } from "@mako/host/usage/cloud-account-methods"
import { DIRECT_TAILNET_PORT, DirectRoutesHost, REMOVED_HELD_MS, localNetworkAddresses, serveHolder, tailnetName, type TailscaleRun } from "@mako/host/transport/direct-network"
import { gatewayHostCalls } from "@mako/host/transport/gateway-client"
import { OperationLog } from "@mako/host/transport/operation-log"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { CarriedOperations } from "@mako/host/transport/gateway"
import { RouteCounts } from "@mako/host/transport/route-counts"
import { SessionPublisher } from "@mako/host/conversations/session-report"
import { encodeRuntimeEvent, readEventLine, runtimeEventLine } from "@mako/host/contracts/runtime-value"
import { NUMBERS_RESERVED, numberFloor, unreservedNumbers } from "@mako/host/base/update-numbers"

/*
 * Direct routes, end to end in one process: a device's listener (`DirectRoutesHost`) on loopback with its own
 * certificate, tokens signed as a gateway signs them and checked against its published keys, and a client's routed
 * session (`directRoutedSession`) reaching it directly, falling back to a stand-in gateway when it stops, and coming
 * back when it starts again.
 */

/*
 * Nothing here waits unbounded. Every wait on a socket or the listener fails within seconds, naming what it waited
 * for; each test that waits has its own timeout (`bounded`); and the whole file ends within `FILE_MS`, naming the test
 * it was in, so a hang fails in this file rather than at the CI shard's timeout.
 */
const bounded = { timeout: 30_000 }
const FILE_MS = 120_000
let running = "setting up"
beforeEach((context) => void (running = context.name))
after(() => void (running = "its cleanup, or something a test left open"))
setTimeout(() => {
  process.stderr.write(`test-direct-routes: still running after ${FILE_MS / 1000} s, in "${running}"\n`)
  process.exit(1)
}, FILE_MS).unref()

const account = randomUUID()
const phone = randomUUID()
const mac = randomUUID()
const runtimeId = `d-${mac}`
const signing = generateKeyPairSync("ed25519")
const other = generateKeyPairSync("ed25519")

function token(device: string, options: { user?: string; seconds?: number; key?: typeof signing; issuer?: string } = {}): string {
  const iat = Math.floor(Date.now() / 1000)
  const issuer = options.issuer ?? "mako:test"
  const head = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "k1", typ: "JWT" })).toString("base64url")
  const body = Buffer.from(JSON.stringify({ sub: options.user ?? account, did: device, dkd: "browser", ent: ["cloud"], iat, exp: iat + (options.seconds ?? 300), iss: issuer, aud: `${issuer}:connect` })).toString("base64url")
  return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), (options.key ?? signing).privateKey).toString("base64url")}`
}

/** The cloud: its published keys, and nothing else. */
const cloud: Server = createServer((request, response) => {
  if (request.url === "/.well-known/jwks.json") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "k1", alg: "EdDSA" }] }))
  response.writeHead(404).end()
})
await within(new Promise<void>((resolve) => cloud.listen(0, "127.0.0.1", resolve)), "the stand-in cloud listening")
// SAFETY: a server listening on a TCP port answers `address()` with its AddressInfo.
const cloudUrl = new URL(`http://127.0.0.1:${(cloud.address() as AddressInfo).port}`)
const dataRoot = await mkdtemp(join(tmpdir(), "mako-direct-"))

/** What the device ran, by operation ID. */
const ran: string[] = []
const operations = new CarriedOperations()
const handler = async (operation: Operation): Promise<Reply> => {
  ran.push(operation.id)
  return { v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.encoded(JSON.stringify({ ran: operation.op })) }
}
let sink: Parameters<NonNullable<ConstructorParameters<typeof DirectRoutesHost>[0]["sink"]>>[0]
// What the host's Session publisher holds and does: the owner's numbering of each conversation's updates, the last few
// of each watched one kept for both routes, and each update sent to the direct watchers under its number.
const published = new KeptUpdates(unreservedNumbers(1_000))
const publish = (conversation: string, text: string): number => {
  if (!sink?.watches(conversation)) {
    published.pass(conversation)
    return published.head(conversation)
  }
  const n = published.number(conversation)
  published.keep(conversation, { n, text }, DIRECT_KEPT)
  sink.live(conversation, text, { n })
  return n
}
const tailscaleSaid: string[][] = []
let tailscale: TailscaleRun = async (args) => {
  tailscaleSaid.push(args)
  return { code: 127, stdout: "" }
}
const hostOptions: ConstructorParameters<typeof DirectRoutesHost>[0] = {
  dataRoot,
  cloud: () => cloudUrl,
  ownToken: async () => token(mac),
  handle: (operation) => operations.run(operation, handler),
  sink: (given) => {
    sink = given
    given?.from({ head: (conversation) => published.head(conversation), open: (conversation) => published.open(conversation), since: (conversation, after, reads) => published.since(conversation, after, reads), unwatched: (conversation) => published.drop(conversation) })
  },
  tailscale: (args) => tailscale(args),
  addresses: () => ["127.0.0.1"],
  webSockets: () => import("ws"),
  media: {
    // A device's own stream (a screen): three messages, then whatever the test does with it.
    watch: (stream, request, sender, device) => {
      watched.push({ stream, request: request.text, device })
      for (const word of ["one", "two", "three"]) sender.send(new TextEncoder().encode(word))
    },
    acked: (stream, received) => void acked.push([stream, received]),
    unwatched: (stream) => void unwatched.push(stream),
  },
}
/** What the device's own media handler was told. */
const watched: Array<{ stream: string; request: string; device: string }> = []
const acked: Array<[string, number]> = []
const unwatched: string[] = []
let addresses = ["127.0.0.1"], changes = 0
const host = new DirectRoutesHost({ ...hostOptions, addresses: () => addresses, addressesChanged: () => { changes += 1 } })
after(async () => {
  await within(host.stop("the test ended"), "the device's listener stopping")
  cloud.close()
  await rm(dataRoot, { recursive: true, force: true })
})

/** How each socket's connection attempt ended, read from the moment it's made (see `outcome`). */
const outcomes = new WeakMap<WebSocket, Promise<"open" | number>>()

/** A socket to the device's local-network route, trusting its certificate alone, as a host's client does. */
function connect(route: DirectRoute, path: string, offered?: string, deflate = true): WebSocket {
  const pinned = certificateFingerprint(route.cert!)
  const agent = new HttpsAgent({ ca: route.cert, checkServerIdentity: (_host, cert) => (cert.fingerprint256 === pinned ? undefined : new Error("not its certificate")) })
  const socket = new WebSocket(`${route.url}${path}`, offered === undefined ? [] : subprotocols(offered), { agent, perMessageDeflate: deflate })
  outcomes.set(socket, new Promise((resolve) => {
    socket.once("open", () => resolve("open"))
    socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0))
    socket.once("error", () => resolve(0))
  }))
  return socket
}

const clientsPath = `/v1/runtimes/${runtimeId}/clients`

/**
 * How a connection attempt ended: open, or the HTTP status it was turned away with. It's read from when `connect`
 * made the socket: a listener added at the await missed an open that came first, as when the second of two sockets
 * opened before the first, and the check waited forever (#1916's CI shard).
 */
function outcome(socket: WebSocket): Promise<"open" | number> {
  return within(outcomes.get(socket)!, "a connection to the device opening or being turned away")
}

/** A socket's close code, read from now on. */
function closeOf(socket: WebSocket): Promise<number> {
  return within(new Promise((resolve) => socket.once("close", (code) => resolve(code))), "the connection closing")
}

function frames(socket: WebSocket): Inbox<string> {
  const inbox = new Inbox<string>()
  socket.on("message", (data) => inbox.push(String(data)))
  socket.on("close", () => inbox.close())
  return inbox
}

await within(host.start({ runtimeId, account }), "the device's listener starting")
const lan = (): DirectRoute => {
  const route = host.routes().routes.find((each) => each.kind === "lan")
  assert.ok(route, "the device says its local-network route")
  return route
}

test("the existing listener check reports only a changed address set", bounded, async () => {
  assert.equal(changes, 0, "the initial reading is the baseline")
  addresses = ["127.0.0.1", "127.0.0.1"]
  await host.check()
  assert.equal(changes, 0)
  addresses = []
  await host.check()
  await host.check()
  assert.equal(changes, 1)
  addresses = ["127.0.0.1"]
  await host.check()
  assert.equal(changes, 2)
})

test("the device listens only on its own network's addresses, never a tunnel, a bridge or a public one", () => {
  const entry = (address: string, internal = false) => ({ address, netmask: "255.255.255.0", family: "IPv4" as const, mac: "00:00:00:00:00:00", internal, cidr: `${address}/24` })
  const found = localNetworkAddresses({
    en0: [entry("192.168.1.69")],
    en7: [entry("10.0.0.4"), { ...entry("fe80::1"), family: "IPv6" as const, scopeid: 4 }],
    lo0: [entry("127.0.0.1", true)],
    utun7: [entry("10.8.0.3")],
    bridge100: [entry("192.168.139.3")],
    tailscale0: [entry("100.101.1.2")],
    docker0: [entry("172.17.0.1")],
    eth1: [entry("8.8.8.8"), entry("100.64.0.9"), entry("169.254.3.3")],
  })
  assert.deepEqual(found, ["10.0.0.4", "192.168.1.69"])
})

test("only a token the account's cloud signed for this account opens a connection", bounded, async () => {
  const route = lan()
  assert.equal(route.url.startsWith("wss://127.0.0.1:"), true)
  assert.equal(await outcome(connect(route, clientsPath)), 401, "no token")
  assert.equal(await outcome(connect(route, clientsPath, token(phone, { user: randomUUID() }))), 403, "another account's")
  assert.equal(await outcome(connect(route, clientsPath, token(phone, { key: other }))), 401, "signed by another key")
  assert.equal(await outcome(connect(route, clientsPath, token(phone, { seconds: -10 }))), 401, "run out")
  assert.equal(await outcome(connect(route, clientsPath, token(phone, { issuer: "mako:elsewhere" }))), 401, "another cloud's")
  assert.equal(await outcome(connect(route, `/v1/runtimes/d-${randomUUID()}/clients`, token(phone))), 404, "another runtime's route")
  const socket = connect(route, clientsPath, token(phone))
  assert.equal(await outcome(socket), "open")
  const heard = frames(socket)
  socket.send(PING)
  assert.equal(await heard.next(2_000), PONG)
  socket.close()
})

test("a client that offers deflate has its messages deflated, and one that doesn't is answered plain", bounded, async () => {
  const route = lan()
  const deflated = connect(route, clientsPath, token(phone))
  const plain = connect(route, clientsPath, token(phone), false)
  assert.equal(await outcome(deflated), "open")
  assert.equal(await outcome(plain), "open")
  assert.match(deflated.extensions, /permessage-deflate/)
  assert.equal(plain.extensions, "")
  for (const socket of [deflated, plain]) {
    const heard = frames(socket)
    socket.send(PING)
    assert.equal(await heard.next(2_000), PONG)
    socket.close()
  }
})

test("a token is checked as the gateway signs it now, with ML-DSA-65, and as it signed it before, with Ed25519", bounded, async () => {
  const quantum = generateKeyPairSync("ml-dsa-65")
  const head = Buffer.from(JSON.stringify({ alg: "ML-DSA-65", kid: "q1", typ: "JWT" })).toString("base64url")
  const iat = Math.floor(Date.now() / 1000)
  const body = Buffer.from(JSON.stringify({ sub: account, did: phone, dkd: "browser", ent: [], iat, exp: iat + 300, iss: "mako:test", aud: ["mako:test:connect"] })).toString("base64url")
  const signed = `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), quantum.privateKey).toString("base64url")}`
  const keys = ConnectionKeysSchema.parse({ keys: [{ ...quantum.publicKey.export({ format: "jwk" }), kid: "q1" }, { ...signing.publicKey.export({ format: "jwk" }), kid: "k1" }, { kty: "RSA", kid: "r1" }] })
  assert.equal(keys.length, 2, "a key of a kind this build doesn't know is left out")
  assert.equal((await verifyConnectionToken(signed, keys, { issuer: "mako:test" })).deviceId, phone)
  assert.equal((await verifyConnectionToken(token(phone), keys, { issuer: "mako:test" })).userId, account)
  await assert.rejects(verifyConnectionToken(`${signed.slice(0, -8)}AAAAAAAA`, keys), (error) => error instanceof ConnectionTokenError && error.reason === "invalid")
  // The header can't pick another algorithm for a key: an Ed25519 signature under the ML-DSA key's kid doesn't verify.
  const swapped = token(phone).replace(/^[^.]+/, Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "q1" })).toString("base64url"))
  await assert.rejects(verifyConnectionToken(swapped, keys), (error) => error instanceof ConnectionTokenError && error.reason === "invalid")
  await assert.rejects(verifyConnectionToken(token(phone).replace(/^[^.]+/, Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "gone" })).toString("base64url")), keys), (error) => error instanceof ConnectionTokenError && error.reason === "unknown-key")
})

test("a connection acts only as its own device, and a renewal for anyone else ends it", bounded, async () => {
  const socket = connect(lan(), clientsPath, token(phone))
  assert.equal(await outcome(socket), "open")
  const heard = frames(socket)
  const call = (actorDevice: string): Operation => ({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "web", deviceId: actorDevice }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  socket.send(encodeClientFrame({ type: "call", operation: call(mac) }))
  const refused = decodeGatewayClientFrame(await heard.next(2_000))
  assert.equal(refused.type === "reply" && !refused.reply.ok && refused.reply.problem.type, "urn:mako:problem:forbidden")
  const mine = call(phone)
  socket.send(encodeClientFrame({ type: "call", operation: mine }))
  const answered = decodeGatewayClientFrame(await heard.next(2_000))
  assert.equal(answered.type === "reply" && answered.reply.ok, true)
  // The same operation again, as its repeat through the gateway would come: joined, not run twice.
  assert.ok(operations.joined(mine))
  assert.equal(ran.filter((id) => id === mine.id).length, 1)
  const closed = closeOf(socket)
  socket.send(encodeClientFrame({ type: "renew", token: token(randomUUID()) }))
  const closing = decodeGatewayClientFrame(await heard.next(2_000))
  assert.equal(closing.type, "closing")
  await closed
})

test("a watched conversation is numbered from far above any gateway's, kept, and passing state goes only to who reads it", bounded, async () => {
  const conversation = randomUUID()
  const stream = sessionStream(runtimeId, conversation)
  const plain = connect(lan(), clientsPath, token(phone))
  const reads = connect(lan(), `${clientsPath}?ephemeral=1`, token(phone))
  assert.equal(await outcome(plain), "open")
  assert.equal(await outcome(reads), "open")
  const [heardPlain, heardReads] = [frames(plain), frames(reads)]
  assert.equal(sink?.watches(conversation), false)
  plain.send(encodeClientFrame({ type: "subscribe", stream, after: 0 }))
  reads.send(encodeClientFrame({ type: "subscribe", stream, after: 0 }))
  const notice = decodeGatewayClientFrame(await heardPlain.next(2_000))
  assert.ok(notice.type === "event")
  const said = readStreamNotice(notice.event.event.text)
  assert.equal(said?.streamNotice, "head")
  assert.ok(notice.event.seq > DIRECT_SEQ_BASE, "above every number a gateway gives")
  await heardReads.next(2_000)
  assert.equal(sink?.watches(conversation), true)
  publish(conversation, "{\"one\":1}")
  sink!.ephemeral(conversation, "{\"steps\":1}")
  publish(conversation, "{\"two\":2}")
  const first = decodeGatewayClientFrame(await heardPlain.next(2_000))
  const second = decodeGatewayClientFrame(await heardPlain.next(2_000))
  assert.ok(first.type === "event" && second.type === "event")
  assert.equal(first.event.seq, notice.event.seq + 1)
  assert.equal(first.event.event.text, "{\"one\":1}")
  assert.equal(second.event.seq, notice.event.seq + 2, "numbered by the owner's numbers, one after another")
  const readsFrames = [await heardReads.next(2_000), await heardReads.next(2_000), await heardReads.next(2_000)].map((text) => decodeGatewayClientFrame(text).type)
  assert.deepEqual(readsFrames, ["event", "ephemeral", "event"])
  // A watcher back after a drop picks up from the tail.
  plain.close()
  const again = connect(lan(), clientsPath, token(phone))
  assert.equal(await outcome(again), "open")
  const heardAgain = frames(again)
  again.send(encodeClientFrame({ type: "subscribe", stream, after: first.event.seq }))
  const resumed = [await heardAgain.next(2_000), await heardAgain.next(2_000)].map((text) => decodeGatewayClientFrame(text))
  assert.equal(resumed[0]!.type === "event" && readStreamNotice(resumed[0]!.event.event.text)?.streamNotice, "head")
  assert.equal(resumed[1]!.type === "event" && resumed[1]!.event.event.text, "{\"two\":2}")
  // One that subscribes with a gateway's number reads the conversation again rather than take it for this stream's.
  again.send(encodeClientFrame({ type: "subscribe", stream, after: Date.now() }))
  const reread = decodeGatewayClientFrame(await heardAgain.next(2_000))
  assert.equal(reread.type === "event" && readStreamNotice(reread.event.event.text)?.streamNotice, "reread")
  again.close()
  reads.close()
})

test("direct watchers get an update in the compact form only while every one of them reads it", () => {
  const got: Array<[string, string]> = []
  const forms = new Map<string, LiveForm>([["phone", COMPACT_LIVE_FORM], ["old", WHOLE_LIVE_FORM]])
  const watchers = new DirectWatchers<string>(runtimeId, (watcher, frame) => void (frame.type === "event" && got.push([watcher, frame.event.event.text])), (watcher) => ({ form: forms.get(watcher) ?? WHOLE_LIVE_FORM, numbered: false }), () => 1_000)
  watchers.watch("c", "phone", 0)
  watchers.live("c", "whole 1", { n: 1, compact: "compact 1" })
  watchers.live("c", "whole 2", { n: 2 })
  watchers.watch("c", "old", 0)
  watchers.live("c", "whole 3", { n: 3, compact: "compact 3" })
  assert.deepEqual(got, [["phone", "compact 1"], ["phone", "whole 2"], ["phone", "whole 3"], ["old", "whole 3"]])
  watchers.close()
})

test("another host watching directly hears a roster as what changed, while every watcher reads that form", () => {
  const got: Array<[string, string]> = []
  const forms = new Map<string, LiveForm>([["mac", DIRECT_LIVE_FORM], ["phone", COMPACT_LIVE_FORM]])
  const watchers = new DirectWatchers<string>(runtimeId, (watcher, frame) => void (frame.type === "event" && got.push([watcher, frame.event.event.text])), (watcher) => ({ form: forms.get(watcher) ?? WHOLE_LIVE_FORM, numbered: false }), () => 1_000)
  watchers.watch("c", "mac", 0)
  watchers.live("c", "whole 1", { n: 1, compact: "compact 1", rostered: "rostered 1" })
  watchers.live("c", "whole 2", { n: 2, compact: "compact 2" })
  watchers.watch("c", "phone", 0)
  watchers.live("c", "whole 3", { n: 3, compact: "compact 3", rostered: "rostered 3" })
  assert.deepEqual(got, [["mac", "rostered 1"], ["mac", "compact 2"], ["mac", "compact 3"], ["phone", "compact 3"]])
  watchers.close()
})

test("another host watching directly hears a history page as what changed only while every watcher reads page patches", () => {
  const got: Array<[string, string]> = []
  const forms = new Map<string, LiveForm>([["mac", DIRECT_LIVE_FORM], ["older", ROSTER_LIVE_FORM]])
  const watchers = new DirectWatchers<string>(runtimeId, (watcher, frame) => void (frame.type === "event" && got.push([watcher, frame.event.event.text])), (watcher) => ({ form: forms.get(watcher) ?? WHOLE_LIVE_FORM, numbered: false }), () => 1_000)
  assert.equal(DIRECT_LIVE_FORM, ACTION_PATCH_LIVE_FORM)
  watchers.watch("c", "mac", 0)
  watchers.live("c", "whole 1", { n: 1, compact: "compact 1", rostered: "rostered 1", patched: "patched 1", actionPatched: "actions 1" })
  watchers.live("c", "whole 2", { n: 2, compact: "compact 2", patched: "patched 2" })
  // A host from before page patches says it reads rosters: from then on every watcher hears the page whole.
  watchers.watch("c", "older", 0)
  watchers.live("c", "whole 3", { n: 3, compact: "compact 3", rostered: "rostered 3", patched: "patched 3", actionPatched: "actions 3" })
  watchers.live("c", "whole 4", { n: 4, compact: "compact 4", patched: "patched 4" })
  assert.deepEqual(got, [["mac", "actions 1"], ["mac", "patched 2"], ["mac", "rostered 3"], ["older", "rostered 3"], ["mac", "compact 4"], ["older", "compact 4"]])
  watchers.close()
})

/**
 * A device's direct watchers fed as its Session publisher feeds them (`SessionPublisher.event`): each update numbered,
 * and while watched kept for both routes (`KeptUpdates`) and sent to whoever watches.
 */
function fedWatchers(reader: (watcher: string) => DirectReader = () => ({ form: DIRECT_LIVE_FORM, numbered: false }), deliver: (watcher: string, frame: GatewayClientFrame) => void = () => {}) {
  const kept = new KeptUpdates(unreservedNumbers(1_000))
  const watchers = new DirectWatchers<string>(runtimeId, deliver, reader, () => 1_000)
  watchers.from({ head: (conversation) => kept.head(conversation), open: (conversation) => kept.open(conversation), since: (conversation, after, reads) => kept.since(conversation, after, reads), unwatched: (conversation) => kept.drop(conversation) })
  const live = (conversation: string, text: string, lines: { compact?: string; rostered?: string } = {}): number => {
    if (!watchers.watches(conversation)) {
      kept.pass(conversation)
      return kept.head(conversation)
    }
    const n = kept.number(conversation)
    kept.keep(conversation, { n, text, ...(lines.compact !== undefined && { compact: lines.compact }), ...(lines.rostered !== undefined && { formed: { line: lines.rostered, form: ROSTER_LIVE_FORM } }) }, DIRECT_KEPT)
    watchers.live(conversation, text, { n, ...lines })
    return n
  }
  return { kept, watchers, live }
}

test("a watcher back after its link dropped picks up the compact updates it missed, rather than reading again", () => {
  const got: string[] = []
  const { watchers, live } = fedWatchers(undefined, (_, frame) => void (frame.type === "event" && got.push(frame.event.event.text)))
  const [head] = watchers.watch("c", "mac", 0)
  assert.ok(head?.type === "event")
  const seen = head.event.seq
  watchers.unwatch("c", "mac")
  watchers.watch("c", "other", 0)
  live("c", "whole 1", { compact: "compact 1" })
  live("c", "whole 2", { compact: "compact 2", rostered: "rostered 2" })
  const back = watchers.watch("c", "mac", seen).flatMap((frame) => frame.type === "event" ? [frame.event.event.text] : [])
  assert.deepEqual(back.slice(1), ["compact 1", "rostered 2"], "the updates it missed, in the newest forms it reads")
  assert.ok(!back[0]?.includes("reread"), "after the head notice, not the notice to read again")
  watchers.close()
})

test("a direct route numbers a conversation by its owner's numbers, and says them to a watcher that reads them", () => {
  const forms = new Map<string, DirectReader>([["new", { form: DIRECT_LIVE_FORM, numbered: true }], ["old", { form: DIRECT_LIVE_FORM, numbered: false }]])
  const got: Array<[string, GatewayClientFrame]> = []
  const { kept, watchers, live } = fedWatchers((watcher) => forms.get(watcher)!, (watcher, frame) => void got.push([watcher, frame]))
  const opened = (watcher: string, after: number) => watchers.watch("c", watcher, after).flatMap((frame) => frame.type === "event" ? [frame.event] : [])
  const [notice] = opened("new", 0)
  assert.deepEqual(readStreamNotice(notice!.event.text), { streamNotice: "head", head: DIRECT_SEQ_BASE + kept.head("c"), n: kept.head("c") })
  assert.equal(readStreamNotice(opened("old", 0)[0]!.event.text)?.n, undefined, "not to one that doesn't")
  const n = live("c", "whole 1")
  const sent = new Map(got.map(([watcher, frame]) => [watcher, frame.type === "event" ? frame.event : undefined]))
  assert.equal(sent.get("new")?.seq, DIRECT_SEQ_BASE + n)
  assert.equal(sent.get("new")?.n, n)
  assert.equal(sent.get("old")?.seq, DIRECT_SEQ_BASE + n, "the same number to both")
  assert.equal(sent.get("old")?.n, undefined)
  // A watcher whose number is from before what's kept reads the conversation again, whole: nothing of it is applied.
  for (let at = 0; at < DIRECT_KEPT.updates + 1; at++) live("c", "more")
  const behind = opened("new", DIRECT_SEQ_BASE + n)
  assert.equal(behind.length, 1, "the notice alone")
  assert.equal(readStreamNotice(behind[0]!.event.text)?.streamNotice, "reread")
  watchers.close()
})

test("a watcher that left for the gateway is told what the direct route sent after its place there, while it's kept", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { watchers, live } = fedWatchers()
  const [head] = watchers.watch("c", "mac", 0)
  assert.ok(head?.type === "event")
  const place = DIRECT_SEQ_BASE + live("c", "whole 1", { compact: "compact 1" })
  const held = () => ({ watched: watchers.readings().watched, watching: watchers.readings().watching })
  assert.deepEqual(held(), { watched: 1, watching: 1 })
  // Its link dropped: it went on through the gateway, and the conversation went on here, kept for its linger.
  watchers.unwatch("c", "mac")
  assert.deepEqual(held(), { watched: 1, watching: 0 }, "kept, but no watcher has it")
  live("c", "whole 2", { compact: "compact 2", rostered: "rostered 2" })
  live("c", "whole 3", { compact: "compact 3" })
  assert.deepEqual(watchers.tail("c", place, DIRECT_LIVE_FORM), { head: place + 2, lines: ["rostered 2", "compact 3"] }, "what it missed, in the newest forms it reads")
  assert.deepEqual(watchers.tail("c", place + 2, DIRECT_LIVE_FORM), { head: place + 2, lines: [] }, "nothing, where it heard the last")
  assert.deepEqual(watchers.tail("c", place, WHOLE_LIVE_FORM), { head: place + 2, lines: ["whole 2", "whole 3"] }, "whole, for a reader of no other form")
  assert.equal(watchers.tail("c", Date.now(), DIRECT_LIVE_FORM), undefined, "nothing for a number of the gateway's")
  assert.equal(watchers.tail("other", place, DIRECT_LIVE_FORM), undefined, "nothing for a conversation not watched here")
  t.mock.timers.tick(LINGER_MS)
  assert.equal(watchers.tail("c", place, DIRECT_LIVE_FORM), undefined, "nothing once it's watched nowhere")
  watchers.close()
})

test("a device logs each direct watcher joining, with its place and what it was told, leaving, and its linger's end", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const said: string[] = []
  const stop = followHostLog((line) => {
    const fields = line.fields
    if (line.scope === "direct" && fields?.stage === "watch") said.push([fields.outcome, fields.reason, fields.after, fields.updates, fields.watchers].filter((each) => each !== undefined).join(" "))
  })
  const trace = process.env.MAKO_GATEWAY_TRACE
  // Unfolded, as a run whose logs are kept says them.
  process.env.MAKO_GATEWAY_TRACE = "1"
  const { watchers, live } = fedWatchers()
  if (trace === undefined) delete process.env.MAKO_GATEWAY_TRACE
  else process.env.MAKO_GATEWAY_TRACE = trace
  const [head] = watchers.watch("c", "mac", 0)
  assert.ok(head?.type === "event")
  live("c", "whole 1", { compact: "compact 1" })
  watchers.unwatch("c", "mac")
  live("c", "whole 2", { compact: "compact 2" })
  watchers.watch("c", "mac", head.event.seq + 1)
  watchers.unwatch("c", "mac")
  t.mock.timers.tick(LINGER_MS)
  // Watched nowhere, it went on: what went by then isn't kept.
  live("c", "whole 3")
  watchers.watch("c", "mac", head.event.seq + 2)
  stop()
  watchers.close()
  assert.deepEqual(said, ["opened", "joined new 0 0 1", "left 0", "joined resumed " + (head.event.seq + 1) + " 1 1", "left 0", "closed", "opened", "joined reread " + (head.event.seq + 2) + " 0 1"])
})

test("a direct tail too large for one gateway message is read again instead, by its bytes as they go", () => {
  const { watchers, live } = fedWatchers()
  const told = (line: string) => {
    const conversation = randomUUID()
    const [head] = watchers.watch(conversation, "mac", 0)
    assert.ok(head?.type === "event")
    live(conversation, line)
    return watchers.tail(conversation, head.event.seq, DIRECT_LIVE_FORM)
  }
  // Its quotes are escaped twice on the way, in the call's answer and the frame around it: 200,000 of them weigh 400 KB
  // escaped once, and 800 KB there.
  assert.equal(told(`{"quoted":"${"\"".repeat(200_000)}"}`), undefined, "over the bound as escaped twice: read again")
  // A character outside ASCII is one unit and three bytes: 300,000 of them weigh 900 KB.
  assert.equal(told(`{"text":"${"中".repeat(300_000)}"}`), undefined, "over the bound in bytes: read again")
  assert.deepEqual(told("small")?.lines, ["small"], "under it: told")
  assert.ok(400_000 < DIRECT_TAIL_BYTES && DIRECT_TAIL_BYTES < 800_000)
  watchers.close()
})

test("a device tells what its direct route sent only of a conversation it still publishes", () => {
  const { watchers, live } = fedWatchers()
  const [head] = watchers.watch("c", "mac", 0)
  assert.ok(head?.type === "event")
  live("c", "one")
  const published = new Set(["c"])
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined, publication: () => ({ conversations: published, sessions: new Set(), threads: new Set(), natives: new Map(), review: false }) })
  const direct = { tail: (conversation: string, after: number, reads: LiveForm) => watchers.tail(conversation, after, reads) }
  assert.deepEqual(directTailAnswer(direct, publisher, "c", head.event.seq, DIRECT_LIVE_FORM), { head: head.event.seq + 1, lines: ["one"] })
  // Archived, or no longer shared, while it's kept.
  published.delete("c")
  assert.equal(directTailAnswer(direct, publisher, "c", head.event.seq, DIRECT_LIVE_FORM), null)
  publisher.close()
  watchers.close()
})

/** What a conversation's watchers were sent: each line's type, and a batch's revision and whether it says to read it again. */
interface GatewayHeard { type: string; revision?: number; reread?: true }

/**
 * A publisher whose one conversation, "c", the gateway watches, published here or not as `published` says, with an app a
 * client follows: what it sends the gateway (`sent`, on `link` or a link `serve` serves after it), what it sends a
 * direct watcher of "c" once `watchDirectly` says there's one (`direct`), and each kind of update that could go.
 */
function publishedRig(publishedAtStart: boolean) {
  const sent: GatewayHeard[] = []
  const direct: GatewayHeard[] = []
  /** The number of each update a link relayed, in order. */
  const relayed: number[] = []
  const published = new Set<string>(publishedAtStart ? ["c"] : [])
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined, appPosition: () => ({ epoch: randomUUID(), revision: 1 }), appsFollowing: () => new Set(["c"]),
    publication: () => ({ conversations: published, sessions: new Set(), threads: new Set(), natives: new Map(), review: false }) })
  const heard = (text: string) => {
    const line = readEventLine(text)!
    if (line.type !== "live-batch") return { type: line.type ?? "" }
    // SAFETY: the publisher encoded this line from a `live-batch` event.
    const { batch } = JSON.parse(line.payload) as { batch: { revision: number; historyChanged?: true } }
    return { type: line.type, revision: batch.revision, ...(batch.historyChanged && { reread: true as const }) }
  }
  const serve = (link: never, report = false) => publisher[report ? "report" : "linked"]({ link, served: { version: LINK_VERSION, sessions: () => true, ephemeral: (_conversation, event) => {
    sent.push(heard(event.text))
    return true
  }, live: (_conversation, event, numbered) => {
    sent.push(heard(event.text))
    if (numbered) relayed.push(numbered.n)
    return true
  } } })
  // SAFETY: a link the publisher only tells apart from another, never sends on.
  const link = {} as never
  serve(link)
  let revision = 0
  const step = () => publisher.own({ type: "thread-move-step", conversationId: "c", move: "m", step: { kind: "packing" } })
  return {
    sent, direct, relayed, published, publisher, link, serve, step,
    watchDirectly: () => publisher.direct({ watches: (conversation) => conversation === "c", from: () => undefined, live: (_conversation, text) => {
      direct.push(heard(text))
      return { line: text }
    }, ephemeral: (_conversation, text) => void direct.push(heard(text)) }),
    batch: () => publisher.event("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: "c", revision: ++revision, updates: [] } })),
    /** A move's step, a running call's steps and an app's hint: what goes besides batches. */
    others: () => {
      step()
      publisher.own({ type: "tool-steps", conversationId: "c", steps: { steps: [], total: 0 } })
      publisher.own({ type: "view-hint", hint: { domain: "apps", epoch: randomUUID(), revision: 2, fields: [] } })
    },
  }
}

/** The batches of what a route was sent. */
const batchesOf = (heard: readonly GatewayHeard[]) => heard.filter((each) => each.type === "live-batch")

test("a watched batch checks publication once for both filtering and delivery", () => {
  let reads = 0
  const publication = { conversations: new Set(["c"]), sessions: new Set<string>(), threads: new Set<string>(), natives: new Map<string, string>(), review: false }
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined, publication: () => {
    reads++
    return publication
  } })
  // SAFETY: the publisher uses the link only for identity.
  publisher.watch({} as never, ["c"])
  reads = 0
  for (const id of ["other", "c"])
    publisher.own({ type: "live-batch", batch: { id, revision: 1, updates: [], nativeAgents: { agents: [], limited: false } } })
  assert.equal(reads, 1)
  publisher.close()
})

test("a final batch withheld until publication is recovered once on the session report, without another batch", () => {
  const rig = publishedRig(false)
  rig.publisher.watch(rig.link, ["c"])
  for (const revision of [1, 2]) rig.publisher.own({ type: "live-batch", batch: { id: "c", revision, updates: [] } })
  assert.deepEqual(rig.sent, [])
  rig.published.add("c")
  rig.serve(rig.link, true)
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 2, reread: true }])
  rig.publisher.own({ type: "live-batch", batch: { id: "c", revision: 3, updates: [] } })
  assert.deepEqual(batchesOf(rig.sent).slice(1), [{ type: "live-batch", revision: 3 }])
  rig.publisher.close()
})

for (const repeat of [false, true]) test(`publication after watch recovers skipped batches once (watch repeated: ${repeat})`, () => {
  const rig = publishedRig(false)
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  rig.batch()
  assert.deepEqual(rig.sent, [])
  rig.published.add("c")
  if (repeat) rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  rig.batch()
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 3, reread: true }, { type: "live-batch", revision: 4 }])
  assert.ok(rig.relayed[0]! < rig.relayed[1]!)
  rig.publisher.close()
})

for (const since of ["the gateway said it's watched", "it was published while watched", "the gateway said it's watched, published then"]) test(`nothing of a conversation not published here goes to the gateway, unpublished since ${since}: no batch, step or app hint`, () => {
  const rig = publishedRig(since === "the gateway said it's watched, published then")
  rig.publisher.watch(rig.link, ["c"])
  if (since === "it was published while watched") {
    rig.published.add("c")
    rig.batch()
    assert.deepEqual(rig.sent.filter((heard) => heard.type === "live-batch"), [{ type: "live-batch", revision: 1, reread: true }], "watched once published")
  }
  if (since !== "the gateway said it's watched") rig.published.delete("c")
  rig.sent.length = 0
  rig.others()
  rig.batch()
  assert.deepEqual(rig.sent, [], "none of it goes")
  if (since === "the gateway said it's watched") assert.equal(rig.publisher.readings().watched, 0, "withheld: not watched until it's published")
  rig.publisher.close()
})

for (const since of ["the gateway said it's watched", "it was published while watched"]) test(`a conversation unpublished and published again between the gateway's watches, ${since}: its next batch tells its watchers to read it again`, () => {
  const rig = publishedRig(since === "the gateway said it's watched")
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  if (since === "it was published while watched") {
    rig.published.add("c")
    rig.batch()
  }
  rig.published.delete("c")
  rig.batch()
  rig.batch()
  rig.published.add("c")
  rig.batch()
  rig.batch()
  const batches = batchesOf(rig.sent)
  const revisions = since === "the gateway said it's watched" ? [{ revision: 1 }, { revision: 4, reread: true }, { revision: 5 }]
    : [{ revision: 2, reread: true }, { revision: 5, reread: true }, { revision: 6 }]
  assert.deepEqual(batches, revisions.map((batch) => ({ type: "live-batch", ...batch })), "the batches it missed are read again, not skipped")
  rig.publisher.close()
})

for (const watched of ["only directly", "directly and through the gateway, published at first"]) test(`nothing of a conversation not published here goes to its direct watchers, watched ${watched}: no batch, step or app hint`, () => {
  const both = watched !== "only directly"
  const rig = publishedRig(both)
  rig.watchDirectly()
  if (both) {
    rig.publisher.watch(rig.link, ["c"])
    rig.batch()
    assert.deepEqual(batchesOf(rig.direct), [{ type: "live-batch", revision: 1 }], "published: its direct watchers are sent it")
    rig.published.delete("c")
    rig.sent.length = 0
    rig.direct.length = 0
  }
  rig.batch()
  rig.step()
  assert.deepEqual(rig.direct, [], "no batch or move's step")
  rig.others()
  rig.batch()
  assert.deepEqual(rig.direct, [], "nor a call's steps or an app's hint")
  assert.deepEqual(rig.sent, [], "nor anything to the gateway")
  rig.publisher.close()
})

test("a new link sends nothing of a conversation unpublished after the gateway said what it relayed on it, and its watchers read it again once it's published", () => {
  const rig = publishedRig(true)
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  rig.batch()
  // The gateway says what it relayed on a link not served here yet; the conversation is unpublished before it is.
  // SAFETY: a link the publisher only tells apart from another, never sends on.
  const next = {} as never
  rig.publisher.watch(next, ["c"], { c: 0 })
  rig.published.delete("c")
  rig.sent.length = 0
  rig.serve(next)
  assert.deepEqual(rig.sent, [], "nothing kept goes again while it isn't published")
  rig.published.add("c")
  rig.batch()
  rig.batch()
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 3, reread: true }, { type: "live-batch", revision: 4 }], "published again: read again once, at its next batch")
  rig.publisher.close()
})

test("a move's step made while a conversation isn't published here never goes, not on a new link once it's published again", () => {
  const rig = publishedRig(true)
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  rig.published.delete("c")
  rig.step()
  rig.published.add("c")
  // SAFETY: a link the publisher only tells apart from another, never sends on.
  const next = {} as never
  rig.serve(next)
  rig.sent.length = 0
  rig.publisher.watch(next, ["c"], { c: 0 })
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 1 }], "the batch the gateway didn't relay goes again")
  assert.ok(!rig.sent.some((heard) => heard.type === "thread-move-step"), "the step made unpublished doesn't")
  rig.publisher.close()
})

test("a gap while a conversation wasn't published here is read again once, though a new link's watchers are told to before its next batch", () => {
  const rig = publishedRig(true)
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  rig.published.delete("c")
  rig.batch()
  rig.published.add("c")
  // Kept after the gap, which lets go of what came before it: a link that relayed nothing reads the conversation again.
  rig.step()
  // SAFETY: a link the publisher only tells apart from another, never sends on.
  const next = {} as never
  rig.serve(next)
  rig.sent.length = 0
  rig.publisher.watch(next, ["c"], { c: 0 })
  rig.batch()
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 2, reread: true }, { type: "live-batch", revision: 3 }], "the new link's notice is the one reread; its next batch goes as it is")
  rig.publisher.close()
})

test("a direct watcher back on a conversation unpublished while it was away is sent none of what it missed, only to read it again", () => {
  const rig = publishedRig(true)
  const seqs: number[] = []
  const watchers = new DirectWatchers<string>("rt", (_watcher, frame) => void (frame.type === "event" && seqs.push(frame.event.seq)), () => ({ form: WHOLE_LIVE_FORM, numbered: true }), () => 1_000)
  rig.publisher.direct(watchers)
  watchers.watch("c", "mac", 0)
  rig.batch()
  const last = seqs.at(-1)!
  // Its connection dropped: the conversation lingers for it, and what goes by is kept for its resume.
  watchers.unwatch("c", "mac")
  rig.batch()
  rig.batch()
  rig.published.delete("c")
  const [notice, ...missed] = watchers.watch("c", "mac", last)
  assert.deepEqual(missed, [], "none of what was kept goes")
  assert.equal(notice?.type === "event" && readStreamNotice(notice.event.event.text)?.streamNotice, "reread", "it reads the conversation again, which asks whether it's published")
  watchers.close()
  rig.publisher.close()
})

test("a new link owes an unpublished conversation's watchers no reread where only a move's step went by past what the gateway relayed", () => {
  const rig = publishedRig(true)
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  // The gateway relayed the batch, and missed the step after it.
  const batchRelayed = rig.relayed.at(-1)!
  rig.step()
  // SAFETY: a link the publisher only tells apart from another, never sends on.
  const next = {} as never
  rig.publisher.watch(next, ["c"], { c: batchRelayed })
  rig.published.delete("c")
  rig.sent.length = 0
  rig.serve(next)
  assert.deepEqual(rig.sent, [], "nothing goes while it isn't published")
  rig.published.add("c")
  rig.batch()
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 2 }], "a step is no gap to read again: its next batch goes as it is")
  rig.publisher.close()
})

test("a move's step alone missed while a conversation wasn't published here needs no reread: its next batch goes as it is", () => {
  const rig = publishedRig(true)
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  rig.published.delete("c")
  rig.step()
  rig.published.add("c")
  rig.batch()
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 1 }, { type: "live-batch", revision: 2 }], "no batch was missed")
  rig.publisher.close()
})

test("a conversation owed a reread the gateway stops naming owes its watchers nothing once it names it again", () => {
  const rig = publishedRig(true)
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  rig.published.delete("c")
  rig.batch()
  rig.publisher.watch(rig.link, [])
  rig.published.add("c")
  rig.publisher.watch(rig.link, ["c"])
  rig.batch()
  assert.deepEqual(batchesOf(rig.sent), [{ type: "live-batch", revision: 1 }, { type: "live-batch", revision: 3 }], "watched afresh: its watchers read it from the start")
  rig.publisher.close()
})

test("the Session publisher sends a conversation watched only directly to its direct watchers", () => {
  const live: Array<{ conversation: string; n: number; rostered?: string }> = []
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined })
  publisher.direct({ watches: (conversation) => conversation === "c-direct", from: () => undefined, live: (conversation, _text, { n, rostered }) => void live.push({ conversation, n, ...(rostered && { rostered }) }), ephemeral: () => undefined })
  publisher.event("event", { type: "live-batch", conversation: "c-direct", payload: "{\"id\":\"c-direct\"}", rostered: "{\"id\":\"c-direct\",\"rosterPatch\":{}}" })
  publisher.event("event", { type: "live-batch", conversation: "c-other", payload: "{\"id\":\"c-other\"}" })
  assert.deepEqual(live.map((each) => each.conversation), ["c-direct"])
  assert.equal(live[0]?.rostered, "{\"id\":\"c-direct\",\"rosterPatch\":{}}", "with its roster's form, for another host to read")
  publisher.direct(undefined)
  publisher.event("event", { type: "live-batch", conversation: "c-direct", payload: "{\"id\":\"c-direct\"}" })
  assert.equal(live.length, 1)
  publisher.close()
})

/**
 * A host's Session publisher watched through the gateway and directly, as a device's is: what it sent each route, and a
 * follower's cursor's verdict on frames a direct watcher is sent.
 */
function publishedOnBoth() {
  const gatewaySent: Array<{ text: string; n: number }> = []
  const directSent: GatewayClientFrame[] = []
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined })
  // SAFETY: a link the publisher only tells apart from another, never sends on.
  const link = {} as never
  publisher.linked({ link, served: { version: LINK_VERSION, sessions: () => true, ephemeral: () => false, live: (_conversation, event, numbered) => {
    gatewaySent.push({ text: event.text, n: numbered!.n })
    return true
  } } })
  publisher.watch(link, ["c"])
  const watchers = new DirectWatchers<string>(runtimeId, (_watcher, frame) => void directSent.push(frame), () => ({ form: DIRECT_LIVE_FORM, numbered: true }), () => 1_000)
  publisher.direct(watchers)
  let revision = 0
  const publish = () => publisher.event("event", { type: "live-batch", conversation: "c", payload: JSON.stringify({ id: "c", revision: ++revision }) })
  const verdicts = (cursor: StreamCursor, frames: readonly GatewayClientFrame[]) => frames.map((frame) => frame.type === "event"
    ? cursor.heard({ seq: frame.event.seq, text: frame.event.event.text, ...(frame.event.n !== undefined && { n: frame.event.n }) }).kind : frame.type)
  /** A follower that heard the gateway's opening and the first `count` updates it relayed, numbered by the clock. */
  const onGateway = (count: number) => {
    const cursor = new StreamCursor("live")
    assert.equal(cursor.heard({ seq: 5_000, text: streamNoticeText({ streamNotice: "head", head: 5_000 }) }).kind, "notice")
    for (const [index, sent] of gatewaySent.slice(0, count).entries()) assert.equal(cursor.heard({ seq: 5_001 + index, n: sent.n, text: sent.text }).kind, "apply")
    return cursor
  }
  const close = () => {
    watchers.close()
    publisher.close()
  }
  return { publisher, link, watchers, publish, gatewaySent, directSent, verdicts, onGateway, close }
}

test("a follower whose first subscription went through the gateway resumes the direct route by its owner's numbers, reading nothing again", () => {
  const { watchers, publish, gatewaySent, directSent, verdicts, onGateway, close } = publishedOnBoth()
  publish()
  publish()
  const cursor = onGateway(2)
  // On the direct route, where it has no place of its own: the gateway's number can't place it there; its owner's can.
  assert.equal(resumeOn(cursor.resumeAfter(), "direct", cursor.places()), 5_002, "no direct place to resume from")
  assert.deepEqual(verdicts(cursor, watchers.watch("c", "phone", resumeOn(cursor.resumeAfter(), "direct", cursor.places()))), ["notice"], "nothing read again")
  publish()
  assert.deepEqual(verdicts(cursor, directSent.splice(0)), ["apply"])
  // Another, behind the gateway when it moved (the third update on its way to it): asked again from its number, once.
  const behind = onGateway(2)
  assert.deepEqual(verdicts(behind, watchers.watch("c", "tablet", resumeOn(behind.resumeAfter(), "direct", behind.places()))), ["gap"])
  assert.equal(behind.resumeAfter(), DIRECT_SEQ_BASE + gatewaySent[1]!.n)
  assert.deepEqual(verdicts(behind, watchers.watch("c", "tablet", resumeOn(behind.resumeAfter(), "direct", behind.places()))), ["notice", "apply"], "what it missed, nothing read again")
  close()
})

test("a follower away from the direct route past its linger, on the gateway, resumes it by its owner's numbers, reading nothing again", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { watchers, publish, gatewaySent, directSent, verdicts, close } = publishedOnBoth()
  const cursor = new StreamCursor("live")
  assert.deepEqual(verdicts(cursor, watchers.watch("c", "phone", 0)), ["notice"])
  publish()
  assert.deepEqual(verdicts(cursor, directSent.splice(0)), ["apply"])
  // Its direct link drops: it follows on the gateway, caught up from the device's tail, and stays there past the linger.
  watchers.unwatch("c", "phone")
  assert.equal(cursor.heard({ seq: 5_000, n: gatewaySent[0]!.n, text: streamNoticeText({ streamNotice: "reread", head: 5_000, n: gatewaySent[0]!.n }) }).kind, "notice", "the gateway holds nothing it hasn't had")
  t.mock.timers.tick(LINGER_MS)
  assert.equal(watchers.watches("c"), false, "the direct stream went with its linger")
  publish()
  publish()
  for (const [index, sent] of gatewaySent.slice(1).entries()) assert.equal(cursor.heard({ seq: 5_001 + index, n: sent.n, text: sent.text }).kind, "apply")
  // Back on the direct route: still kept on the device, for the gateway watches it, and the owner's numbers place it.
  assert.deepEqual(verdicts(cursor, watchers.watch("c", "phone", resumeOn(cursor.resumeAfter(), "direct", cursor.places()))), ["notice"], "nothing read again")
  publish()
  assert.deepEqual(verdicts(cursor, directSent.splice(0)), ["apply"])
  close()
})

test("a follower further back than the owner keeps is told once to read again, and given none of what's kept", () => {
  const { watchers, publish, gatewaySent, verdicts, onGateway, close } = publishedOnBoth()
  publish()
  const cursor = onGateway(1)
  assert.deepEqual(verdicts(cursor, watchers.watch("c", "phone", resumeOn(cursor.resumeAfter(), "direct", cursor.places()))), ["notice"])
  watchers.unwatch("c", "phone")
  // While it's away, more goes by than is kept.
  for (let count = 0; count < GATEWAY_KEPT.updates + 10; count++) publish()
  const frames = watchers.watch("c", "phone", resumeOn(cursor.resumeAfter(), "direct", cursor.places()))
  assert.equal(frames.length, 1, "the notice alone: nothing applied in part")
  assert.equal(frames[0]?.type === "event" && readStreamNotice(frames[0].event.event.text)?.streamNotice, "reread")
  assert.deepEqual(verdicts(cursor, frames), ["reread"])
  assert.ok(gatewaySent.length > GATEWAY_KEPT.updates)
  close()
})

test("what an owner keeps of a conversation is bounded by its bytes as well as its count", () => {
  const kept = new KeptUpdates(unreservedNumbers(1_000))
  const line = "x".repeat(64 * 1024)
  for (let count = 0; count < 100; count++) kept.keep("c", { n: kept.number("c"), text: line }, GATEWAY_KEPT)
  const { updates, bytes } = kept.readings()
  assert.ok(bytes <= GATEWAY_KEPT.bytes, `kept ${bytes} bytes`)
  assert.equal(updates, Math.floor(GATEWAY_KEPT.bytes / line.length))
  assert.equal(kept.since("c", kept.head("c") - updates - 1, DIRECT_LIVE_FORM), undefined, "one further back is read again")
  assert.equal(kept.since("c", kept.head("c") - updates, DIRECT_LIVE_FORM)?.length, updates)
  // One update larger than the bound is kept alone, so the follower just before it still has it.
  kept.keep("c", { n: kept.number("c"), text: "y".repeat(GATEWAY_KEPT.bytes + 1) }, GATEWAY_KEPT)
  assert.equal(kept.readings().updates, 1)
})

test("an owner's numbering goes on above what the gateway says it relayed, and a direct follower that has the last update given here isn't sent to read again", () => {
  const reserved: number[] = []
  const kept = new KeptUpdates({ base: 1_000, reserved: 1_000, reserve: (upTo) => (reserved.push(upTo), true) })
  const update = (conversation: string) => ({ n: kept.number(conversation), text: "x" })
  for (let count = 0; count < 2; count++) kept.keep("c", update("c"), GATEWAY_KEPT)
  // Another run of this host's, or another host, numbered past it: the gateway relayed up to 5,000.
  kept.relayed("c", 5_000)
  assert.equal(kept.head("c"), 5_000)
  assert.deepEqual(kept.since("c", 1_002, DIRECT_LIVE_FORM), [], "the follower with the last given here missed nothing")
  kept.keep("c", update("c"), GATEWAY_KEPT)
  assert.deepEqual(kept.since("c", 1_002, DIRECT_LIVE_FORM)?.map((each) => each.n), [5_001], "it's sent the next, not told to read again")
  assert.deepEqual(kept.since("c", 1_001, DIRECT_LIVE_FORM)?.map((each) => each.n), [1_002, 5_001])
  assert.equal(kept.since("c", 3_000, DIRECT_LIVE_FORM), undefined, "a number never given here is another numbering's")
  assert.equal(kept.since("c", 5_000, DIRECT_LIVE_FORM), undefined)
  // Only the update after the raise kept: a follower that has the one before it still is sent it.
  kept.bound("c", { updates: 1, bytes: GATEWAY_KEPT.bytes })
  assert.deepEqual(kept.since("c", 1_002, DIRECT_LIVE_FORM)?.map((each) => each.n), [5_001])
  assert.equal(kept.since("c", 1_001, DIRECT_LIVE_FORM), undefined, "one further back reads again")
  // A conversation not numbered here: whichever is numbered next begins above it, reserved on disk first.
  kept.relayed("d", 9_000)
  assert.ok(kept.open("d") >= 9_000)
  assert.ok(reserved.at(-1)! > 9_000, `reserved up to ${reserved.at(-1)}`)
  // A number the direct route couldn't carry is no number this host gave.
  kept.relayed("e", Number.MAX_SAFE_INTEGER)
  assert.ok(kept.open("e") < DIRECT_SEQ_BASE)
})

test("what an owner gives up of a conversation keeps of its newest batch only the notice to read it again at it, whatever the batch's size", () => {
  const kept = new KeptUpdates(unreservedNumbers(1_000))
  const bound = { updates: 1, bytes: GATEWAY_KEPT.bytes }
  // SAFETY: a batch as a live driver sends one, filled only as far as the notice reads it, with a long title.
  const large = runtimeEventLine("event", encodeRuntimeEvent({ type: "live-batch", batch: { id: "c", revision: 7, epoch: "e-1", updates: [], sessionChanges: { title: "w".repeat(100_000) } } } as never)).slice(0, -1)
  kept.keep("c", { n: kept.number("c"), text: large, batch: true }, bound)
  kept.keep("c", { n: kept.number("c"), text: "s".repeat(50) }, bound)
  kept.keep("c", { n: kept.number("c"), text: "t".repeat(50) }, bound)
  const after = kept.after("c", 1_000)!
  assert.deepEqual(after.missed, [{ n: 1_003, text: "t".repeat(50) }])
  assert.equal(after.gone, true)
  const notice = readEventLine(after.batch!)
  assert.equal(notice?.type, "live-batch")
  assert.deepEqual(JSON.parse(notice!.payload).batch, { id: "c", revision: 7, epoch: "e-1", updates: [], historyChanged: true })
  assert.ok(after.batch!.length < 200, `the notice is ${after.batch!.length} bytes`)
  assert.deepEqual(kept.readings(), { conversations: 1, updates: 1, bytes: 50 + after.batch!.length }, "the step kept, and the notice in the batch's place")
  assert.equal(kept.after("c", 1_001)?.batch, undefined, "a batch the gateway relayed makes no notice")
})

test("an owner keeps a direct tail's worth of a conversation watched only directly, the gateway's while it watches too, and none once nobody does", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { publisher, link, watchers, publish, close } = publishedOnBoth()
  const head = () => watchers.watch("c", "probe", 0).flatMap((frame) => frame.type === "event" ? [readStreamNotice(frame.event.event.text)?.n ?? 0] : [])[0]!
  const now = head()
  watchers.unwatch("c", "probe")
  /** What a follower `back` updates behind is opened with on the direct route: resumed, or told to read again. */
  const opened = (back: number) => {
    const frames = watchers.watch("c", "phone", DIRECT_SEQ_BASE + now + total - back)
    watchers.unwatch("c", "phone")
    const notice = frames[0]?.type === "event" ? readStreamNotice(frames[0].event.event.text)?.streamNotice : undefined
    return notice === "head" && frames.length === back + 1 ? "resumed" : notice
  }
  watchers.watch("c", "mac", 0)
  const total = GATEWAY_KEPT.updates + 10
  for (let count = 0; count < total; count++) publish()
  assert.equal(opened(GATEWAY_KEPT.updates), "resumed", "watched through the gateway and directly: the gateway's window")
  assert.equal(opened(GATEWAY_KEPT.updates + 1), "reread")
  // The gateway stops watching it: what's kept shrinks to a direct tail's worth at once, not at the next update.
  publisher.watch(link, [])
  assert.equal(opened(DIRECT_KEPT.updates), "resumed", "watched only directly: a direct tail's worth")
  assert.equal(opened(DIRECT_KEPT.updates + 1), "reread")
  // The last direct watcher leaves, and its linger runs out: nothing is kept, and the numbering goes on.
  watchers.unwatch("c", "mac")
  t.mock.timers.tick(LINGER_MS)
  assert.equal(watchers.watches("c"), false)
  assert.equal(opened(1), "reread", "nothing kept once nobody watches")
  close()
})

test("an owner keeps no more than a direct tail's worth of a conversation watched only directly, however much goes by", () => {
  const { publisher, link, watchers, publish, close } = publishedOnBoth()
  publisher.watch(link, [])
  const frames = watchers.watch("c", "mac", 0)
  const first = frames[0]?.type === "event" ? readStreamNotice(frames[0].event.event.text)?.n ?? 0 : 0
  for (let count = 0; count < GATEWAY_KEPT.updates; count++) publish()
  const resumedFrom = (after: number) => watchers.watch("c", "phone", DIRECT_SEQ_BASE + after).length
  assert.equal(resumedFrom(first + GATEWAY_KEPT.updates - DIRECT_KEPT.updates), DIRECT_KEPT.updates + 1, "the head notice and a direct tail's worth")
  assert.equal(resumedFrom(first + GATEWAY_KEPT.updates - DIRECT_KEPT.updates - 1), 1, "further back: the notice to read again alone")
  close()
})

/** A batch as a live driver sends one, whole and compact about `size` long, and as a page patch a few hundred bytes. */
function turnBatch(conversation: string, revision: number, size = 16 * 1024) {
  const entries = [{ type: "text", id: `answer-${revision}`, text: "x".repeat(size) }]
  // SAFETY: a batch as a live driver sends one, filled only as far as the publisher reads it.
  return encodeRuntimeEvent({ type: "live-batch", batch: { id: conversation, revision, epoch: "e-1", updates: [], base: { entries, historyRef: "h-1" } },
    compact: { id: conversation, revision, epoch: "e-1", updates: [], base: { entries, historyRef: "h-1" } },
    patched: { id: conversation, revision, epoch: "e-1", updates: [], basePatch: { from: revision, entries: [{ type: "text", id: `answer-${revision}`, text: "x".repeat(200) }] } } } as never)
}

for (const kind of ["batches", "move steps"] as const) test(`a direct follower back after its linger, while ${kind} went by watched nowhere, is told to read again on either route`, (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const sent: number[] = []
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined })
  const watchers = new DirectWatchers<string>(runtimeId, (_watcher, frame) => void (frame.type === "event" && sent.push(frame.event.seq)), () => ({ form: DIRECT_LIVE_FORM, numbered: true }), () => 1_000)
  publisher.direct(watchers)
  let revision = 0
  // As the host's conversations emit them (`SessionPublisher.own`), not numbered by the test.
  // SAFETY: a batch and a move step filled only as far as the publisher reads them: their type and conversation.
  const emit = () => kind === "batches"
    ? publisher.own({ type: "live-batch", batch: { id: "c", revision: ++revision, updates: [] } } as never)
    : publisher.own({ type: "thread-move-step", conversationId: "c", step: { stage: "upload", at: ++revision } } as never)
  assert.equal(watchers.watch("c", "phone", 0)[0]?.type, "event")
  emit()
  const place = sent.at(-1)!
  assert.ok(place > DIRECT_SEQ_BASE)
  watchers.unwatch("c", "phone")
  t.mock.timers.tick(LINGER_MS)
  assert.equal(watchers.watches("c"), false, "watched nowhere once its linger ran out")
  emit()
  emit()
  assert.equal(watchers.tail("c", place, DIRECT_LIVE_FORM), undefined, "through the gateway, the direct route can't say it missed nothing")
  const back = watchers.watch("c", "phone", place)
  assert.equal(back.length, 1)
  assert.equal(back[0]?.type === "event" && readStreamNotice(back[0].event.event.text)?.streamNotice, "reread", "on the direct route, it reads the conversation again")
  watchers.close()
  publisher.close()
})

test("gateway watchers get a conversation's updates in the form they read, whether or not a direct watcher watches too", () => {
  const forms: Array<number | undefined> = []
  for (const alsoDirect of [false, true]) {
    const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined })
    // SAFETY: a link the publisher only tells apart from another, never sends on.
    const link = {} as never
    publisher.linked({ link, served: { version: LINK_VERSION, sessions: () => true, ephemeral: () => false, live: (_conversation, _event, numbered) => (forms.push(numbered?.form), true) } })
    publisher.watch(link, ["c"], undefined, { c: ROSTER_LIVE_FORM })
    const watchers = new DirectWatchers<string>(runtimeId, () => {}, () => ({ form: DIRECT_LIVE_FORM, numbered: true }), () => 1_000)
    publisher.direct(watchers)
    if (alsoDirect) watchers.watch("c", "mac", 0)
    // SAFETY: a batch with every form, filled only as far as the publisher reads it.
    publisher.event("event", { type: "live-batch", conversation: "c", payload: "{\"id\":\"c\",\"revision\":1}", compact: "{\"id\":\"c\",\"c\":1}", rostered: "{\"id\":\"c\",\"rosterPatch\":{}}", patched: "{\"id\":\"c\",\"basePatch\":{}}" } as never)
    watchers.close()
    publisher.close()
  }
  assert.deepEqual(forms, [ROSTER_LIVE_FORM, ROSTER_LIVE_FORM], "the roster as what changed, as they said they read")
})

test("a whole line kept for a direct watcher that reads only it goes once that watcher does, and one like it back later reads the conversation again", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined })
  // SAFETY: a link the publisher only tells apart from another, never sends on.
  const link = {} as never
  publisher.linked({ link, served: { version: LINK_VERSION, sessions: () => true, ephemeral: () => false, live: () => true } })
  publisher.watch(link, ["c"], undefined, { c: ROSTER_LIVE_FORM })
  // An older build's Mac reads only the whole form; every gateway watcher reads rosters.
  const watchers = new DirectWatchers<string>(runtimeId, () => {}, (watcher) => ({ form: watcher === "older" ? WHOLE_LIVE_FORM : DIRECT_LIVE_FORM, numbered: true }), () => 1_000)
  publisher.direct(watchers)
  const opened = watchers.watch("c", "older", 0)
  const first = opened[0]?.type === "event" ? readStreamNotice(opened[0].event.event.text)?.n ?? 0 : 0
  const compact = "{\"id\":\"c\",\"c\":1}"
  const rostered = "{\"id\":\"c\",\"rosterPatch\":{}}"
  // SAFETY: a batch with every form, filled only as far as the publisher reads it.
  const event = { type: "live-batch", conversation: "c", payload: "{\"id\":\"c\",\"revision\":1}", compact, rostered } as never
  publisher.event("event", event)
  const whole = runtimeEventLine("event", event).length - 1
  assert.equal(publisher.kept().bytes, whole + compact.length + rostered.length, "whole, for the direct watcher that reads only that, and the gateway's lines")
  // The gateway says again what its watchers read: the direct watcher still may read only the whole line, so it stays.
  publisher.watch(link, ["c"], undefined, { c: ROSTER_LIVE_FORM })
  assert.equal(publisher.kept().bytes, whole + compact.length + rostered.length)
  watchers.unwatch("c", "older")
  t.mock.timers.tick(LINGER_MS)
  assert.equal(publisher.kept().bytes, compact.length + rostered.length, "no watcher reads only the whole line now")
  const back = watchers.watch("c", "older", DIRECT_SEQ_BASE + first)
  assert.equal(back.length, 1)
  assert.equal(back[0]?.type === "event" && readStreamNotice(back[0].event.event.text)?.streamNotice, "reread", "told to read again, not sent a line it can't read")
  assert.equal(watchers.watch("c", "newer", DIRECT_SEQ_BASE + first).length, 2, "one that reads rosters is resumed")
  watchers.close()
  publisher.close()
})

test("an owner's kept update drops its whole line once its watchers all read another of its lines, and keeps it where they read no other", () => {
  const kept = new KeptUpdates(unreservedNumbers(1_000))
  kept.keep("c", { n: kept.number("c"), text: "w".repeat(100), compact: "c".repeat(40) }, GATEWAY_KEPT)
  kept.keep("c", { n: kept.number("c"), text: "w".repeat(100), formed: { line: "p".repeat(10), form: BASE_PATCH_LIVE_FORM } }, GATEWAY_KEPT)
  kept.keep("c", { n: kept.number("c"), text: "s".repeat(30) }, GATEWAY_KEPT)
  kept.unreadWhole("c", WHOLE_LIVE_FORM)
  assert.equal(kept.readings().bytes, 280, "a reader of the whole form reads each whole")
  kept.unreadWhole("c", COMPACT_LIVE_FORM)
  assert.equal(kept.readings().bytes, 180, "compact readers read the first compact; the second's patch they don't")
  assert.deepEqual(kept.since("c", 1_000, COMPACT_LIVE_FORM)?.map((each) => each.line.length), [40, 100, 30])
  kept.unreadWhole("c", BASE_PATCH_LIVE_FORM)
  assert.equal(kept.readings().bytes, 80)
  assert.deepEqual(kept.since("c", 1_000, BASE_PATCH_LIVE_FORM)?.map((each) => each.line.length), [40, 10, 30])
  assert.equal(kept.since("c", 1_000, WHOLE_LIVE_FORM), undefined, "one that reads only the whole form reads again")
})

for (const lingering of [false, true]) test(`a conversation watched only directly keeps as many of a turn's updates as a direct tail did, in what its watchers were sent${lingering ? ", while its last watcher's linger lasts too" : ""}`, () => {
  const { publisher, link, watchers, close } = publishedOnBoth()
  publisher.watch(link, [])
  const frames = watchers.watch("c", "mac", 0)
  const first = frames[0]?.type === "event" ? readStreamNotice(frames[0].event.event.text)?.n ?? 0 : 0
  // Gone, and lingering: what's kept is what a watcher coming back reads, not every form the update has.
  if (lingering) watchers.unwatch("c", "mac")
  // A long answer streaming: each batch's page whole is 16 KB, and what changed of it a few hundred bytes.
  for (let revision = 1; revision <= DIRECT_KEPT.updates; revision++) publisher.event("event", turnBatch("c", revision))
  const resumed = watchers.watch("c", "phone", DIRECT_SEQ_BASE + first)
  assert.equal(resumed.length, DIRECT_KEPT.updates + 1, "a follower that missed the whole turn is resumed across it, reading nothing again")
  assert.ok(publisher.kept().bytes <= DIRECT_KEPT.bytes, `kept ${publisher.kept().bytes} bytes`)
  close()
})

test("what was kept only as direct watchers read it is never resent in part to a gateway whose watchers read less: they read it again", () => {
  const sent: Array<{ text: string; n: number }> = []
  const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined })
  // SAFETY: links the publisher only tells apart from another, never sends on.
  const [first, second] = [{} as never, {} as never]
  const served = { version: LINK_VERSION, sessions: () => true, ephemeral: () => false, live: (_conversation: string, event: Payload, numbered?: { n: number }) => (sent.push({ text: event.text, n: numbered!.n }), true) }
  publisher.linked({ link: first, served })
  publisher.watch(first, [])
  const watchers = new DirectWatchers<string>(runtimeId, () => {}, () => ({ form: DIRECT_LIVE_FORM, numbered: true }), () => 1_000)
  publisher.direct(watchers)
  watchers.watch("c", "mac", 0)
  publisher.event("event", turnBatch("c", 1))
  publisher.event("event", turnBatch("c", 2))
  // A new link, whose gateway now watches it for watchers that read whole lines only, and relayed none of it.
  publisher.linked({ link: second, served })
  publisher.watch(second, ["c"], { c: 1 }, { c: WHOLE_LIVE_FORM })
  assert.equal(sent.length, 1, "one line: the notice in place of both")
  const notice = readEventLine(sent[0]!.text)
  assert.equal(notice?.type, "live-batch")
  assert.equal(JSON.parse(notice!.payload).batch.historyChanged, true)
  assert.equal(JSON.parse(notice!.payload).batch.revision, 2)
  watchers.close()
  publisher.close()
})

test("once a device's direct routes stop, what it numbered and kept only for their watchers goes", () => {
  const { publisher, link, watchers, close } = publishedOnBoth()
  publisher.watch(link, [])
  watchers.watch("c", "mac", 0)
  watchers.watch("d", "mac", 0)
  for (let revision = 1; revision <= 3; revision++) publisher.event("event", turnBatch("c", revision, 64))
  assert.deepEqual(publisher.kept(), { conversations: 2, updates: 3, bytes: publisher.kept().bytes })
  // As the direct listener stops (`DirectRoutesHost.stop`): the publisher is told first, then its watchers close.
  publisher.direct(undefined)
  watchers.close()
  assert.deepEqual(publisher.kept(), { conversations: 0, updates: 0, bytes: 0 })
  close()
})

test("a conversation's numbering and what's kept of it go once nobody watches it; a follower from before resumes only where nothing went by", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { publisher, link, watchers, close } = publishedOnBoth()
  publisher.watch(link, [])
  /** A follower at `place` comes back, then leaves again until its linger runs out: what it's told, and its head. */
  const back = (place: number) => {
    const [notice] = watchers.watch("c", "mac", place)
    watchers.unwatch("c", "mac")
    t.mock.timers.tick(LINGER_MS)
    assert.ok(notice?.type === "event")
    return { told: readStreamNotice(notice.event.event.text)?.streamNotice, head: notice.event.seq }
  }
  const { head } = back(0)
  assert.deepEqual(publisher.kept(), { conversations: 0, updates: 0, bytes: 0 }, "nothing held of it, not even its number")
  assert.deepEqual(back(head), { told: "head", head }, "nothing went by: it missed nothing")
  publisher.event("event", turnBatch("c", 1, 64))
  const again = back(head)
  assert.equal(again.told, "reread", "one update went by while nobody watched: it reads the conversation again")
  assert.ok(again.head > head, "its numbering went on above what it gave")
  close()
})

test("a host reserves its first numbers as it starts and writes no more for a block's worth of updates", async () => {
  const root = await mkdtemp(join(tmpdir(), "mako-numbers-"))
  after(() => rm(root, { recursive: true, force: true }))
  const floor = numberFloor(root, 5_000)
  assert.equal(floor.reserved, 5_000 + NUMBERS_RESERVED, "reserved before any update")
  assert.deepEqual(JSON.parse(await readFile(join(root, "update-numbers.json"), "utf8")), { reserved: 5_000 + NUMBERS_RESERVED })
  let writes = 0
  const kept = new KeptUpdates({ ...floor, reserve: (upTo) => (writes++, floor.reserve(upTo)) })
  for (let count = 0; count < NUMBERS_RESERVED - 1; count++) kept.pass("c")
  assert.equal(writes, 0, "no update waits on the disk")
  // The block used: the next number reserves the next block, once, for the next block's worth.
  for (let count = 0; count < 1_000; count++) kept.pass("c")
  assert.equal(writes, 1)
})

test("numbers a host couldn't reserve on disk count as reserved only once a write lands", async () => {
  const blocked = join(await mkdtemp(join(tmpdir(), "mako-numbers-")), "file")
  after(() => rm(dirname(blocked), { recursive: true, force: true }))
  await writeFile(blocked, "")
  // Under a file: the reservation can be neither read nor written.
  const floor = numberFloor(join(blocked, "root"), 5_000)
  assert.equal(floor.reserved, 5_000, "nothing past its start counts as reserved")
  assert.equal(floor.reserve(6_000), false)
  // Each number past what's kept tries again until a write lands, and none after it until the block is used.
  const answers = [false, false, true]
  const tried: number[] = []
  const kept = new KeptUpdates({ base: 1_000, reserved: 1_000, reserve: (upTo) => (tried.push(upTo), answers.shift() ?? true) })
  for (let count = 0; count < 5; count++) kept.pass("c")
  assert.deepEqual(tried, [1_001 + NUMBERS_RESERVED, 1_002 + NUMBERS_RESERVED, 1_003 + NUMBERS_RESERVED])
})

test("a host started again with its clock set back numbers its conversations above what it gave before", async () => {
  const root = await mkdtemp(join(tmpdir(), "mako-numbers-"))
  after(() => rm(root, { recursive: true, force: true }))
  /** A host's publisher started on `root` at `now`, with a conversation watched directly: its head, and an update's number. */
  const run = (now: number) => {
    const publisher = new SessionPublisher({ rows: () => [], schedule: () => undefined, numbers: numberFloor(root, now) })
    const sent: number[] = []
    const watchers = new DirectWatchers<string>(runtimeId, (_watcher, frame) => void (frame.type === "event" && sent.push(frame.event.seq)), () => ({ form: DIRECT_LIVE_FORM, numbered: true }), () => 1_000)
    publisher.direct(watchers)
    const opened = watchers.watch("c", "mac", 0)
    publisher.event("event", turnBatch("c", 1, 64))
    publisher.event("event", turnBatch("c", 2, 64))
    watchers.close()
    publisher.close()
    return { head: opened[0]?.type === "event" ? opened[0].event.seq : 0, last: sent.at(-1)! }
  }
  const before = run(1_800_000_000_000)
  // The clock went back an hour between the two starts (a correction, or a dead battery).
  const later = run(1_800_000_000_000 - 3_600_000)
  assert.ok(later.head > before.last, `numbered from ${later.head - DIRECT_SEQ_BASE}, past ${before.last - DIRECT_SEQ_BASE}`)
})

/** A stand-in gateway session: what went through it, and a device that says its routes when asked. */
function standInGateway(routes: () => DirectRoutes | { runtimeId: string; routes: Array<{ kind: string; url: string }> }) {
  const calls: string[] = []
  const subscribed: string[] = []
  const streams: Array<Inbox<EventFrame>> = []
  const session: ClientSessionOverSockets = {
    async call(operation) {
      calls.push(operation.op)
      if (operation.op === "host.direct-routes") return { v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.encoded(JSON.stringify(routes())) }
      return { v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.encoded("\"gateway\"") }
    },
    subscribe(request): Subscription {
      subscribed.push(request.stream)
      const inbox = new Inbox<EventFrame>()
      streams.push(inbox)
      return { next: (ms) => inbox.next(ms), close: () => inbox.close() }
    },
    watch: () => { throw new Error("no media here") },
    watchRuntime: () => { throw new Error("the gateway relays no device's own media") },
    ssh: () => { throw new Error("no ssh here") },
    close: () => undefined,
    wake: () => undefined,
    probe: () => undefined,
  }
  return { session, calls, subscribed, streams }
}

for (const gatewayAnswers of [false, true]) test(`a direct connection that ends young ${gatewayAnswers ? "while the gateway answers is the route's failure, and backs off" : "with the gateway, in a cut or a stall of the network both go over, is tried again at its step"}`, bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  const sockets: WebSocket[] = []
  const asked: number[] = []
  const routed = directRoutedSession({ ...gateway.session, heard: async (answerMs) => {
    asked.push(answerMs)
    return gatewayAnswers
  } }, {
    learn: async () => host.routes(),
    usable: (route) => route.cert !== undefined,
    open: (route) => {
      const socket = connect(route, clientsPath, token(phone))
      sockets.push(socket)
      return socket
    },
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [100, 20_000],
  })
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  for (let cut = 1; cut <= 3; cut++) {
    await until(() => routed.routeOf(runtimeId)?.via === "direct", `the direct route taken before cut ${cut}`)
    for (const socket of sockets.splice(0)) socket.terminate()
    await until(() => routed.routeOf(runtimeId)?.via === "gateway", `on the gateway after cut ${cut}`)
    if (gatewayAnswers && cut === 2) break
  }
  const route = routed.routeOf(runtimeId)
  assert.ok(route?.via === "gateway")
  if (gatewayAnswers) {
    assert.equal(route.failures, 2, "each counted")
    assert.ok(route.retryAt! - Date.now() > 10_000, "and the route backs off")
  } else {
    assert.equal(route.failures, 0, "none counted against the route")
    await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route back at its first step")
  }
  assert.equal(asked.length, gatewayAnswers ? 2 : 3, "the gateway asked whether it's alive after each")
  routed.close()
})

test("a direct connection that ends young is the route's failure when the gateway is heard only after its retry was made", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  const sockets: WebSocket[] = []
  let answered = 0
  // A slow link: the gateway's answer comes after the first step's wait has run out and the route was tried again.
  const routed = directRoutedSession({ ...gateway.session, heard: async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    answered += 1
    return true
  } }, {
    learn: async () => host.routes(),
    usable: (route) => route.cert !== undefined,
    open: (route) => {
      const socket = connect(route, clientsPath, token(phone))
      sockets.push(socket)
      return socket
    },
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [100, 20_000],
  })
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  for (let cut = 1; cut <= 3; cut++) {
    await until(() => routed.routeOf(runtimeId)?.via === "direct" && answered === cut - 1, `the direct route taken, and the last cut judged, before cut ${cut}`)
    for (const socket of sockets.splice(0)) socket.terminate()
    await until(() => routed.routeOf(runtimeId)?.via === "gateway", `on the gateway after cut ${cut}`)
  }
  const route = routed.routeOf(runtimeId)
  assert.ok(route?.via === "gateway")
  assert.equal(route.failures, 2, "the two judged late, counted")
  assert.ok(route.retryAt! - Date.now() > 10_000, "and the route backs off rather than being tried every step")
  routed.close()
})

test("a direct connection that ends young again before the last end was judged is counted once, by the later verdict", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  const sockets: WebSocket[] = []
  let answered = 0
  // The gateway is heard, but only after the route was back and dropped again: the first verdict is the second's to give.
  const routed = directRoutedSession({ ...gateway.session, heard: async () => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    answered += 1
    return true
  } }, {
    learn: async () => host.routes(),
    usable: (route) => route.cert !== undefined,
    open: (route) => {
      const socket = connect(route, clientsPath, token(phone))
      sockets.push(socket)
      return socket
    },
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [50, 20_000],
  })
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  const cut = async (what: string) => {
    await until(() => routed.routeOf(runtimeId)?.via === "direct", `the direct route taken before ${what}`)
    for (const socket of sockets.splice(0)) socket.terminate()
    await until(() => routed.routeOf(runtimeId)?.via === "gateway", `on the gateway after ${what}`)
  }
  const first = Date.now()
  await cut("the first cut")
  await cut("the second cut")
  assert.ok(Date.now() - first < 800, "cut again before the first was judged")
  await until(() => answered === 2, "both judged")
  // A third young end retries at the step the failures counted say: one failure, the first step.
  await cut("the third cut")
  const route = routed.routeOf(runtimeId)
  assert.ok(route?.via === "gateway")
  assert.equal(route.failures, 1, "the two young ends counted once")
  assert.ok(route.retryAt! - Date.now() < 5_000, "tried again at the first step, not backed off past it")
  routed.close()
})

for (const gatewayAnswers of [false, true]) test(`a lookup of a device's routes that couldn't be made, not one of a device that has none, ${gatewayAnswers ? "counts against the route where the gateway answers, and backs off" : "waits, with nothing scheduled or counted while the gateway isn't heard, and asks again when it is"}`, bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  let lookups = 0
  let down = true
  const asked: number[] = []
  const listeners = new Set<() => void>()
  const routed = directRoutedSession({ ...gateway.session,
    heard: async (answerMs) => {
      asked.push(answerMs)
      return gatewayAnswers
    },
    onHeard: (heard) => {
      listeners.add(heard)
      return () => void listeners.delete(heard)
    },
  }, {
    // Unanswered while the network is down: neither the gateway nor the device answered.
    learn: async () => {
      lookups += 1
      if (down) throw new Error("the lookup went unanswered")
      return host.routes()
    },
    usable: (route) => route.cert !== undefined,
    open: (route) => connect(route, clientsPath, token(phone)),
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [100, 20_000],
  })
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  if (gatewayAnswers) {
    await until(() => {
      const route = routed.routeOf(runtimeId)
      return route?.via === "gateway" && route.failures === 2
    }, "two lookups counted")
    const route = routed.routeOf(runtimeId)
    assert.ok(route?.via === "gateway" && route.why === "unreachable")
    assert.ok(route.retryAt! - Date.now() > 10_000, "and the route backs off")
    assert.equal(lookups, 2)
    assert.equal(listeners.size, 0, "nothing waits on the gateway, which answers")
  } else {
    await until(() => listeners.size === 1, "waiting to hear the gateway again")
    // Many retry steps go by: a timer would have asked again in each.
    await new Promise((resolve) => setTimeout(resolve, 600))
    const route = routed.routeOf(runtimeId)
    assert.ok(route?.via === "gateway" && route.why === "unreachable")
    assert.equal(route.failures, 0, "nothing counted against the route")
    assert.equal(route.retryAt, undefined, "nothing scheduled")
    assert.equal(lookups, 1, "nothing asked while the gateway isn't heard")
    assert.equal(asked.length, 1, "the gateway asked once whether it's alive")
    // The network comes back: the gateway is heard, and the routes are asked for at once.
    down = false
    for (const heard of listeners) heard()
    await until(() => routed.routeOf(runtimeId)?.via === "direct", "the routes asked for again and the direct one taken")
    assert.equal(lookups, 2)
    assert.equal(listeners.size, 0)
  }
  routed.close()
})

test("a follower back on the direct route from the gateway resumes from its place there, rather than reading again", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  const sockets: WebSocket[] = []
  const routed = directRoutedSession(gateway.session, {
    learn: async () => host.routes(),
    usable: (route) => route.cert !== undefined,
    open: (route) => {
      const socket = connect(route, clientsPath, token(phone))
      sockets.push(socket)
      return socket
    },
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [1_500],
  })
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route taken")
  const conversation = randomUUID()
  const stream = sessionStream(runtimeId, conversation)
  // A follower as a host's is: its cursor says where to resume, and on which route.
  const cursor = new StreamCursor("live")
  const follow = () => routed.subscribe({ stream, after: cursor.resumeAfter() }, cursor.places())
  const heard = async (subscription: ReturnType<typeof follow>) => {
    const frame = await subscription.next(3_000)
    return { verdict: cursor.heard({ seq: frame.seq, text: frame.event.text }).kind, text: frame.event.text }
  }
  let subscription = follow()
  assert.equal((await heard(subscription)).verdict, "notice")
  publish(conversation, "{\"revision\":1}")
  assert.deepEqual(await heard(subscription), { verdict: "apply", text: "{\"revision\":1}" })
  // The direct connection drops (a network blip): the follower follows on the gateway, which numbers the stream its own
  // way and can't place a direct number, so it reads again there, then hears the next update through it.
  for (const socket of sockets) socket.terminate()
  await assert.rejects(subscription.next(3_000), RouteMovedError, "its stream moved to the gateway with the route: no failure")
  await until(() => routed.routeOf(runtimeId)?.via === "gateway", "on the gateway")
  subscription = follow()
  const onGateway = gateway.streams.at(-1)!
  onGateway.push({ v: PROTOCOL_VERSION, stream, seq: 5_000, at: new Date().toISOString(), event: Payload.encoded(streamNoticeText({ streamNotice: "reread", head: 5_000 })) })
  assert.equal((await heard(subscription)).verdict, "reread")
  // The owner sends each update to its direct watchers too while their stream lingers, and the gateway relays it.
  publish(conversation, "{\"revision\":2}")
  onGateway.push({ v: PROTOCOL_VERSION, stream, seq: 5_001, at: new Date().toISOString(), event: Payload.encoded("{\"revision\":2}") })
  assert.deepEqual(await heard(subscription), { verdict: "apply", text: "{\"revision\":2}" })
  publish(conversation, "{\"revision\":3}")
  // The direct route comes back: the follower moves onto it and resumes from its place there, hearing what came since,
  // the update it heard on the gateway among it (a host drops that by its revision), with nothing read again.
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route back", 8_000)
  await assert.rejects(subscription.next(3_000), RouteMovedError, "the gateway's subscription ends so the follower moves")
  subscription = follow()
  assert.equal((await heard(subscription)).verdict, "notice", "the direct route's head, not the notice to read again")
  assert.deepEqual(await heard(subscription), { verdict: "apply", text: "{\"revision\":2}" })
  assert.deepEqual(await heard(subscription), { verdict: "apply", text: "{\"revision\":3}" })
  subscription.close()
  routed.close()
})

test("a client reaches the device directly, falls back to the gateway when it stops, and comes back when it starts", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  const routeCounts = new RouteCounts({ dataRoot })
  const counted = routeCounts.session()
  const routed = directRoutedSession(gateway.session, {
    changed: counted.route,
    carried: counted.carried,
    learn: async (asked) => {
      const reply = await gateway.session.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.direct-routes", target: { kind: "runtime", runtimeId: asked }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
      return reply.ok ? JSON.parse(reply.value!.text) : undefined
    },
    usable: (route) => route.cert !== undefined,
    open: (route, endpoint) => {
      assert.equal(endpoint.kind, "runtime")
      const socket: MessageSocket = connect(route, clientsPath, token(phone))
      return socket
    },
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [200],
  })
  const call = (): Operation => ({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  // The first call goes through the gateway while the device is asked how else it's reached.
  const firstReply = await routed.call(call())
  assert.equal(firstReply.ok && firstReply.value?.text, "\"gateway\"")
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route taken")
  const direct = call()
  const reply = await routed.call(direct)
  assert.equal(reply.ok && reply.value?.text, JSON.stringify({ ran: "host.boot" }))
  assert.ok(ran.includes(direct.id), "the device ran it")
  // A conversation followed directly.
  const conversation = randomUUID()
  const stream = sessionStream(runtimeId, conversation)
  let subscription = routed.subscribe({ stream, after: 0 })
  const head = await subscription.next(2_000)
  assert.ok(head.seq > DIRECT_SEQ_BASE)
  publish(conversation, "{\"word\":1}")
  assert.equal((await subscription.next(2_000)).event.text, "{\"word\":1}")
  // The device stops listening: its stream ends, the follower follows again through the gateway, and calls go there.
  await within(host.stop("a network change"), "the device's listener stopping")
  await assert.rejects(subscription.next(3_000), RouteMovedError, "its stream moved to the gateway with the route: no failure")
  await until(() => routed.routeOf(runtimeId)?.via === "gateway", "back on the gateway")
  subscription = routed.subscribe({ stream, after: head.seq })
  assert.deepEqual(gateway.subscribed, [stream])
  const meanwhile = await routed.call(call())
  assert.equal(meanwhile.ok && meanwhile.value?.text, "\"gateway\"")
  // A call made directly whose answer was lost goes again through the gateway, never directly to a route that's down.
  // The device listens again, on the same port: the route comes back by itself, and the follower is moved onto it.
  await within(host.start({ runtimeId, account }), "the device listening again")
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route back", 8_000)
  await assert.rejects(subscription.next(3_000), RouteMovedError, "the gateway's subscription ends so the follower moves")
  subscription = routed.subscribe({ stream, after: head.seq })
  // The listener started again numbers the stream by the owner's numbers as before: a follower resumes from its place.
  const back = await subscription.next(2_000)
  assert.equal(readStreamNotice(back.event.text)?.streamNotice, "head", "a number from before the listener stopped still places it")
  assert.equal((await subscription.next(2_000)).event.text, "{\"word\":1}", "and what came after it follows")
  subscription.close()
  // What the listener carried was counted on its route, both ways, and the way there and back was timed.
  const { times, carried } = routeCounts.reading()
  assert.deepEqual(carried.map((row) => [row.device, row.route, row.kind]).sort(), [[runtimeId.slice(2), "lan", "boot"], [runtimeId.slice(2), "lan", "live"]])
  const boot = carried.find((row) => row.kind === "boot")!
  assert.ok(boot.frames === 2 && boot.sent > 0 && boot.received > 0)
  assert.ok(times.some((row) => row.route === "lan" && row.ms > 0) && times.some((row) => row.route === "gateway" && row.why === "unreachable"))
  routed.close()
  counted.close()
})

test("a repeat stays on the gateway and the log distinguishes a new direct call", bounded, async t => {
  const gateway = standInGateway(() => host.routes())
  const operationLog = new OperationLog("gateway-client")
  const lines: HostLogLine[] = []
  t.after(followHostLog(line => { if (line.scope === "gateway-client") lines.push(line) }))
  const routed = directRoutedSession(operationLog.gateway(gateway.session), {
    learn: async () => host.routes(),
    usable: () => true,
    open: (route) => connect(route, clientsPath, token(phone)),
  })
  const calls = gatewayHostCalls({ ...routed, operationLog }, { runtimeId, actor: { kind: "client", client: "desktop", deviceId: phone } })
  const correlationId = randomUUID()
  const send = calls.call("mako:boot", [], correlationId)
  const before = ran.length
  assert.equal(await send(1), JSON.stringify("gateway"))
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route taken")
  assert.equal(await send(2), JSON.stringify("gateway"))
  assert.equal(ran.length, before)
  assert.equal(await calls.call("mako:boot", [])(1), JSON.stringify({ ran: "host.boot" }))
  for (const stage of ["send", "reply"]) {
    const rows = lines.filter(line => line.fields?.stage === stage)
    assert.deepEqual(rows.map(row => [row.fields?.route, row.fields?.attempt]), [["gateway", 1], ["gateway", 2], ["direct", 1]])
    assert.ok(rows.slice(0, 2).every(row => row.fields?.correlationId === correlationId))
    assert.notEqual(rows[2]?.fields?.correlationId, correlationId)
  }
  assert.ok(!JSON.stringify(lines).includes(phone))
  routed.close()
})

test("a device removed from the account is cut off at once, its token refused from then on, and the others stay", bounded, async () => {
  const removed = randomUUID()
  const kept = randomUUID()
  const gone = connect(lan(), clientsPath, token(removed))
  const stays = connect(lan(), clientsPath, token(kept))
  assert.equal(await outcome(gone), "open")
  assert.equal(await outcome(stays), "open")
  const heard = frames(gone)
  const closed = closeOf(gone)
  const before = host.reading().server?.connections ?? 0
  // Its token is good for minutes yet: the account's word that it was removed ends it now.
  host.revoke(removed)
  const closing = decodeGatewayClientFrame(await heard.next(2_000))
  assert.equal(closing.type === "closing" && closing.problem.type, "urn:mako:problem:forbidden")
  assert.equal(await closed, CLOSE_CODES.credentialRevoked)
  await until(() => host.reading().server?.connections === before - 1, "its connection gone")
  assert.equal(await outcome(connect(lan(), clientsPath, token(removed))), 403, "its still-good token opens nothing")
  const keptHeard = frames(stays)
  stays.send(PING)
  assert.equal(await keptHeard.next(2_000), PONG, "another device's connection carries on")
  stays.close()
})

test("a removed device's still-good token is refused by the device's host started again, until every token it holds has run out", bounded, async () => {
  const removed = randomUUID()
  const lapsed = randomUUID()
  const file = join(dataRoot, "direct", "removed.json")
  // SAFETY: the host writes this file itself, as `{ removed: [{ device, until }] }` (`RemovedSchema`).
  const kept = () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { removed: Array<{ device: string; until: number }> }).removed : [])
  const heardAt = Date.now()
  host.revoke(removed)
  await until(() => kept().some((each) => each.device === removed), "the removal kept on disk")
  const held = kept().find((each) => each.device === removed)!.until
  assert.ok(held >= heardAt + REMOVED_HELD_MS && held > heardAt + 5 * 60_000, "held past the longest a token lives")
  // The host stops within the removed device's token's life; meanwhile another removal's hold ran out, as its tokens did.
  await within(host.stop("restarting"), "the device's listener stopping")
  await writeFile(file, JSON.stringify({ removed: [...kept(), { device: lapsed, until: Date.now() - 1 }] }))
  const again = new DirectRoutesHost(hostOptions)
  await within(again.start({ runtimeId, account }), "the host started again listening")
  try {
    const route = again.routes().routes.find((each) => each.kind === "lan")
    assert.ok(route, "the host started again says its local-network route")
    assert.equal(await outcome(connect(route, clientsPath, token(removed))), 403, "the removed device's still-good token opens nothing after the restart")
    const lapsedSocket = connect(route, clientsPath, token(lapsed))
    assert.equal(await outcome(lapsedSocket), "open", "a hold that ran out refuses nothing")
    lapsedSocket.close()
    const another = connect(route, clientsPath, token(randomUUID()))
    assert.equal(await outcome(another), "open", "another device connects as before")
    another.close()
    // A removal heard after it started keeps the ones read at the start, and drops the one that ran out.
    const later = randomUUID()
    again.revoke(later)
    await until(() => kept().some((each) => each.device === later), "the later removal kept")
    const devices = kept().map((each) => each.device)
    assert.ok(devices.includes(removed) && devices.includes(later) && !devices.includes(lapsed), `kept: ${devices.join(", ")}`)
  } finally {
    await within(again.stop("the test ended"), "the host started again stopping")
    await within(host.start({ runtimeId, account }), "the device listening again")
  }
})

test("a client's direct connection to a removed device ends at once, and it's never reached directly again", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  const routed = directRoutedSession(gateway.session, {
    learn: async () => host.routes(),
    usable: () => true,
    open: (route) => connect(route, clientsPath, token(phone)),
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [100],
  })
  const call = (): Operation => ({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  await routed.call(call())
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route taken")
  const conversation = randomUUID()
  const stream = sessionStream(runtimeId, conversation)
  const subscription = routed.subscribe({ stream, after: 0 })
  await subscription.next(2_000)
  const before = host.reading().server?.connections ?? 0
  routed.removed(runtimeId)
  assert.deepEqual(routed.routeOf(runtimeId), { via: "gateway", why: "removed", failures: 0 })
  await assert.rejects(subscription.next(2_000), RouteMovedError, "its direct stream ends, so the follower follows again through the gateway")
  await until(() => (host.reading().server?.connections ?? 0) < before, "the direct connection closed")
  // Past every retry it would have made, it's still reached only through the gateway, which refuses a removed device.
  await new Promise((resolve) => setTimeout(resolve, 400))
  const later = await routed.call(call())
  assert.equal(later.ok && later.value?.text, "\"gateway\"")
  assert.equal(routed.routeOf(runtimeId)?.via, "gateway")
  // One never reached before is held the same way, and never asked for its routes.
  const unseen = `d-${randomUUID()}`
  routed.removed(unseen)
  const asked = gateway.calls.length
  await routed.call({ ...call(), target: { kind: "runtime", runtimeId: unseen } })
  assert.equal(gateway.calls.length, asked + 1, "only the call itself went, with no ask for routes")
  routed.close()
})

test("a repeated operation keeps its actor and payload, and a late gateway answer obeys revocation", async () => {
  const carried = new CarriedOperations()
  const operation: Operation = {
    v: PROTOCOL_VERSION, id: randomUUID(), op: "host.live-state", target: { kind: "runtime", runtimeId },
    actor: { kind: "client", client: "web", deviceId: phone }, attempt: 1,
    correlationId: randomUUID(), input: hostCallInput(["first"], false),
  }
  const result = Promise.withResolvers<Reply>()
  let runs = 0
  let allowed = true
  const run = () => { runs++; return result.promise }
  const pending = carried.run(operation, run, () => allowed)
  const repeat = carried.joined({ ...operation, attempt: 2 })
  assert.equal((await carried.run({ ...operation, input: hostCallInput(["other"], false) }, run)).ok, false)
  assert.equal((await carried.joined({ ...operation, actor: { kind: "client", client: "web", deviceId: mac } }))?.ok, false)
  allowed = false
  result.resolve({ v: operation.v, id: operation.id, ok: true })
  await pending
  assert.equal((await repeat)?.ok, false)
  assert.equal((await carried.run(operation, run)).ok, false)
  assert.equal(runs, 1)
})

test("an older gateway or unsupported browser keeps each operation on the gateway once", bounded, async () => {
  for (const support of ["old routes", "no browser peer", "missing signaling endpoint"]) {
    const gateway = standInGateway(() => host.routes())
    const sent: string[] = []
    let probes = 0
    const routed = directRoutedSession({
      ...gateway.session,
      async call(operation) {
        sent.push(operation.id)
        if (operation.op === "host.live-prompt") throw new Error("Delivery uncertain")
        return gateway.session.call(operation)
      },
    }, {
      learn: async () => ({ runtimeId, routes: [], ...(support !== "old routes" && { peer: true }) }),
      usable: () => false,
      open: () => { throw new Error("No socket advertised") },
      peer: () => support === "no browser peer" ? undefined : {
        kind: "webrtc", call: () => false, watches: () => false,
        open: async () => { probes++; throw new Error("No signaling endpoint") },
      },
    })
    const read: Operation = {
      v: PROTOCOL_VERSION, id: randomUUID(), correlationId: randomUUID(), op: "host.live-state", attempt: 1,
      actor: { kind: "client", client: "web", deviceId: phone }, target: { kind: "runtime", runtimeId },
      input: hostCallInput([randomUUID()], false),
    }
    const write = { ...read, op: "host.live-prompt", id: randomUUID() }
    try {
      assert.ok((await routed.call(read)).ok)
      await until(() => {
        const route = routed.routeOf(runtimeId)
        return route?.via === "gateway" && route.why === (support === "missing signaling endpoint" ? "unreachable" : "none")
      }, support)
      await assert.rejects(routed.call(write), /Delivery uncertain/)
      assert.deepEqual(sent, [read.id, write.id])
      assert.equal(probes, support === "missing signaling endpoint" ? 1 : 0)
    } finally {
      routed.close()
    }
  }
})

test("a browser grant covers one reader, no write, neighboring stream, cloud runtime or tunnel", bounded, async () => {
  const conversation = randomUUID()
  const scope = { runtimeId, thread: randomUUID(), session: randomUUID(), generation: 4, conversation }
  const gateway = standInGateway(() => host.routes())
  const opened: string[] = []
  const routed = directRoutedSession(gateway.session, {
    learn: async () => ({ runtimeId, routes: [], peer: true }),
    usable: () => false,
    open: () => { throw new Error("A WebSocket route was not offered") },
    peer: (asked) => ({
      kind: "webrtc",
      watches: (id) => conversation === id,
      call: (operation) => peerReads(scope, operation),
      open: async () => {
        opened.push(asked)
        return connect(lan(), clientsPath, token(phone))
      },
    }),
  })
  const read = (id: string): Operation => ({
    v: PROTOCOL_VERSION, id: randomUUID(), op: "host.live-state", target: { kind: "runtime", runtimeId },
    actor: { kind: "client", client: "web", deviceId: phone }, attempt: 1,
    correlationId: randomUUID(), input: hostCallInput([id], false),
  })
  try {
    const first = read(conversation)
    await routed.call(first)
    await until(() => routed.routeOf(runtimeId)?.via === "direct", "the scoped reader")
    assert.equal(routed.directRoute(runtimeId), undefined, "no port tunnel")
    await routed.call({ ...first, attempt: 2 })
    assert.ok(!ran.includes(first.id), "a gateway repeat stays there")
    const direct = read(conversation)
    await routed.call(direct)
    assert.ok(ran.includes(direct.id))
    const other = read(randomUUID())
    const write: Operation = { ...read(conversation), op: "host.live-prompt", repeatable: true }
    const machine: Operation = { ...read(conversation), actor: { kind: "runtime", runtimeId: "cloud" } }
    const cloud: Operation = { ...read(conversation), target: { kind: "runtime", runtimeId: "cloud" } }
    for (const op of [other, write, machine, cloud]) {
      await routed.call(op)
      assert.ok(!ran.includes(op.id))
    }
    assert.equal(gateway.calls.filter((op) => op === write.op).length, 1)
    const neighbor = sessionStream(runtimeId, randomUUID())
    const ungranted = routed.subscribe({ stream: neighbor, after: 0 })
    const granted = routed.subscribe({ stream: sessionStream(runtimeId, conversation), after: 0 })
    assert.deepEqual(gateway.subscribed, [neighbor])
    await granted.next(1_000)
    assert.deepEqual(opened, [runtimeId])
    routed.removed(runtimeId)
    await assert.rejects(granted.next(1_000))
    ungranted.close()
  } finally {
    routed.close()
  }
})

/** An ordered pair without ICE, for testing admission and authenticated message handling independently of a native build. */
class TestChannel {
  readonly events = new EventTarget()
  addEventListener(...args: ["open" | "close" | "error", () => void] | ["message", (event: { data: unknown }) => void]) {
    if (args[0] === "message") this.events.addEventListener("message", event => {
      if (event instanceof MessageEvent) args[1](event)
    })
    else this.events.addEventListener(args[0], args[1])
  }
  bufferedAmount = 0
  readyState = "open"
  other?: TestChannel
  send(data: ArrayBuffer) {
    this.other?.events.dispatchEvent(new MessageEvent("message", { data }))
  }
  close() {
    if (this.readyState === "closed") return
    this.readyState = "closed"
    this.events.dispatchEvent(new Event("close"))
    this.other?.close()
  }
}

test("a data channel bounds frames, preserves split Unicode and drops incomplete input on close", () => {
  const sending = new TestChannel()
  const receiving = new TestChannel()
  sending.other = receiving
  const reader = new PeerSocket(receiving, () => {}, 64_000)
  const writer = new PeerSocket(sending, () => {}, 64_000)
  const frames: unknown[] = []
  reader.addEventListener("message", ({ data }) => frames.push(data))
  const text = "🌊".repeat(10_000)
  writer.send(text)
  writer.send("x".repeat(64_001))
  assert.deepEqual(frames, [text])
  assert.equal(reader.readyState, 3)
})

test("only a private UDP host candidate can reach the reader", () => {
  assert.equal(candidateAddress("a=candidate:1 1 udp 1 192.168.0.2 9000 typ host"), "192.168.0.2")
  for (const candidate of ["udp 1 192.0.2.1 9000 typ host", "tcp 1 10.0.0.2 9000 typ host",
    "udp 1 10.0.0.2 9000 typ relay", "udp 1 example.com 9000 typ host", "udp 1 10.0.0.999 9000 typ host"])
    assert.equal(candidateAddress("a=candidate:1 1 " + candidate), undefined)
})

test("reader approval checks the owner's code without adding a device key or a device grant", bounded, async () => {
  const env = "https://cloud.example.com"
  const keys: KeyEntry[] = []
  const trust = new DeviceTrustHost({
    userRoot: dataRoot, keys: new DeviceKeys({ userRoot: dataRoot }),
    account: {
      facts: async () => ({ env, account, device: mac, name: "Desktop" }),
      read: async () => ({ keys: [...keys], pairings: [], grants: [], revokes: [], revision: keys.length }),
      post: async (_, body) => {
        keys.push(KeyEntrySchema.parse(body))
        return { ok: true, revision: keys.length }
      },
      devices: async () => [],
    },
    platform: () => [], mode: async () => "enforce", setMode: async () => {},
    actsAlways: async () => false, setActAlways: async () => {},
  })
  const readers = new ReaderApprovals({ env, account, desktop: mac, enrollment: randomUUID() }, { readerPublished: () => true })
  const lost = new AbortController()
  const scope = { runtimeId, thread: randomUUID(), session: randomUUID(), generation: 1, conversation: randomUUID() }
  const attempt = async (matches: boolean, otherAccount = false) => {
    const tab = await beginReader(scope, { env, account, reader: phone }, lost.signal)
    assert.ok(tab)
    let shown: Awaited<ReturnType<typeof tab.answer>>
    const permission = await trust.approveReader(readers, phone, scope, tab.commitment, {
      reveal: async answer => {
        shown = await tab.answer(answer)
        assert.ok(shown)
        assert.equal(await tab.answer(answer), undefined)
        return shown.reveal
      },
      enterCode: async () => matches ? shown?.code : undefined,
    }, lost.signal)
    if (!permission || !shown) return
    const result = shown.confirm(otherAccount ? { ...permission, account: randomUUID() } : permission, true)
    assert.equal(shown.confirm(permission, true), undefined)
    return result
  }
  assert.equal(await attempt(true), undefined)
  assert.equal(keys.length, 0)
  await trust.refresh()
  assert.equal(keys.length, 1)
  assert.equal(await attempt(false), undefined)
  assert.equal(await attempt(true, true), undefined)
  const reader = await attempt(true)
  assert.ok(reader)
  const request = await readerOffer(reader, "offer")
  const grant = await readers.take(account, phone, request)
  assert.ok(grant)
  const answer = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 " + "AB:".repeat(31) + "CD\r\n"
  const reply = await grant.answer(answer)
  assert.equal(await verifiedAnswer(reader, request.offer, reply), answer)
  assert.equal(await verifiedAnswer(reader, "different offer", reply), undefined)
  assert.equal(await verifiedAnswer(reader, request.offer, { ...reply, answer: answer.replace("AB:", "BA:") }), undefined)
  assert.equal(keys.length, 1)
  await trust.refresh()
  assert.ok(grant.revoked.aborted)
})

test("reader approval ends with pending revocation, uncertain placement or restart and is consumed once", bounded, async () => {
  const identity = { env: "test", account, desktop: mac, enrollment: randomUUID() }
  const scope = { runtimeId, thread: randomUUID(), session: randomUUID(), generation: 1, conversation: randomUUID() }
  let rows = [scope]
  const placement = { readerPublished: () => singleReaderJournal(scope, rows) }
  const readers = new ReaderApprovals(identity, placement)
  const browser = await newRunnerSigner(false)
  const signer = await newRunnerSigner(false)
  const revoked = new AbortController()
  const pair = { ...identity, browser, signer, reader: phone, expiresAt: Date.now() + 60_000, revoked: revoked.signal }
  const allow = async () => true
  for (const change of [{ account: randomUUID() }, { env: "other" }, { desktop: phone }, { expiresAt: Date.now() }]) {
    assert.equal(await readers.approve({ ...pair, ...change }, scope, allow), undefined)
  }
  assert.equal(await readers.approve(pair, scope, async () => false), undefined)
  rows = [scope, { ...scope, conversation: randomUUID() }]
  assert.equal(await readers.approve(pair, scope, allow), undefined)
  rows = [scope]
  assert.equal(await readers.approve(pair, scope, async (_, signal) => {
    readers.invalidate(phone)
    assert.ok(signal.aborted)
    return new Promise<boolean>(() => {})
  }), undefined)
  const permission = await readers.approve(pair, scope, allow)
  assert.ok(permission)
  const reader = { permission, browser, desktop: signer, revoked: revoked.signal }
  const request = await readerOffer(reader, "offer")
  assert.equal(await new ReaderApprovals(identity, placement).take(account, phone, request), undefined)
  const both = await Promise.all([readers.take(account, phone, request), readers.take(account, phone, request)])
  const grant = both.find(Boolean)
  assert.ok(grant)
  assert.equal(both.filter(Boolean).length, 1)
  rows = []
  assert.equal(grant.current(), false)
  rows = [scope]
  assert.ok(grant.revoked.aborted)
  assert.equal(grant.current(), false)
  const renewed = await readers.approve(pair, scope, allow)
  assert.ok(renewed)
  const pending = readers.take(account, phone, await readerOffer({ ...reader, permission: renewed }, "offer"))
  revoked.abort()
  assert.equal(await pending, undefined)
})

test("browser gathering waits for a signed answer and stops on revocation", bounded, async () => {
  const scope = { runtimeId, thread: randomUUID(), session: randomUUID(), generation: 1, conversation: randomUUID() }
  const permission = { id: randomUUID(), env: "https://cloud.example.com", account, reader: phone, scope, expiresAt: Date.now() + 60_000 }
  const browser = await newBrowserSigner()
  const desktop = await newRunnerSigner()
  const offer = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 " + "AA:".repeat(31) + "AA\r\n"
  const answer = offer + "a=candidate:1 1 udp 1 192.168.1.2 1234 typ host\r\n"
  const signed = await desktopAnswer(permission, browser, desktop, offer, answer)
  const original = Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection")
  const location = Object.getOwnPropertyDescriptor(globalThis, "location")
  const events: string[] = []
  const revoke = new AbortController()
  class Peer extends EventTarget {
    constructor(options: RTCConfiguration) {
      super()
      assert.deepEqual(options, { iceServers: [], iceCandidatePoolSize: 0 })
    }
    createDataChannel() { return new TestChannel() }
    async createOffer() { return { type: "offer", sdp: offer } }
    async setLocalDescription() {
      events.push("gather")
      revoke.abort()
    }
    async setRemoteDescription() { events.push("remote") }
    close() { events.push("close") }
  }
  try {
    Object.defineProperty(globalThis, "RTCPeerConnection", { configurable: true, value: Peer })
    Object.defineProperty(globalThis, "location", { configurable: true, value: { hostname: "example.com" } })
    const cancelled = new AbortController()
    await assert.rejects(openPeer({
      connection: async () => {
        cancelled.abort()
        return {
          deviceId: phone, account: { id: account, name: "Fixture", email: "test@example.com", image: null, entitlements: [] },
          expiresAt: permission.expiresAt, cloud: permission.env, token: randomUUID(),
        }
      },
      rest: async () => { events.push("signal"); return undefined },
    }, scope, { browser, desktop, permission, revoked: revoke.signal }, cancelled.signal))
    assert.deepEqual(events, ["close"])
    for (const valid of [false, true]) {
      events.length = 0
      await assert.rejects(openPeer({
        connection: async () => ({
          deviceId: phone, account: { id: account, name: "Fixture", email: "test@example.com", image: null, entitlements: [] },
          expiresAt: permission.expiresAt, cloud: permission.env, token: randomUUID(),
        }),
        rest: async () => {
          events.push("signal")
          return valid ? signed : { ...signed, answer: answer.replace("1234", "4321") }
        },
      }, scope, { browser, desktop, permission, revoked: revoke.signal }, new AbortController().signal))
      assert.deepEqual(events, valid ? ["signal", "gather", "close"] : ["signal", "close"])
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "RTCPeerConnection", original)
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection")
    if (location) Object.defineProperty(globalThis, "location", location)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

test("a same-IP binding loss withdraws discovery, consent, idle grants, negotiation and live readers", bounded, async () => {
  const scope = { runtimeId, thread: randomUUID(), session: randomUUID(), generation: 1, conversation: randomUUID() }
  const browser = await newBrowserSigner()
  const signer = await newRunnerSigner()
  const enrollment = randomUUID()
  const expiresAt = Date.now() + 60_000
  const pair = { account, desktop: mac, reader: phone, env: cloudUrl.origin, browser, signer, expiresAt, revoked: new AbortController().signal }
  const placement = { readerPublished: () => true }
  const offer = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 " + "AA:".repeat(31) + "AA\r\n"
  const answer = offer + "a=candidate:1 1 udp 1 127.0.0.1 1234 typ host\r\n"
  const pending = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const channels: TestChannel[] = []
  const bind = () => {
    const path = new AbortController()
    const binding = {
      address: "127.0.0.1", lost: path.signal,
      createBound: () => {
        const channel = new TestChannel()
        channels.push(channel)
        return {
          iceGatheringState: "complete", connectionState: "new", localDescription: { sdp: answer },
          addEventListener() {}, createDataChannel: () => channel, close() {},
          setRemoteDescription: async () => { pending.resolve(); await release.promise },
          setLocalDescription: async () => {},
          createAnswer: async () => ({ type: "answer" as const, sdp: answer }),
        }
      },
    }
    const readers = host.bindReader(binding, enrollment, placement)
    assert.ok(readers && host.routes().peer)
    binding.createBound = () => { throw new Error("the live provider cannot replace this binding") }
    return {
      readers,
      lose() {
        path.abort()
        assert.equal(host.routes().peer, undefined)
        assert.equal(host.bindReader(binding, enrollment, placement), undefined)
      },
    }
  }
  const approve = async (readers: ReaderApprovals) => {
    const permission = await readers.approve(pair, scope, async () => true)
    assert.ok(permission)
    const reader = { browser, desktop: signer, permission, revoked: pair.revoked }
    return { reader, request: await readerOffer(reader, offer) }
  }
  const first = bind()
  const shown = Promise.withResolvers<AbortSignal>()
  const confirmed = Promise.withResolvers<boolean>()
  const consent = first.readers.approve(pair, scope, async (_permission, signal) => {
    shown.resolve(signal)
    return confirmed.promise
  })
  const dialog = await shown.promise
  first.lose()
  assert.ok(dialog.aborted)
  confirmed.resolve(true)
  assert.equal(await consent, undefined)
  const second = bind()
  assert.equal(await first.readers.approve(pair, scope, async () => true), undefined)
  const stale = await approve(second.readers)
  second.lose()
  assert.equal(await second.readers.take(account, phone, stale.request), undefined)
  const third = bind()
  assert.equal(await host.offer(phone, stale.request, account, expiresAt), null)
  assert.equal(channels.length, 0)
  const negotiating = await approve(third.readers)
  const dialing = host.offer(phone, negotiating.request, account, expiresAt)
  await pending.promise
  third.lose()
  assert.equal(channels[0]?.readyState, "closed")
  release.resolve()
  assert.equal(await dialing, null)
  for (let i = 1; i <= 2; i++) {
    const active = bind()
    const { request, reader } = await approve(active.readers)
    const response = await host.offer(phone, request, account, expiresAt)
    assert.equal(await verifiedAnswer(reader, offer, response), answer)
    channels[i]!.events.dispatchEvent(new Event("open"))
    assert.equal(host.reading().server?.connections, 1)
    active.lose()
    assert.equal(channels[i]!.readyState, "closed")
    assert.equal(host.reading().server?.connections, 0)
  }
})

test("peer admission binds account, device, runtime and generation before ICE and on every delivery", bounded, async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  const scope = { runtimeId, thread: randomUUID(), session: randomUUID(), generation: 1, conversation: randomUUID() }
  const offer = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 " + "AA:".repeat(31) + "AA\r\n"
  let signedIn = account
  let generation = 1
  const revoked = new AbortController()
  let channel = new TestChannel()
  const created: TestChannel[] = []
  const calls: string[] = []
  const delayed = Promise.withResolvers<void>()
  let holdRead = false
  let holdRemote = false
  let listening = true
  let unexpected = false
  let network = new AbortController()
  const negotiating = Promise.withResolvers<void>()
  const releaseRemote = Promise.withResolvers<void>()
  const browser = await newBrowserSigner()
  const signer = await newRunnerSigner()
  const identity = { env: "test", account, desktop: mac, enrollment: randomUUID() }
  let shared = true
  const readers = new ReaderApprovals(identity, {
    readerPublished: placed => shared && singleReaderJournal(placed, [{ ...scope, generation }]),
  })
  const pair = { ...identity, browser, signer, reader: phone, expiresAt: Date.now() + 60_000, revoked: revoked.signal }
  const issue = async () => {
    const permission = await readers.approve({ ...pair, expiresAt: Date.now() + 10_000 }, scope, async () => true)
    assert.ok(permission)
    const reader = { permission, browser, desktop: signer, revoked: revoked.signal }
    return { reader, request: await readerOffer(reader, offer) }
  }
  const server = new DirectServer({
    WebSocketServer, runtimeId, account: () => signedIn, removed: () => false,
    verify: async () => { throw new Error("The browser never offers a bearer token") },
    handle: async (op) => {
      calls.push(op.op)
      if (holdRead) await delayed.promise
      return { v: PROTOCOL_VERSION, id: op.id, ok: true }
    },
    peer: () => ({
      address: "127.0.0.1",
      get lost() { return network.signal },
      listening: () => listening,
      readers,
      createBound: () => {
        channel = new TestChannel()
        created.push(channel)
        return {
          iceGatheringState: "complete", connectionState: "new",
          localDescription: { sdp: offer + "c=IN IP4 192.168.0.2\r\na=candidate:1 1 udp 1 127.0.0.1 1234 typ host\r\n" + (unexpected ? "a=candidate:2 1 udp 1 192.168.0.2 7890 typ host\r\n" : "") },
          addEventListener() {}, createDataChannel: () => channel, close() {},
          setRemoteDescription: async () => {
            if (holdRemote) {
              negotiating.resolve()
              await releaseRemote.promise
            }
          },
          setLocalDescription: async () => {},
          createAnswer: async () => ({ type: "answer", sdp: "" }),
        }
      },
    }),
  })
  let parsed: string[] = []
  let identical = false
  let expected: [PeerOffer, string, string, number]
  const methods = new HostMethods({
    fixtureDesk: false, work: unwatchedWork, breadcrumb() {}, async declaring() {}, presentHistory: value => value,
    route: async (_channel, args) => {
      parsed = args[0] instanceof Object ? Object.keys(args[0]).sort() : []
      identical = isDeepStrictEqual(args, expected)
      return { handled: false }
    },
  })
  declareDirectPeer(methods, () => server)
  const dispatch = hostOperationHandler({ invoke: methods.invoke.bind(methods) })
  const signal = async (reader: string, request: PeerOffer, user: string, expiresAt: number) => {
    expected = [request, reader, user, expiresAt]
    parsed = []
    identical = false
    const result = await dispatch({
      v: PROTOCOL_VERSION, id: randomUUID(), correlationId: randomUUID(), op: "host.direct-peer", attempt: 1,
      actor: { kind: "runtime", runtimeId: "gateway:peer" }, target: { kind: "runtime", runtimeId },
      input: hostCallInput(expected, false),
    })
    assert.equal(result.ok, true, "gateway actor was dispatched")
    assert.deepEqual(parsed, ["id", "offer", "scope", "signature"])
    assert.ok(identical, "the generated parser preserved every field of the signed offer and gateway identity")
    const value = result.ok && result.value?.decode()
    return value === null ? null : PeerAnswerSchema.parse(value)
  }
  const connectReader = async () => {
    const { reader, request } = await issue()
    assert.equal(await signal(phone, request, randomUUID(), Date.now() + 60_000), null)
    assert.equal(await signal(phone, request, account, Date.now()), null)
    assert.ok(Buffer.byteLength(JSON.stringify(request)) < 24 * 1024)
    const answer = await signal(phone, request, account, Date.now() + 60_000)
    assert.ok(answer && !answer.answer.includes("192.168.0.2"))
    assert.equal(await verifiedAnswer(reader, offer, answer), answer.answer)
    assert.equal(await verifiedAnswer(reader, offer, { ...answer, answer: answer.answer.replace("1234", "2234") }), undefined)
    assert.equal(await verifiedAnswer({ ...reader, desktop: browser }, offer, answer), undefined)
    assert.equal(await signal(phone, request, account, Date.now() + 60_000), null, "one signaling attempt")
    const remote = new TestChannel()
    channel.other = remote
    remote.other = channel
    const socket = new PeerSocket(remote, () => {}, DIRECT_FRAME_BYTES)
    channel.events.dispatchEvent(new Event("open"))
    assert.equal(server.readings().connections, 1)
    return socket
  }
  try {
    const { request } = await issue()
    assert.equal(await signal(phone, { ...request, offer: offer.replace("AA:", "BB:") }, account, Date.now() + 60_000), null)
    signedIn = randomUUID()
    assert.equal(await signal(phone, request, account, Date.now() + 60_000), null)
    signedIn = account
    assert.equal(await signal(randomUUID(), request, account, Date.now() + 60_000), null)
    for (const change of [{ generation: 2 }, { thread: randomUUID() }, { runtimeId: "d-other" }, { session: randomUUID() }])
      assert.equal(await signal(phone, { ...request, scope: { ...scope, ...change } }, account, Date.now() + 60_000), null)
    assert.equal(await signal(phone, { ...request, offer: offer + "a=candidate:1 1 udp 1 127.0.0.1 1111 typ host\r\n" }, account, Date.now() + 60_000), null)
    assert.equal(created.length, 0)
    const operation: Operation = {
      v: PROTOCOL_VERSION, id: randomUUID(), correlationId: randomUUID(), op: "host.live-state", attempt: 1,
      actor: { kind: "client", client: "web", deviceId: phone }, target: { kind: "runtime", runtimeId },
      input: hostCallInput([scope.conversation], false),
    }
    assert.equal(peerReads(scope, { ...operation, op: "host.live-read", input: hostCallInput([scope.conversation, { kind: "snapshot", via: [] }], true) }), false)
    assert.equal(peerReads(scope, { ...operation, op: "host.live-read", input: hostCallInput([scope.conversation, { kind: "snapshot" }], true) }), true)
    listening = false
    assert.equal(await signal(phone, (await issue()).request, account, Date.now() + 60_000), null)
    assert.equal(created.length, 0, "no peer is created without an active listener on the bound interface")
    listening = true
    unexpected = true
    assert.equal(await signal(phone, (await issue()).request, account, Date.now() + 60_000), null)
    assert.equal(channel.readyState, "closed", "a candidate on another interface rejects the whole answer")
    unexpected = false
    readers.invalidate()
    const changed = await connectReader()
    network.abort()
    assert.equal(changed.readyState, 3, "even a path change retaining the same IP closes the reader")
    const before = created.length
    assert.equal(await signal(phone, (await issue()).request, account, Date.now() + 60_000), null)
    assert.equal(created.length, before)
    readers.invalidate()
    network = new AbortController()
    const first = await connectReader()
    first.send(encodeClientFrame({ type: "call", operation }))
    first.send(encodeClientFrame({ type: "call", operation: { ...operation, op: "host.live-prompt", repeatable: true } }))
    assert.deepEqual(calls, ["host.live-state"])
    assert.equal(first.readyState, 3)
    const stream = await connectReader()
    stream.send(encodeClientFrame({ type: "subscribe", stream: sessionStream(runtimeId, scope.conversation), after: 0 }))
    assert.equal(server.readings().watching, 1)
    generation++
    server.watchers.live(scope.conversation, "{}", { n: 1 })
    assert.equal(stream.readyState, 3)
    assert.equal(server.readings().watching, 0)
    assert.equal(await signal(phone, request, account, Date.now() + 60_000), null)
    scope.generation = generation
    readers.recheck()
    const other = await connectReader()
    signedIn = randomUUID()
    other.send(PING)
    assert.equal(other.readyState, 3)
    signedIn = account
    const expired = await connectReader()
    t.mock.timers.tick(10_001)
    assert.equal(expired.readyState, 3)
    const unshared = await connectReader()
    shared = false
    readers.recheck()
    assert.equal(unshared.readyState, 3)
    assert.equal(await readers.approve(pair, scope, async () => true), undefined)
    shared = true
    holdRemote = true
    const pending = await issue()
    const inFlight = signal(phone, pending.request, account, Date.now() + 60_000)
    await negotiating.promise
    readers.invalidate()
    assert.equal(channel.readyState, "closed")
    releaseRemote.resolve()
    assert.equal(await inFlight, null)
    holdRemote = false
    const last = await connectReader()
    holdRead = true
    let late = 0
    last.addEventListener("message", () => late++)
    last.send(encodeClientFrame({ type: "call", operation: { ...operation, id: randomUUID() } }))
    assert.deepEqual(calls, ["host.live-state", "host.live-state"])
    revoked.abort()
    assert.equal(last.readyState, 3)
    delayed.resolve()
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(late, 0)
    assert.equal(await signal(phone, request, account, Date.now() + 60_000), null)
  } finally {
    server.close()
  }
})

test("a browser takes a tailnet route and never a local network's", bounded, async () => {
  const gateway = standInGateway(() => ({ runtimeId, routes: [...host.routes().routes, { kind: "lan", url: "wss://192.168.1.2:1" }, { kind: "warp", url: "wss://x" }] }))
  let opened = 0
  const routed = directRoutedSession(gateway.session, {
    learn: async () => (await gateway.session.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.direct-routes", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "web", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") }).then((reply) => (reply.ok ? JSON.parse(reply.value!.text) : undefined))),
    usable: (route) => route.kind === "tailnet",
    open: () => {
      opened += 1
      throw new Error("not opened")
    },
  })
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "web", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  await until(() => {
    const state = routed.routeOf(runtimeId)
    return state?.via === "gateway" && state.why === "none"
  }, "no route a browser takes")
  assert.equal(opened, 0)
  routed.close()
})

test("Tailscale: the device's name with HTTPS on, Serve only on its own port and only where nothing else holds it", bounded, async () => {
  type Status = { BackendState?: string; CertDomains?: string[] | null }
  const status = (fields: Status) => async () => ({ code: 0, stdout: JSON.stringify({ BackendState: "Running", Self: { DNSName: "studio.tail1234.ts.net." }, CertDomains: ["studio.tail1234.ts.net"], ...fields }) })
  assert.deepEqual(await tailnetName(status({})), { name: "studio.tail1234.ts.net" })
  assert.deepEqual(await tailnetName(status({ CertDomains: null })), { why: "tailnet HTTPS off" })
  assert.deepEqual(await tailnetName(status({ BackendState: "NeedsLogin" })), { why: "tailscale needslogin" })
  assert.deepEqual(await tailnetName(async () => ({ code: 127, stdout: "" })), { why: "no tailscale" })
  const served = (proxy: string) => JSON.stringify({ TCP: { [DIRECT_TAILNET_PORT]: { HTTPS: true } }, Web: { [`studio.tail1234.ts.net:${DIRECT_TAILNET_PORT}`]: { Handlers: { "/": { Proxy: proxy } } } } })
  assert.equal(serveHolder("{}", "studio.tail1234.ts.net", DIRECT_TAILNET_PORT, 5000, undefined), "none")
  assert.equal(serveHolder("No serve config", "studio.tail1234.ts.net", DIRECT_TAILNET_PORT, 5000, undefined), "none")
  assert.equal(serveHolder(served("http://127.0.0.1:5000"), "studio.tail1234.ts.net", DIRECT_TAILNET_PORT, 5000, undefined), "ours")
  assert.equal(serveHolder(served("http://127.0.0.1:4000"), "studio.tail1234.ts.net", DIRECT_TAILNET_PORT, 5000, 4000), "stale")
  assert.equal(serveHolder(served("http://127.0.0.1:4000"), "studio.tail1234.ts.net", DIRECT_TAILNET_PORT, 5000, undefined), "other")
  assert.equal(serveHolder(served("http://localhost:3000"), "studio.tail1234.ts.net", DIRECT_TAILNET_PORT, 5000, 3000), "other")

  // Serve is set to the device's loopback listener; the route is said only once the device reached itself through it,
  // which this name can't, so it isn't. Stopping takes the Serve route off.
  tailscaleSaid.length = 0
  tailscale = async (args) => {
    tailscaleSaid.push(args)
    if (args[0] === "status") return status({})()
    if (args.join(" ") === "serve status --json") return { code: 0, stdout: "{}" }
    return { code: 0, stdout: "" }
  }
  await host.check()
  const set = tailscaleSaid.find((args) => args[0] === "serve" && args[1] === "--bg")
  assert.ok(set, "Serve was set")
  assert.equal(set[2], `--https=${DIRECT_TAILNET_PORT}`)
  assert.match(set[3] ?? "", /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(host.routes().routes.some((route) => route.kind === "tailnet"), false)
  assert.equal(host.reading().why, "not reached through Serve")
  await within(host.stop("signed out"), "the device's listener stopping")
  assert.deepEqual(tailscaleSaid.at(-1), ["serve", `--https=${DIRECT_TAILNET_PORT}`, "off"])
  await within(host.start({ runtimeId, account }), "the device listening again")
  tailscale = async () => ({ code: 127, stdout: "" })
})

/** `promise`, or a failure naming `what` once `ms` pass without it. */
async function within<T>(promise: Promise<T>, what: string, ms = 10_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms)))
  try {
    return await Promise.race([promise, late])
  } finally {
    clearTimeout(timer)
  }
}

async function until(check: () => boolean, what: string, ms = 5_000): Promise<void> {
  for (const deadline = Date.now() + ms; !check(); await new Promise((resolve) => setTimeout(resolve, 25)))
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
}


test("a device's own media goes directly, to the device that asked, and a watch with no direct route ends unavailable", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  const routed = directRoutedSession(gateway.session, {
    learn: async () => host.routes(),
    usable: (route) => route.cert !== undefined,
    open: (route) => connect(route, clientsPath, token(phone)),
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [200],
  })
  const watchRuntime = routed.watchRuntime
  assert.ok(watchRuntime, "a routed session watches a device's own media")
  // Before any route is known it ends at once, rather than waiting on a gateway that won't carry it.
  const early = watchRuntime({ runtimeId: "d-elsewhere", stream: "screen-one", request: Payload.of({ show: "display" }) })
  const ended = await early.next(2_000)
  assert.equal(ended.kind, "ended")
  assert.equal(ended.kind === "ended" && ended.problem?.type, "urn:mako:problem:unavailable")
  // A call on the runtime finds its route; then the watch is the device's, over the listener.
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route taken")
  const watch = watchRuntime({ runtimeId, stream: "screen-one", request: Payload.of({ show: "display" }) })
  const words: string[] = []
  for (let index = 0; index < 3; index++) {
    const delivery = await watch.next(2_000)
    assert.equal(delivery.kind, "data")
    if (delivery.kind === "data") words.push(new TextDecoder().decode(delivery.data))
  }
  assert.deepEqual(words, ["one", "two", "three"])
  const served = watched.at(-1)!
  assert.equal(served.device, phone, "the handler hears which device watches, from its token")
  assert.equal(JSON.parse(served.request).show, "display")
  assert.notEqual(served.stream, "screen-one", "the device names the stream itself, not by the client's name")
  watch.ack(11)
  await until(() => acked.some(([stream, received]) => stream === served.stream && received === 11), "the ack reaching the handler")
  watch.close()
  await until(() => unwatched.includes(served.stream), "the watch ending at the handler")
  // A connection that closes ends its watches too.
  const again = watchRuntime({ runtimeId, stream: "screen-two", request: Payload.of({ show: "display" }) })
  assert.equal((await again.next(2_000)).kind, "data")
  const second = watched.at(-1)!
  routed.close()
  await until(() => unwatched.includes(second.stream), "the closed connection's watch ending at the handler")
})

test("a device's own media asks for routes again rather than wait out a lookup that found none", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  let lookups = 0
  const routed = directRoutedSession(gateway.session, {
    // The first lookup comes before the device has said where it listens.
    learn: async () => (lookups++ === 0 ? { runtimeId, routes: [] } : host.routes()),
    usable: (route) => route.cert !== undefined,
    open: (route) => connect(route, clientsPath, token(phone)),
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [200],
  })
  const first = routed.watchRuntime!({ runtimeId, stream: "screen-four", request: Payload.of({ show: "display" }) })
  assert.equal((await first.next(2_000)).kind, "ended")
  await until(() => { const route = routed.routeOf(runtimeId); return route?.via === "gateway" && route.why === "none" }, "no routes heard of yet")
  const again = routed.watchRuntime!({ runtimeId, stream: "screen-four", request: Payload.of({ show: "display" }) })
  assert.equal((await again.next(2_000)).kind, "ended")
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the routes asked for again and the direct one taken")
  const watch = routed.watchRuntime!({ runtimeId, stream: "screen-four", request: Payload.of({ show: "display" }) })
  assert.equal((await watch.next(2_000)).kind, "data")
  watch.close()
  routed.close()
})

test("a device's own media takes its direct route even where the gateway answers sooner, which calls keep using", bounded, async () => {
  const gateway = standInGateway(() => host.routes())
  // The gateway answers in no time: a call has no reason to go directly.
  const routed = directRoutedSession({ ...gateway.session, discoveryRtt: () => 0 }, {
    learn: async () => host.routes(),
    usable: (route) => route.cert !== undefined,
    open: (route) => connect(route, clientsPath, token(phone)),
    session: { credential: { token: async () => token(phone), renewInMs: () => 60_000 } },
    retryMs: [200],
  })
  await routed.call({ v: PROTOCOL_VERSION, id: randomUUID(), op: "host.boot", target: { kind: "runtime", runtimeId }, correlationId: randomUUID(), actor: { kind: "client", client: "desktop", deviceId: phone }, attempt: 1, input: Payload.encoded("{\"args\":[]}") })
  await until(() => { const route = routed.routeOf(runtimeId); return route?.via === "gateway" && route.why === "preferred" }, "the gateway kept for calls")
  // A watch asks for the direct route: the first ends unavailable while it's found, and the next is carried on it.
  const first = routed.watchRuntime!({ runtimeId, stream: "screen-three", request: Payload.of({ show: "display" }) })
  assert.equal((await first.next(2_000)).kind, "ended")
  await until(() => routed.routeOf(runtimeId)?.via === "direct", "the direct route taken for media")
  const watch = routed.watchRuntime!({ runtimeId, stream: "screen-three", request: Payload.of({ show: "display" }) })
  assert.equal((await watch.next(2_000)).kind, "data")
  watch.close()
  routed.close()
})
