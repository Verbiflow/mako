import { withoutAccounts } from "./lib/account-variables.mjs"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { connect, createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { duplexPair } from "node:stream"
import { parseArgs } from "node:util"
import { z } from "zod"
import { LIVE_FORM, NothingArrivedError, PROBE_ANSWER_MS, SILENT_WHILE_WORKING_MS, StreamCursor, clientSessionOverSockets, followAgainInMs, readingLiveForm, sessionStream, threadStream, type Actor, type Subscription } from "@mako/protocol"
import { accountStream } from "@mako/protocol/account-events"
import { holdHostLease } from "@mako/host/base/host-idle"
import { gatewayHostCalls } from "@mako/host/contracts/gateway-host-calls"
import type { RuntimePacket } from "@mako/host/contracts/runtime"
import { LIVE_FRAME_MS } from "@mako/host/contracts/live-conversations"
import { readEventLine } from "@mako/host/contracts/runtime-value"
import { invokeRuntime, runtimeInfo, subscribeRuntime } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { MachineRuntime } from "@mako/host/usage/machine-runtime"
import { STREAM_FRAME_MAX_MS, StreamFrames, type StreamClock } from "../src/lib/stream-frames.ts"
import { Gateway } from "../src/web-client/gateway.ts"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { removeScratch } from "./lib/scratch-processes.mjs"
import { fakeCloud, helperCloud, type BenchCloud } from "./lib/sync-bench-cloud.ts"
import { failures, type Check } from "./lib/sync-bench-judge.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * How long one device takes to see what another does, on the real code: `npm run bench:sync-latency`.
 *
 * Two screenless hosts of this checkout sign in to one account: Mac A runs a sealed Codex against the stand-in model,
 * paced to a word every 20 ms (about 50 tokens a second), each word unique (`t<turn>w<n>`) so its first arrival
 * anywhere is found by its text; Mac B opens A's conversation as a window does. A phone is played at the protocol level
 * through the web client's own `Gateway`, following A's conversation and the account's list as the web client does. A
 * cloud Thread's machine runtime (the real `MachineRuntime`, in this process) is fed A's live batches as they happen,
 * and three clients watch its Thread from its head. Each device reaches the cloud through a link of its own that the
 * bench can stall (nothing moves, nothing closes) or cut. One clock, this process's, times every hop.
 *
 * Without `--cloud` the cloud is the protocol's fake gateway, in this process (`lib/sync-bench-cloud.ts`): the hosts'
 * own hops, needing nothing private. With `--cloud <url>` it is that gateway, and a helper on this process's stdin
 * and stdout plays the person there (`helperCloud`); the gateway's own repository has one for a local gateway.
 *
 * Each device's window is also played: its live arrivals go through the window's own `StreamFrames`, so the report
 * says when each word was painted there (`paint`), the batching and the paint's frame included, which per-hop `live`
 * leaves out.
 *
 * It prints one JSON report to stdout (progress goes to stderr) and checks it against the budgets below, so a busy
 * machine can't fail it and a real regression still does. A count (words missed, whole snapshots read, batches past
 * one a paint frame, bytes a token at the plan's cadence) doesn't depend on the machine's speed and fails at once. A
 * time (and a change a device never showed, which may be over before it's heard) is read where a runner's noise can't
 * move it: past the owner's own showing, so the harness's own time is left out, and at the median, which a stall of a
 * few samples doesn't move. One over its limit
 * is measured again in a second run, and the bench fails unless that run meets every budget, whole, counts included
 * (`failures`): the regressions these guard (a report waiting for a tick, a hop held for a frame, a reconnect waiting
 * a second) are in every run. `--once` skips the second run; past a budget it exits 1, unless `--report-only`. A run
 * that fails to finish exits 2 either way. Every check goes to the job's summary (`GITHUB_STEP_SUMMARY`).
 *
 * The hosts reach each other through the gateway alone unless `--direct`: then each listens on loopback as on a local
 * network (`MAKO_DIRECT_ADDRESSES`), B reaches A directly, and the report says what A's direct listener carried.
 *
 *   npm run bench:sync-latency [-- --report-only] [--once] [--direct] [--out <file>] [--quiet] [--trace <file>] [--messages <file>]
 *   npm run bench:sync-latency -- --cloud <url> [--presence]   with a helper on stdin and stdout
 */
const { values } = parseArgs({
  options: {
    cloud: { type: "string" },
    out: { type: "string" },
    trace: { type: "string" },
    messages: { type: "string" },
    "report-only": { type: "boolean", default: false },
    once: { type: "boolean", default: false },
    quiet: { type: "boolean", default: false },
    "quiet-wait": { type: "string", default: "150" },
    presence: { type: "boolean", default: false },
    pace: { type: "string", default: "20" },
    words: { type: "string", default: "150" },
    turns: { type: "string", default: "5" },
    sends: { type: "string", default: "6" },
    keep: { type: "boolean", default: false },
    direct: { type: "boolean", default: false },
  },
})
const DirectReadingSchema = z.object({ lan: z.array(z.string()), server: z.object({ accepted: z.number(), refused: z.number(), calls: z.number(), watched: z.number(), watching: z.number(), updates: z.number() }).optional() })
const PACE = Number(values.pace)
/** Messages sent one at a time from each of the phone and B (`sent` in the report). */
const SENDS = Number(values.sends)
const WORDS = Number(values.words)
const TURNS = Number(values.turns)
const QUIET_WAIT_MS = Number(values["quiet-wait"]) * 1000

/**
 * The plan's targets, as this bench measures them. Live content: each hop past the owner's own emission, to the
 * device's host or page. Status: from the change on the owner to each device. Both are judged at the median, with the
 * p95 reported. Reconnect: every word, current within a second of the link returning, without a whole snapshot, and a
 * stalled link noticed within five seconds: the protocol's silence and probe say so by design, and each stall lasts
 * `STALL_MS`, so one that isn't noticed while it lasts is a link that no longer probes. Quiet: a clean drop said
 * within 35 s, a silent one within 90 s, a quit at once. Cost: at most a message every two tokens and 150 bytes a
 * token on each hop, which the host meets by sending a stream at most once a paint frame (`LIVE_FRAME_MS`): so each
 * hop carries at most a batch a frame, and its bytes are counted as if every batch carried two tokens, whatever the
 * runner's pace put in them. The harness's record of the conversation, read after a turn, is a page a turn at most. A gateway on another computer adds its network to live and status.
 */
const BUDGETS = {
  local: { liveHopMs: 10, statusMs: 300 },
  remote: { liveHopMs: 50, statusMs: 500 },
  reconnect: { currentMs: 1_000, wordsMissed: 0, rereads: 0, stallNoticedMs: 5_000 },
  quiet: { killMs: 35_000, freezeMs: 90_000, quitMs: 2_000 },
  cost: { messagesPerToken: 0.5, bytesPerToken: 150 },
} as const
/** How long each stall lasts: the protocol notices one within `SILENT_WHILE_WORKING_MS` and `PROBE_ANSWER_MS`, 4.5 s. */
const STALL_MS = 8_000
/**
 * The batches a steady turn may carry besides one a frame of its words: its request's progress, its session's status,
 * usage and bindings, ten or so. A stream sent a batch every 40 ms rather than every frame is 16 a turn more.
 */
const TURN_BATCHES = 20
/** A device is current once it shows every word the owner emitted more than this long ago. */
const CURRENT_LAG_MS = 50
/**
 * And keeps up for this long of the answer after (or to the turn's end): current is where it keeps up again, not after
 * the last word anywhere in the turn that came a little late. A long answer streams for seconds after a link is back,
 * and a batch now and then comes 55 to 140 ms late on a quiet link too (the live hops' max); counted as staleness, one
 * such batch 10 s on said a device caught up in 200 ms was current only after 10 s.
 */
const CURRENT_HOLD_MS = 500
/** How much earlier than the owner's own packet another device's may come (both leave the owner's host at once). */
const EARLY_MS = 20

const progress = (line: string) => process.stderr.write(`${line}\n`)
/** Every status, error and failure a snapshot's JSON holds, its launch's own record left out: what a failed start or send says of itself. */
const failuresIn = (snapshot: string): string[] =>
  [...snapshot.matchAll(/"(status|error|failure|why|reason|message)":("(?:[^"\\]|\\.)*"|[a-z]+)/g)].map(([, key, value]) => `${key} = ${value!.slice(0, 400)}`)
const now = () => performance.now()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(what: string, check: () => boolean, ms = 30_000): Promise<number> {
  for (const deadline = now() + ms; now() < deadline; await sleep(5)) if (check()) return now()
  throw new Error(`timed out: ${what}`)
}

/* ---------------------------------------------------------- what was seen, and when */

/** One thing a device did, for `--trace`: `detail` is a route, a state or an error; `deviceId` and `since` a quiet device. */
type Note = { t: number; src: string; kind: string; detail?: string; deviceId?: string; since?: string | null; n?: number }
const notes: Note[] = []
const note = (src: string, kind: string, data: Omit<Note, "t" | "src" | "kind"> = {}) => void notes.push({ t: Math.round(now() * 100) / 100, src, kind, ...data })

/** Which part of the run it is: live content and cost are read from the steady turns only. */
type Phase = "setup" | "first" | "steady" | "approval" | "concurrent" | "sends" | "title" | "disturb" | "archive" | "quiet"
let phase: Phase = "setup"

const TOKEN = /\b(t\d+w\d+)\b/g
/** A sent message's own mark (`m<n>q`), in its text: when each device first showed the message itself. */
const MARK = /\b(m\d+q)\b/g
/** By device: when each sent message's mark first reached it. */
const marked = new Map<string, Map<string, number>>()
/** When the model first heard each sent message: the harness's turn under way. */
const heardAt = new Map<string, number>()
const sentAt = new Map<string, number>()
/** By device: when each word first reached it live. */
const seen = new Map<string, Map<string, number>>()
/** By device: each live arrival that brought new words, in order, for when its window would paint them (`paintedOn`). */
const arrivals = new Map<string, Array<{ t: number; words: string[] }>>()
/** By device: when each word it missed live was read again by a snapshot. */
const reread = new Map<string, Map<string, number>>()
const rereads: Array<{ device: string; t: number; why: string }> = []
function scan(into: Map<string, Map<string, number>>, device: string, text: string, at = now()): number {
  let map = into.get(device)
  if (!map) into.set(device, (map = new Map()))
  const fresh: string[] = []
  for (const match of text.matchAll(TOKEN))
    if (!map.has(match[1]!)) {
      map.set(match[1]!, at)
      fresh.push(match[1]!)
    }
  if (into === seen) {
    let marks = marked.get(device)
    if (!marks) marked.set(device, (marks = new Map()))
    for (const match of text.matchAll(MARK)) if (!marks.has(match[1]!)) marks.set(match[1]!, at)
  }
  if (into !== seen || !fresh.length) return fresh.length
  let list = arrivals.get(device)
  if (!list) arrivals.set(device, (list = []))
  list.push({ t: at, words: fresh })
  return fresh.length
}

/**
 * When a device's window paints each word it heard live: its arrivals, in order, through the window's own
 * `StreamFrames` (one per answer, as the transcript has one per message), on a clock that is the arrivals' own. What
 * the person reading that device sees, short of the paint's own cost: a word waits for its batch, then for its paint.
 */
function paintedOn(device: string): Map<string, number> {
  const painted = new Map<string, number>()
  const turnOf = (word: string) => word.slice(0, word.indexOf("w"))
  const turns = Map.groupBy(arrivals.get(device) ?? [], (arrival) => turnOf(arrival.words[0]!))
  for (const answer of turns.values()) {
    let clockAt = answer[0]!.t
    const timers: Array<{ at: number; run: () => void; live: boolean }> = []
    const clock: StreamClock = {
      now: () => clockAt,
      schedule: (run, ms) => {
        const timer = { at: clockAt + ms, run, live: true }
        timers.push(timer)
        return () => void (timer.live = false)
      },
    }
    const runUntil = (to: number) => {
      for (;;) {
        const due = timers.filter((timer) => timer.live && timer.at <= to).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        clockAt = due.at
        due.live = false
        due.run()
      }
      clockAt = to
    }
    let waiting: string[] = []
    let text = ""
    const frames = new StreamFrames(() => {
      for (const word of waiting) painted.set(word, clockAt)
      waiting = []
    }, clock)
    for (const arrival of answer) {
      runUntil(arrival.t)
      waiting.push(...arrival.words)
      text += `${arrival.words.join(" ")} `
      frames.next(text)
    }
    runUntil(answer.at(-1)!.t + STREAM_FRAME_MAX_MS)
  }
  return painted
}
const turnWords = (turn: number | string, count = WORDS) => Array.from({ length: count }, (_, index) => `t${turn}w${index + 1}`)
const saw = (device: string, word: string) => seen.get(device)?.has(word) ?? false

/**
 * Every message each hop carried during the steady turns, kept as it came and read (`partsOf`, `--messages`) only once
 * the run is over, so reading them never delays an arrival being timed.
 */
const carried = new Map<string, Array<{ line: string; payload: string }>>()
function carry(hop: string, line: string, payload = line) {
  if (phase !== "steady") return
  let held = carried.get(hop)
  if (!held) carried.set(hop, (held = []))
  held.push({ line, payload })
}

/** The parts of a batch's fields a report names; whatever else a batch says is its envelope (its ids and numbering). */
type Part = "route" | "stream" | "text" | "updates" | "requests" | "control" | "session" | "history" | "envelope"
const BATCH_PARTS = new Map<string, Part>([
  ["requests", "requests"], ["requestChanges", "requests"], ["requestPatches", "requests"],
  ["control", "control"], ["session", "session"], ["sessionChanges", "session"], ["sessionCleared", "session"], ["configCurrents", "session"],
  ["base", "history"], ["basePatch", "history"],
])
const UpdateSchema = z.object({ text: z.string().optional().catch(undefined), stream: z.json().optional() }).loose()
const PartsSchema = z.object({ batch: z.object({ updates: z.array(UpdateSchema).optional() }).catchall(z.json()).optional() }).loose()
/**
 * Where one message's bytes went: `route`, the line's header around its payload; `stream`, the frames its updates name;
 * `text`, what they stream; `updates`, the rest of them; `requests`, `control` and `session` as they changed; `history`,
 * the harness's own record of the conversation, read once a turn has ended; `envelope`, the rest of the batch. Each field is measured as it's written, its key and comma included.
 */
function partsOf(line: string, payload: string) {
  const parts = new Map<Part, number>([["route", line.length - payload.length]])
  const add = (part: Part, bytes: number) => void parts.set(part, (parts.get(part) ?? 0) + bytes)
  const batch = PartsSchema.safeParse(JSON.parse(payload)).data?.batch
  let measured = 0
  for (const [key, value] of Object.entries(batch ?? {})) {
    const bytes = JSON.stringify({ [key]: value }).length - 1
    measured += bytes
    add(key === "updates" ? "updates" : (BATCH_PARTS.get(key) ?? "envelope"), bytes)
  }
  for (const { text, stream } of batch?.updates ?? []) {
    const textBytes = text === undefined ? 0 : JSON.stringify(text).length
    const streamBytes = stream === undefined ? 0 : JSON.stringify({ stream }).length - 1
    add("text", textBytes)
    add("stream", streamBytes)
    add("updates", -textBytes - streamBytes)
  }
  add("envelope", payload.length - measured)
  return parts
}

/**
 * The bytes of each field of a batch that `partsOf` counts as its envelope, by its name, and the line's own wrapper
 * around the batch (`(wrapper)`: its type and the braces and commas between fields), so they add up to the envelope.
 */
function envelopeFieldsOf(payload: string): Map<string, number> {
  const fields = new Map<string, number>()
  const batch = PartsSchema.safeParse(JSON.parse(payload)).data?.batch
  let measured = 0
  for (const [key, value] of Object.entries(batch ?? {})) {
    const bytes = JSON.stringify({ [key]: value }).length - 1
    measured += bytes
    if (key !== "updates" && !BATCH_PARTS.has(key)) fields.set(key, bytes)
  }
  fields.set("(wrapper)", payload.length - measured)
  return fields
}

/** The history page a live line carries: whole (`base`), as what changed of it (`basePatch`), or none. */
function historyPageOf(payload: string): "whole" | "patch" | undefined {
  const batch = PartsSchema.safeParse(JSON.parse(payload)).data?.batch
  if (batch?.base !== undefined && batch.base !== null) return "whole"
  return batch?.basePatch !== undefined && batch.basePatch !== null ? "patch" : undefined
}

const PermissionSchema = z.object({ id: z.string(), options: z.array(z.object({ optionId: z.string(), kind: z.string().optional() }).loose()) }).loose()
type Permission = z.infer<typeof PermissionSchema>
/** What this bench reads of a live batch: its numbering, whether its history changed, its status and what it asks. */
const BatchSchema = z.object({
  epoch: z.union([z.string(), z.number()]).optional(),
  revision: z.number().optional(),
  historyChanged: z.boolean().optional(),
  sessionChanges: z.object({ status: z.string().optional() }).loose().optional(),
  permissions: z.array(PermissionSchema).optional(),
}).loose()
type Batch = z.infer<typeof BatchSchema>
/**
 * Made once, as every schema read per message here: a zod schema built for each one compiles anew each time, and on this
 * bench's own thread, which times every arrival, that held it 50 to 110 ms at a time, so a batch seemed late to every
 * device it reached at once (2026-11-15: 38 to 49 such stalls a run; none once made once).
 */
const BatchLineSchema = z.object({ batch: BatchSchema })
const batchOf = (payload: string): Batch => BatchLineSchema.safeParse(JSON.parse(payload)).data?.batch ?? {}

/**
 * A window's reading of a conversation's batches: a revision past the next one, or a notice that its history changed,
 * is read again as a snapshot (`applyLiveBatch` and `hydrateLive` in `src/state/live-recovery.ts`).
 */
function windowOf(device: string, snapshot: () => Promise<string>) {
  let last: { epoch: Batch["epoch"]; revision: number } | undefined
  let reading = false
  return (batch: Batch) => {
    const { revision } = batch
    if (revision === undefined) return
    const before = last
    const same = before !== undefined && before.epoch === batch.epoch ? before : undefined
    const gap = batch.historyChanged === true || (same !== undefined && revision > same.revision + 1)
    last = { epoch: batch.epoch, revision: Math.max(revision, same?.revision ?? 0) }
    if (!gap || reading) return
    reading = true
    rereads.push({ device, t: now(), why: batch.historyChanged === true ? "history changed" : "revision gap" })
    void snapshot()
      .then((text) => void scan(reread, device, text))
      .catch((error: Error) => note(device, "reread-failed", { detail: error.message }))
      .finally(() => (reading = false))
  }
}

/* ---------------------------------------------------------- links */

/** A device's link to the cloud: a TCP proxy that can stall it (nothing moves, nothing closes) or cut it (reset). */
/** One connection through a link: the device's end, the cloud's, and the WebSocket route it opened, if it opened one. */
type Pair = { a: Socket; b: Socket; path?: string; unpiped?: boolean }
function link(name: string, upstream: URL) {
  const pairs = new Set<Pair>()
  let frozen = false
  /** Each WebSocket the device opened through it, by its route, and when. */
  const upgrades: Array<{ t: number; path: string }> = []
  /** When each connection the device opened was accepted: while stalled, a new one is the device replacing a silent socket. */
  const accepts: number[] = []
  // Without Nagle's delay, as a WebSocket's own socket is (`ws` turns it off): the proxy isn't to hold a frame back.
  const server: Server = createServer({ noDelay: true }, (a) => {
    accepts.push(now())
    const b = connect({ port: Number(upstream.port || 80), host: upstream.hostname, noDelay: true })
    const pair: Pair = { a, b }
    pairs.add(pair)
    a.once("data", (chunk: Buffer) => {
      const head = chunk.toString("latin1", 0, Math.min(chunk.length, 4096))
      const path = /^GET (\S+) HTTP/.exec(head)?.[1]
      if (!path || !/^upgrade: websocket/im.test(head)) return
      pair.path = path
      upgrades.push({ t: now(), path })
      note(`link-${name}`, "upgrade", { detail: path })
    })
    a.pipe(b)
    b.pipe(a)
    if (frozen) {
      a.pause()
      b.pause()
    }
    const end = () => {
      pairs.delete(pair)
      a.destroy()
      b.destroy()
    }
    a.on("error", end).on("close", end)
    b.on("error", end).on("close", end)
  })
  return {
    name,
    upgrades,
    accepts,
    /** The routes of the WebSockets open through it now. */
    open: () => new Set([...pairs].flatMap((pair) => (pair.path ? [pair.path] : []))),
    listen: () => new Promise<string>((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`))),
    freeze() {
      frozen = true
      for (const pair of pairs) {
        pair.a.unpipe(pair.b)
        pair.b.unpipe(pair.a)
        pair.a.pause()
        pair.b.pause()
        pair.unpiped = true
      }
    },
    thaw() {
      frozen = false
      for (const pair of pairs) {
        // A connection opened during the stall was piped as it opened, and only held: piped twice, its bytes would go twice.
        if (pair.unpiped) {
          pair.a.pipe(pair.b)
          pair.b.pipe(pair.a)
          delete pair.unpiped
        }
        pair.a.resume()
        pair.b.resume()
      }
    },
    cut() {
      // The link comes back working: whatever opens next passes.
      frozen = false
      for (const { a, b } of pairs) {
        a.resetAndDestroy()
        b.resetAndDestroy()
      }
      pairs.clear()
    },
    close() {
      for (const { a, b } of pairs) {
        a.destroy()
        b.destroy()
      }
      server.close()
    },
  }
}
type Link = ReturnType<typeof link>

/* ---------------------------------------------------------- judging */

const CheckSchema = z.object({ name: z.string(), kind: z.enum(["count", "time"]), value: z.number().nullable(), limit: z.number(), ok: z.boolean() })
/** This bench again, in a process of its own on the same settings, judged alone: what it measured, or why it didn't finish. */
async function secondRun(): Promise<{ checks: Check[] } | { error: string }> {
  const out = join(tmpdir(), `mako-sync-bench-again-${randomUUID()}.json`)
  const args = ["--once", "--report-only", "--out", out, "--pace", values.pace, "--words", values.words, "--turns", values.turns, ...(values.direct ? ["--direct"] : [])]
  const env = { ...process.env }
  delete env.GITHUB_STEP_SUMMARY
  const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, ...args], { env, stdio: ["ignore", "ignore", "inherit"] })
  const code = await new Promise<number | null>((resolve) => child.once("exit", resolve))
  try {
    return { checks: z.object({ budgets: z.object({ checks: z.array(CheckSchema) }) }).parse(JSON.parse(readFileSync(out, "utf8"))).budgets.checks }
  } catch {
    return { error: `the second run exited ${code} without a judged report` }
  } finally {
    rmSync(out, { force: true })
  }
}

/** Every check, and what a second run measured of it, in the job's summary. */
function summarize(failed: Check[]) {
  if (!process.env.GITHUB_STEP_SUMMARY) return
  const shown = (value: number | null | undefined) => (value === undefined ? "" : value === null ? "none" : String(value))
  const lines = [
    `### bench:sync-latency: ${failed.length ? `over: ${failed.map((item) => item.name).join(", ")}` : "passed"}`,
    "",
    "A count fails in any run; a time over gets a second run, which must meet every budget.",
    "",
    "| check | kind | value | limit | second run |",
    "|---|---|---|---|---|",
    ...checks.map((item) => `| ${failed.includes(item) ? "**over** " : item.ok ? "" : "over once: "}${item.name} | ${item.kind} | ${shown(item.value)} | ${item.limit} | ${shown(item.again)} |`),
  ]
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`)
}

/* ---------------------------------------------------------- the run */

const cloud: BenchCloud = values.cloud ? helperCloud(values.cloud, values.presence) : await fakeCloud()
/** Links go through proxies only to a gateway reached over plain HTTP: a TLS gateway's would need the proxy to speak for it. */
const proxied = new URL(cloud.url).protocol === "http:"
const budgets = cloud.local ? BUDGETS.local : BUDGETS.remote
const root = mkdtempSync(join(tmpdir(), "mako-sync-bench-"))
const head = { version: 1, at: new Date().toISOString(), gateway: cloud.name, local: cloud.local, pace: PACE, words: WORDS, turns: TURNS, direct: values.direct }
/** The report as printed: the run's settings, then what it measured against the budgets, or why it stopped. */
let report = JSON.stringify(head, null, 2)
const checks: Check[] = []
/** What the run measured, once it finished. */
let judged: object | undefined
const skipped: Record<string, string> = {}
const started = now()

const DeltaSchema = z.object({ type: z.literal("response.output_text.delta"), delta: z.string() })
const AccountEventSchema = z.object({ type: z.string(), sessions: z.array(z.unknown()).optional(), deviceId: z.string().optional(), since: z.string().nullable().optional() }).loose()
const ListedRowsSchema = z.array(z.object({ conversation: z.string(), session: z.string(), state: z.string(), threadTitle: z.string().optional() }).loose())
const model = await scriptedModel({
  pace: PACE,
  sent: (event) => {
    // Only a text delta is read: a parse that fails builds its error, for every other event the model sends.
    const delta = event.type === "response.output_text.delta" ? DeltaSchema.safeParse(event).data?.delta : undefined
    if (delta !== undefined)
      for (const match of delta.matchAll(TOKEN)) if (!sentAt.has(match[1]!)) sentAt.set(match[1]!, now())
    if (event.type === "response.completed") note("model", "completed")
  },
  /** Each request's latest `BENCH-<tag>` says what to stream: `T<n>` a paced answer, `ASK<n>` a command needing approval first. */
  reply: (heard): ScriptedReply | undefined => {
    for (const match of heard.matchAll(MARK)) if (!heardAt.has(match[1]!)) heardAt.set(match[1]!, now())
    const last = [...heard.matchAll(/BENCH-(T\d+|ASK\d+)/g)].at(-1)
    if (!last) return { text: "Done." }
    const tag = last[1]!
    if (tag.startsWith("T")) return { text: turnWords(tag.slice(1)).join(" ") }
    const id = `call_${tag.toLowerCase()}`
    if (heard.slice(last.index).includes(id)) return { text: turnWords(`${tag.slice(3)}9`, 20).join(" ") }
    return { text: "Running it.", call: { id, name: "exec_command", arguments: { cmd: "echo bench" } } }
  },
})

const electron = z.string().parse(createRequire(import.meta.url)("electron"))
const AccountSchema = z.object({
  state: z.object({ status: z.string(), url: z.string().optional(), device: z.object({ id: z.string() }).loose().optional(), account: z.object({ entitlements: z.array(z.string()) }).loose().optional() }).loose(),
}).loose()
type Host = { name: string; socket: string; client: string; deviceId: string; process: ChildProcess; alive: boolean; release: () => Promise<void>; call: (channel: string, args: unknown[]) => ReturnType<typeof invokeRuntime>; link: Link | undefined; api: string; log: string }

async function startHost(name: string): Promise<Host> {
  const home = join(root, name, "home")
  const dataRoot = join(home, "Library", "Application Support", "mako-sync-bench", "profile")
  await mkdir(join(home, ".mako"), { recursive: true })
  await writeFile(join(home, ".mako", "syncd-login-optout"), "")
  await mkdir(join(dataRoot, "cloud"), { recursive: true, mode: 0o700 })
  await writeFile(join(dataRoot, "cloud", "sign-ins.json"), JSON.stringify({ version: 2, sharing: false, accessOnly: true, inStep: {} }), { mode: 0o600 })
  await mkdir(join(home, ".codex"), { recursive: true })
  await writeFile(join(home, ".codex", "config.toml"), `openai_base_url = "${model.url}/v1"\nchatgpt_base_url = "${model.url}/backend-api"\n\n[features]\nplugins = false\n`)
  await writeFile(join(home, ".codex", "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "mako-sync-bench" }), { mode: 0o600 })
  const api = join(home, "projects", "api")
  await mkdir(join(api, ".git"), { recursive: true })
  const own = proxied ? link(name, new URL(cloud.url)) : undefined
  const reach = own ? await own.listen() : cloud.url
  const { socket } = runtimeLocation(dataRoot)
  const env: NodeJS.ProcessEnv = { ...withoutAccounts(process.env), HOME: home, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket, MAKO_CLOUD_URL: reach, MAKO_SCREENLESS: "1", CODEX_HOME: join(home, ".codex"), MAKO_DIRECT_ROUTES: values.direct ? "1" : "0", ...(values.direct && { MAKO_DIRECT_ADDRESSES: "127.0.0.1" }) }
  // Codex's home is named, not left to HOME: the launch guard holds a Codex that may take another (Windows' profile).
  for (const variable of ["CLAUDE_CONFIG_DIR", "XDG_DATA_HOME", "OPENCODE_DB", "MAKO_THREAD_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL"]) delete env[variable]
  const command = hostCommand({ executable: electron, args: [process.cwd()], env })
  const child = spawn(command.executable, command.args, { env: command.env, stdio: "ignore" })
  process.once("exit", () => child.kill("SIGKILL"))
  for (const deadline = Date.now() + 90_000; !(await runtimeInfo(socket).catch(() => null)); await sleep(250))
    if (Date.now() > deadline) throw new Error(`host ${name} didn't start; its log is ${join(dataRoot, "logs", "host.log")}`)
  const release = await holdHostLease(runtimeLocation(dataRoot).directory)
  const client = randomUUID()
  const call = (channel: string, args: unknown[]) => invokeRuntime(socket, client, channel, args)
  await assertOwnHarnessStores(call, dataRoot)
  let account = AccountSchema.parse(await call("mako:cloud-sign-in", []))
  if (account.state.status === "signing-in") await cloud.signIn(z.string().parse(account.state.url))
  for (const deadline = Date.now() + 5 * 60_000; !(account.state.status === "signed-in" && account.state.account?.entitlements.includes("cloud")); await sleep(300)) {
    if (Date.now() > deadline) throw new Error(`host ${name} isn't signed in with the cloud: ${account.state.status}`)
    account = AccountSchema.parse(await call("mako:cloud-account", []))
  }
  const host: Host = { name, socket, client, deviceId: z.string().parse(account.state.device?.id), process: child, alive: true, release, call, link: own, api, log: join(dataRoot, "logs", "host.log") }
  child.once("exit", () => (host.alive = false))
  return host
}

/** Statuses as a list says them, from what a batch says (`ListedState`). */
const listedOf = (status: string | undefined) => (status === "running" ? "working" : status === "ready" ? "idle" : status === "failed" ? "failed" : undefined)
type Change = { t: number; state: string; phase: Phase }
/** By device: each state it showed conversation C in, in order. */
const states = new Map<string, Change[]>()
function showed(device: string, state: string | undefined, at = now()) {
  if (!state) return
  const list = states.get(device) ?? []
  if (list.at(-1)?.state === state) return
  list.push({ t: at, state, phase })
  note(device, "state", { detail: state })
  states.set(device, list)
}
/** The other things a list says, by device: C listed for the first time, a title, C leaving the list. */
const listed = new Map<string, number>()
/** When each host first heard of C: on the owner, its own first sign of the new Thread. */
const firstBatch = new Map<string, number>()
const titled = new Map<string, Map<string, number>>()
const unlisted = new Map<string, number>()
let pendingTitle: string | undefined

/** Every packet a host's windows get, kept as what matters here: conversation C's batches and the list's changes. */
function watchHost(host: Host, conversation: () => string | undefined, window?: (batch: Batch) => void) {
  return subscribeRuntime(host.socket, host.client, (packet: RuntimePacket) => {
    const at = now()
    if (!("payload" in packet)) return
    const C = conversation()
    if (!C) return
    const mentions = packet.payload.includes(C)
    // Each title is new to this run, so the first packet that carries it is the device hearing of it, whatever it names.
    if (pendingTitle && packet.payload.includes(pendingTitle) && !titled.get(host.name)?.has(pendingTitle)) titled.set(host.name, (titled.get(host.name) ?? new Map()).set(pendingTitle, at))
    if (packet.type === "live-batch") {
      if (packet.conversation !== C) return
      if (!firstBatch.has(host.name)) firstBatch.set(host.name, at)
      scan(seen, host.name, packet.payload, at)
      carry(host.name, packet.payload)
      const batch = batchOf(packet.payload)
      const permission = batch.permissions?.[0]
      showed(host.name, permission ? "waiting" : listedOf(batch.sessionChanges?.status), at)
      showedLive(host.name, listedOf(batch.sessionChanges?.status), at)
      window?.(batch)
      if (permission && host.name === "A") asked ??= permission
      return
    }
    if (!mentions) return
    if (packet.type === "live-listed" && !listed.has(host.name)) listed.set(host.name, at)
    if (packet.type === "live-unlisted" && !unlisted.has(host.name)) unlisted.set(host.name, at)
  }, () => note(host.name, "events-ended"), { live: LIVE_FORM })
}

const hosts: Host[] = []
const stops: Array<() => void> = []
let machine: MachineRuntime | undefined
let C: string | undefined
let following = true
let exitCode = 0
/** The first approval A asked for. */
let asked: Permission | undefined
const disturbances: Array<{ name: string; link: Link; turn: number; at: number; back: number; watchers: string[]; stall: boolean; open: Set<string>; ended?: boolean }> = []
/** By watching device: the state each live batch of C left it in, in order, for a turn's end that went missing. */
const liveStates = new Map<string, Array<{ t: number; state: string }>>()
function showedLive(device: string, state: string | undefined, at = now()) {
  if (!state) return
  const list = liveStates.get(device) ?? []
  if (list.at(-1)?.state !== state) list.push({ t: at, state })
  liveStates.set(device, list)
}
const quiet: Record<string, { ms: number | null; waitedMs: number }> = {}

try {
  await cloud.account()
  const A = await startHost("A")
  hosts.push(A)
  const B = await startHost("B")
  hosts.push(B)
  progress(`signed in: A ${A.deviceId}, B ${B.deviceId}`)

  /* -- the phone, through the web client's own gateway */
  const phoneLink = proxied ? link("phone", new URL(cloud.url)) : undefined
  const phone = new Gateway({ origin: phoneLink ? await phoneLink.listen() : cloud.url, connect: () => cloud.phone() })
  const { account, deviceId: phoneDevice } = await phone.connection()
  const actor: Actor = { kind: "client", client: "web", deviceId: phoneDevice }
  let session: string | undefined
  /** The phone follows the account's list before A starts anything, so a new Thread is timed from its first word there. */
  let listening!: () => void
  const phoneListening = new Promise<void>((resolve) => (listening = resolve))
  // The phone's list: read once, then followed after its number; a stream that ends is listed again (as `account-list.ts`).
  const Listing = z.object({ seq: z.number(), sessions: z.array(z.object({ conversation: z.string(), session: z.string(), state: z.string(), runsOn: z.object({ deviceId: z.string().optional() }).loose() }).loose()) }).loose()
  void (async () => {
    for (let round = 0; following; round++) {
      if (round) await sleep(500)
      const listing = Listing.safeParse(await phone.rest("GET", "/v1/sessions").catch(() => undefined)).data
      if (!listing) continue
      const row = C ? listing.sessions.find((item) => item.conversation === C) : undefined
      if (row) showed("phone", row.state)
      // A list read again after a dropped stream may be the first to name it.
      if (row && !listed.has("phone")) listed.set("phone", now())
      try {
        const stream = phone.session.subscribe({ stream: accountStream(account.id), after: listing.seq })
        listening()
        for (;;) {
          const frame = await stream.next()
          const at = now()
          const event = AccountEventSchema.parse(JSON.parse(frame.event.text))
          if (event.type === "device-quiet") note("phone", "device-quiet", { deviceId: event.deviceId, since: event.since })
          if (event.type === "sessions-unlisted" && session && event.sessions?.includes(session) && !unlisted.has("phone")) unlisted.set("phone", at)
          if (event.type !== "sessions-listed" || !C) continue
          const mine = ListedRowsSchema.parse(event.sessions).find((item) => item.conversation === C)
          if (!mine) continue
          session = mine.session
          if (!listed.has("phone")) listed.set("phone", at)
          showed("phone", mine.state, at)
          if (pendingTitle && mine.threadTitle === pendingTitle && !titled.get("phone")?.has(pendingTitle)) titled.set("phone", (titled.get("phone") ?? new Map()).set(pendingTitle, at))
        }
      } catch (error) {
        note("phone", "account-ended", { detail: error instanceof Error ? error.message : String(error) })
      }
    }
  })()

  /* -- 1. a new Thread and its first turn, started on A */
  C = randomUUID()
  const conversation = C
  const ownerRuntime = `d-${A.deviceId}`
  const phoneCalls = gatewayHostCalls(phone.session, { runtimeId: ownerRuntime, actor, history: true })
  /** A call from the phone, asked again under the same ID while its connection closes under it (`sendWithRepeats`). */
  const fromPhone = async (channel: string, args: unknown[]) => {
    const call = phoneCalls.call(channel, args)
    for (let attempt = 1; ; attempt++) {
      try {
        return await call(attempt)
      } catch (error) {
        if (attempt >= 8) throw error
        await sleep(250)
      }
    }
  }
  const snapshotOn = (host: Host) => async () => JSON.stringify(await host.call("mako:live-snapshot", [conversation]))
  stops.push(watchHost(A, () => C), watchHost(B, () => C, windowOf("B", snapshotOn(B))))
  await phoneListening
  phase = "first"
  const startedAt = now()
  await A.call("mako:live-start", ["codex", A.api, { conversationId: C, modeId: "access:ask", title: "Sync bench", initialRequest: { id: randomUUID(), text: "BENCH-T1 stream please", attachments: [] } }])
  await until("turn 1 on A", () => saw("A", `t1w${WORDS}`), 120_000)
  await until("the phone's row idle", () => states.get("phone")?.at(-1)?.state === "idle", 30_000).catch(() => note("bench", "phone-row-not-idle"))
  await sleep(2_000)

  /* -- 2. the phone and B open it, as their windows do */
  const phoneWindow = windowOf("phone", async () => String(await fromPhone("mako:live-snapshot", [conversation])))
  let phoneLive: Subscription | undefined
  /** Whether C is at work, as the phone last heard: while it is, a silent stream has its connection probed. */
  let phoneWorking = false
  // As `src/web-client/conversations.ts` follows a device's conversation: from what the gateway kept after the last
  // update heard, a skipped number asked for again at once, a snapshot only where the stream can't be picked up.
  const phoneStream = sessionStream(ownerRuntime, conversation)
  void (async () => {
    let failures = 0
    let gapsInRow = 0
    const cursor = new StreamCursor("live")
    for (let first = true; following; first = false) {
      try {
        const resumes = cursor.numbered
        phoneLive = phone.session.subscribe({ stream: phoneStream, after: cursor.resumeAfter() })
        if (!first && !resumes) {
          rereads.push({ device: "phone", t: now(), why: "followed again" })
          void fromPhone("mako:live-snapshot", [conversation]).then((text) => void scan(reread, "phone", String(text))).catch(() => undefined)
        }
        let gap = false
        while (!gap) {
          let frame
          try {
            frame = await phoneLive.next(phoneWorking ? SILENT_WHILE_WORKING_MS : undefined)
          } catch (error) {
            if (!(error instanceof NothingArrivedError)) throw error
            note("phone", "probe")
            phone.session.probe(phoneStream, PROBE_ANSWER_MS)
            continue
          }
          const verdict = cursor.heard({ seq: frame.seq, text: frame.event.text })
          if (verdict.kind === "notice" || verdict.kind === "duplicate") continue
          if (verdict.kind === "reread") {
            rereads.push({ device: "phone", t: now(), why: "past what the gateway kept" })
            void fromPhone("mako:live-snapshot", [conversation]).then((text) => void scan(reread, "phone", String(text))).catch(() => undefined)
            continue
          }
          if (verdict.kind === "gap") {
            note("phone", "gap")
            gap = true
            continue
          }
          const at = now()
          failures = 0
          gapsInRow = 0
          scan(seen, "phone", frame.event.text, at)
          const parts = readEventLine(frame.event.text)
          carry("phone", frame.event.text, parts?.payload)
          if (!parts) continue
          const batch = batchOf(parts.payload)
          const status = batch.sessionChanges?.status
          if (status !== undefined) phoneWorking = status === "running"
          showedLive("phone", listedOf(status), at)
          phoneWindow(batch)
        }
        if (++gapsInRow <= 3) continue
      } catch (error) {
        note("phone", "live-ended", { detail: error instanceof Error ? error.message : String(error) })
      }
      await sleep(followAgainInMs(failures++))
    }
  })()
  scan(reread, "phone", String(await fromPhone("mako:live-snapshot", [C])))
  scan(reread, "B", JSON.stringify(await B.call("mako:live-snapshot", [C])))
  await sleep(1_500)

  /* -- 3. a cloud Thread's machine runtime, fed A's batches */
  const place = await cloud.cloudThread()
  if (!place) skipped.cloud = "the gateway's helper made no cloud Thread"
  else {
    const [agentEnd, hostEnd] = duplexPair()
    agentEnd.resume()
    machine = new MachineRuntime({
      agent: hostEnd,
      invoke: async () => '{"ok":true}',
      version: "bench",
      build: "bench",
      dataRoot: join(root, "machine"),
      installSignIns: async () => [],
      openWorkspace: async () => {},
      prepareFolder: async () => {},
      prefetchStart: async () => undefined,
      prefetchSignedIn: async () => undefined,
      work: () => [],
      media: () => undefined,
      linked: async () => {},
      profileHost: false,
    })
    machine.start()
    agentEnd.write(`${JSON.stringify({ type: "link", gatewayUrl: place.gatewayUrl, runtimeId: place.runtimeId, credential: place.credential, machine: place.machine, generation: place.generation })}\n`)
    for (const name of ["cloud-1", "cloud-2", "cloud-3"]) {
      const watcher = clientSessionOverSockets(() => new WebSocket(readingLiveForm(place.watch)))
      const stream = watcher.subscribe({ stream: threadStream(place.threadId), after: Number.MAX_SAFE_INTEGER })
      void (async () => {
        for (;;) {
          const frame = await stream.next()
          const at = now()
          scan(seen, name, frame.event.text, at)
          carry("cloud", frame.event.text, readEventLine(frame.event.text)?.payload)
        }
      })().catch(() => undefined)
      stops.push(() => watcher.close())
    }
    // As the host hands its events to its machine runtime: each batch whole and in the compact form, read here from one
    // subscription of each form to A and paired by revision, with a sampled batch's trace named beside them.
    let tee = false
    const TeeSchema = z.object({ batch: z.object({ epoch: z.string().optional(), revision: z.number(), trace: z.string().optional() }).loose() })
    const halves = new Map<string, { whole?: string; compact?: string; trace?: string }>()
    const teeFrom = (form: "whole" | "compact") => (packet: RuntimePacket) => {
      if (!tee || !("payload" in packet) || packet.type !== "live-batch" || packet.conversation !== C) return
      const { batch } = TeeSchema.parse(JSON.parse(packet.payload))
      const key = `${batch.epoch}:${batch.revision}`
      const held = { ...halves.get(key), [form]: packet.payload, ...(batch.trace && { trace: batch.trace }) }
      if (held.whole === undefined || held.compact === undefined) return void halves.set(key, held)
      halves.delete(key)
      machine?.event(packet.channel, { type: packet.type, conversation: packet.conversation, ...(held.trace && { trace: held.trace }), payload: held.whole, ...(held.compact !== held.whole && { compact: held.compact }) })
    }
    stops.push(subscribeRuntime(A.socket, A.client, teeFrom("whole"), () => undefined))
    stops.push(subscribeRuntime(A.socket, A.client, teeFrom("compact"), () => undefined, { live: LIVE_FORM }))
    await sleep(3_000)
    tee = true
  }

  /* -- 4. steady turns started on A, watched everywhere */
  const turn = async (n: number, from: "A" | "phone" | "B" = "A", text = `BENCH-T${n} stream please`) => {
    note("bench", "turn", { n, detail: from })
    if (from === "A") await A.call("mako:live-prompt", [C, randomUUID(), text, []])
    else if (from === "B") await B.call("mako:live-prompt", [C, randomUUID(), text, []])
    else await fromPhone("mako:live-prompt", [C, randomUUID(), text, []])
  }
  phase = "steady"
  progress("steady turns")
  for (let n = 2; n < 2 + TURNS; n++) {
    await turn(n)
    await until(`turn ${n} on A`, () => saw("A", `t${n}w${WORDS}`), 120_000)
    await sleep(2_500)
  }

  /* -- 5. an approval: asked on A, answered from the phone */
  phase = "approval"
  await turn(30, "A", "BENCH-ASK30 run it")
  await until("an approval on A", () => asked !== undefined, 60_000)
  const permission = PermissionSchema.parse(asked)
  await sleep(1_500)
  const allow = permission.options.find((option) => option.kind === "allow_once") ?? permission.options[0]!
  await fromPhone("mako:live-permission", [C, permission.id, { kind: "choice", optionId: allow.optionId }])
  await until("the approved turn's answer on A", () => saw("A", "t309w20"), 60_000)
  await sleep(2_500)

  /* -- 6. two devices send at once: the phone and B */
  phase = "concurrent"
  await Promise.all([turn(40, "phone", "BENCH-T40 from the phone"), turn(41, "B", "BENCH-T41 from B")])
  await until("both sends answered on A", () => saw("A", `t40w${WORDS}`) && saw("A", `t41w${WORDS}`), 120_000)
  await sleep(2_500)

  /* -- 6b. messages sent one at a time from A itself, the phone and B: send to the owner's showing, its harness's turn, the reply */
  phase = "sends"
  progress("sends")
  const oneByOne: Array<{ from: "A" | "phone" | "B"; n: number; mark: string; at: number; acked: number }> = []
  for (let index = 0; index < SENDS; index++)
    for (const from of ["A", "phone", "B"] as const) {
      const n = 60 + oneByOne.length
      const mark = `m${n}q`
      const at = now()
      await turn(n, from, `BENCH-T${n} from ${from} ${mark}`)
      oneByOne.push({ from, n, mark, at, acked: now() })
      await until(`send ${n} answered on ${from}`, () => saw(from, `t${n}w${WORDS}`), 60_000)
      await sleep(1_000)
    }

  /* -- 7. the Thread renamed on A, three times */
  phase = "title"
  const thread = z.object({ thread: z.string() }).loose().parse((await phone.rest("GET", "/v1/sessions").then((answer) => Listing.parse(answer).sessions.find((item) => item.conversation === C)))).thread
  const titles: Array<{ title: string; at: number }> = []
  for (let n = 1; n <= 3; n++) {
    const title = `Sync bench ${n} ${randomUUID().slice(0, 6)}`
    pendingTitle = title
    await A.call("mako:thread-rename", [randomUUID(), thread, title])
    titles.push({ title, at: now() })
    await sleep(2_000)
  }
  pendingTitle = undefined

  /* -- 8. links that stall or drop mid-turn */
  phase = "disturb"
  if (!proxied || !A.link || !B.link || !phoneLink) skipped.reconnect = "a gateway over TLS is reached directly, with no link the bench can stall or cut"
  else {
    progress("disturbances")
    const disturb = async (name: string, n: number, target: Link, watchers: string[], how: { stallMs?: number; settleMs: number }) => {
      await turn(n)
      await until(`turn ${n} started on A`, () => saw("A", `t${n}w30`), 60_000)
      const at = now()
      const open = target.open()
      if (how.stallMs) {
        target.freeze()
        await sleep(how.stallMs)
        target.thaw()
      } else target.cut()
      disturbances.push({ name, link: target, turn: n, at, back: now(), watchers, stall: how.stallMs !== undefined, open })
      await until(`turn ${n} on A`, () => saw("A", `t${n}w${WORDS}`), 60_000)
      await sleep(how.settleMs)
    }
    await disturb("phone link cut", 50, phoneLink, ["phone"], { settleMs: 5_000 })
    await disturb(`B's link stalled ${STALL_MS / 1000} s`, 51, B.link, ["B"], { stallMs: STALL_MS, settleMs: 5_000 })
    await disturb("B's link cut", 52, B.link, ["B"], { settleMs: 8_000 })
    await disturb(`A's link stalled ${STALL_MS / 1000} s`, 53, A.link, ["phone", "B"], { stallMs: STALL_MS, settleMs: 5_000 })
    await disturb("A's link cut", 54, A.link, ["phone", "B"], { settleMs: 8_000 })
    // The owner's last batch lost: its link stalls as the turn ends, so the end goes into a socket that then drops.
    // Nothing comes after it to show a gap: only the owner sending again what its new link's gateway didn't relay.
    await turn(55)
    await until("turn 55 nearly done on A", () => saw("A", `t55w${WORDS - 10}`), 60_000)
    const open = A.link.open()
    const at = now()
    A.link.freeze()
    await until("turn 55 ended on A", () => saw("A", `t55w${WORDS}`) && liveStates.get("A")?.at(-1)?.state === "idle", 60_000)
    await sleep(300)
    A.link.cut()
    disturbances.push({ name: "A's last batch lost", link: A.link, turn: 55, at, back: now(), watchers: ["phone", "B"], stall: false, open, ended: true })
    await sleep(8_000)
  }

  /* -- 9. archived on A */
  phase = "archive"
  await A.call("mako:thread-archive", [{ id: randomUUID(), target: { kind: "live", id: C }, archived: true }])
  const archivedAt = now()
  await until("the archive on the phone", () => unlisted.has("phone"), 10_000).catch(() => note("bench", "archive-not-heard"))
  await sleep(1_000)

  /* -- 10. devices going away: how long until the phone says each is quiet */
  phase = "quiet"
  const quietOf = (deviceId: string, after: number) => notes.find((item) => item.kind === "device-quiet" && item.deviceId === deviceId && item.since !== null && item.t >= after)
  const awaitQuiet = async (name: string, host: Host, act: () => void) => {
    const at = now()
    act()
    const heard = await until(`${name}: the phone says ${host.name} is quiet`, () => quietOf(host.deviceId, at) !== undefined, QUIET_WAIT_MS).catch(() => undefined)
    quiet[name] = { ms: heard === undefined ? null : Math.round(heard - at), waitedMs: QUIET_WAIT_MS }
    progress(`quiet ${name}: ${quiet[name].ms ?? `not within ${QUIET_WAIT_MS} ms`}`)
  }
  if (!values.quiet) skipped.quiet = "not asked for (--quiet)"
  else if (!cloud.presence) skipped.quiet = "this gateway says no presence (the fake gateway keeps none)"
  else {
    progress("quiet devices")
    await awaitQuiet("freeze", B, () => B.process.kill("SIGSTOP"))
    B.process.kill("SIGCONT")
    await until("B back", () => notes.some((item) => item.kind === "device-quiet" && item.deviceId === B.deviceId && item.since === null), 60_000).catch(() => undefined)
    await awaitQuiet("quit", B, () => B.process.kill("SIGTERM"))
    await awaitQuiet("kill", A, () => A.process.kill("SIGKILL"))
  }
  following = false

  /* ---------------------------------------------------------- the report */

  const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]!
  const round = (value: number) => Math.round(value * 10) / 10
  const stats = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b)
    return sorted.length ? { n: sorted.length, p50: round(pct(sorted, 50)), p95: round(pct(sorted, 95)), max: round(sorted.at(-1)!) } : { n: 0, p50: null, p95: null, max: null }
  }
  const at = (device: string, word: string) => seen.get(device)?.get(word)
  const steady = Array.from({ length: TURNS }, (_, index) => turnWords(index + 2)).flat()
  const over = (device: string) => steady.flatMap((word) => {
    const there = at(device, word)
    const owner = at("A", word)
    return there === undefined || owner === undefined ? [] : [there - owner]
  })
  const live = {
    owner: stats(steady.flatMap((word) => (at("A", word) === undefined || !sentAt.has(word) ? [] : [at("A", word)! - sentAt.get(word)!]))),
    phone: stats(over("phone")),
    secondMac: stats(over("B")),
    cloud: place ? stats(["cloud-1", "cloud-2", "cloud-3"].flatMap(over)) : undefined,
  }
  // From the model's word to its paint on each device: the batching and the paint's frame, which live leaves out.
  const paintOf = (device: string) => {
    const painted = paintedOn(device)
    return steady.flatMap((word) => (painted.has(word) && sentAt.has(word) ? [painted.get(word)! - sentAt.get(word)!] : []))
  }
  const paint = {
    owner: stats(paintOf("A")),
    phone: stats(paintOf("phone")),
    secondMac: stats(paintOf("B")),
    cloud: place ? stats(["cloud-1", "cloud-2", "cloud-3"].flatMap(paintOf)) : undefined,
  }

  // Status: each change on A, and when each device first showed it.
  // Turn 1 is before B and the phone open the conversation: its changes count only as `new`.
  const counted = (change: Change) => ["steady", "approval", "concurrent"].includes(change.phase)
  const ownerChanges = (states.get("A") ?? []).filter(counted)
  /**
   * Each time A entered `target` and held it 100 ms or more, how long until the device showed it, before A entered it
   * again; `missed` when it never did, of those A held past the status budget (a list may pass over an idle of 106 ms
   * between two sends). A device already showing it has nothing to show. A device's packet may come a moment before
   * A's own, which travels A's event stream, so a little early counts as at once.
   */
  const statusOf = (target: string) => (device: string) => {
    const there = (states.get(device) ?? []).filter(counted)
    const held = (change: Change) => (ownerChanges[ownerChanges.indexOf(change) + 1]?.t ?? Infinity) - change.t
    const entered = ownerChanges.filter((change) => change.state === target && held(change) >= 100)
    let missed = 0
    const delays = entered.flatMap((change, index) => {
      if (there.findLast((item) => item.t < change.t - EARLY_MS)?.state === target) return []
      const shown = there.find((item) => item.t >= change.t - EARLY_MS && item.t < (entered[index + 1]?.t ?? Infinity) && item.state === target)
      if (!shown && held(change) > budgets.statusMs) missed++
      return shown ? [Math.max(0, shown.t - change.t)] : []
    })
    return { ...stats(delays), missed }
  }
  /**
   * A turn's start: the device's first `working` (or `waiting`) after the send and before the next, past A's own. A
   * list says a conversation is at work before the owner's own batch does (the report goes as the prompt is taken, the
   * batch once the harness has it), so a device that shows it first shows it at once; what the harness took to take
   * the prompt is the harness's, and left out.
   */
  // Two sends at once (the phone's and B's) are one start: the second waits behind the first, at work throughout.
  const sends = notes
    .filter((item) => item.src === "bench" && item.kind === "turn")
    .map((item) => ({ t: item.t, n: item.n ?? 0 }))
    .filter(({ n }) => n >= 2 && n < 50)
    .filter((send, index, all) => index === 0 || send.t - all[index - 1]!.t > 1_000)
  const startShown = (device: string, send: { t: number }, next: { t: number } | undefined) =>
    (states.get(device) ?? []).find((item) => item.t >= send.t && item.t < (next?.t ?? Infinity) && (item.state === "working" || item.state === "waiting"))
  const startOn = (device: string) => {
    let missed = 0
    const delays = sends.flatMap((send, index) => {
      const shown = startShown(device, send, sends[index + 1])
      if (!shown) missed++
      return shown ? [Math.max(0, shown.t - (startShown("A", send, sends[index + 1])?.t ?? send.t))] : []
    })
    return { ...stats(delays), missed }
  }
  const newOn = (device: string) => ({ ...stats(listed.has(device) ? [Math.max(0, listed.get(device)! - (firstBatch.get("A") ?? startedAt))] : []), missed: listed.has(device) ? 0 : 1 })
  const titleOn = (device: string) => {
    const delays = titles.flatMap(({ title, at: when }) => (titled.get(device)?.has(title) ? [titled.get(device)!.get(title)! - when] : []))
    return { ...stats(delays), missed: titles.length - delays.length }
  }
  const archiveOn = (device: string) => ({ ...stats(unlisted.has(device) ? [unlisted.get(device)! - archivedAt] : []), missed: unlisted.has(device) ? 0 : 1 })
  const status = Object.fromEntries(
    ([["start", startOn], ["end", statusOf("idle")], ["waiting", statusOf("waiting")], ["new", newOn], ["title", titleOn], ["archive", archiveOn]] as const).map(([kind, of]) => [kind, { phone: of("phone"), secondMac: of("B") }])
  )

  // Reconnect: for each disturbance, what each watching device missed, how soon it was current, and how it got there.
  const shownAt = (device: string, word: string) => Math.min(seen.get(device)?.get(word) ?? Infinity, reread.get(device)?.get(word) ?? Infinity)
  const reconnect = Object.fromEntries(disturbances.map((disturbance) => {
    const words = turnWords(disturbance.turn).filter((word) => at("A", word) !== undefined)
    const end = Math.max(...words.map((word) => at("A", word)!)) + 3_000
    const devices = Object.fromEntries(disturbance.watchers.map((device) => {
      const name = device === "B" ? "secondMac" : device
      // Current from the first word, from the disturbance on, with everything before it shown and every word in the
      // `CURRENT_HOLD_MS` of the answer after it on time: where it keeps up again. A word late after that is no staleness;
      // how many and how late are said (`laterLateWords`, `laterMaxLagMs`) and held to a budget of their own.
      const missed = words.filter((word) => !Number.isFinite(shownAt(device, word)))
      const lag = (word: string) => shownAt(device, word) - at("A", word)!
      const late = words.filter((word) => lag(word) > CURRENT_LAG_MS).map((word) => shownAt(device, word))
      const from = words.findIndex((word) => at("A", word)! >= disturbance.at)
      const keepsUp = from < 0 ? -1 : words.findIndex((word, index) => index >= from &&
        words.every((other) => at("A", other)! < at("A", word)! || at("A", other)! > at("A", word)! + CURRENT_HOLD_MS || lag(other) <= CURRENT_LAG_MS))
      const caughtUp = keepsUp < 0
        ? (late.length ? Math.max(...late) : disturbance.back)
        : Math.max(...words.slice(0, keepsUp + 1).map((word) => shownAt(device, word)))
      const rest = keepsUp < 0 ? [] : words.slice(keepsUp + 1)
      const after = rest.filter((word) => lag(word) > CURRENT_LAG_MS)
      // How far behind it runs once current: a device that settled a steady few hundred ms behind passes every word's
      // budget but isn't current. Its median lag over the rest of the turn is held to the lag that says current.
      const restLags = rest.map(lag).sort((a, b) => a - b)
      // Where the turn's end was in what went missing: when the device showed the conversation idle again.
      const idle = disturbance.ended ? liveStates.get(device)?.find((item) => item.t > disturbance.at && item.state === "idle") : undefined
      return [name, {
        ...(disturbance.ended && { turnEndShownMs: idle ? Math.max(0, Math.round(idle.t - disturbance.back)) : null }),
        wordsMissed: missed.length,
        wordsReread: words.filter((word) => !saw(device, word) && reread.get(device)?.has(word)).length,
        timeToCurrentMs: missed.length ? null : Math.max(0, Math.round(caughtUp - disturbance.back)),
        laterLateWords: after.length,
        laterMaxLagMs: after.length ? Math.round(Math.max(...after.map(lag))) : 0,
        laterMedianLagMs: restLags.length ? Math.round(restLags[Math.floor(restLags.length / 2)]!) : 0,
        rereads: rereads.filter((item) => item.device === device && item.t >= disturbance.at && item.t <= end).length,
      }]
    }))
    // A stall is noticed when the device replaces a socket that went silent: it opens a connection again while stalled
    // (accepted, though nothing crosses it until the link moves again).
    const noticed = disturbance.link.accepts.find((t) => t > disturbance.at && t < disturbance.back)
    return [disturbance.name, { link: disturbance.link.name, ...(disturbance.stall && { stallNoticedMs: noticed === undefined ? null : Math.round(noticed - disturbance.at) }), devices }]
  }))

  const tokens = steady.length
  // The paint frames each steady turn's words spanned as the model wrote them: the most batches the host sends for them.
  const frames = Array.from({ length: TURNS }, (_, index) => {
    const times = turnWords(index + 2).flatMap((word) => (sentAt.has(word) ? [sentAt.get(word)!] : []))
    return times.length ? Math.ceil((Math.max(...times) - Math.min(...times)) / LIVE_FRAME_MS) + 1 : 0
  }).reduce((sum, count) => sum + count, 0)
  const cost = Object.fromEntries([["owner", "A"], ["phone", "phone"], ["secondMac", "B"], ["cloud", "cloud"]].flatMap(([hop, key]) => {
    const held = carried.get(key!)
    if (!held) return []
    const watchers = key === "cloud" ? 3 : 1
    const bytes = held.reduce((sum, { line }) => sum + line.length, 0)
    const summed: Record<string, number> = {}
    for (const { line, payload } of held) for (const [part, partBytes] of partsOf(line, payload)) summed[part] = (summed[part] ?? 0) + partBytes
    const parts = Object.fromEntries(Object.entries(summed).filter(([, partBytes]) => partBytes > 0).map(([part, partBytes]) => [part, round(partBytes / watchers / tokens)]))
    const messages = held.length / watchers
    const text = (summed.text ?? 0) / watchers
    // The harness's record of the conversation comes once a turn has ended and its record is read, whole, not per token:
    // whether the last turn's lands before the steady turns are over is the runner's timing, and with it, ten bytes a
    // token. It is counted apart (`historyPages`), and what each batch carries besides it and its words is at the plan's
    // message every two tokens.
    const history = (summed.history ?? 0) / watchers
    // Each line that carried a page, whole or as what changed of it, and its bytes: a reader of page patches (`LIVE_FORM`)
    // is sent a page whole only where there's none to patch.
    const pages = { whole: 0, wholeBytes: 0, patched: 0, patchedBytes: 0 }
    for (const { line, payload } of held) {
      const page = historyPageOf(payload)
      if (page === "whole") {
        pages.whole += 1
        pages.wholeBytes += line.length
      } else if (page === "patch") {
        pages.patched += 1
        pages.patchedBytes += line.length
      }
    }
    const historyPages = pages.whole / watchers
    const bytesPerTokenAtPlan = round(text / tokens + ((bytes / watchers - text - history) / messages) * BUDGETS.cost.messagesPerToken)
    // What the envelope is, by field, and how many messages came in the whole form (a route ahead of each, every value
    // whole), so a run over its cost names what it carried more of.
    const fields: Record<string, number> = {}
    for (const { payload } of held) for (const [field, fieldBytes] of envelopeFieldsOf(payload)) fields[field] = (fields[field] ?? 0) + fieldBytes
    const envelope = Object.fromEntries(Object.entries(fields).sort(([, a], [, b]) => b - a).map(([field, fieldBytes]) => [field, round(fieldBytes / watchers / tokens)]))
    const wholeMessages = held.filter(({ line, payload }) => line.length !== payload.length).length / watchers
    return [[hop, { messages: held.length, bytes, messagesPerToken: round((messages / tokens) * 100) / 100, bytesPerToken: round(bytes / watchers / tokens), frames, beyondFrames: Math.round(messages - frames), bytesPerTokenAtPlan, historyPages, pages, parts, envelope, wholeMessages }]]
  }))

  // A message sent from the phone or B, from the send: answered, shown on the owner (A) and the other device, heard by
  // the model (the harness's turn under way), and the reply's first word back on the sender.
  const sent = Object.fromEntries((["A", "phone", "B"] as const).map((from) => {
    const mine = oneByOne.filter((send) => send.from === from)
    const other = from === "phone" ? "B" : "phone"
    const after = (pick: (send: (typeof mine)[number]) => number | undefined) => stats(mine.flatMap((send) => { const t = pick(send); return t === undefined ? [] : [t - send.at] }))
    return [from, {
      acked: after((send) => send.acked),
      ownerShown: after((send) => marked.get("A")?.get(send.mark)),
      otherShown: after((send) => marked.get(other)?.get(send.mark)),
      senderShown: after((send) => marked.get(from)?.get(send.mark)),
      modelHeard: after((send) => heardAt.get(send.mark)),
      firstWordOnOwner: after((send) => at("A", `t${send.n}w1`)),
      firstWordOnSender: after((send) => at(from, `t${send.n}w1`)),
      missed: mine.filter((send) => !marked.get("A")?.has(send.mark)).length,
    }]
  }))

  // What A's direct listener carried for B: its calls and its live stream of C, never the gateway's.
  const direct = values.direct ? DirectReadingSchema.parse(await A.call("mako:direct-routes-reading", [])) : undefined
  const measured = { ...head, live, paint, status, sent, reconnect, quiet: values.quiet && cloud.presence ? quiet : undefined, cost, directListener: direct, skipped, seconds: Math.round((now() - started) / 1000) }

  const check = (kind: Check["kind"]) => (name: string, value: number | null | undefined, limit: number) =>
    checks.push({ name, kind, value: value ?? null, limit, ok: value !== null && value !== undefined && value <= limit })
  const count = check("count")
  const time = check("time")
  // The design against the plan: a stall is noticed within its silence and probe, and a stream goes once a frame.
  count("design.stallNoticedMs", SILENT_WHILE_WORKING_MS + PROBE_ANSWER_MS, BUDGETS.reconnect.stallNoticedMs)
  count("design.messagesPerToken", PACE / LIVE_FRAME_MS, BUDGETS.cost.messagesPerToken)
  for (const hop of ["phone", "secondMac", "cloud"] as const) if (live[hop]) time(`live.${hop}.p50`, live[hop].p50, budgets.liveHopMs)
  for (const [kind, devices] of Object.entries(status))
    for (const [device, measured] of Object.entries(devices)) {
      // Whether a device shows a change in time is a time too: one just past the budget may be over before it's heard.
      time(`status.${kind}.${device}.missed`, measured.missed, 0)
      time(`status.${kind}.${device}.p50`, measured.p50, budgets.statusMs)
    }
  for (const [name, measured] of Object.entries(reconnect)) {
    // Reaching A directly, B follows nothing on its own gateway link, so a stall there has nothing to notice.
    if ("stallNoticedMs" in measured && !(values.direct && measured.link === "B")) time(`reconnect.${name}.stallNoticedMs`, measured.stallNoticedMs, STALL_MS)
    for (const [device, seenThere] of Object.entries(measured.devices)) {
      time(`reconnect.${name}.${device}.timeToCurrentMs`, seenThere.timeToCurrentMs, BUDGETS.reconnect.currentMs)
      // Caught up, it stays up: a word late after that by as much as a reconnect may take is a device falling behind again.
      time(`reconnect.${name}.${device}.laterMaxLagMs`, seenThere.laterMaxLagMs, BUDGETS.reconnect.currentMs)
      time(`reconnect.${name}.${device}.laterMedianLagMs`, seenThere.laterMedianLagMs, CURRENT_LAG_MS)
      count(`reconnect.${name}.${device}.wordsMissed`, seenThere.wordsMissed, BUDGETS.reconnect.wordsMissed)
      count(`reconnect.${name}.${device}.rereads`, seenThere.rereads, BUDGETS.reconnect.rereads)
      if ("turnEndShownMs" in seenThere) time(`reconnect.${name}.${device}.turnEndShownMs`, seenThere.turnEndShownMs, BUDGETS.reconnect.currentMs)
    }
  }
  if (values.quiet && cloud.presence) {
    time("quiet.kill.ms", quiet.kill?.ms, BUDGETS.quiet.killMs)
    time("quiet.freeze.ms", quiet.freeze?.ms, BUDGETS.quiet.freezeMs)
    time("quiet.quit.ms", quiet.quit?.ms, BUDGETS.quiet.quitMs)
  }
  if (direct) count("direct.secondMac.notCarried", direct.server && direct.server.calls > 0 && direct.server.updates > 0 ? 0 : 1, 0)
  for (const [hop, measured] of Object.entries(cost)) {
    count(`cost.${hop}.beyondFrames`, measured.beyondFrames, TURN_BATCHES * TURNS)
    count(`cost.${hop}.bytesPerTokenAtPlan`, measured.bytesPerTokenAtPlan, BUDGETS.cost.bytesPerToken)
    count(`cost.${hop}.historyPages`, measured.historyPages, TURNS)
  }
  judged = measured
} catch (error) {
  const said = error instanceof Error ? (error.stack ?? error.message) : String(error)
  report = JSON.stringify({ ...head, error: said, skipped }, null, 2)
  progress(said)
  // What the hosts said last: a launch their harness refused or failed is in their logs, not this process's output.
  for (const host of hosts) {
    const lines = (() => { try { return readFileSync(host.log, "utf8").trimEnd().split("\n") } catch { return [] } })()
    progress(`-- host ${host.name}'s warnings and errors --\n${lines.filter((line) => / (warn|error) /.test(line)).slice(-40).join("\n")}`)
    progress(`-- the last of host ${host.name}'s log --\n${lines.slice(-40).join("\n")}`)
    if (host.alive && C) {
      const shown = await Promise.race([host.call("mako:live-snapshot", [C]).then((snapshot) => failuresIn(JSON.stringify(snapshot, (key, value) => (key === "executionContext" ? undefined : value))).join("\n"), (failure: Error) => `none: ${failure.message}`), sleep(5_000).then(() => "none in 5 s")])
      progress(`-- host ${host.name}'s conversation --\n${shown}`)
    }
  }
  exitCode = 2
} finally {
  following = false
  for (const stop of stops) stop()
  machine?.stop()
  for (const host of hosts) {
    if (host.alive) await Promise.race([host.call("mako:cloud-sign-out", []).catch(() => undefined), sleep(5_000)])
    host.process.kill("SIGCONT")
    host.process.kill("SIGTERM")
    await host.release().catch(() => undefined)
    host.link?.close()
  }
  await model.close()
  await cloud.close()
  if (judged) {
    const over = checks.filter((item) => !item.ok)
    let again: { checks: Check[] } | { error: string } | undefined
    if (over.length && over.every((item) => item.kind === "time") && !values.once && !values["report-only"] && !values.cloud) {
      progress(`${over.map((item) => item.name).join(", ")} over; measuring again in a second run`)
      again = await secondRun()
    }
    const failed = failures(checks, again && "checks" in again ? again.checks : undefined)
    report = JSON.stringify({
      ...judged,
      budgets: { local: cloud.local, checked: checks.length, failed: failed.length, over: failed, ...again && "error" in again && { again: again.error }, checks },
      ok: failed.length === 0,
    }, null, 2)
    progress(`${checks.length - failed.length} of ${checks.length} budgets met${failed.length ? `; over: ${failed.map((item) => item.name).join(", ")}` : ""}`)
    summarize(failed)
    if (again && "error" in again) exitCode = 2
    else if (failed.length && !values["report-only"]) exitCode = 1
  }
  if (values.out) writeFileSync(values.out, `${report}\n`)
  if (values.messages) writeFileSync(values.messages, `${[...carried].flatMap(([hop, held]) => held.map(({ line }) => JSON.stringify({ hop, line }))).join("\n")}\n`)
  if (values.trace) writeFileSync(values.trace, `${notes.map((item) => JSON.stringify(item)).join("\n")}\n`)
  process.stdout.write(`${report}\n`)
  if (values.keep) progress(`kept ${root}`)
  else await removeScratch(root).catch((error: Error) => progress(`couldn't remove ${root}: ${error.message}`))
  process.exit(exitCode)
}
