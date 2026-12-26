import { randomUUID, createHash, generateKeyPairSync, sign } from "node:crypto"
import { once } from "node:events"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { createInterface } from "node:readline"
import { WebSocketServer, type WebSocket as ServerSocket } from "ws"
import { z } from "zod"
import {
  PING,
  PONG,
  PROTOCOL_VERSION,
  Payload,
  SUBPROTOCOL,
  declaredLiveForm,
  decodeClientFrame,
  decodeRuntimeFrame,
  encodeGatewayClientFrame,
  encodeGatewayFrame,
  offeredCredential,
  type Actor,
  type LiveForm,
  type Subscription,
} from "@mako/protocol"
import { accountStream, type AccountEvent } from "@mako/protocol/account-events"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { mayReplace, sameListed, type ListedSession, type SessionListings } from "@mako/protocol/thread-listing"
import type { JsonValue } from "@mako/host/contracts/json"
import { WakeFactsSchema, type WakeFacts } from "@mako/protocol/wake"
import {
  DEVICE_TRUST_GRANTS_PATH, DEVICE_TRUST_KEYS_PATH, DEVICE_TRUST_PAIRINGS_PATH, DEVICE_TRUST_PATH, DEVICE_TRUST_REVOKES_PATH,
  GrantSchema, KeyEntrySchema, PairingAnswerSchema, PairingRevealSchema, PairingStartSchema, RevokeSchema, readKeyList, type DeviceTrust,
} from "@mako/protocol/device-trust"
import type { WebConnection } from "../../src/web-client/gateway.ts"
import { RecordsStandIn } from "./records-stand-in.ts"

/**
 * The cloud `npm run bench:sync-latency` runs its devices against: the protocol's fake gateway served over HTTP and
 * WebSockets in this process, or any gateway at a URL with a helper that plays the person there. Either way the bench
 * asks it the same few things, and times only what the devices do.
 */
export interface BenchCloud {
  /** Where every device reaches it (each through a link of its own the bench can stall or cut). */
  readonly url: string
  /** What it is, for the report: `fake`, or the gateway's origin. */
  readonly name: string
  /** Whether it runs on this computer, so the local budgets apply rather than a network's. */
  readonly local: boolean
  /** What the account took of runtimes' Sessions reports so far, counted as they arrive: the fake gateway's alone. */
  reported?(): AccountReports
  /** Whether it says when a device goes quiet: the fake gateway keeps no presence, so the quiet phase needs a real one. */
  readonly presence: boolean
  /** An account with the cloud, made before any device signs in, so every token carries the entitlement from the start. */
  account(): Promise<{ email: string }>
  /** Plays the person on the sign-in page a host opened, choosing the account. */
  signIn(url: string): Promise<void>
  /** A browser's connection, as the web client trades its sign-in for one: asked again before each runs out. */
  phone(): Promise<WebConnection>
  /** A cloud Thread with a machine assigned, for an in-process machine runtime to link as; undefined to skip that hop. */
  cloudThread(): Promise<CloudThreadPlace | undefined>
  close(): Promise<void>
}

/**
 * The fake cloud's own: what each device said of how it's woken (`PUT /v1/devices/<id>/wake`), and facts a proof puts
 * in the list for a device in place of what it said, so a packet goes to an address no device on the network has.
 */
export interface FakeBenchCloud extends BenchCloud {
  wakeSaid(device: string): WakeFacts | undefined
  pinWake(device: string, facts: WakeFacts): void
  /**
   * The host's own sign-in callback, with a code this cloud will take, for the page it opened: what `signIn` fetches.
   * A host on another computer listens for it on that computer's loopback, so a bench there fetches it itself.
   */
  signInCallback(page: string): string
  /** A device's link as the list says it (with `links`), undefined before it ever linked. */
  linkOf(device: string): { up: boolean } | undefined
  /** What clients were sent of their subscriptions so far, and how much of it was a batch's history page (`base`). */
  delivered(): Delivered
  /** The account's list of Sessions now, as every device reads it. */
  listed(): ListedSession[]
  /** How long the records routes' answers held this process's event loop so far, in all and the longest (`RecordsStandIn.busy`). */
  recordsBusy(): RecordsStandIn["busy"]
}

/** Event frames a client was sent: how many and their bytes, and of them the frames carrying a history page whole. */
export interface Delivered {
  frames: number
  bytes: number
  baseFrames: number
  baseBytes: number
  /** Replies to clients' calls, by the host method they called (the operation's name where none is said): how many and their bytes. */
  replies: Record<string, { n: number; bytes: number }>
  /** What runtimes sent up their links, by frame type, and for an event, its type: how many and their bytes. */
  uploaded: Record<string, { n: number; bytes: number }>
  /**
   * What the account's records routes took from each device (`RecordsStandIn`), keyed `<device id> <what>`: each
   * form's bundles taken and the bytes sent to it (`originals`, `copies`), and the chunks carried up that it already
   * held (`resent`), whose bytes bought nothing.
   */
  records: Record<string, { n: number; bytes: number }>
}

/** A runtime's frame, as far as its kind: its type, and an event's own type. */
const UploadSchema = z.object({ type: z.string(), event: z.string().optional(), payload: z.string().optional() }).loose()

/** A runtime's frame's type, with an event's own type, the one at the head of its payload. */
function runtimeFrameKind(text: string): string {
  try {
    const frame = UploadSchema.safeParse(JSON.parse(text)).data
    if (!frame) return "unread"
    const event = frame.payload ? /"type":"([\w-]+)"/.exec(frame.payload)?.[1] : frame.event
    return `${frame.type}${event ? ` ${event}` : ""}`
  } catch {
    return "unread"
  }
}

/** A history page as a batch carries it, whole. */
const PageSchema = z.object({ entries: z.array(z.json()) }).loose()
/** Text that may be a JSON line of its own, as an event's payload is inside its frame. */
const LineSchema = z.string().startsWith("{").includes('"base"')

/** The characters of every history page (`base`) in `text`, a frame as it was sent, its JSON lines read as they nest. */
function baseCharacters(text: string): number {
  let characters = 0
  for (const line of text.split("\n")) {
    try {
      JSON.parse(line, (key: string, value: JsonValue) => {
        if (key === "base" && PageSchema.safeParse(value).success) characters += JSON.stringify(value).length
        const nested = LineSchema.safeParse(value)
        if (nested.success) characters += baseCharacters(nested.data)
        return value
      })
    } catch {
      // Not JSON: no page in it.
    }
  }
  return characters
}

/** Runtimes' Sessions reports as the account took them: frames, rows they listed and said gone, and their bytes. */
export interface AccountReports {
  frames: number
  rows: number
  gone: number
  bytes: number
}

/** A cloud Thread, what its machine's runtime links with (`machine-agent.ts`'s `link`), and where its watchers subscribe. */
export const CloudThreadPlaceSchema = z.object({
  threadId: z.string(),
  runtimeId: z.string(),
  gatewayUrl: z.string(),
  credential: z.string(),
  machine: z.string(),
  generation: z.number().int().positive(),
  /** A WebSocket URL a client subscribes to the Thread's stream on. */
  watch: z.string(),
})
export type CloudThreadPlace = z.infer<typeof CloudThreadPlaceSchema>

const WebConnectionSchema = z.object({
  token: z.string(),
  expiresAt: z.number(),
  deviceId: z.string(),
  account: z.object({ id: z.string(), name: z.string(), email: z.string(), image: z.string().nullable(), entitlements: z.array(z.string()) }),
})

/**
 * A gateway at a URL, with a helper on the other end of this process's stdin and stdout playing the person there: the
 * bench writes `ASK <json>` lines and reads one JSON line back for each, in order. What a helper answers:
 *
 *   {"ask":"account"}        → {"email": "…"}   an account with the cloud, made for this run
 *   {"ask":"sign-in","url"}  → {}               the host's sign-in page, completed as the person
 *   {"ask":"phone"}          → a WebConnection  a browser of the account's connection token
 *   {"ask":"cloud-thread"}   → a CloudThreadPlace, or {"skip": "why"}
 */
type Question = { ask: "account" } | { ask: "sign-in"; url: string } | { ask: "phone" } | { ask: "cloud-thread" }

export function helperCloud(url: string, presence: boolean): BenchCloud {
  const origin = new URL(url)
  const lines = createInterface({ input: process.stdin })
  const waiting: Array<(line: string) => void> = []
  lines.on("line", (line) => waiting.shift()?.(line))
  let queue = Promise.resolve<unknown>(undefined)
  const ask = <T>(question: Question, schema: z.ZodType<T>): Promise<T> => {
    const asked = queue.then(
      () =>
        new Promise<T>((resolve, reject) => {
          waiting.push((line) => {
            const parsed = schema.safeParse(JSON.parse(line))
            if (parsed.success) resolve(parsed.data)
            else reject(new Error(`the helper answered ${question.ask} with ${line.slice(0, 200)}`))
          })
          process.stdout.write(`ASK ${JSON.stringify(question)}\n`)
        })
    )
    queue = asked.catch(() => undefined)
    return asked
  }
  return {
    url: origin.origin,
    name: origin.origin,
    local: ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname),
    presence,
    account: () => ask({ ask: "account" }, z.object({ email: z.string() })),
    signIn: async (page) => void (await ask({ ask: "sign-in", url: page }, z.object({}).loose())),
    phone: () => ask({ ask: "phone" }, WebConnectionSchema),
    cloudThread: async () => {
      const answer = await ask({ ask: "cloud-thread" }, z.union([CloudThreadPlaceSchema, z.object({ skip: z.string() })]))
      return "skip" in answer ? undefined : answer
    },
    close: async () => lines.close(),
  }
}

type Device = { id: string; kind: "desktop" | "browser"; name: string; platform: string; appVersion: string | null; credential: string; createdAt: string }

const MACHINE = "m-0123456789abcdef"
const TOKEN_SECONDS = 300
/** How long a device's link may be down before its account calls it quiet, as Mako's cloud has it. */
const QUIET_AFTER_MS = 30_000

/**
 * The protocol's fake gateway (`createFakeGateway`) behind the routes a host and a browser use: the sign-in hand-off
 * and token renewal, the account's stream and list, each runtime's link, clients calling a runtime or following one of
 * its conversations, and a cloud Thread's stream. The account's list is kept as a gateway keeps it: each runtime's
 * `sessions` report replaces the rows it may (`mayReplace`), and a row that changes as a list shows it (`sameListed`) is
 * said on the account's stream at once. It decides no presence, so a quiet device is never said; with `links`, each
 * device's `link` on the list says whether its runtime is linked now, as the account's does. A call for a device whose
 * link just dropped waits for its next link, as the hosted gateway keeps one, until the device would be quiet. Each
 * device's records routes keep what they take, as the account's do (`RecordsStandIn`); with `records: false` they
 * answer 404.
 */
export async function fakeCloud(options: { links?: boolean; records?: boolean } = {}): Promise<FakeBenchCloud> {
  const gateway = createFakeGateway({ renew: () => Math.floor(Date.now() / 1000) + TOKEN_SECONDS, nextLinkWaitMs: QUIET_AFTER_MS })
  const account = { id: randomUUID(), name: "Sync Bench", email: "sync-bench@example.com", image: null, entitlements: ["cloud"] }
  const devices = new Map<string, Device>()
  const codes = new Map<string, { challenge: string; name: string; platform: string; appVersion: string | null }>()
  const rows = new Map<string, ListedSession>()
  const events: Array<{ seq: number; at: string; text: string }> = []
  const following = new Set<ServerSocket>()
  const sockets = new Set<ServerSocket>()
  const threadWatch = new Set<string>()
  const counted: AccountReports = { frames: 0, rows: 0, gone: 0, bytes: 0 }
  const delivered: Omit<Delivered, "records"> = { frames: 0, bytes: 0, baseFrames: 0, baseBytes: 0, replies: {}, uploaded: {} }
  // Each device's records as the account keeps them: a push it takes is held, so the next sends only what's new.
  // Without them every records route answers 404, as this cloud did before it kept any.
  // It doesn't read the chunks for marks: this process relays every link too, and a large upload mustn't hold them.
  const records = options.records === false ? undefined : new RecordsStandIn(0, 0, { marks: false })
  // Each device's runtime links open now, and when its last one opened or closed: its `link` on the list.
  const linked = new Map<string, { open: number; at: string }>()
  const wakeSaid = new Map<string, WakeFacts>()
  const wakePinned = new Map<string, WakeFacts>()
  // The account's device trust (`@mako/protocol/device-trust`), so two devices can pair and call each other. A key
  // entry is taken only where it extends the list, as the cloud takes one; the rest each device checks itself.
  const trust: DeviceTrust = { keys: [], grants: [], revokes: [], pairings: [], revision: 0 }
  const trustPost = async (path: string, method: string, body: JsonValue, env: string): Promise<JsonValue> => {
    if (path === DEVICE_TRUST_KEYS_PATH) {
      const entry = KeyEntrySchema.parse(body)
      const read = await readKeyList([...trust.keys, entry], { env, account: account.id })
      if (!read.ok) return { ok: false, why: read.why }
      trust.keys.push(entry)
      trust.pairings = trust.pairings.filter((pairing) => pairing.key.id !== entry.key.id)
    } else if (path === DEVICE_TRUST_GRANTS_PATH) trust.grants.push(GrantSchema.parse(body))
    else if (path === DEVICE_TRUST_REVOKES_PATH) trust.revokes.push(RevokeSchema.parse(body))
    else if (path === DEVICE_TRUST_PAIRINGS_PATH) {
      const at = Date.now()
      trust.pairings.push({ ...PairingStartSchema.parse(body), at, expires: at + 300_000 })
    } else {
      const [, id, step] = path.slice(DEVICE_TRUST_PAIRINGS_PATH.length).split("/")
      const pairing = trust.pairings.find((each) => each.id === id)
      if (!pairing) return { ok: false, why: "no such pairing" }
      if (method === "DELETE") trust.pairings = trust.pairings.filter((each) => each !== pairing)
      else if (step === "answer") pairing.answer = PairingAnswerSchema.parse(body)
      else if (step === "reveal") pairing.reveal = PairingRevealSchema.parse(body)
    }
    trust.revision += 1
    return { ok: true, revision: trust.revision }
  }

  // Signed as a gateway signs them (an Ed25519 key, as its retired one), and published where it publishes its keys, so a
  // device's direct listener checks a token here as it would a real cloud's.
  const signing = generateKeyPairSync("ed25519")
  const published = { ...signing.publicKey.export({ format: "jwk" }), kid: "bench", alg: "EdDSA", use: "sig" }
  const token = (deviceId: string) => {
    const iat = Math.floor(Date.now() / 1000)
    const exp = iat + TOKEN_SECONDS
    const head = Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "bench", typ: "JWT" })).toString("base64url")
    const body = Buffer.from(JSON.stringify({ sub: account.id, did: deviceId, dkd: devices.get(deviceId)?.kind ?? "desktop", ent: account.entitlements, iat, exp, iss: "mako:bench", aud: "mako:bench:connect" })).toString("base64url")
    const signature = sign(null, Buffer.from(`${head}.${body}`), signing.privateKey).toString("base64url")
    return { token: `${head}.${body}.${signature}`, expiresAt: exp }
  }
  const verify = (value: string | undefined): Device | undefined => {
    if (!value) return undefined
    const claims = z.object({ did: z.string(), exp: z.number() }).safeParse(JSON.parse(Buffer.from(value.split(".")[1] ?? "", "base64url").toString() || "null")).data
    return claims && claims.exp > Date.now() / 1000 ? devices.get(claims.did) : undefined
  }
  const publicDevice = ({ credential: _credential, ...device }: Device) => {
    const link = linked.get(device.id)
    const wake = wakePinned.get(device.id) ?? wakeSaid.get(device.id)
    return { ...device, enrolledBy: "browser" as const, lastSeenAt: new Date().toISOString(), ...(options.links && link && { link: { up: link.open > 0, at: link.at, quiet: link.open === 0 } }), ...(wake && { wake }) }
  }
  const device = (kind: Device["kind"], name: string, platform: string, appVersion: string | null): Device => {
    const made: Device = { id: randomUUID(), kind, name, platform, appVersion, credential: `mako_dc_${createHash("sha256").update(randomUUID()).digest("base64url")}`, createdAt: new Date().toISOString() }
    devices.set(made.id, made)
    return made
  }

  const eventFrame = (event: { seq: number; at: string; text: string }) =>
    encodeGatewayClientFrame({ type: "event", event: { v: PROTOCOL_VERSION, stream: accountStream(account.id), seq: event.seq, at: event.at, event: Payload.encoded(event.text) } })
  const say = (event: AccountEvent) => {
    const said = { seq: events.length + 1, at: new Date().toISOString(), text: JSON.stringify(event) }
    events.push(said)
    for (const socket of following) if (socket.readyState === socket.OPEN) socket.send(eventFrame(said))
  }
  /** A runtime's report of its Sessions, taken as the account takes one: each row it may replace, said if a list would show it. */
  /** Counts a runtime's frame by its kind: an event by the type at the head of its payload. */
  const uploaded = (kind: string, text: string) => {
    const counted = (delivered.uploaded[kind] ??= { n: 0, bytes: 0 })
    counted.n += 1
    counted.bytes += Buffer.byteLength(text)
  }
  const report = (runtimeId: string, text: string) => {
    if (!text.includes('"sessions"')) return
    let frame
    try {
      frame = decodeRuntimeFrame(text)
    } catch {
      // Not a frame at all: the fake gateway refuses it on the link itself.
      return
    }
    if (frame.type !== "sessions") return
    counted.frames += 1
    counted.rows += frame.report.listed.length
    counted.gone += frame.report.gone.length
    counted.bytes += Buffer.byteLength(text)
    const deviceId = /^d-(.+)$/.exec(runtimeId)?.[1]
    if (!deviceId) return
    const runsOn = { kind: "device" as const, deviceId }
    const listed: ListedSession[] = []
    const unlisted: string[] = []
    const listedAt = new Date().toISOString()
    for (const row of frame.report.listed) {
      const next: ListedSession = { ...row, runsOn, listedAt }
      const held = rows.get(row.session)
      if (!mayReplace(held, { generation: row.generation, runsOn })) continue
      rows.set(row.session, next)
      if (!sameListed(held, next)) listed.push(next)
    }
    const owned = frame.report.owned && new Set(frame.report.owned.map((entry) => entry.session))
    for (const [session, row] of rows) {
      const gone = frame.report.gone.some((entry) => entry.session === session) || (owned && !owned.has(session))
      if (gone && row.runsOn.kind === "device" && row.runsOn.deviceId === deviceId) {
        rows.delete(session)
        unlisted.push(session)
      }
    }
    if (listed.length) say({ type: "sessions-listed", sessions: listed })
    if (unlisted.length) say({ type: "sessions-unlisted", sessions: unlisted })
  }

  const json = async (request: IncomingMessage) => {
    let text = ""
    for await (const chunk of request) text += chunk
    return text ? JSON.parse(text) : {}
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://cloud")
    // Each request counted by its method and path, ids left out, with what it sent.
    const route = `${request.method} ${url.pathname.split("/").map((part) => (part.length >= 20 || part.startsWith("d-") ? ":id" : part)).join("/")}`
    const counted = (delivered.uploaded[route] ??= { n: 0, bytes: 0 })
    counted.n += 1
    request.on("data", (chunk: Buffer) => void (counted.bytes += chunk.length))
    const send = (status: number, body?: JsonValue) => response.writeHead(status, { "content-type": "application/json" }).end(body === undefined ? undefined : JSON.stringify(body))
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1]
    if (request.method === "GET" && url.pathname === "/.well-known/jwks.json") return send(200, { keys: [published] })
    if (request.method === "POST" && url.pathname === "/v1/devices/enroll") {
      const { code, codeVerifier } = z.object({ code: z.string(), codeVerifier: z.string() }).parse(await json(request))
      const grant = codes.get(code)
      codes.delete(code)
      if (!grant || createHash("sha256").update(codeVerifier).digest("base64url") !== grant.challenge) return send(400, { title: "That sign-in code isn't valid" })
      const made = device("desktop", grant.name, grant.platform, grant.appVersion)
      return send(201, { device: publicDevice(made), credential: made.credential, connection: token(made.id), account })
    }
    if (request.method === "POST" && url.pathname === "/v1/devices/token") {
      const known = [...devices.values()].find((entry) => entry.credential === bearer)
      if (!known) return send(401, { title: "This device was removed" })
      return send(200, { device: publicDevice(known), connection: token(known.id), account })
    }
    const caller = verify(bearer)
    if (!caller) return send(401, { title: "The connection token isn't valid here" })
    if (request.method === "GET" && url.pathname === "/v1/sessions") return send(200, { sessions: [...rows.values()], seq: events.length, quiet: [] } satisfies SessionListings)
    if (request.method === "GET" && url.pathname === "/v1/devices") return send(200, { devices: [...devices.values()].map(publicDevice), current: caller.id })
    if (request.method === "PUT" && url.pathname === `/v1/devices/${caller.id}/wake`) {
      const said = WakeFactsSchema.safeParse(await json(request))
      if (!said.success) return send(400, { title: "Those aren't a device's wake facts" })
      wakeSaid.set(caller.id, said.data)
      return send(204)
    }
    if (request.method === "GET" && url.pathname === `/v1/accounts/${account.id}/sign-ins`) return send(200, { signIns: [], kept: [] })
    if (request.method === "GET" && url.pathname === DEVICE_TRUST_PATH) return send(200, { ...trust, pairings: trust.pairings.filter((each) => each.expires > Date.now()) })
    if ((request.method === "POST" || request.method === "DELETE") && url.pathname.startsWith(`${DEVICE_TRUST_PATH}/`)) {
      const body: JsonValue = request.method === "POST" ? await json(request) : null
      return send(200, await trustPost(url.pathname, request.method, body, `http://${request.headers.host ?? ""}`))
    }
    if (request.method === "DELETE" && url.pathname === `/v1/devices/${caller.id}`) {
      devices.delete(caller.id)
      return send(204)
    }
    const own = `/v1/devices/${caller.id}`
    if (records && (url.pathname.startsWith(`${own}/originals/`) || url.pathname.startsWith(`${own}/records/`))) return records.serve(request, response)
    send(404, { title: "Not found" })
  })

  const wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false) })
  server.on("upgrade", (request, socket, head) => {
    const asked = new URL(request.url ?? "/", "http://cloud")
    const path = asked.pathname
    const credential = offeredCredential(request.headers["sec-websocket-protocol"])
    const caller = verify(credential)
    const runtime = /^\/v1\/runtimes\/([\w.-]+)\/connect$/.exec(path)?.[1]
    const calling = /^\/v1\/runtimes\/([\w.-]+)\/clients$/.test(path)
    const thread = /^\/v1\/threads\/([\w.-]+)\/connect$/.exec(path)?.[1]
    // A device's runtime is its own; a machine's is the one the bench's Thread was given; a Thread's watchers need no sign-in here.
    const allowed =
      (runtime?.startsWith("d-") && caller?.id === runtime.slice(2)) ||
      (runtime?.startsWith(`${MACHINE}.`) && credential?.startsWith("mmc_")) ||
      ((calling || path === `/v1/accounts/${account.id}/connect`) && caller) ||
      (thread && threadWatch.has(thread))
    if (!allowed) return void socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n")
    wss.handleUpgrade(request, socket, head, (ws) => {
      sockets.add(ws)
      ws.on("close", () => sockets.delete(ws))
      if (runtime) return bridgeRuntime(ws, runtime)
      const actor: Actor = { kind: "client", client: caller?.kind === "browser" ? "web" : "desktop", deviceId: caller?.id ?? randomUUID() }
      if (calling || thread) return bridgeClient(ws, actor, declaredLiveForm(asked))
      followAccount(ws)
    })
  })

  /** The account's connection: its stream followed after a number, its token renewed in place. */
  const followAccount = (ws: ServerSocket) => {
    ws.on("close", () => following.delete(ws))
    ws.on("message", (data) => {
      const text = String(data)
      if (text === PING) return ws.send(PONG)
      const frame = decodeClientFrame(text)
      if (frame.type === "subscribe") {
        following.add(ws)
        for (const event of events.filter((entry) => entry.seq > frame.after)) ws.send(eventFrame(event))
      } else if (frame.type === "renew") ws.send(encodeGatewayClientFrame({ type: "renewed", expiresAt: token("").expiresAt }))
    })
  }
  /** A runtime's link, carried to the fake gateway frame by frame; its reports also make the account's list. */
  const bridgeRuntime = (ws: ServerSocket, runtimeId: string) => {
    const deviceId = /^d-(.+)$/.exec(runtimeId)?.[1]
    if (deviceId) {
      linked.set(deviceId, { open: (linked.get(deviceId)?.open ?? 0) + 1, at: new Date().toISOString() })
      ws.once("close", () => linked.set(deviceId, { open: Math.max(0, (linked.get(deviceId)?.open ?? 1) - 1), at: new Date().toISOString() }))
    }
    void gateway.connectRuntime().then((link) => {
      ws.on("message", (data) => {
        const text = String(data)
        if (text === PING) return ws.send(PONG)
        report(runtimeId, text)
        uploaded(runtimeFrameKind(text), text)
        link.sendUnchecked(text)
      })
      ws.on("close", () => link.close())
      void (async () => {
        for await (const frame of link.frames()) if (ws.readyState === ws.OPEN) ws.send(encodeGatewayFrame(frame))
        if (ws.readyState === ws.OPEN) ws.close(1000)
      })()
    })
  }
  /** A client's connection to a runtime or a Thread: its calls answered, its subscriptions followed, its token renewed. */
  const bridgeClient = (ws: ServerSocket, actor: Actor, live: LiveForm) => {
    const session = gateway.connectClient(actor, { live })
    const subscriptions = new Map<string, Subscription>()
    ws.on("close", () => {
      for (const subscription of subscriptions.values()) subscription.close()
    })
    ws.on("message", async (data) => {
      const text = String(data)
      if (text === PING) return ws.send(PONG)
      uploaded(`client ${/"type":"(\w+)"/.exec(text)?.[1] ?? "frame"}`, text)
      const frame = decodeClientFrame(text)
      const client = await session
      if (frame.type === "renew") ws.send(encodeGatewayClientFrame({ type: "renewed", expiresAt: token("").expiresAt }))
      else if (frame.type === "call") {
        const reply = await client.call(frame.operation)
        const text = encodeGatewayClientFrame({ type: "reply", reply })
        const method = /"(mako:[\w-]+)"/.exec(JSON.stringify(frame.operation))?.[1] ?? frame.operation.op
        const counted = (delivered.replies[method] ??= { n: 0, bytes: 0 })
        counted.n += 1
        counted.bytes += Buffer.byteLength(text)
        if (ws.readyState === ws.OPEN) ws.send(text)
      } else if (frame.type === "subscribe") {
        subscriptions.get(frame.stream)?.close()
        const subscription = client.subscribe({ stream: frame.stream, after: frame.after })
        subscriptions.set(frame.stream, subscription)
        void (async () => {
          for (;;) {
            const event = await subscription.next().catch(() => undefined)
            if (!event) return
            const text = encodeGatewayClientFrame({ type: "event", event })
            const base = baseCharacters(text)
            delivered.frames += 1
            delivered.bytes += Buffer.byteLength(text)
            if (base) {
              delivered.baseFrames += 1
              delivered.baseBytes += base
            }
            if (ws.readyState === ws.OPEN) ws.send(text)
          }
        })()
      } else if (frame.type === "unsubscribe") {
        subscriptions.get(frame.stream)?.close()
        subscriptions.delete(frame.stream)
      }
    })
  }

  const signInCallback = (page: string) => {
    const asked = new URL(page)
    const code = `code-${randomUUID()}`
    codes.set(code, { challenge: asked.searchParams.get("code_challenge") ?? "", name: asked.searchParams.get("device_name") ?? "Mac", platform: asked.searchParams.get("platform") ?? "macOS", appVersion: asked.searchParams.get("app_version") })
    const callback = new URL(asked.searchParams.get("redirect_uri") ?? "")
    callback.searchParams.set("code", code)
    callback.searchParams.set("state", asked.searchParams.get("state") ?? "")
    return callback.href
  }

  // As the real cloud does: it says nothing of how long it keeps an idle connection (no `Keep-Alive: timeout=`), and keeps
  // it for minutes, so the client's own idle time (undici's four seconds) is what ends one. Node's default says five
  // seconds and closes at six, which on a slow link closes connections under calls the real cloud would have taken.
  server.keepAliveTimeout = 0
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  // SAFETY: listening on a TCP host and port, so the address is an AddressInfo.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url,
    name: "fake",
    local: true,
    reported: () => ({ ...counted }),
    delivered: () => ({
      ...delivered, replies: structuredClone(delivered.replies), uploaded: structuredClone(delivered.uploaded),
      records: Object.fromEntries([...(records?.devices ?? [])].flatMap(([id, tally]) => [
        [`${id} originals`, { n: tally.pushes.originals, bytes: tally.sent.originals }],
        [`${id} copies`, { n: tally.pushes.copies, bytes: tally.sent.copies }],
        [`${id} resent`, { n: tally.resent.chunks, bytes: tally.resent.bytes }],
      ])),
    }),
    recordsBusy: () => ({ ...(records?.busy ?? { ms: 0, longestMs: 0 }) }),
    wakeSaid: (id) => wakeSaid.get(id),
    listed: () => [...rows.values()],
    pinWake: (id, facts) => void wakePinned.set(id, facts),
    linkOf: (id) => {
      const link = linked.get(id)
      return link && { up: link.open > 0 }
    },
    presence: false,
    account: async () => ({ email: account.email }),
    async signIn(page) {
      const answered = await fetch(signInCallback(page), { redirect: "manual" })
      if (answered.status >= 400) throw new Error(`the host's sign-in refused its code: ${answered.status}`)
    },
    signInCallback,
    async phone() {
      const browser = [...devices.values()].find((entry) => entry.kind === "browser") ?? device("browser", "Phone", "iOS", null)
      const { token: value, expiresAt } = token(browser.id)
      return { token: value, expiresAt: expiresAt * 1000, deviceId: browser.id, account }
    },
    async cloudThread() {
      const threadId = `t-${randomUUID().replaceAll("-", "").slice(0, 16)}`
      const runtimeId = `${MACHINE}.g1`
      threadWatch.add(threadId)
      await gateway.assign(threadId, runtimeId)
      return { threadId, runtimeId, gatewayUrl: url, credential: `mmc_${"k".repeat(43)}`, machine: MACHINE, generation: 1, watch: `${url.replace(/^http/, "ws")}/v1/threads/${threadId}/connect` }
    },
    async close() {
      for (const socket of sockets) socket.terminate()
      wss.close()
      server.closeAllConnections()
      server.close()
      await gateway.close()
    },
  }
}
