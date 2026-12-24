import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { performance } from "node:perf_hooks"
import { zstdDecompressSync } from "node:zlib"
import { z } from "zod"
import { decodeChunkPack, decodeRecordPush, RecordBundleSchema, type RecordBundle, type RecordPushAnswer } from "@mako/protocol/records"

/**
 * The account's records routes for each device's two forms (the originals and the reading copies), in memory: chunks
 * by hash and each bundle taken, kept apart per device as the account keeps them. The sync benches
 * (`bench-sync-pipeline.ts`, `bench-syncd-loop.ts`) point a real sync daemon's links at it. A mark (`mk<n>x`) in a
 * chunk's bytes counts as in the account once a bundle names the chunk; with `marks: false` it doesn't read the chunks,
 * so a process that also relays links (the scorecard's fake cloud) isn't held by a large upload.
 */
export class RecordsStandIn {
  /** Each device's chunks by hash, keyed `device\nhash`, with the marks each carries. */
  readonly #chunks = new Map<string, number[]>()
  /** When each mark was first named by a bundle the stand-in took, by form. */
  readonly arrived = { originals: new Map<number, number>(), copies: new Map<number, number>() }
  /** What each device's pushes sent, by device id. */
  readonly devices = new Map<string, Tally>()
  readonly calls: Record<string, number> = {}
  /** Each session's units and their newest version, keyed `device\nform\nnativeId`. */
  readonly holdings = new Map<string, Record<string, number>>()
  /** Each session's harness, keyed `device\nnativeId`, as its bundles named it. */
  readonly harnesses = new Map<string, string>()
  /** Versions sent again that the stand-in already held: an upload taken twice. */
  duplicates = 0
  /** How long its answers held the event loop, from a request's body arriving to its answer: in all, and the longest one. */
  readonly busy = { ms: 0, longestMs: 0 }
  server: Server | undefined

  readonly #marks: boolean

  /** `port` 0 listens on any free port; `gatewayMs` holds each upload's answer that long, as a busy account does. */
  constructor(private port: number, private readonly gatewayMs = 0, options: { marks?: boolean } = {}) {
    this.#marks = options.marks ?? true
  }

  /** Bytes sent to each form, every device's together. */
  get sent(): Tally["sent"] {
    return this.#total("sent")
  }

  /** Bundles taken, by form, every device's together: how many times each form of a session was pushed. */
  get pushes(): Tally["pushes"] {
    return this.#total("pushes")
  }

  async start(): Promise<void> {
    this.server = createServer((request, response) => this.serve(request, response))
    await new Promise<void>((done) => this.server?.listen(this.port, "127.0.0.1", done))
    this.port = z.object({ port: z.number() }).parse(this.server.address()).port
  }

  /** Answers one request to a records route (`…/originals/…` or `…/records/…`), for a server of its own or a fake cloud's. */
  serve(request: IncomingMessage, response: ServerResponse): void {
    void this.#answer(request).then(
      ({ status, body }) => {
        response.writeHead(status, { "content-type": "application/json" })
        response.end(JSON.stringify(body))
      },
      (error: Error) => {
        response.writeHead(500, { "content-type": "application/json" })
        response.end(JSON.stringify({ title: error.message }))
      }
    )
  }

  /** The links a daemon is given (`syncOriginals`, `syncCopies`) for this stand-in, as device `device`. */
  links(device = "d-bench") {
    const base = (form: string) => `http://127.0.0.1:${this.port}/v1/devices/${device}/${form}`
    return {
      originals: { id: base("originals"), base: base("originals"), authorization: "Bearer bench" },
      copies: { id: base("records"), base: base("records"), authorization: "Bearer bench" },
    }
  }

  /** How many units of a session device `device` holds in `form`. */
  units(form: Form, nativeId: string, device = "d-bench"): number {
    return Object.keys(this.holdings.get(`${device}\n${form}\n${nativeId}`) ?? {}).length
  }

  /** Device `device`'s tally, made on its first request. */
  tally(device: string): Tally {
    const had = this.devices.get(device)
    if (had) return had
    const made: Tally = { sent: { originals: 0, copies: 0 }, pushes: { originals: 0, copies: 0 }, resent: { chunks: 0, bytes: 0 } }
    this.devices.set(device, made)
    return made
  }

  #total<Part extends "sent" | "pushes">(part: Part): Tally[Part] {
    const total = { originals: 0, copies: 0 }
    for (const tally of this.devices.values()) {
      total.originals += tally[part].originals
      total.copies += tally[part].copies
    }
    return total
  }

  async #answer(request: IncomingMessage): Promise<Reply> {
    const url = new URL(request.url ?? "/", "http://stand.in")
    const form: Form = url.pathname.includes("/originals") ? "originals" : "copies"
    const device = /\/devices\/([^/]+)\//.exec(url.pathname)?.[1] ?? "d-bench"
    const route = url.pathname.replace(/^.*\/(originals|records)/, "")
    const body = await new Promise<Buffer>((done) => {
      const parts: Buffer[] = []
      request.on("data", (part: Buffer) => parts.push(part))
      request.on("end", () => done(Buffer.concat(parts)))
    })
    const key = `${request.method} ${route.split("?")[0]}`
    this.calls[key] = (this.calls[key] ?? 0) + 1
    this.tally(device).sent[form] += body.length
    // A gateway that takes its time over what's uploaded, as the account's did: the client holds each pack until it answers.
    if (this.gatewayMs && (key === "PUT /chunks" || key === "POST /sessions/with-chunks")) await delay(this.gatewayMs)
    const began = performance.now()
    try {
      return this.#reply({ device, form }, key, url, body)
    } finally {
      const held = performance.now() - began
      this.busy.ms += held
      this.busy.longestMs = Math.max(this.busy.longestMs, held)
    }
  }

  #reply(at: Place, key: string, url: URL, body: Buffer): Reply {
    const holds = (hash: string) => this.#chunks.has(`${at.device}\n${hash}`)
    if (key === "POST /chunks/missing") {
      const { hashes } = z.object({ hashes: z.array(z.string()) }).parse(JSON.parse(body.toString()))
      return { status: 200, body: { missing: hashes.filter((hash) => !holds(hash)) } }
    }
    if (key === "PUT /chunks") {
      const pack = decodeChunkPack(body)
      for (const chunk of pack) this.#keep(at.device, chunk)
      return { status: 200, body: { taken: pack.length } }
    }
    if (key === "POST /sessions/with-chunks") {
      const { bundle, pack } = decodeRecordPush(body)
      for (const chunk of decodeChunkPack(pack)) this.#keep(at.device, chunk)
      const missing = bundle.units.flatMap((unit) => unit.versions.flatMap((version) => hashesOf(version.chunks))).filter((hash) => !holds(hash))
      if (missing.length) return { status: 409, body: { missing } }
      return { status: 200, body: this.#take(at, bundle) }
    }
    if (key === "POST /sessions") return { status: 200, body: this.#take(at, RecordBundleSchema.parse(JSON.parse(body.toString()))) }
    const prefix = `${at.device}\n${at.form}\n`
    if (key === "GET /sessions/holdings") return { status: 200, body: { holdings: this.holdings.get(`${prefix}${url.searchParams.get("nativeId")}`) ?? {}, next: null } }
    if (key === "GET /sessions") {
      const sessions = [...this.holdings].filter(([held]) => held.startsWith(prefix)).map(([held, units]) => {
        const nativeId = held.slice(prefix.length)
        return { harness: this.harnesses.get(`${at.device}\n${nativeId}`) ?? "codex", nativeId, units: Object.keys(units).length, versions: Object.values(units).reduce((total, head) => total + head + 1, 0), through: 0 }
      })
      return { status: 200, body: { sessions } }
    }
    return { status: 404, body: { title: `No ${key}` } }
  }

  #keep(device: string, chunk: { hash: string; codec: number; body: Uint8Array }): void {
    const key = `${device}\n${chunk.hash}`
    if (this.#chunks.has(key)) {
      const { resent } = this.tally(device)
      resent.chunks += 1
      resent.bytes += chunk.body.length
      return
    }
    this.#chunks.set(key, this.#marks ? marksIn(chunk) : [])
  }

  #take(at: Place, bundle: RecordBundle): RecordPushAnswer {
    const now = performance.now()
    this.tally(at.device).pushes[at.form] += 1
    const session = `${at.device}\n${at.form}\n${bundle.nativeId}`
    const held = this.holdings.get(session) ?? {}
    this.harnesses.set(`${at.device}\n${bundle.nativeId}`, bundle.harness)
    let versions = 0
    for (const unit of bundle.units)
      for (const version of unit.versions) {
        versions += 1
        if ((held[unit.key] ?? -1) >= version.seq) this.duplicates += 1
        held[unit.key] = Math.max(held[unit.key] ?? -1, version.seq)
        for (const hash of hashesOf(version.chunks)) for (const mark of this.#chunks.get(`${at.device}\n${hash}`) ?? []) if (!this.arrived[at.form].has(mark)) this.arrived[at.form].set(mark, now)
      }
    this.holdings.set(session, held)
    return { ok: true, versions, held: 0, through: versions }
  }
}

type Form = "originals" | "copies"
/** A records route's answer: its status and JSON body. */
type Reply = { status: number; body: unknown }
/** Where a request goes: whose records, and which form. */
type Place = { device: string; form: Form }
/** What one device's pushes sent: bytes and bundles by form, and chunks carried that it held already. */
export type Tally = { sent: Record<Form, number>; pushes: Record<Form, number>; resent: { chunks: number; bytes: number } }

/** The marks (`mk<n>x`) in a chunk's bytes. */
const marksIn = (chunk: { codec: number; body: Uint8Array }) => {
  const plain = chunk.codec === 1 ? zstdDecompressSync(chunk.body) : Buffer.from(chunk.body)
  return [...plain.toString("latin1").matchAll(/mk(\d+)x/g)].map((match) => Number(match[1]))
}

const hashesOf = (chunks: string) => chunks.match(/.{64}/g) ?? []
const delay = (ms: number) => new Promise((done) => setTimeout(done, ms))
