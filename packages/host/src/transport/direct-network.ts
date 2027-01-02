import { ReaderApprovals, type ReaderPlacement } from "./reader-approvals.js"
import type { DesktopReader, PeerAuthority } from "./direct-peer.js"
import { randomInt } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { createServer as createHttpServer, type Server as HttpServer } from "node:http"
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https"
import type { AddressInfo } from "node:net"
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { PING, PONG, subprotocols, type LiveForm, type RuntimeMediaHandler } from "@mako/protocol"
import { CONNECTION_KEYS_PATH, CONNECTION_TOKEN_LONGEST_MS, ConnectionKeysSchema, ConnectionTokenError, connectionTokenClaims, verifyConnectionToken, type ConnectionKey, type ConnectionPrincipal } from "@mako/protocol/connection-token"
import type { DirectRoute, DirectRoutes } from "@mako/protocol/direct-routes"
import { errorMessage } from "../base/error-message.js"
import { hostExecFile } from "../base/host-command.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { directCertificateCurrent, makeDirectCertificate, type DirectCertificate } from "./direct-cert.js"
import type { DirectRoutesReading, DirectTail } from "../contracts/direct-routes.js"
import { DirectServer, type DirectServerOptions, type DirectSink } from "./direct-server.js"

/**
 * Where a device's direct routes listen (`direct-routes.ts`), and only there:
 *
 * - **Its local network.** A TLS listener on each private IPv4 address of a real network interface (Wi-Fi, Ethernet),
 *   with the device's own certificate (`direct-cert.ts`), never on every interface: not a VPN's tunnel, a VM's bridge,
 *   a container's network, AirDrop's, or a public address. A client trusts that certificate on this route alone, so only
 *   a client that learned it from the device (another Mac's or a Linux machine's host) takes it; a browser can't.
 * - **The person's tailnet.** Where Tailscale runs with MagicDNS and HTTPS certificates on, Tailscale Serve forwards one
 *   HTTPS port of the device's tailnet name (`DIRECT_TAILNET_PORT`) to a listener on this device's loopback: Tailscale's
 *   certificate is a public one for that name, so a phone's or a laptop's browser on the tailnet takes it as any
 *   website's, with no mixed content and no certificate to accept. Serve is set only on that port, only where nothing
 *   else holds it, and taken off as the host stops; the route is said only once the device reached itself through it.
 *
 * Every listener answers only the runtime's client route (`DirectServer`), each connection only with a connection token
 * the account's cloud signed for this account; nothing else is served on any of them, not even a "hello".
 */

/** The HTTPS port on the device's tailnet name that Tailscale Serve forwards to Mako's direct listener. */
export const DIRECT_TAILNET_PORT = 47_443
/** How often the device's addresses and Tailscale are looked at again: a laptop moves between networks. */
const DIRECT_NETWORK_CHECK_MS = 30_000
/** A tailscale command that hasn't finished in this long is killed: a Serve waiting on a person never returns. */
const TAILSCALE_MS = 10_000
/** How long the device waits to reach itself through Serve before it doesn't say the tailnet route. */
const SELF_PROBE_MS = 4_000
/** Published keys are read again at most this often for a token naming a key not among them. */
const KEYS_STALE_MS = 60_000
/** And at least this often regardless, so a retired key stops counting. */
const KEYS_KEPT_MS = 60 * 60_000
/** The most removed devices held refused: far more than an account removes in a token's life. */
const REMOVED_KEPT = 1_024
/**
 * How long a removed device stays refused: past the last token it could hold running out, with room for this device's
 * clock to be behind the cloud's. After that every token it was given has run out, and the gateway gives it no more.
 */
export const REMOVED_HELD_MS = CONNECTION_TOKEN_LONGEST_MS + 15 * 60_000

/** Interfaces that aren't the device's own network: tunnels, VPNs, VM and container bridges, Apple's peer links. */
export const NOT_LOCAL_NETWORK = /^(?:lo|bridge|utun|ipsec|ppp|tun|tap|wg|zt|tailscale|vmenet|vmnet|vboxnet|veth|docker|br-|virbr|podman|cni|cali|flannel|lxc|lxd|incus|awdl|llw|anpi|ap\d|gif|stf|vEthernet)/i

/**
 * The addresses a device's local-network listener binds: each private IPv4 address (RFC 1918) of an interface that is
 * the device's own network. A link-local, a CGNAT (a tailnet's or a carrier's) or a public address never is.
 */
export function localNetworkAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const found = new Set<string>()
  for (const [name, entries] of Object.entries(interfaces)) {
    if (NOT_LOCAL_NETWORK.test(name)) continue
    for (const entry of entries ?? []) if (entry.family === "IPv4" && !entry.internal && privateIPv4(entry.address)) found.add(entry.address)
  }
  return [...found].sort()
}

export function privateIPv4(address: string): boolean {
  const [a = -1, b = -1] = address.split(".").map(Number)
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** How tailscale is run: the CLI on the PATH, or the Mac app's own. A test hands in a stand-in. */
export type TailscaleRun = (args: string[]) => Promise<{ code: number; stdout: string }>

export function tailscaleCli(paths: readonly string[] = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]): TailscaleRun {
  let found: string | undefined
  return async (args) => {
    for (const path of found ? [found] : paths) {
      const answer = await new Promise<{ code: number; stdout: string } | undefined>((resolve) => {
        hostExecFile(path, args, { timeout: TAILSCALE_MS, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
          // Not there at all: try the next. Anything else ran, and answered.
          if (error?.code === "ENOENT" || error?.code === "EACCES") return resolve(undefined)
          resolve({ code: error ? exitCode(error.code) : 0, stdout })
        })
      })
      if (answer) {
        found = path
        return answer
      }
    }
    return { code: 127, stdout: "" }
  }
}

const TailscaleStatusSchema = z.lazy(() => z.object({
  BackendState: z.string(),
  Self: z.object({ DNSName: z.string().optional() }).loose().optional(),
  CertDomains: z.array(z.string()).nullish(),
}).loose())

const ServeStatusSchema = z.lazy(() => z.object({
  TCP: z.record(z.string(), z.object({ HTTPS: z.boolean().optional() }).loose()).optional(),
  Web: z.record(z.string(), z.object({ Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() }).loose()).optional() }).loose()).optional(),
}).loose())

/** The device on its tailnet: its MagicDNS name, when Tailscale runs with HTTPS certificates; else why not. */
export async function tailnetName(run: TailscaleRun): Promise<{ name: string } | { why: string }> {
  const status = await run(["status", "--json"])
  if (status.code === 127) return { why: "no tailscale" }
  const read = (() => {
    try {
      return TailscaleStatusSchema.safeParse(JSON.parse(status.stdout)).data
    } catch {
      return undefined
    }
  })()
  if (!read) return { why: "tailscale status unreadable" }
  if (read.BackendState !== "Running") return { why: `tailscale ${read.BackendState.toLowerCase()}` }
  const name = read.Self?.DNSName?.replace(/\.$/, "")
  if (!name) return { why: "no MagicDNS name" }
  // HTTPS certificates are the tailnet's to turn on: without them Serve would wait on a person, so nothing is asked.
  if (!read.CertDomains?.some((domain) => domain.replace(/\.$/, "") === name)) return { why: "tailnet HTTPS off" }
  return { name }
}

/** Who holds `port` in Serve: nobody, this host's loopback listener, or something else (another app, another Mako). */
export function serveHolder(stdout: string, name: string, port: number, ours: number, kept: number | undefined): "none" | "ours" | "stale" | "other" {
  let read: z.infer<typeof ServeStatusSchema> | undefined
  try {
    read = ServeStatusSchema.safeParse(JSON.parse(stdout || "{}")).data
  } catch {
    // Older CLIs print words when nothing is served.
    return /no serve config/i.test(stdout) ? "none" : "other"
  }
  if (!read) return "other"
  const handlers = read.Web?.[`${name}:${port}`]?.Handlers
  if (!read.TCP?.[String(port)] && !handlers) return "none"
  const proxies = Object.values(handlers ?? {}).map((handler) => handler.Proxy)
  if (proxies.length !== 1) return "other"
  const target = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/.exec(proxies[0] ?? "")
  if (!target) return "other"
  if (Number(target[1]) === ours) return "ours"
  // Set by this host on an earlier start, to a loopback port it no longer listens on: taken back.
  return kept !== undefined && Number(target[1]) === kept ? "stale" : "other"
}

/** The ports a device's listeners keep across starts, so a route a client learned still works after a restart. */
const KeptCertificateSchema = z.lazy(() => z.object({ key: z.string(), cert: z.string(), notAfter: z.number() }))

/** A command's exit code as `execFile` says it: a number when it ran and ended, a system error's name when it didn't. */
function exitCode(code: string | number | null | undefined): number {
  return Number.isInteger(code) ? Number(code) : 1
}

/** The removed devices held refused, each until when (ms since 1970): kept in the data folder across restarts. */
const RemovedSchema = z.lazy(() => z.object({ removed: z.array(z.object({ device: z.string().min(1).max(200), until: z.number() })).max(REMOVED_KEPT) }))
const PortsSchema = z.lazy(() => z.object({ lan: z.number().int().optional(), loopback: z.number().int().optional(), served: z.number().int().optional() }))
type Ports = z.infer<typeof PortsSchema>

/**
 * The connection tokens a device's direct listener takes: checked against its cloud's published keys
 * (`CONNECTION_KEYS_PATH`), read once and again at most every `KEYS_STALE_MS` for a token naming a key not among them.
 */
export class ConnectionKeys {
  readonly #cloud: () => URL | undefined
  readonly #fetch: typeof fetch
  #keys: { at: number; keys: ConnectionKey[]; from: string } | undefined
  #reading: Promise<ConnectionKey[]> | undefined

  constructor(cloud: () => URL | undefined, fetcher: typeof fetch = fetch) {
    this.#cloud = cloud
    this.#fetch = fetcher
  }

  async verify(token: string, issuer: string | undefined): Promise<ConnectionPrincipal> {
    const keys = await this.#current(false)
    try {
      return await verifyConnectionToken(token, keys, issuer === undefined ? {} : { issuer })
    } catch (error) {
      if (!(error instanceof ConnectionTokenError) || error.reason !== "unknown-key" || Date.now() - (this.#keys?.at ?? 0) < KEYS_STALE_MS) throw error
      return verifyConnectionToken(token, await this.#current(true), issuer === undefined ? {} : { issuer })
    }
  }

  async #current(again: boolean): Promise<ConnectionKey[]> {
    const cloud = this.#cloud()
    if (!cloud) throw new ConnectionTokenError("invalid", "Not signed in to a cloud")
    const held = this.#keys
    if (!again && held && held.from === cloud.origin && Date.now() - held.at < KEYS_KEPT_MS) return held.keys
    this.#reading ??= (async () => {
      const response = await this.#fetch(new URL(CONNECTION_KEYS_PATH, cloud), { signal: AbortSignal.timeout(5_000), redirect: "error" })
      if (!response.ok) throw new ConnectionTokenError("invalid", `The cloud's keys weren't read (${response.status})`)
      const keys = ConnectionKeysSchema.parse(await response.json())
      this.#keys = { at: Date.now(), keys, from: cloud.origin }
      return keys
    })().finally(() => (this.#reading = undefined))
    return this.#reading
  }
}

export type DirectRoutesHostOptions = {
  dataRoot: string
  /** The cloud this device is signed in to, whose keys check every token. */
  cloud(): URL | undefined
  /** This device's own connection token: its issuer is the one every client's must name, and it reaches itself with it. */
  ownToken(): Promise<string | undefined>
  /** Runs one of this host's calls by operation, once per operation ID (`CarriedOperations`). */
  handle: DirectServerOptions["handle"]
  /** The host's Session publisher, told where direct watchers are. */
  sink?(sink: DirectSink | undefined): void
  /** The device's own live streams (its screen), which only a direct connection watches. */
  media?: RuntimeMediaHandler
  /** The ports this device's Threads share with the account's other devices, and how one is reached (`DirectServer`). */
  ports?: DirectServerOptions["ports"]
  tailscale?: TailscaleRun
  /** `ws`, loaded when direct routes start (`heavy.ws`): the transport's entry stays free of heavy packages. */
  webSockets: () => Promise<typeof import("ws")>
  /** The local-network addresses to listen on; this device's own (`localNetworkAddresses`) unless a test says. */
  addresses?: () => string[]
  /**
   * The port its local-network routes are said to be on, where a proof carries them to the one listened on through a
   * link it cuts and stalls (`MAKO_DIRECT_SAID_PORT`); the one listened on otherwise.
   */
  saidPort?: number
  addressesChanged?: () => void
  fetch?: typeof fetch
  /** Off: no listener at all (`MAKO_DIRECT_ROUTES=0`). */
  off?: boolean
}


/**
 * A device's direct routes while it's signed in: its listeners, kept to its network as it changes, and the routes it
 * says to the account's other devices (`mako:direct-routes`).
 */
export class DirectRoutesHost {
  readonly #options: DirectRoutesHostOptions
  readonly #keys: ConnectionKeys
  #identity: { runtimeId: string; account: string } | undefined
  #server: DirectServer | undefined
  #peer: PeerAuthority | undefined
  readonly #bindings = new WeakSet<AbortSignal>()
  #cert: DirectCertificate | undefined
  #ports: Ports = {}
  readonly #lan = new Map<string, HttpsServer>()
  #loopback: HttpServer | undefined
  /** The device on its tailnet: its name, whether this host set Serve for it, and whether it reached itself through it. */
  #tailnet: { name: string; set: boolean; reached: boolean; why?: string } | undefined
  #timer: ReturnType<typeof setInterval> | undefined
  #checking: Promise<void> | undefined
  #addresses: Set<string> | undefined
  /**
   * Devices removed from the account, each refused until when (`REMOVED_HELD_MS`): a removed device's tokens stay good
   * for minutes, and signing in again makes a new device, never this one back. Kept on disk (`removed.json`), so a host
   * that restarts within a token's life still refuses it; read before the listener starts.
   */
  readonly #removed = new Map<string, number>()
  #removedRead: Promise<void> | undefined
  #removedWrite: Promise<void> = Promise.resolve()

  constructor(options: DirectRoutesHostOptions) {
    this.#options = options
    this.#keys = new ConnectionKeys(options.cloud, options.fetch)
  }

  /** Starts serving `runtimeId` for `account`, or keeps on if it already is; another identity starts over. */
  async start(identity: { runtimeId: string; account: string }): Promise<void> {
    if (this.#options.off) return
    if (this.#identity?.runtimeId === identity.runtimeId && this.#identity.account === identity.account) return
    if (this.#identity) await this.stop("another identity")
    this.#identity = identity
    this.#ports = await this.#readPorts()
    await this.#readRemoved()
    this.#cert = await this.#certificate(identity.runtimeId)
    const { WebSocketServer } = await this.#options.webSockets()
    const server = new DirectServer({
      WebSocketServer,
      peer: () => this.#peer,
      runtimeId: identity.runtimeId,
      account: () => this.#identity?.account,
      verify: async (token) => this.#keys.verify(token, connectionTokenClaims((await this.#options.ownToken().catch(() => undefined)) ?? "")?.iss),
      removed: (deviceId) => (this.#removed.get(deviceId) ?? 0) > Date.now(),
      handle: this.#options.handle,
      ...(this.#options.media && { media: this.#options.media }),
      ...(this.#options.ports && { ports: this.#options.ports }),
    })
    this.#server = server
    this.#options.sink?.(server.watchers)
    await this.check()
    this.#timer = setInterval(() => void this.check(), DIRECT_NETWORK_CHECK_MS)
    this.#timer.unref()
    hostLog("direct", "direct routes on", this.#said())
  }

  /** Stops every listener and takes this host's Serve route off: nothing of it is left listening. */
  async stop(why: string): Promise<void> {
    if (!this.#identity) return
    this.#identity = undefined
    this.withdrawReader()
    clearInterval(this.#timer)
    await this.#checking?.catch(() => undefined)
    this.#addresses = undefined
    this.#options.sink?.(undefined)
    this.#server?.close()
    this.#server?.watchers.close()
    this.#server = undefined
    for (const server of this.#lan.values()) server.close()
    this.#lan.clear()
    this.#loopback?.close()
    this.#loopback = undefined
    if (this.#tailnet?.set) await this.#run(["serve", `--https=${DIRECT_TAILNET_PORT}`, "off"]).catch(() => undefined)
    this.#tailnet = undefined
    hostLog("direct", "direct routes off", { why })
  }

  /**
   * Another device was removed from the account or signed out (`device-removed` on the account's stream): its direct
   * connections here end now, not when its token runs out, and it's refused from then on, across a restart too, until
   * every token it could hold has run out (`REMOVED_HELD_MS`).
   */
  revoke(deviceId: string): void {
    this.#hold(deviceId, Date.now() + REMOVED_HELD_MS)
    const ended = this.#server?.revoke(deviceId) ?? 0
    hostLog("direct", "a removed device is refused", { device: deviceId, ended })
    void this.#keepRemoved()
  }

  /** Refuses a device until `until`, or later where it's held longer already; the oldest go past `REMOVED_KEPT`. */
  #hold(deviceId: string, until: number): void {
    const held = Math.max(until, this.#removed.get(deviceId) ?? 0)
    this.#removed.delete(deviceId)
    this.#removed.set(deviceId, held)
    if (this.#removed.size > REMOVED_KEPT) this.#removed.delete(this.#removed.keys().next().value!)
  }

  /** The removed devices kept on disk, read once, those still held joined to the ones heard since. */
  #readRemoved(): Promise<void> {
    this.#removedRead ??= readFile(join(this.#folder(), "removed.json"), "utf8")
      .then((text) => {
        const now = Date.now()
        for (const { device, until } of RemovedSchema.parse(JSON.parse(text)).removed) if (until > now) this.#hold(device, until)
      })
      .catch((error) => {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) hostWarn("direct", "the removed devices weren't read", { error: errorMessage({ error }) })
      })
    return this.#removedRead
  }

  /**
   * Writes the removed devices still held, one write after another so the last says the latest; those whose hold ran
   * out are left out. Read first, so a removal heard before the listener started doesn't write over the ones on disk.
   */
  #keepRemoved(): Promise<void> {
    this.#removedWrite = this.#removedWrite.then(async () => {
      await this.#readRemoved()
      const now = Date.now()
      for (const [device, until] of this.#removed) if (until <= now) this.#removed.delete(device)
      const removed = [...this.#removed].map(([device, until]) => ({ device, until }))
      await this.#write(join(this.#folder(), "removed.json"), JSON.stringify({ removed }))
    }).catch((error) => hostWarn("direct", "the removed devices weren't kept", { error: errorMessage({ error }) }))
    return this.#removedWrite
  }

  /** One native binding owns one approval store. No provider is consulted again at offer time. */
  bindReader(binding: DesktopReader, enrollment: string, placement: ReaderPlacement): ReaderApprovals | undefined {
    const { address, lost, createBound } = binding
    const identity = this.#identity
    const env = this.#options.cloud()?.origin
    const listener = this.#lan.get(address)
    if (!identity || !identity.runtimeId.startsWith("d-") || !env || !enrollment || !listener?.listening ||
        !this.#server || this.#peer || lost.aborted || this.#bindings.has(lost)) return
    this.#bindings.add(lost)
    const readers = new ReaderApprovals({ env, enrollment, account: identity.account, desktop: identity.runtimeId.slice(2) }, placement)
    const peer: PeerAuthority = {
      address, lost, createBound, readers,
      listening: () => this.#peer === peer && !lost.aborted && listener.listening && this.#lan.get(address) === listener,
    }
    this.#peer = peer
    lost.addEventListener("abort", this.withdrawReader, { once: true })
    return readers
  }

  recheckReaders(): void {
    this.#peer?.readers.recheck()
  }

  readonly withdrawReader = () => {
    const peer = this.#peer
    if (!peer) return
    this.#peer = undefined
    peer.lost.removeEventListener("abort", this.withdrawReader)
    peer.readers.retire()
  }

  offer(device: string, request: Parameters<DirectServer["offer"]>[1], account: string, expiresAt: number) {
    return this.#server?.offer(device, request, account, expiresAt) ?? null
  }

  /** The routes this device says it's reached by, now. */
  routes(): DirectRoutes {
    const runtimeId = this.#identity?.runtimeId ?? ""
    const routes: DirectRoute[] = []
    const cert = this.#cert?.cert
    for (const [address, server] of this.#lan) {
      const port = portOf(server)
      if (port && cert) routes.push({ kind: "lan", url: `wss://${address}:${this.#options.saidPort ?? port}`, cert })
    }
    if (this.#tailnet?.reached) routes.push({ kind: "tailnet", url: `wss://${this.#tailnet.name}:${DIRECT_TAILNET_PORT}` })
    return { runtimeId, routes, ...(this.#peer?.listening() && { peer: true }) }
  }

  /** What a conversation's direct watchers were sent after `after`, for one that left for the gateway (`DirectWatchers.tail`). */
  tail(conversation: string, after: number, reads: LiveForm): DirectTail | undefined {
    return this.#server?.watchers.tail(conversation, after, reads)
  }

  reading(): DirectRoutesReading {
    const tailnet = this.#tailnet?.reached ? this.#tailnet.name : undefined
    return { on: Boolean(this.#identity), lan: [...this.#lan.keys()], tailnet, ...(this.#tailnet?.why && { why: this.#tailnet.why }), ...(this.#server && { server: this.#server.readings() }) }
  }

  /** Looks at the device's addresses and Tailscale again, and listens where they say. */
  check(): Promise<void> {
    this.#checking ??= this.#check().catch((error) => hostWarn("direct", "the direct routes weren't checked", { error: errorMessage({ error }) })).finally(() => (this.#checking = undefined))
    return this.#checking
  }

  async #check(): Promise<void> {
    const server = this.#server
    const cert = this.#cert
    if (!server || !cert) return
    const before = JSON.stringify(this.#said())
    const wanted = new Set(this.#options.addresses?.() ?? localNetworkAddresses())
    // A failed bind or a different port says nothing about the path to the gateway.
    const previous = this.#addresses
    this.#addresses = wanted
    if (previous && (wanted.size !== previous.size || [...wanted].some((address) => !previous.has(address)))) {
      this.withdrawReader()
      this.#options.addressesChanged?.()
    }
    for (const [address, listener] of this.#lan) {
      if (wanted.has(address)) continue
      listener.close()
      this.#lan.delete(address)
    }
    for (const address of wanted) {
      if (this.#lan.has(address)) continue
      const listener = createHttpsServer({ key: cert.key, cert: cert.cert, handshakeTimeout: 10_000, requestTimeout: 10_000, headersTimeout: 10_000 }, (_request, response) => response.writeHead(404).end())
      listener.on("upgrade", (request, socket, head) => this.#server?.upgrade(request, socket, head))
      listener.on("tlsClientError", () => undefined)
      const port = await this.#listen(listener, address, this.#ports.lan)
      if (port === undefined) continue
      if (port !== this.#ports.lan) await this.#keepPorts({ ...this.#ports, lan: port })
      this.#lan.set(address, listener)
    }
    await this.#checkTailnet()
    const after = JSON.stringify(this.#said())
    if (after !== before) hostLog("direct", "the direct routes changed", this.#said())
  }

  async #checkTailnet(): Promise<void> {
    const identity = this.#identity
    if (!identity) return
    const found = await tailnetName(this.#run)
    if ("why" in found) {
      if (this.#tailnet?.set) await this.#run(["serve", `--https=${DIRECT_TAILNET_PORT}`, "off"]).catch(() => undefined)
      this.#tailnet = { name: "", set: false, reached: false, why: found.why }
      return
    }
    if (this.#tailnet?.reached && this.#tailnet.name === found.name) return
    if (!this.#loopback) {
      const loopback = createHttpServer({ requestTimeout: 10_000, headersTimeout: 10_000 }, (_request, response) => response.writeHead(404).end())
      loopback.on("upgrade", (request, socket, head) => this.#server?.upgrade(request, socket, head))
      const port = await this.#listen(loopback, "127.0.0.1", this.#ports.loopback)
      if (port === undefined) return
      if (port !== this.#ports.loopback) await this.#keepPorts({ ...this.#ports, loopback: port })
      this.#loopback = loopback
    }
    const loopbackPort = portOf(this.#loopback)!
    const status = await this.#run(["serve", "status", "--json"])
    const holder = serveHolder(status.stdout, found.name, DIRECT_TAILNET_PORT, loopbackPort, this.#ports.served)
    if (holder === "other") {
      this.#tailnet = { name: found.name, set: false, reached: false, why: `port ${DIRECT_TAILNET_PORT} is served by something else` }
      return
    }
    if (holder !== "ours") {
      const set = await this.#run(["serve", "--bg", `--https=${DIRECT_TAILNET_PORT}`, `http://127.0.0.1:${loopbackPort}`])
      if (set.code !== 0) {
        this.#tailnet = { name: found.name, set: false, reached: false, why: `tailscale serve refused (${set.code})` }
        return
      }
      await this.#keepPorts({ ...this.#ports, served: loopbackPort })
    }
    // Said only once it reaches this host: Serve's word that it's set isn't that its name, certificate and port work.
    const reached = await this.#reachSelf(`wss://${found.name}:${DIRECT_TAILNET_PORT}`, identity.runtimeId)
    this.#tailnet = { name: found.name, set: true, reached, ...(!reached && { why: "not reached through Serve" }) }
  }

  async #reachSelf(origin: string, runtimeId: string): Promise<boolean> {
    const token = await this.#options.ownToken().catch(() => undefined)
    if (!token) return false
    const { WebSocket } = await this.#options.webSockets()
    return new Promise((resolve) => {
      const socket = new WebSocket(`${origin}/v1/runtimes/${encodeURIComponent(runtimeId)}/clients`, subprotocols(token), { handshakeTimeout: SELF_PROBE_MS })
      const done = (reached: boolean) => {
        clearTimeout(timer)
        socket.removeAllListeners()
        socket.on("error", () => undefined)
        socket.terminate()
        resolve(reached)
      }
      const timer = setTimeout(() => done(false), SELF_PROBE_MS)
      socket.on("open", () => socket.send(PING))
      socket.on("message", (data) => done(String(data) === PONG))
      socket.on("error", () => done(false))
      socket.on("close", () => done(false))
    })
  }

  /** Listens on `address`, on `port` where it's free, else on a new one; undefined when the address can't be bound. */
  async #listen(server: HttpServer | HttpsServer, address: string, port: number | undefined): Promise<number | undefined> {
    for (const tried of [port ?? randomInt(49_152, 65_535), randomInt(49_152, 65_535), 0]) {
      const bound = await new Promise<boolean>((resolve) => {
        const failed = () => resolve(false)
        server.once("error", failed)
        server.listen(tried, address, () => {
          server.off("error", failed)
          resolve(true)
        })
      })
      if (bound) {
        server.on("error", (error) => hostWarn("direct", "a direct listener failed", { address, error: error.message }))
        return portOf(server)
      }
    }
    hostWarn("direct", "a direct listener couldn't bind its address", { address })
    return undefined
  }

  #run: TailscaleRun = (args) => (this.#options.tailscale ?? (this.#tailscale ??= tailscaleCli()))(args)
  #tailscale: TailscaleRun | undefined

  async #certificate(runtimeId: string): Promise<DirectCertificate> {
    const file = join(this.#folder(), "certificate.json")
    const kept = await readFile(file, "utf8").then((text) => KeptCertificateSchema.parse(JSON.parse(text)), () => undefined)
    if (kept && directCertificateCurrent(kept)) return kept
    const made = makeDirectCertificate(runtimeId)
    await this.#write(file, JSON.stringify(made))
    hostLog("direct", "made the local network's certificate", { notAfter: new Date(made.notAfter).toISOString() })
    return made
  }

  async #readPorts(): Promise<Ports> {
    return readFile(join(this.#folder(), "ports.json"), "utf8").then((text) => PortsSchema.parse(JSON.parse(text)), () => ({}))
  }

  async #keepPorts(ports: Ports): Promise<void> {
    this.#ports = ports
    await this.#write(join(this.#folder(), "ports.json"), JSON.stringify(ports))
  }

  async #write(file: string, text: string): Promise<void> {
    await mkdir(this.#folder(), { recursive: true, mode: 0o700 })
    await writeFileAtomically(file, text, { mode: 0o600 })
  }

  #folder(): string {
    return join(this.#options.dataRoot, "direct")
  }

  #said() {
    return { lan: [...this.#lan.keys()].join(",") || "none", lanPort: this.#ports.lan ?? 0, tailnet: this.#tailnet?.reached ? this.#tailnet.name : `off (${this.#tailnet?.why ?? "not checked"})` }
  }
}

function portOf(server: HttpServer | HttpsServer | undefined): number | undefined {
  if (!server?.listening) return undefined
  // SAFETY: a server listening on a TCP port answers `address()` with its AddressInfo, never a pipe's name or null.
  return (server.address() as AddressInfo).port
}
