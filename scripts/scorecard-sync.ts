import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { connect, createServer, type Server, type Socket } from "node:net"
import { constants, tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks"
import { deflateSync } from "node:zlib"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { holdHostLease } from "@mako/host/base/host-idle"
import { LifecycleStateSchema } from "@mako/host/contracts/app-lifecycle"
import { HostCallTimeoutError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { decodeRuntimeEvent, decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { invokeRuntime, invokeRuntimeEncoded, runtimeFile, runtimeInfo, subscribeRuntime } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { WINDOW_LIVE_FORM } from "@mako/protocol/live-form"
import { latestPendingQuestion } from "@mako/host/contracts/live-questions"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { boundedCommand, openTunnel, SSH_OPTIONS, tunnelArgs } from "./lib/scorecard-command.ts"
import { caughtUp, undrawnApproval, unsettledTurn } from "./lib/scorecard-owner-turn.ts"
import { listedAfter, listedWords, listingTimes, opened, openedFor, ownerWatched, railOpen, routeWords, stampedBefore, untilWatched, type Route } from "./lib/scorecard-rail-open.ts"
import { restoreAtStart } from "./lib/scorecard-restore.ts"
import { fakeCloud, type Delivered } from "./lib/sync-bench-cloud.ts"
import { deskOfFin, earlyStops, finRefusal, firstHost, indexRow, linkThere, placedFinProof, servedProject, signInCloud, type Wiring } from "./lib/scorecard-fin.ts"
import { accepted, askStop, boundedCall, connected, connectFailure, DRIVER_GONE, DRIVER_SILENCE_MS, FOLDERS_MS, HOST_STOP_MS, peer, spawned, stopDevice, StoppedSchema, watchSilence, type Peer, type Stopped } from "./lib/scorecard-peer.ts"
import { cleanUpDevice, COPY_LOG, deviceCommand, deviceFolders, drawApart, END_PROCESSES, endProcessesInput, LIST_PROCESSES, LIST_RUNS, listProcessesHere, makeDeviceRoot, MAKE_TASK, PORT_OWNERS, PortOwnersSchema, ProcessesSchema, readEarlierRuns, REMOTE_BOOT, remoteInput, remotePorts, REMOVE, removeUnnamed, runnerScript, strayListeners, type OwnFolder, type Sweep } from "./lib/scorecard-sweep.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * The two-device sync scorecard: `npm run scorecard:sync`.
 *
 * Whether a Thread on one computer looks the same, and updates as fast, on another, item kind by item kind. One
 * computer runs this as the driver; each device, this one and another reached over SSH, runs it as `--role device`,
 * which starts a screenless host of the checkout it runs in, signed in to the protocol's fake gateway in the driver.
 * The owner runs a sealed Codex against the stand-in model (`scripted-model.ts`), so no account or real model is
 * used. The other device's host follows the owner's Thread as a desk does.
 *
 * Each device also plays a desk: its host's events go through the desk's own state (`src/state/live-recovery.ts`), and
 * an item is shown when it is in what the desk draws (`projectAcp`, the approval asked and the Fins listed). Every item
 * carries unique markers (`mk<kind><n>w<i>`). Its latency is from the owner's desk showing a marker to the watcher's.
 * An item is complete when the watcher draws exactly what the owner draws for it.
 *
 * Kinds: streamed text, thinking, a command and its output, a large output (its rest read as its row opens), a file edit
 * and its diff, a plan, an image a tool viewed (complete when both desks load the same bytes), a question, an approval
 * (asked on the owner, answered from the watcher), and a message sent from the watcher.
 * Then each kind again while the watcher's link is cut, while it is stalled as a sleeping computer's is, while the
 * owner's is, and while the owner's drops and is back seconds later (`owner-blip`); `--disturb-rounds <n>` does each
 * disturbance n times, to measure a race one pass rarely meets. The report says which is shown, complete, its p50 and
 * p90, and how many of n survived (an item whose owner turn failed apart).
 *
 * Every device reaches the fake gateway through a TCP link in the driver that the driver can cut or stall. A device
 * over SSH reaches it through a reverse tunnel to that link, so nothing listens beyond loopback on either computer.
 * The two clocks are aligned by the round trip with the smallest delay (its half is the error bound, in the report).
 * A Windows device runs as a scheduled task of the signed-in person, headless, since its host's pipe admits only that
 * logon; the driver removes the task when it ends.
 *
 * With `--direct` the watcher reaches the owner over a direct route, carried by a link of its own the driver cuts and
 * stalls with the cloud's; `--cloud-delay <ms>` puts the cloud that far off each way, as a real gateway is, since a
 * direct route is taken only where it beats the cloud. The report also says what the watcher was sent through the
 * cloud, how much of it was a batch's whole history page, its host's calls through the cloud, and its desk's rereads.
 * The cloud's records routes keep what each device pushes, as the account's do, and the report says what each form's
 * pushes sent and what they carried that it held already (`records`); `--records-absent` answers them 404, as the
 * stand-in did before it kept any, where every push fails and goes again.
 *
 * The watcher opens the owner's conversations as from its rail: each once its desk lists it, which on a slow link is
 * seconds after the owner created it. The report says how long that took from when the owner was asked to create it
 * (`opens`, its latest listing if it was dropped and listed again, said so, ± the clocks' bound), a wait a person has
 * before the row is there to click. A conversation whose read then failed or was refused shows as not opened rather
 * than as drawing nothing; one whose read gave nothing without failing (held, joined, older than what the stream drew)
 * is no failure. Measuring starts once the owner's host knows both are watched, through the cloud or, over `--direct`,
 * on its own listener, so the first item's lag isn't its subscription's.
 *
 * With `--write-while-down` the watcher's writes (its approval answer, its question answer and its message) are made
 * while its link is down: each disturbance starts a second before the write, and a cut keeps the link refusing for as
 * long as a stall lasts. The write must land once the link is back (`writes`: its outcome and `writeMs`, from the
 * person's click to the owner's desk drawing what it caused). Without it, the question is left unanswered and the
 * approval is answered once the disturbance is over.
 *
 * Before it measures anything the owner's first turn must reach the stand-in model, or the run stops: a harness that
 * found a real sign-in would answer it instead.
 *
 *   npm run scorecard:sync -- --remote <ssh host> --remote-dir <checkout there> [--owner local|remote] [--out <file>]
 *     [--direct --cloud-delay 30] [--rounds 3] [--disturb-rounds 1] [--only text,image] [--codex <folder with codex>]
 *     [--records-absent]
 *   npm run scorecard:sync -- --owner local --direct --disturb-direct --cloud-delay 30
 *     both on this computer, the direct route cut and stalled with the cloud's, as between two
 *   npm run scorecard:sync -- --owner local   both devices on this computer, to check the scorecard itself
 */
const { values } = parseArgs({
  options: {
    role: { type: "string", default: "driver" },
    remote: { type: "string" },
    "remote-dir": { type: "string" },
    "remote-root": { type: "string" },
    "remote-codex": { type: "string" },
    owner: { type: "string", default: "remote" },
    codex: { type: "string" },
    root: { type: "string" },
    out: { type: "string" },
    rounds: { type: "string", default: "3" },
    "disturb-rounds": { type: "string", default: "1" },
    words: { type: "string", default: "120" },
    pace: { type: "string", default: "20" },
    only: { type: "string" },
    listen: { type: "string" },
    /** The run a device over a loopback port belongs to: a connection that doesn't say it first is another run's. */
    run: { type: "string" },
    keep: { type: "boolean", default: false },
    direct: { type: "boolean", default: false },
    /** Instead of the card: a Fin the owner places on the watcher, and whether each opens it (`scorecard-fin.ts`). */
    fin: { type: "boolean", default: false },
    /**
     * With `--direct` on one computer: the direct route goes through a link of its own, cut and stalled with the
     * cloud's, as it is between two computers (the owner says its route is on the link's port).
     */
    "disturb-direct": { type: "boolean", default: false },
    /** Milliseconds each way the cloud is from both devices: a real gateway is tens off, which a direct route beats. */
    "cloud-delay": { type: "string", default: "0" },
    /** The watcher writes while its link is down (see above). */
    "write-while-down": { type: "boolean", default: false },
    "records-absent": { type: "boolean", default: false },
    /**
     * A test's: the checkout whose host a device on this computer starts, this one unless a test gives one whose
     * `dist-electron/entry.js` stands in; a driver whose devices are all here hands it on, and ends a host of a device
     * killed outright as one started from there (`endHost`).
     */
    "host-folder": { type: "string" },
    /** A test's: a device's owner start waits, once its stand-in model is up, until the device's stop begins. */
    "hold-start": { type: "boolean", default: false },
    /** A test's: the milliseconds of its driver's silence a device on this computer takes for its going (`DRIVER_SILENCE_MS`). */
    "driver-silence": { type: "string" },
    /**
     * A test's: a device's stop fails once it has stopped its host, as one whose lease or folders failed would; a
     * driver whose devices are all here hands it on.
     */
    "fail-stop": { type: "boolean", default: false },
    /**
     * A test's, whose stand-in hosts never sign in: once the owner's host has started, the run stops the owner's device
     * as `--fin`'s proof does partway, through the same stop, then waits to be ended.
     */
    "stop-owner-early": { type: "boolean", default: false },
  },
})
// The test's options only where a test needs them: never for a run that reaches another computer.
if (values["host-folder"] && (values.role === "device" ? values.listen !== undefined : values.remote !== undefined || values.owner !== "local"))
  throw new Error("--host-folder is a test's, for a device on this computer or a driver with --owner local and no --remote")
if (values["fail-stop"] && (values.role === "device" ? values.listen !== undefined : values.remote !== undefined || values.owner !== "local"))
  throw new Error("--fail-stop is a test's, for a device on this computer or a driver with --owner local and no --remote")
if (values["stop-owner-early"] && (values.role === "device" || values.remote !== undefined || values.owner !== "local"))
  throw new Error("--stop-owner-early is a test's, for a driver with --owner local and no --remote")
// The Fin's project is made on this computer, where its Apex runs and the owner's checkout has to be: the Fin can be
// placed on another computer (`--remote`, the watcher there), its Apex can't be there.
const finRefused = finRefusal({ fin: values.fin, owner: values.owner })
if (finRefused) throw new Error(finRefused)
if (values["hold-start"] && (values.role !== "device" || values.listen !== undefined)) throw new Error("--hold-start is a test's, for a device on this computer")
if (values["driver-silence"] && (values.role !== "device" || values.listen !== undefined)) throw new Error("--driver-silence is a test's, for a device on this computer")
// A silence that isn't a number of milliseconds would end the device at its first tick, or never (Infinity is one, and
// 1e300 as good as one). A test's silence only shortens the one a device has anyway.
if (values["driver-silence"] !== undefined && !(Number(values["driver-silence"]) > 0 && Number(values["driver-silence"]) <= DRIVER_SILENCE_MS))
  throw new Error(`--driver-silence is milliseconds, not ${JSON.stringify(values["driver-silence"])}: more than 0 and at most ${DRIVER_SILENCE_MS}, the silence it shortens`)
/** The checkout its hosts start from: a test's stand-in, or this one, as an absolute path, which is how a host's command line names it. */
const hostCheckout = resolve(values["host-folder"] ?? process.cwd())

const now = () => performance.timeOrigin + performance.now()
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const progress = (line: string) => process.stderr.write(`${line}\n`)
const MARKER = /\bmk([a-z]+)(\d+)w(\d+)\b/g
/** How many times each disturbance runs. Anything but a whole number from 1 would quietly skip them all. */
const DISTURB_ROUNDS = Number(values["disturb-rounds"])
if (!Number.isInteger(DISTURB_ROUNDS) || DISTURB_ROUNDS < 1) throw new Error(`--disturb-rounds takes a whole number of 1 or more, not "${values["disturb-rounds"]}"`)

/* ---------------------------------------------------------- the kinds */

/** The item kinds a round produces, in order, each in one turn of the owner's Thread. */
const KINDS = ["text", "thinking", "command", "large-output", "edit", "plan", "image", "question", "approval", "watcher-send"] as const
type Kind = (typeof KINDS)[number]

// Each schema is made once here: one made in a function is made and compiled again on every call.
const TextSchema = z.string()
const CountSchema = z.number()
const RestoredSchema = z.object({ ms: z.number(), held: z.boolean() })
const RailOpenedSchema = z.object({ listedAt: z.number(), relisted: z.literal(true).optional(), failed: z.string().optional() })
const MaybeCountSchema = z.number().optional()
const FlagSchema = z.boolean()
const JsonListSchema = z.array(z.json())
const KindSchema = z.enum(KINDS)
const KindsSchema = z.array(KindSchema)
const WhySchema = z.object({ why: z.string().optional() }).loose()
const AddressSchema = z.object({ port: z.number() })
const StartedSchema = z.object({ api: z.string(), signIn: z.string().optional(), status: z.string() }).loose()
const StatusSchema = z.object({ status: z.string() }).loose().nullable()
/** An attachment the desk draws, carried inline or as a file. */
const AttachmentSchema = z.object({ name: z.string(), source: z.union([z.object({ kind: z.literal("inline"), data: z.string() }).loose(), z.object({ kind: z.literal("file"), path: z.string() }).loose()]) }).loose()
const ToolsSchema = z.object({ tools: z.array(z.object({ type: z.string().optional(), name: z.string().optional(), tools: z.array(z.object({ name: z.string().optional() }).loose()).optional(), parameters: z.object({ properties: z.record(z.string(), z.unknown()).optional() }).loose().optional() }).loose()) }).loose()
const PermissionSchema = z.object({ id: z.string(), options: z.array(z.object({ optionId: z.string(), kind: z.string().optional() }).loose()) }).loose()
const MaybePermissionSchema = PermissionSchema.nullable()
const ItemsSchema = z.record(z.string(), z.string())
/** A question the watcher's form draws: its id and each question's options, the first of which the scorecard picks. */
const QuestionSchema = z.object({ id: z.string(), native: z.object({ questions: z.array(z.object({ id: z.string(), options: z.array(z.object({ label: z.string(), value: z.string().optional() }).loose()) }).loose()) }).loose() }).loose()
const MaybeQuestionSchema = QuestionSchema.nullable()
const MediaSchema = z.object({ kind: z.string().optional(), sha256: z.string().optional(), size: z.number().optional(), error: z.string().optional() })
/** Each kind's marker family: what the owner's desk and the watcher's both draw of it. */
const FAMILY = {
  text: "text", thinking: "thk", command: "out", "large-output": "big", edit: "edit", plan: "plan", image: "img", question: "quest", approval: "ask", "watcher-send": "sent",
} as const satisfies Record<Kind, string>
const words = (family: string, n: number, count: number) => Array.from({ length: count }, (_, index) => `mk${family}${n}w${index + 1}`)

/**
 * The owner's model: each request's last `CARD-<kind>-<n>` says what the turn makes. A tool's turn calls it, then
 * says it's done once its result is in the request.
 */
function cardReply(heard: string, count: number): ScriptedReply {
  const last = [...heard.matchAll(/CARD-([a-z-]+)-(\d+)/g)].at(-1)
  if (!last) return { text: "Ready." }
  const read = KindSchema.safeParse(last[1])
  if (!read.success) return { text: "Ready." }
  const kind = read.data
  const n = Number(last[2])
  const after = heard.slice(last.index)
  // A function tool's call takes its arguments; a freeform one's (`apply_patch`, a code cell) its text.
  const call = (id: string, name: string, args: { arguments: JsonObject } | { input: string }, namespace?: string): ScriptedReply =>
    after.includes(id) ? { text: `Done ${kind} ${n}.` } : { text: "On it.", call: { id, name, ...(namespace && { namespace }), ...args } }
  switch (kind) {
    case "text":
    case "watcher-send":
      return { text: words(FAMILY[kind] === "sent" ? "reply" : "text", n, count).join(" ") }
    case "thinking":
      return { reasoning: words("thk", n, 40).join(" "), sealed: "scripted", text: `Thought ${n}.` }
    case "command":
      // The command names its output's marker in pieces, so the marker first shows in its output.
      return call(`call_cmd${n}`, "exec_command", { arguments: { cmd: `node -e "console.log('mk'+'out${n}w1 mk'+'out${n}w2')"` } })
    case "large-output":
      return call(`call_big${n}`, "exec_command", { arguments: { cmd: `node -e "for(let i=1;i<=1500;i++)console.log('line '+i+' of a long output mk'+'big${n}w'+i)"` } })
    case "edit": {
      const lines = words("edit", n, 20).map((word) => `+${word} a line the agent wrote`).join("\n")
      return call(`call_edit${n}`, "apply_patch", { input: `*** Begin Patch\n*** Add File: card/edit-${n}.txt\n${lines}\n*** End Patch\n` })
    }
    case "plan":
      return call(`call_plan${n}`, "update_plan", { arguments: { explanation: `mkplan${n}w1 the plan`, plan: [{ step: `mkplan${n}w2 read the code`, status: "completed" }, { step: `mkplan${n}w3 write the change`, status: "in_progress" }, { step: `mkplan${n}w4 test it`, status: "pending" }] } })
    case "image":
      return call(`call_img${n}`, "view_image", { arguments: { path: `card/mkimg${n}w1.png` } })
    case "question":
      return call(`call_quest${n}`, "request_user_input_async", { arguments: { questions: [{ title: `mkquest${n}w1 Which way should the change go?`, options: [`mkquest${n}w2 the small one`, `mkquest${n}w3 the whole one`] }] } })
    case "approval":
      // Through the harness's own code mode, as its model calls a command, and asked for outside the sandbox, so the
      // harness asks the person first even where its sandbox would let the command run.
      return call(`call_ask${n}`, "exec", { input: `const result = await tools.exec_command({ cmd: ${JSON.stringify(`node -e "console.log('mk'+'ask${n}w2')" mkask${n}w1`)}, sandbox_permissions: "require_escalated", justification: "It needs to run outside the sandbox" })\ntext(JSON.stringify(result))\n` }, "functions")
  }
}

/** A small PNG of one colour, `size` pixels square: an image a tool views. */
function png(size: number, seed: number): Buffer {
  const crc = (buffer: Buffer) => {
    let c = ~0
    for (const byte of buffer) {
      c ^= byte
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    }
    return ~c >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, "latin1"), data])
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc(body))
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.alloc(1 + size * 3)
  for (let x = 0; x < size; x++) row.set([(seed * 53) & 255, (x * 7) & 255, (seed * 97) & 255], 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: size }, () => row))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])
}

/* ---------------------------------------------------------- a device */

const CommandSchema = z.object({ id: z.number(), op: z.string(), args: z.record(z.string(), z.json()).default({}) })

/** What a device's command answers: anything JSON can carry, written as its line. */
type Answer = JsonValue | object | undefined | void
/** A device's line to the driver: an answer, its being ready, or a marker its desk drew. */
type DeviceLine = { id: number; value: Answer } | { id: number; error: string } | { ev: "ready"; at: number; platform: string } | { ev: "seen"; marker: string; at: number } | { ev: "events-ended"; at: number } | ({ ev: "stopped" } & Stopped)
type Op = (args: JsonObject) => Promise<Answer>
const AccountSchema = z.object({
  state: z.object({ status: z.string(), url: z.string().optional(), device: z.object({ id: z.string() }).loose().optional(), account: z.object({ entitlements: z.array(z.string()) }).loose().optional() }).loose(),
}).loose()

/**
 * Ends a host outright, with what it started: on Windows its process tree; elsewhere the group each of its descendants
 * leads (the host starts every harness, probe and git call as a group of its own), found while the host still holds them.
 */
function killHost(child: ChildProcess | undefined): void {
  // Only a host this process hasn't reaped: once it has, its ID can be another's.
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" })
    return
  }
  const rows = spawnSync("ps", ["-axo", "pid=,ppid=,pgid="], { encoding: "utf8" }).stdout.split("\n").flatMap((line) => {
    const [pid, ppid, pgid] = line.trim().split(/\s+/).map(Number)
    return pid && ppid !== undefined && pgid ? [{ pid, ppid, pgid }] : []
  })
  const descendants = new Set([child.pid])
  for (let grew = true; grew; ) {
    grew = false
    for (const row of rows) if (descendants.has(row.ppid) && !descendants.has(row.pid)) grew = Boolean(descendants.add(row.pid))
  }
  // The host's own group first (it leads one, and isn't reaped, so the ID is still its), so nothing it holds starts
  // anew; then each group a descendant leads.
  try {
    process.kill(-child.pid, "SIGKILL")
  } catch {
    child.kill("SIGKILL")
  }
  for (const row of rows) {
    if (row.pid === child.pid || !descendants.has(row.pid) || row.pgid !== row.pid) continue
    try {
      process.kill(-row.pgid, "SIGKILL")
    } catch {
      // Ended already.
    }
  }
}

/** Why a call to the host on `socket` failed, as what happened there rather than the desk's words for it, looked at within `ms`. */
async function callFailure(error: Error, socket: string, ms: number): Promise<string> {
  if (error instanceof HostCallTimeoutError) return "it didn't answer in time"
  if (error instanceof RuntimeDisconnectedError) return error.unconfirmed ? "it dropped the call" : `nothing took the connection: ${await connectFailure(socket, ms)}`
  return error.message
}

/**
 * Stops a host through its own stop, as `mako-host stop` does, and resolves once it has exited. That stop ends its work
 * and each process it started with that process's own group (every harness, probe and git call leads one), which no
 * kill from outside reaches. It has 30 s from when it's asked (it takes a few, once this device's desk has said it may
 * close: see `desk`), its calls included. It's asked once it listens (`listening`: a read of it has reached it), since a
 * call before then is lost, and asked where it says it listens now (`location`: on Windows, the pipe it published). One
 * that doesn't listen, answer or go in time gets a SIGTERM (the same stop, by signal), and past that is killed.
 */
async function quitHost({ child, location, listening, client, stays }: { child: ChildProcess | undefined; location: () => string; listening: Promise<void>; client: string; stays: (what: string) => void }): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const began = Date.now()
  const askedBy = began + HOST_STOP_MS.asked
  const exited = new Promise<true>((resolve) => child.once("exit", () => resolve(true)))
  const within = (ms: number) => Promise.race([exited, sleep(ms).then(() => false)])
  const sayStopped = (why = "") => void process.stderr.write(`host ${child.pid} stopped in ${((Date.now() - began) / 1000).toFixed(1)} s${why}\n`)
  let why = ""
  if (await Promise.race([listening.then(() => true), exited.then(() => false), sleep(HOST_STOP_MS.asked).then(() => false)])) {
    // Each call has only what's left of the 30 s, its connection's handshake included, so one the host is slow to take
    // or answer doesn't hold its SIGTERM back.
    const call = (channel: string, args: JsonValue[]) => {
      const left = Math.max(1, askedBy - Date.now())
      return boundedCall(invokeRuntime(location(), client, channel, args, 1, { timeoutMs: left }), left)
    }
    try {
      const state = LifecycleStateSchema.parse(await call("mako:lifecycle-state", []))
      const after = LifecycleStateSchema.parse(await call("mako:lifecycle-command", [state.work.length ? { kind: "stop", action: "quit", revision: state.revision } : { kind: "wait", action: "quit" }]))
      if (after.operation.kind === "error") why = ` (its quit failed: ${after.operation.message})`
    } catch (error) {
      // One that quit as it answered is gone: whether it exits is what counts, and why the call failed is said if it doesn't.
      why = ` (its quit call failed: ${await callFailure(error instanceof Error ? error : new Error(String(error)), location(), askedBy - Date.now())})`
    }
  } else why = " (it never listened)"
  if (await within(Math.max(0, askedBy - Date.now()))) return sayStopped()
  if (process.platform !== "win32") {
    child.kill("SIGTERM")
    if (await within(HOST_STOP_MS.signalled)) return sayStopped(why)
  }
  stays(`host ${child.pid} didn't stop${why}; killing it, which can leave what it started`)
  killHost(child)
  await within(HOST_STOP_MS.killed)
}

/**
 * One device: its host, and a desk's state following conversations on it. Answers the driver's commands on stdin, one
 * JSON line each, and says what its desk drew as it drew it (`seen`), stamped with this computer's clock.
 */
async function device(): Promise<void> {
  // Over stdio, or, where the driver can't hold this process's stdio (a scheduled task), one loopback connection.
  const channel = values.listen ? await accepted(Number(values.listen), TextSchema.parse(values.run)) : { input: process.stdin, output: process.stdout }
  if (!channel) {
    process.stderr.write(`no driver connected to port ${values.listen} in five minutes\n`)
    process.exit(DRIVER_GONE)
  }
  const say = (message: DeviceLine) => channel.output.write(`${JSON.stringify(message)}\n`)
  // A remote device's folder is the one its driver named for it, which is its alone; one here makes its own inside it.
  const root = makeDeviceRoot({ root: values.root, run: values.listen ? values.run : undefined, kept: Boolean(values.keep), temp: tmpdir() })
  let child: ChildProcess | undefined
  let socket = ""
  let hostData = ""
  let call: (channel: string, args: JsonValue[]) => ReturnType<typeof invokeRuntime> = async () => {
    throw new Error("no host yet")
  }
  const client = randomUUID()
  let release: (() => Promise<void>) | undefined
  // Elsewhere than Windows a host keeps its socket and lease in a folder of the temp directory, apart from `root`; it's
  // named after this run's data root, so it's this run's alone.
  let hostFolder: string | undefined
  /** Where this device's host says it listens, read now. */
  let hostLocation = () => socket
  /** Settles once a read of this device's host has reached it, whatever it answered: from then on it listens. */
  let heard: () => void = () => undefined
  const listening = new Promise<void>((resolve) => void (heard = resolve))
  let count = Number(values.words)
  const prompts: string[] = []
  /** Bytes the desk's host sent its window, by event type, and what its reads answered. */
  const carried = { events: new Map<string, { n: number; bytes: number }>(), reads: { n: 0, bytes: 0 } }
  const followed = new Set<string>()
  const seen = new Map<string, number>()
  const rereads: Array<{ at: number; why: string; bytes: number }> = []
  let state: typeof import("../src/state/live-recovery.ts") | undefined
  let deskBridge: ReturnType<typeof createMakoBridge> | undefined
  let acp: typeof import("../src/state/acp-state.ts") | undefined
  let held: typeof import("../src/state/open-when-listed.ts") | undefined
  let origin: typeof import("../src/state/screen-origin.ts") | undefined
  let listings: ReturnType<typeof listingTimes> | undefined
  let projection: typeof import("../src/state/live-projection.ts") | undefined

  /** What the desk draws of `conversation`, as text: its transcript, its plan and files, the approval it asks and its Fins. */
  const drawn = (conversation: string) => {
    const held = acp?.acpStore.get().conversations[conversation]
    if (!held || held.kind !== "live" || !projection) return ""
    const shown = projection.projectAcp(held)
    return JSON.stringify({ messages: shown.messages, plan: shown.plan, files: shown.files, permission: held.permission, fins: held.nativeAgents })
  }
  const scan = () => {
    const at = now()
    for (const conversation of followed) {
      const text = drawn(conversation)
      for (const match of text.matchAll(MARKER))
        if (!seen.has(match[0])) {
          seen.set(match[0], at)
          say({ ev: "seen", marker: match[0], at })
        }
    }
  }

  const ops = {
    clock: async () => now(),
    start: async (args) => {
      const name = TextSchema.parse(args.name)
      const cloud = TextSchema.parse(args.cloud)
      const owner = args.owner === true
      count = MaybeCountSchema.parse(args.words) ?? count
      const home = join(root, name)
      const dataRoot = join(home, "data")
      hostData = dataRoot
      mkdirSync(join(home, ".mako"), { recursive: true })
      writeFileSync(join(home, ".mako", "syncd-login-optout"), "")
      mkdirSync(join(dataRoot, "cloud"), { recursive: true, mode: 0o700 })
      writeFileSync(join(dataRoot, "cloud", "sign-ins.json"), JSON.stringify({ version: 2, sharing: false, accessOnly: true, inStep: {} }), { mode: 0o600 })
      // A direct listener takes the port it kept last, so the driver knows it before the host starts and can carry it.
      const directPort = MaybeCountSchema.parse(args.directPort)
      const saidPort = MaybeCountSchema.parse(args.saidPort)
      if (directPort !== undefined) {
        mkdirSync(join(dataRoot, "direct"), { recursive: true, mode: 0o700 })
        writeFileSync(join(dataRoot, "direct", "ports.json"), JSON.stringify({ lan: directPort }))
      }
      const api = join(home, "projects", "api")
      mkdirSync(join(api, ".git"), { recursive: true })
      mkdirSync(join(api, "card"), { recursive: true })
      for (let n = 1; n <= 200; n++) writeFileSync(join(api, "card", `mkimg${n}w1.png`), png(64, n))
      mkdirSync(join(home, ".codex"), { recursive: true })
      let modelUrl = "http://127.0.0.1:9"
      if (owner || args.fin === true) {
        const model = await scriptedModel({
          pace: Number(args.pace ?? values.pace),
          received: (text) => void prompts.push(text.slice(0, 200_000)),
          reply: (heard) => cardReply(heard, count),
        })
        modelUrl = model.url
        if (values["hold-start"]) {
          process.stderr.write("its start is held until its stop begins\n")
          await stopping
        }
      }
      writeFileSync(join(home, ".codex", "config.toml"), `openai_base_url = "${modelUrl}/v1"\nchatgpt_base_url = "${modelUrl}/backend-api"\n\n[features]\nplugins = false\n`)
      writeFileSync(join(home, ".codex", "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "mako-scorecard" }), { mode: 0o600 })
      // Windows keeps an app's state under its AppData folders rather than its home: the host's go in its own home too,
      // and this process reads the pipe the host publishes there (`runtimeLocation`) from the same place.
      if (process.platform === "win32") {
        process.env.APPDATA = join(home, "AppData", "Roaming")
        process.env.LOCALAPPDATA = join(home, "AppData", "Local")
        mkdirSync(process.env.APPDATA, { recursive: true })
        mkdirSync(process.env.LOCALAPPDATA, { recursive: true })
      }
      // A stop that came as this waited for the stand-in model has its folders already: a host started now would be no
      // one's to stop, and its runtime folder no one's to remove.
      if (finished) throw new Error("this device is stopping, so its host isn't started")
      ;({ socket } = runtimeLocation(dataRoot))
      if (process.platform !== "win32") process.stderr.write(`its folder is ${(hostFolder = runtimeLocation(dataRoot).directory)}\n`)
      const env: NodeJS.ProcessEnv = {
        ...process.env, HOME: home, USERPROFILE: home, MAKO_DATA_ROOT: dataRoot, MAKO_CLOUD_URL: cloud, MAKO_SCREENLESS: "1",
        // Direct routes only where asked, and then on loopback alone, as on a local network the driver carries between them.
        ...(args.direct === true ? { MAKO_DIRECT_ROUTES: "1", MAKO_DIRECT_ADDRESSES: "127.0.0.1" } : { MAKO_DIRECT_ROUTES: "0" }),
        ...(saidPort !== undefined && { MAKO_DIRECT_SAID_PORT: String(saidPort) }),
        // Logs kept to be read afterwards say each call and each direct watcher joining and leaving, none folded.
        ...(values.keep && { MAKO_GATEWAY_TRACE: "1" }),
        // A Unix socket is named here; a Windows host draws its pipe's name as it listens and publishes it.
        ...(process.platform !== "win32" && { MAKO_WEB_SOCKET: socket }),
        // Codex on Windows finds its home from the system's profile folder, never USERPROFILE: named, it keeps to this
        // one, whose config points at the stand-in model. And should anything still reach for a real model, it finds
        // only a proxy that isn't there: the stand-in and the fake gateway are on loopback, which goes direct.
        // A device that pairs (`--fin`) keeps its device key in a file of its own, never the login keychain.
        ...(args.fin === true && { MAKO_SECRET_KEY_FILE: join(home, "secret.key") }),
        CODEX_HOME: join(home, ".codex"), HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost,::1",
        ...(values.codex && { PATH: `${values.codex}${delimiter}${process.env.PATH ?? ""}` }),
      }
      for (const variable of ["CLAUDE_CONFIG_DIR", "XDG_DATA_HOME", "OPENCODE_DB", "MAKO_THREAD_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL"]) delete env[variable]
      const electron = TextSchema.parse(createRequire(import.meta.url)("electron"))
      const command = hostCommand({ executable: electron, args: [hostCheckout], env })
      // Its own process group, so a Ctrl-C at the terminal reaches this device, which stops the host through its own stop.
      child = spawn(command.executable, command.args, { env: command.env, stdio: "ignore", detached: process.platform !== "win32" })
      // So a driver on this computer can stop it should this device be killed outright (on Windows its tree goes with it).
      if (process.platform !== "win32") process.stderr.write(`its host is ${child.pid}\n`)
      let failed = ""
      hostLocation = () => runtimeLocation(dataRoot).socket
      // A read that reaches the host says it listens, whatever it answers (a 404 from a host still starting, one that's
      // closing): what its stop waits for before it asks it to quit. Only nothing there is no answer.
      const read = () =>
        runtimeInfo((socket = hostLocation())).then(
          (info) => {
            if (info) heard()
            return info
          },
          (error: Error) => {
            heard()
            failed = error.message
            return null
          },
        )
      for (const deadline = Date.now() + 120_000; !(await read()); await sleep(250))
        if (Date.now() > deadline) throw new Error(`host ${name} didn't start on ${socket} (${failed}); its log is ${join(dataRoot, "logs", "host.log")}`)
      release = await holdHostLease(runtimeLocation(dataRoot).directory)
      call = (channel, callArgs) => invokeRuntime(socket, client, channel, callArgs)
      await assertOwnHarnessStores((channel, callArgs) => invokeRuntime(socket, client, channel, callArgs), dataRoot)
      const account = AccountSchema.parse(await call("mako:cloud-sign-in", []))
      return { api, signIn: account.state.url, status: account.state.status, platform: process.platform }
    },
    fetch: async (args) => (await fetch(TextSchema.parse(args.url), { redirect: "manual" })).status,
    signedIn: async () => {
      for (const deadline = Date.now() + 5 * 60_000; ; await sleep(300)) {
        const account = AccountSchema.parse(await call("mako:cloud-account", []))
        if (account.state.status === "signed-in" && account.state.account?.entitlements.includes("cloud")) return TextSchema.parse(account.state.device?.id)
        if (Date.now() > deadline) throw new Error(`not signed in: ${account.state.status}`)
      }
    },
    call: async (args) => call(TextSchema.parse(args.channel), JsonListSchema.parse(args.args)),
    /** Starts a desk's state on this host, following its events as a window does. */
    desk: async () => {
      if (state) return true
      Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (run: () => void) => setTimeout(run, 16) })
      const listeners = new Set<(event: HostEvent) => void>()
      const bridge = deskBridge = createMakoBridge({
        async invoke<Result>(channel: string, ...callArgs: unknown[]) {
          const encoded = await invokeRuntimeEncoded(socket, client, channel, callArgs)
          if (channel === "mako:live-read" || channel === "mako:live-snapshot") {
            carried.reads.n += 1
            carried.reads.bytes += encoded?.length ?? 0
            const why = WhySchema.safeParse(callArgs[1]).data?.why
            rereads.push({ at: now(), why: why ?? channel, bytes: encoded?.length ?? 0 })
          }
          // SAFETY: the desk's bridge decodes each answer as the window does.
          return decodeRuntimeValue(encoded) as Result
        },
        onEvent: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        pathForFile: () => null,
        resolveFileUrl: (url) => url,
      })
      Object.defineProperty(globalThis, "window", { configurable: true, value: { mako: bridge } })
      state = await import("../src/state/live-recovery.ts")
      acp = await import("../src/state/acp-state.ts")
      held = await import("../src/state/open-when-listed.ts")
      origin = await import("../src/state/screen-origin.ts")
      listings = listingTimes(acp.acpStore, now)
      projection = await import("../src/state/live-projection.ts")
      const desk = state
      subscribeRuntime(socket, client, (packet) => {
        if (!("payload" in packet)) return
        const type = packet.type ?? "other"
        const counted = carried.events.get(type) ?? { n: 0, bytes: 0 }
        counted.n += 1
        counted.bytes += packet.payload.length
        carried.events.set(type, counted)
        // A host quitting asks each of its clients to close and waits for each to say so, as a window does once its drafts
        // are kept: unanswered, its quit fails after 15 s and the host stays up.
        if (type === "app-shutdown") {
          const asked = decodeRuntimeEvent<HostEvent>(packet.payload)
          if (asked.type === "app-shutdown") void call("mako:shutdown-ack", [asked.requestId]).catch(() => undefined)
          return
        }
        if (type !== "live-batch" && type !== "live-ahead" && type !== "live-listed" && type !== "live-unlisted" && type !== "live-stream-gap") return
        const event = decodeRuntimeEvent<HostEvent>(packet.payload)
        // As the desk's `apply` (src/state/session.ts) takes a conversation's events.
        if (event.type === "live-batch") desk.applyLiveBatch(event.batch)
        else if (event.type === "live-ahead") desk.applyLiveAhead(event.ahead)
        else if (event.type === "live-listed") desk.listLive(event.summaries, "ownerBack" in event && event.ownerBack === true)
        else if (event.type === "live-unlisted") desk.unlistLive(event.ids)
        else if (event.type === "live-stream-gap") desk.refreshAfterGap(event.id)
        for (const listener of listeners) listener(event)
        scan()
      }, () => say({ ev: "events-ended", at: now() }), { history: true, live: WINDOW_LIVE_FORM })
      setInterval(scan, 50).unref()
      return true
    },
    /**
     * The desk's start, as a window opening on the conversation the app last showed, made as its owner creates it
     * (`restoreAtStart`). Its reads are counted apart from the rereads the scorecard compares across runs.
     */
    restore: async (args) => {
      const conversation = TextSchema.parse(args.conversation)
      followed.add(conversation)
      if (!state || !acp || !held || !origin || !deskBridge) throw new Error("no desk")
      const bridge = deskBridge
      const from = rereads.length
      const restored = await restoreAtStart({ personNow: origin.personNow, boot: () => bridge.boot(), hydrateLiveSummaries: state.hydrateLiveSummaries, store: acp.acpStore, heldOpen: held.heldOpen }, conversation)
      for (const read of rereads.slice(from)) read.why = `restore:${read.why}`
      scan()
      return { ms: restored.ms, held: restored.held }
    },
    /**
     * Opens a conversation in the desk, as a window opening its Thread does, and keeps its focus lease; says what the
     * desk said if its read failed. With `rail`, as from its rail (`railOpen`): once the desk lists it, which for
     * another device's conversation on a slow link is seconds after its owner created it, with when that was.
     */
    open: async (args) => {
      const conversation = TextSchema.parse(args.conversation)
      followed.add(conversation)
      if (!state || !acp || !listings) throw new Error("no desk")
      const desk = state
      const store = acp.acpStore
      const show = opened({
        select: (id) => store.set({ activeKey: id }),
        hydrateLive: (id) => desk.hydrateLive(id, false, false, true, "open"),
        liveFailure: (id) => desk.liveFailure(id),
        lease: (id) => {
          const lease = () => void call("mako:thread-watched", [id, true]).catch(() => undefined)
          lease()
          setInterval(lease, 20_000).unref()
        },
        scan,
      })
      if (args.rail !== true) return (await show(conversation)) ?? null
      return { ...await railOpen(store, listings, conversation, show, 60_000, TextSchema.parse(args.name)) }
    },
    /** What the desk draws of each item family now, for comparing two devices' desks. */
    items: async (args) => {
      const conversation = TextSchema.parse(args.conversation)
      const held = acp?.acpStore.get().conversations[conversation]
      if (!held || held.kind !== "live" || !projection) return {}
      const shown = projection.projectAcp(held)
      const families = new Map<string, string[]>()
      // A paged output's read token is each reader's own view of it, never what it shows.
      const withoutTokens = (name: string, each: JsonValue) => (name === "token" ? undefined : each)
      const add = (text: string) => {
        const keys = new Set([...text.matchAll(MARKER)].map((match) => `${match[1]}${match[2]}`))
        for (const family of keys) families.set(family, [...(families.get(family) ?? []), text])
      }
      for (const each of [...shown.messages, ...shown.plan, ...shown.files]) add(JSON.stringify(each, withoutTokens))
      return Object.fromEntries([...families].map(([key, parts]) => [key, parts.join("\n")]))
    },
    /** Opens each paged tool output of `conversation` whose call names `call`, as its row reads the rest when opened. */
    expand: async (args) => {
      const conversation = TextSchema.parse(args.conversation), call = TextSchema.parse(args.call)
      const held = acp?.acpStore.get().conversations[conversation]
      if (!held || held.kind !== "live" || !projection) return 0
      const { loadLiveHistoryDetail } = await import("../src/state/live-history.ts")
      const paged = projection.projectAcp(held).messages.flatMap((message) => message.blocks)
        .flatMap((block) => block.type === "toolResult" && block.id?.includes(call) && block.rest && "live" in block.rest ? [block.rest.live] : [])
      for (const live of paged) await loadLiveHistoryDetail(conversation, live.token, live.at)
      scan()
      return paged.length
    },
    /**
     * The bytes of the image `name` the desk draws in `conversation`, read as its preview reads them: carried inline,
     * or a file read through the conversation (`readTranscriptMedia`) and loaded from the URL its host signed.
     */
    media: async (args) => {
      const conversation = TextSchema.parse(args.conversation)
      const name = TextSchema.parse(args.name)
      const held = acp?.acpStore.get().conversations[conversation]
      if (!held || held.kind !== "live" || !projection) return { error: "not held" }
      let found: z.infer<typeof AttachmentSchema> | undefined
      // Each value of what the desk draws, read back as JSON, the first that is this attachment kept.
      JSON.parse(JSON.stringify(projection.projectAcp(held).messages), (_key: string, value: JsonValue) => {
        const read = found ? undefined : AttachmentSchema.safeParse(value).data
        if (read?.name === name) found = read
        return value
      })
      if (!found) return { error: "no such image drawn" }
      const digest = (bytes: Buffer) => ({ kind: found!.source.kind, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length })
      if (found.source.kind === "inline") return digest(Buffer.from(found.source.data, "base64"))
      try {
        const { readTranscriptMedia } = await import("../src/state/transcript-media.ts")
        const file = await readTranscriptMedia({ path: found.source.path, liveId: conversation })
        // A preview another device's file came as is carried in its URL, which a window loads as it is.
        if (file.previewUrl.startsWith("data:")) return digest(Buffer.from(file.previewUrl.slice(file.previewUrl.indexOf(",") + 1), "base64"))
        const answer = await runtimeFile(socket, new Request(file.previewUrl))
        if (!answer.ok) return { kind: "file", error: `the preview URL answered ${answer.status}: ${(await answer.text()).slice(0, 200)} (${file.previewUrl.slice(0, 60)}…)` }
        return digest(Buffer.from(await answer.arrayBuffer()))
      } catch (error) {
        return { kind: "file", error: error instanceof Error ? error.message : String(error) }
      }
    },
    approval: async (args) => {
      const conversation = TextSchema.parse(args.conversation)
      const held = acp?.acpStore.get().conversations[conversation]
      return held?.kind === "live" ? held.permission : null
    },
    /** The question the desk shows as waiting for an answer, as its form draws it. */
    question: async (args) => {
      const held = acp?.acpStore.get().conversations[TextSchema.parse(args.conversation)]
      return held?.kind === "live" && held.control ? latestPendingQuestion(held.control, held.requests ?? []) ?? null : null
    },
    /** Whether the desk holds the request `request`: a question's answer goes as the request of its id. */
    holds: async (args) => {
      const held = acp?.acpStore.get().conversations[TextSchema.parse(args.conversation)]
      const request = TextSchema.parse(args.request)
      return held?.kind === "live" && (held.requests ?? []).some((each) => each.id === request)
    },
    status: async (args) => {
      const held = acp?.acpStore.get().conversations[TextSchema.parse(args.conversation)]
      return held?.kind === "live" ? { status: held.session.status, revision: held.revision } : null
    },
    counts: async () => ({ events: Object.fromEntries(carried.events), reads: carried.reads, rereads }),
    // For `--fin`: the host's Thread index row of a Thread, and what the desk says of a Fin of an Apex.
    indexRow: async (args) => indexRow(hostData, TextSchema.parse(args.thread)),
    finDesk: async (args) => deskOfFin(TextSchema.parse(args.apex), TextSchema.parse(args.child)),
    prompts: async () => prompts.map((text) => text.slice(0, 4000)),
    heard: async (args) => prompts.some((text) => text.includes(TextSchema.parse(args.text))),
    dumpPrompt: async (args) => void writeFileSync(TextSchema.parse(args.path), prompts.join("\n\n=====\n\n")),
    tools: async () => {
      const last = prompts.at(-1) ?? ""
      let parsed: unknown
      try {
        parsed = JSON.parse(last)
      } catch {
        return [`(${prompts.length} requests, the last not JSON)`]
      }
      const tools = ToolsSchema.safeParse(parsed).data?.tools ?? []
      return tools.map((tool) => `${tool.name ?? tool.type}(${Object.keys(tool.parameters?.properties ?? {}).join(",")})${tool.tools ? `[${tool.tools.map((inner) => inner.name).join(",")}]` : ""}`)
    },
    stop: async () => {
      stopAsked = true
      // Its folders are gone before it answers, so a driver that ends this device's task next takes nothing with it;
      // what couldn't go is in the answer, for the driver to count.
      const result = await stopOutcome()
      setTimeout(() => process.exit(0), 500)
      return result
    },
  } satisfies Record<string, Op>
  /** What this device's stop couldn't remove or end, as it says it, so the run that stopped it can count it. */
  const stayed: string[] = []
  /** Whether its driver stopped it, rather than went. */
  let stopAsked = false
  const stays = (what: string) => {
    stayed.push(what)
    process.stderr.write(`${what}\n`)
  }
  /**
   * Removes its folders by `deadline`, each once nothing names it (`removeUnnamed`): what its host started may outlive
   * it (on Windows, Node's job lets a child's own children break away), and a folder stays while any of that does, named.
   * Not this device itself, nor the tsx CLI that started it, whose command lines name its folder.
   */
  const removeFolders = (deadline: number, folders: OwnFolder[]) =>
    removeUnnamed({ folders, list: listProcessesHere, besides: [process.pid, process.ppid], remove: (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5 }), stays, sleep, now: Date.now, deadline })
  let finished: Promise<void> | undefined
  /** Settles as this device's stop begins, however it began: what a held start (`--hold-start`) waits for. */
  let stopBegan: () => void = () => undefined
  const stopping = new Promise<void>((resolve) => void (stopBegan = () => resolve()))
  /**
   * Stops the host, then removes this device's folders once nothing it started is left to write into them. Once, and
   * within `DEVICE_STOP_MS`, which its driver waits for.
   */
  const finish = () => {
    if (finished) return finished
    stopBegan()
    process.stderr.write("its stop has begun\n")
    return (finished = stopDevice({
    folders: () => deviceFolders({ root, hostFolder, remote: Boolean(values.listen), run: values.run }),
    quit: async () => {
      await quitHost({ child, location: hostLocation, listening, client, stays })
      await release?.()
      if (values["fail-stop"]) throw new Error("it was told to fail (--fail-stop)")
    },
    keep: Boolean(values.keep), removeFolders, exists: existsSync, contents: (path) => readdirSync(path, { recursive: true }).map(String), stays, sleep, now: Date.now,
  }))
  }
  let outcome: Promise<Stopped> | undefined
  /**
   * What this device's stop left, once it's over, and whether it was `done`: one that failed partway may have left its
   * host, which its driver then ends itself. Once, however many ways reached it (a signal and its driver's ask), so a
   * failure is said once.
   */
  const stopOutcome = (): Promise<Stopped> =>
    (outcome ??= finish().then(
      () => ({ left: stayed, done: true }),
      (error: Error) => {
        stays(`its stop failed: ${error.message}`)
        return { left: stayed, done: false }
      },
    ))
  /**
   * Ends this device through its stop, not asked for by its driver, once it has told its driver what that stop left:
   * a signal ends a device before its driver's `stop` comes (Ctrl-C reaches the driver too, whose cleanup asks each
   * device in turn), and what it couldn't undo is still the run's to count. A driver that's gone hears nothing, and
   * the write's failure or a second's wait ends it all the same.
   */
  let ended = false
  const end = (code: number) => {
    if (ended) return
    ended = true
    void stopOutcome().then((result) => {
      const exit = () => process.exit(code)
      process.stderr.write("its stop is over: telling its driver what it left\n")
      setTimeout(exit, 1_000).unref()
      channel.output.write(`${JSON.stringify({ ev: "stopped", ...result } satisfies DeviceLine)}\n`, exit)
    })
  }
  // The last resort, for an exit that came some other way: no time to wait for the host's own stop there, nor to look
  // for what it started, so its folders are left to its driver's cleanup or a later run's sweep.
  process.once("exit", () => killHost(child))
  // A signal (Ctrl-C reaches the whole group, a closed terminal, a task ended) ends this device through the same stop;
  // a second one while that runs waits for it rather than ending the process.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => end(128 + constants.signals[signal]))
  // Once the driver is gone a write to it fails (EPIPE): this device's cue to end through the same stop, not an
  // exception that would end it partway through. Anything else uncaught ends it that way too.
  for (const stream of new Set([channel.output, process.stdout, process.stderr])) stream.on("error", () => end(DRIVER_GONE))
  process.on("uncaughtException", (error) => {
    process.stderr.write(`${error.stack ?? error.message}\n`)
    end(1)
  })
  process.stderr.write(`its folder is ${root}\n`)
  // A driver that has sent nothing for this long is gone though its channel never closed (a dropped link): it pings.
  const silenceMs = values["driver-silence"] === undefined ? DRIVER_SILENCE_MS : Number(values["driver-silence"])
  const silence = watchSilence(silenceMs, () => {
    process.stderr.write(`its driver has sent nothing for ${silenceMs / 1000} s; stopping\n`)
    end(DRIVER_GONE)
  })
  say({ ev: "ready", at: now(), platform: process.platform })
  for await (const line of createInterface({ input: channel.input })) {
    silence.heard()
    const command = CommandSchema.safeParse(JSON.parse(line))
    if (!command.success) continue
    const { id, op, args } = command.data
    // A device that's stopping takes nothing new: the stop answers `stop` itself.
    if (finished && op !== "stop") {
      say({ id, error: "this device is stopping" })
      continue
    }
    // SAFETY: `op` is checked as one of the commands' own names first.
    const run: Op | undefined = Object.hasOwn(ops, op) ? ops[op as keyof typeof ops] : undefined
    if (!run) {
      say({ id, error: `no op ${op}` })
      continue
    }
    run(args).then((value) => say({ id, value: value ?? null }), (error: Error) => say({ id, error: error.stack ?? error.message }))
  }
  silence.stop()
  await finish()
  process.exit(stopAsked ? 0 : DRIVER_GONE)
}

/**
 * Ends a host whose device was killed outright, through the host's own stop by signal (SIGTERM to the group it leads),
 * and past 30 s kills that group. Whether it's gone. A process under that id that isn't a host of this checkout is
 * another's that took the id since: it's left alone, and the host counts as gone.
 */
async function endHost(pid: number): Promise<boolean> {
  // The entry its devices start their hosts from (`--host-folder`, a test's stand-in), so the check is the same one.
  const entry = join(hostCheckout, "dist-electron", "entry.js")
  const alive = () => spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.includes(entry)
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name)
    } catch {
      // Ended already.
    }
  }
  if (!alive()) return true
  signal("SIGTERM")
  for (const deadline = Date.now() + 30_000; alive() && Date.now() < deadline; await sleep(250));
  if (!alive()) return true
  signal("SIGKILL")
  await sleep(1_000)
  return !alive()
}

/** A loopback port free on this computer now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = AddressSchema.parse(server.address())
      server.close(() => resolve(port))
    })
  })
}

/* ---------------------------------------------------------- the driver's links */

/** A device's link to the fake gateway: a TCP proxy that counts what it carries and can stall or cut it. */
/**
 * A TCP link this driver can freeze (a sleeping computer: nothing moves, nothing closes) or cut (a dropped network),
 * counting the bytes each way; `delayMs` holds each chunk that long each way, as a cloud far off does.
 */
function link(name: string, upstreamPort: number, delayMs = 0) {
  type Pair = { a: Socket; b: Socket }
  const pairs = new Set<Pair>()
  let frozen = false
  let refusing = false
  const bytes = { up: 0, down: 0 }
  // Timers of one length fire in the order they were set, so a delayed stream keeps its order.
  const carry = (to: Socket, chunk: Buffer) => (delayMs ? void setTimeout(() => void (to.destroyed || to.write(chunk)), delayMs) : void to.write(chunk))
  const server: Server = createServer({ noDelay: true }, (a) => {
    if (refusing) return void a.resetAndDestroy()
    const b = connect({ port: upstreamPort, host: "127.0.0.1", noDelay: true })
    const pair: Pair = { a, b }
    pairs.add(pair)
    a.on("data", (chunk: Buffer) => {
      bytes.up += chunk.length
      carry(b, chunk)
    })
    b.on("data", (chunk: Buffer) => {
      bytes.down += chunk.length
      carry(a, chunk)
    })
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
    bytes,
    listen: (port = 0) => new Promise<number>((resolve, reject) => {
      server.once("error", reject)
      server.listen(port, "127.0.0.1", () => resolve(AddressSchema.parse(server.address()).port))
    }),
    freeze() {
      frozen = true
      for (const pair of pairs) {
        pair.a.pause()
        pair.b.pause()
      }
    },
    thaw() {
      frozen = false
      for (const pair of pairs) {
        pair.a.resume()
        pair.b.resume()
      }
    },
    cut() {
      frozen = false
      for (const { a, b } of pairs) {
        a.resetAndDestroy()
        b.resetAndDestroy()
      }
      pairs.clear()
    },
    /** Cuts the link and refuses it until `up`: a network gone for a while, not just a dropped connection. */
    down() {
      refusing = true
      this.cut()
    },
    up() {
      refusing = false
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

/* ---------------------------------------------------------- the driver */

/** Counts by kind, each less what it was at `before`. */
function since(before: Delivered["replies"], after: Delivered["replies"]): Delivered["replies"] {
  return Object.fromEntries(Object.entries(after).map(([kind, now]) => [kind, { n: now.n - (before[kind]?.n ?? 0), bytes: now.bytes - (before[kind]?.bytes ?? 0) }]))
}

/** A sign-in page as the host opened it, but naming the device `name`: two hosts on one computer share its name otherwise. */
function deviceNamed(page: string, name: string): string {
  const url = new URL(page)
  url.searchParams.set("device_name", name)
  return url.href
}

/** The fields that say how an item is kept, not what a desk draws of it: a record's entry and the live item differ in them. */
const KEPT_AS = new Set(["id", "anchor", "origin", "timestamp", "requestId"])

/** What a family's items show, as `items` wrote them, one JSON line each, with how each is kept left out. */
function shownWords(text: string): string {
  return text.split("\n").map((line) => JSON.stringify(JSON.parse(line, (key: string, value: JsonValue) => (KEPT_AS.has(key) ? undefined : value)))).join("\n")
}

/** Where two desks' drawings of an item part: the first character they differ at, and a little of each from there. */
function difference(key: string, mine: string | undefined, theirs: string | undefined): string {
  if (mine === undefined || theirs === undefined) return `${key}: ${mine === undefined ? "the owner" : "the watcher"} drew none of it`
  let at = 0
  while (at < mine.length && mine[at] === theirs[at]) at++
  const from = Math.max(0, at - 120)
  return `${key} at ${at} of ${mine.length}/${theirs.length}: owner …${mine.slice(from, at + 300)} | watcher …${theirs.slice(from, at + 300)}`
}

/** Aligns `it`'s clock with this one by the round trip that took least time. */
async function align(it: Peer): Promise<void> {
  let best = { rtt: Infinity, offset: 0 }
  for (let index = 0; index < 30; index++) {
    const sent = now()
    const there = CountSchema.parse(await it.ask("clock"))
    const back = now()
    if (back - sent < best.rtt) best = { rtt: back - sent, offset: there - (sent + back) / 2 }
  }
  it.offset = best.offset
  it.bound = best.rtt / 2
}

/**
 * How a rail open of one conversation went: how long after it was asked for it was listed, whether from a re-listing,
 * and its read's failure.
 */
interface Opened {
  listedMs: number
  relisted?: true
  failed?: string
}

/** What a run made that has to go however it ends, undone newest first. */
const cleanups: Array<() => Promise<void>> = []
/** Whether the run failed, when a device's log is worth keeping. */
let runFailed = false
/** Set once the run is ending: setup still under way makes nothing new. */
let ending = false
let cleaning: Promise<void> | undefined
/** Whether a cleanup step failed, so a run that left something says so in its exit code. */
let cleanupFailed = false
/** A cleanup step that didn't do its part: said, and counted in the exit code. */
function leftBehind(what: string): void {
  cleanupFailed = true
  progress(`cleaning up: ${what}`)
}
function cleanUp(): Promise<void> {
  ending = true
  return (cleaning ??= (async () => {
    // Until none are left: setup that was under way as the run began to end may have added more.
    while (cleanups.length)
      for (const each of cleanups.splice(0).reverse()) await each().catch((error: Error) => leftBehind(error.message))
  })())
}

async function driver(): Promise<void> {
  // Ctrl-C, a closed terminal or a SIGTERM undoes what the run made, as its end does; a second one waits for that.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      runFailed = true
      void cleanUp().finally(() => process.exit(128 + constants.signals[signal]))
    })
  // A terminal that closed fails the writes that report progress (EIO): nothing is left to show them to, and the cleanup
  // still has to run. A report that couldn't be written out fails the run once that's done. Anything else uncaught ends
  // the run through the cleanup too.
  let reportLost: string | undefined
  process.stdout.on("error", (error: Error) => void (reportLost ??= error.message))
  process.stderr.on("error", () => undefined)
  process.on("uncaughtException", (error) => {
    runFailed = true
    progress(error.stack ?? error.message)
    void cleanUp().finally(() => process.exit(1))
  })
  /** A run identity, so tasks of runs on the same remote computer never share a name. */
  const runId = randomUUID().slice(0, 8)
  const cloud = await fakeCloud({ records: !values["records-absent"] })
  cleanups.push(async () => {
    await cloud.close()
  })
  // How long this process's loop, which relays every link and answers as the cloud, kept them waiting: from the start, and steady.
  const wholeLoop = monitorEventLoopDelay({ resolution: 5 })
  wholeLoop.enable()
  const cloudPort = Number(new URL(cloud.url).port)
  await cloud.account()
  // The checkout `--fin`'s Fin works in, which goes with the run once the devices that may still write in it have
  // stopped: registered before they start, it's undone after them (newest first).
  const finRoot = values.fin ? mkdtempSync(join(values.root ? (mkdirSync(values.root, { recursive: true }), values.root) : tmpdir(), "fin-")) : undefined
  if (finRoot)
    cleanups.push(async () => {
      if (values.keep) return
      rmSync(finRoot, { recursive: true, force: true, maxRetries: 5 })
      progress(`removed the Fin's checkout ${finRoot}`)
    })
  const script = ["scripts/scorecard-sync.ts", "--role", "device"]
  const ownerRemote = values.owner === "remote"
  if (ownerRemote && !values.remote) throw new Error("--owner remote needs --remote <ssh host> and --remote-dir")
  const ownerLink = link("owner", cloudPort, Number(values["cloud-delay"]))
  const watcherLink = link("watcher", cloudPort, Number(values["cloud-delay"]))
  cleanups.push(async () => {
    ownerLink.close()
    watcherLink.close()
  })
  const ownerPort = await ownerLink.listen()
  const watcherPort = await watcherLink.listen()

  /** The tunnels to the remote computer, ended with the run (and, however it ends, with this process: `openTunnel`). */
  const tunnels: ChildProcess[] = []
  cleanups.push(async () => {
    for (const tunnel of tunnels) tunnel.kill()
  })
  /** Port forwards to the remote computer that end with this process, however it ends (`openTunnel`). */
  const tunnel = (...forwards: string[]) => {
    if (ending) throw new Error("the run is ending")
    const opened = openTunnel("ssh", tunnelArgs(forwards, TextSchema.parse(values.remote)), { run: runId, what: `the tunnel ${forwards.join(" ")}` })
    tunnels.push(opened.child)
    return opened
  }
  /** Something the run measures through ended before the run did: the run ends then, failed, not at its next use. */
  const lost = (what: string) => {
    if (ending) return
    runFailed = true
    progress(`${what} during the run; ending it`)
    void cleanUp().finally(() => process.exit(1))
  }
  /** A tunnel the run measures through, once it's up. */
  const carrying = async (what: string, { up, ended }: Pick<ReturnType<typeof tunnel>, "up" | "ended">) => {
    await up
    void ended.then((how) => lost(`the ${what} route: ${how}`))
  }
  /** A PowerShell script run on the remote computer, `what` it does, with `input` as its `$v`: its answer, in time. */
  const powershell = (what: string, script: string, input: JsonObject, withinMs = 120_000) =>
    boundedCommand("ssh", [...SSH_OPTIONS, TextSchema.parse(values.remote), ...REMOTE_BOOT], { what: `${what} on the remote computer`, input: remoteInput(script, input), withinMs })
  /** The port each device reaches its link at, on its own computer. */
  const linkPorts = new Map<string, number>()
  const dir = values.remote ? TextSchema.parse(values["remote-dir"]) : ""
  /** Removes tasks by name, ending each first, and files and folders by full path from the remote computer, then looks for each: what's still there. */
  const removeRemote = async ({ tasks, paths }: Sweep) => {
    if (!tasks.length && !paths.length) return []
    const left = (await powershell("removing", REMOVE, { tasks, paths }, 300_000)).trim()
    return left ? left.split(/\r?\n/) : []
  }
  /** Whether a file or folder is on the remote computer. */
  const remoteHas = async (path: string) => (await powershell(`looking for ${path}`, "Test-Path -LiteralPath $v.path", { path })).trim() === "True"
  /** The remote computer's processes, read and checked. */
  const remoteProcesses = async () => ProcessesSchema.parse(JSON.parse(await powershell("listing processes", LIST_PROCESSES, {})))
  // What the remote computer has of scorecard runs: where runners go, its temp folder, and what earlier runs left when
  // they were killed before their cleanup, which `sweep` picks out and this removes. A removal that fails is said, not a
  // failed run: it's what earlier runs left, not this one's.
  const earlier = values.remote ? await readEarlierRuns({ dir, root: values["remote-root"], list: (input) => powershell("listing what earlier runs left", LIST_RUNS, input) }) : undefined
  const remoteRuns = earlier?.runs
  if (remoteRuns && !remoteRuns.liveKnown) progress("couldn't list the remote computer's processes, so no earlier run can be told to be over: nothing of theirs is removed")
  if (earlier && remoteRuns) {
    const { swept } = earlier
    await removeRemote(swept).then((left) => {
      if (swept.tasks.length || swept.paths.length) progress(`removed what earlier runs left: ${[...swept.tasks, ...swept.paths].filter((what) => !left.includes(what)).join(", ")}`)
      if (left.length) progress(`couldn't remove what earlier runs left: ${left.join(", ")}`)
    }, (error: Error) => progress(`couldn't remove what earlier runs left: ${error.message}`))
    for (const stray of strayListeners(remoteRuns)) progress(stray)
  }
  /** Ports something on the remote computer listens on, which this run's own aren't drawn from. */
  const remotePortsTaken = new Set(remoteRuns?.ports)
  /** The ports this run uses there, drawn away from those and checked once forwarded (`remotePorts`). */
  const ports = remotePorts(remotePortsTaken, { say: progress, owners: async (port) => PortOwnersSchema.parse(JSON.parse(await powershell(`looking at port ${port}`, PORT_OWNERS, { port }))) })
  /** How a remote device and the Fin's project are wired (`linkThere`, `servedProject`). */
  const wiring: Wiring = {
    forwardLink: (open) => ports.forwardLink(open),
    tunnel,
    cleanup: (step) => void cleanups.push(step),
  }
  /** Where remote runners and their logs go: beside the checkout. */
  const runnerFolder = remoteRuns?.folder ?? ""
  /** Where a remote device keeps its folder: one of this run's own, which goes once nothing names it (`outlasting`). */
  const remoteHome = values["remote-root"] ?? remoteRuns?.temp ?? ""
  /** Devices the run stopped before its end (`--fin` stops the owner's): not lost, and their stop's answer counted. */
  const stoppedEarly = earlyStops()
  /**
   * Stops a device once it's reached, even one still starting as the run began to end: it answers once its host is
   * stopped and its folders are gone, and then ends. Its channel closing is what says it ended, not a guess at how long
   * that takes; one that doesn't answer or end in time is ended with its task. What it says stayed is counted, and so is
   * a folder of a device here that's still there once it has ended (one killed outright removes nothing).
   */
  const stop = async (name: string, reaching: Promise<Peer>, reachBy: number) => {
    // Reaching it has its own deadline; this one is past it, so nothing here waits on a device that never answers.
    const it = await Promise.race([reaching.catch(() => undefined), sleep(Math.max(0, reachBy + 5_000 - Date.now())).then(() => undefined)])
    if (!it) return
    // Its stop answers within its own bound, its host's stop and its folders' (DEVICE_STOP_MS): this waits that and more.
    // One that ended before it was asked (Ctrl-C reaches the devices here as well as this driver) said, as it ended,
    // what its own stop left.
    const answered = StoppedSchema.safeParse(await (stoppedEarly.answer(name) ?? askStop(() => it.ask("stop"), sleep)))
    const outcome = answered.success ? answered.data : await Promise.race([it.ownStop, sleep(5_000).then(() => undefined)])
    for (const what of outcome?.left ?? []) leftBehind(`the ${name} device: ${what}`)
    if (!(await Promise.race([it.gone.then(() => true), sleep(10_000).then(() => false)]))) return leftBehind(`the ${name} device didn't end when stopped`)
    if (values.keep || ![...it.folders].some((folder) => existsSync(folder))) return
    // A device here killed outright stopped nothing: its host goes through its own stop, by signal, as the device's
    // would have, and then its folders, once nothing it started is left to write into them (`outlasting`), as with any
    // folder of a device. One whose stop was done has stopped its host itself, whose process id may since be another's;
    // one whose stop failed may have stopped it first, or not.
    if (!outcome?.done)
      for (const pid of it.hosts) {
        progress(outcome ? `the ${name} device's stop failed: stopping its host ${pid} here, should it still be there` : `the ${name} device ended without stopping its host ${pid}: stopping it here`)
        if (!(await endHost(pid))) leftBehind(`the ${name} device's host ${pid} didn't end`)
      }
    await removeUnnamed({
      folders: [...it.folders].filter((folder) => existsSync(folder)).map((folder) => ({ path: folder, mark: folder })),
      list: listProcessesHere, sleep, now: Date.now, deadline: Date.now() + FOLDERS_MS,
      stays: (what) => leftBehind(`the ${name} device: ${what}`),
      remove: (folder) => {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
        progress(`removed the ${name} device's folder ${folder}, which it left`)
      },
    })
  }
  /** A device reached as the run starts. One that ends before the run does has lost it: the run ends then, not at its next ask. */
  const reached = (name: string, it: Peer) => {
    if (ending) throw new Error("the run is ending")
    void it.gone.then((why) => stoppedEarly.stopped(name) || lost(`the ${name} device ${why}`))
    return it
  }
  /**
   * A device on this computer, or on the remote one. There a Windows host's pipe admits only its owner's logon, which
   * an SSH session isn't, so the device runs as a scheduled task of the person's (headless: nothing shows on their
   * screen) and is reached on a loopback port through a tunnel that also carries its link back here. What a device
   * makes is undone however the run ends, by a cleanup registered before anything of it exists, so it is undone before
   * the tunnels: the device stopped, then its task, runner, log and folder. A task ended from outside (`schtasks /End`,
   * Task Scheduler) ends its device with no signal, so the device undoes nothing itself: its runner, log and folder, and
   * whatever its host started that broke away, are this cleanup's, or, should this run end without one, the next run's
   * sweep's, once nothing names the run.
   */
  const start = async (name: string, remote: boolean, port: number): Promise<Peer> => {
    if (ending) throw new Error("the run is ending")
    // A device here keeps its data where the driver's is asked to be, and past the run with `--keep`, as one over SSH does.
    // Node itself rather than the tsx CLI, which relays only some signals and kills a child slow to take one: a device
    // has to get Ctrl-C and stop its host before it ends.
    if (!remote) {
      const channel = spawned(process.execPath, ["--import", "tsx", ...script, ...(values.root ? ["--root", values.root] : []), ...(values.codex ? ["--codex", values.codex] : []), ...(values.keep ? ["--keep"] : []), ...(values["host-folder"] ? ["--host-folder", hostCheckout] : []), ...(values["fail-stop"] ? ["--fail-stop"] : [])], { ...process.env, TSX_TSCONFIG_PATH: "tsconfig.scripts.json" })
      const reachBy = Date.now() + 120_000
      const reaching = peer(name, channel, { readyWithinMs: reachBy - Date.now() })
      cleanups.push(async () => {
        await stop(name, reaching, reachBy)
        // Ended by its input closing, should it never have been reached.
        channel.output.end()
        if (!(await Promise.race([channel.exited.then(() => true), sleep(70_000).then(() => false)]))) leftBehind(`the ${name} device didn't end`)
      })
      return reached(name, await reaching)
    }
    const task = `MakoScorecard-${runId}-${name}`
    const runner = `${runnerFolder}\\${task}.cmd`
    const log = `${runnerFolder}\\${task}.log`
    const home = `${remoteHome}\\${task}`
    // The port the device listens on there, and its command, which is also how its processes are told from any other.
    const devicePort = ports.device()
    const deviceArgs = deviceCommand({ port: devicePort, run: runId, home, codex: values["remote-codex"], keep: Boolean(values.keep) })
    /** Writing its runner and making its task, then reaching the device: what the cleanup waits for, and stops. */
    let made: Promise<unknown> | undefined
    let reaching: Promise<Peer> | undefined
    let reachBy = 0
    cleanups.push(async () => {
      // A runner still being written as the run began to end lands before it's removed, not after.
      if (made && !(await Promise.race([made.then(() => true, () => true), sleep(60_000).then(() => false)]))) leftBehind(`${task}'s runner and task were still being made`)
      // Stopped through its own stop and ended by its own processes, and nothing of it removed unless that's certain
      // (`cleanUpDevice`). Its log comes here, beside the report (or in the temp folder), before it goes from there,
      // when the run failed or something stayed: what explains it is in there. A device whose driver had gone removed it.
      const shown = reaching
      await cleanUpDevice({
        task, runner, log, home, keep: Boolean(values.keep), deviceArgs,
        stop: shown && (() => stop(name, shown, reachBy)),
        afterStop: async (ended) => {
          if (!shown || !(runFailed || cleanupFailed || values.keep || !ended)) return
          const here = values.out ? `${values.out}.${task}.log` : join(tmpdir(), `${task}.log`)
          if (!(await remoteHas(log).catch(() => true))) {
            progress(`${task}'s log is gone: its device ended as one whose driver had gone, which removes it`)
            return
          }
          await powershell(`copying ${task}'s log`, COPY_LOG, { path: log }).then((text) => {
            writeFileSync(here, text)
            progress(`${task}'s log: ${here}`)
          }, (error: Error) => leftBehind(`${task}'s log couldn't be copied, so it stays at ${log}: ${error.message}`))
        },
        has: remoteHas,
        list: remoteProcesses,
        end: async (targets) => void (await powershell(`ending ${task}'s device`, END_PROCESSES, endProcessesInput(targets))),
        remove: removeRemote,
        leftBehind, sleep, now: Date.now,
      })
    })
    // The device's loopback port: free here, which the tunnel forwards to the port it listens on there (drawn from those
    // nothing listened on there when the run began). Another run's
    // device that drew the same port there turns this driver away (the run's identity goes first), so one run can't stop
    // another's device; this one finds its port taken and says so in its log.
    const localPort = await freePort()
    // Its link's port there is one of its own, not the ephemeral one its link listens on here: Windows reserves ranges
    // among those for Hyper-V and WSL. It's drawn below them, and drawn again should it be taken there. The tunnel is up
    // before the runner is written, so the run is alive to a sweep for as long as its runner and task are.
    // One another process listens on too (a stale tunnel's) is given up for another: Windows lets a second listener
    // share a port, and the device might reach that one, never its own link (`forwardPort`).
    // Under `--fin` both devices name the cloud by one address (`finCloud`): the device here reaches its own link at this
    // one's port there, so it's a port free on both computers.
    const other = name === "owner" ? { name: watcherLink.name, port: watcherPort } : { name: ownerLink.name, port: ownerPort }
    const linked = await linkThere({ ...wiring, link }, { fin: values.fin, name, other, localPort, devicePort, port }).catch((error: Error) => {
      throw new Error(`the ${name} device's link couldn't be set up: ${error.message}`)
    })
    linkPorts.set(name, linked.port)
    const tunnelEnded = linked.tunnel.ended
    if (ending) throw new Error("the run is ending")
    let tunnelGone: string | undefined
    void tunnelEnded.then((how) => void (tunnelGone = how))
    const runnerText = runnerScript({ dir, args: ["--tsconfig", "tsconfig.scripts.json", ...deviceArgs], log })
    // The runner written, and its task made and run, in one command, so a driver ended partway can't leave a task that
    // never runs. The task ends itself (MAKE_TASK), so it goes even if no run comes back to remove it; nothing relies on
    // it once it has started: a run is told to be alive, and its device ended, by its own processes. Then reached even once
    // the run is ending, so a device still starting then is stopped through its own stop: within 3 minutes of being
    // asked for, each try at its port waiting only so long for it to speak.
    made = powershell(`making ${task}`, MAKE_TASK, { runner, text: runnerText, task })
    reachBy = Date.now() + 200_000
    reaching = made.then(async () => {
      for (const deadline = reachBy; ; await sleep(1_000)) {
        if (tunnelGone !== undefined) throw new Error(`the ${name} device's ${tunnelGone}; its log is ${log}`)
        try {
          return await peer(name, await connected(localPort, runId), { readyWithinMs: Math.max(1_000, deadline - Date.now()) })
        } catch (error) {
          if (Date.now() > deadline) throw new Error(`the ${name} device never answered: ${String(error)}; its log is ${log}`)
        }
      }
    })
    return reached(name, await reaching)
  }
  const owner = await start("owner", ownerRemote, ownerPort)
  const watcher = await start("watcher", !ownerRemote && Boolean(values.remote), watcherPort)
  // The owner's device stopped partway, as a device that goes quiet (`--fin`): stopped by the run, it isn't lost.
  const stopOwner = async () => void (await stoppedEarly.stop(owner.name, () => askStop(() => owner.ask("stop"), sleep)))
  await Promise.all([align(owner), align(watcher)])
  progress(`owner ${owner.platform} offset ${owner.offset.toFixed(1)} ±${owner.bound.toFixed(1)} ms; watcher ${watcher.platform} offset ${watcher.offset.toFixed(1)} ±${watcher.bound.toFixed(1)} ms`)

  // Direct: the owner listens on a port chosen here, which reaches it through `directLink`, so a cut or a stall takes
  // the direct route down with the cloud's. Both on this computer, the watcher reaches it as it is, undisturbed, unless
  // `--disturb-direct`: then the owner listens on another port and says its route is on the link's. Its port is one
  // nothing listens on there either, and one the remote computer listens on for it (with the watcher there) is checked
  // to be the tunnel's alone, as a device's link's is (`forwardPort`).
  let directPort: number
  let directLink: ReturnType<typeof link> | undefined
  if (values.direct && values.remote) {
    const carried = await freePort()
    if (ownerRemote) {
      directPort = ports.direct()
      await carrying("direct route's", tunnel("-L", `${carried}:127.0.0.1:${directPort}`))
      directLink = link("direct", carried)
      cleanups.push(async () => {
        directLink?.close()
      })
      await directLink.listen(directPort)
    } else {
      const forwarded = await ports.forwardDirect((at) => tunnel("-R", `${at}:127.0.0.1:${carried}`))
      directPort = forwarded.port
      directLink = link("direct", directPort)
      cleanups.push(async () => {
        directLink?.close()
      })
      await directLink.listen(carried)
      await carrying("direct route's", forwarded.tunnel)
    }
  } else directPort = await freePort()
  let saidPort: number | undefined
  if (values.direct && !values.remote && values["disturb-direct"]) {
    saidPort = await drawApart(freePort, directPort)
    directLink = link("direct", directPort)
    cleanups.push(async () => {
      directLink?.close()
    })
    await directLink.listen(saidPort)
  }
  const signIn = async (it: Peer, port: number, isOwner: boolean) => {
    // Every device-trust object names the cloud's origin, so for `--fin` both devices reach it at the one URL.
    const started = StartedSchema.parse(await it.ask("start", { name: it.name, cloud: signInCloud({ fin: values.fin, remote: Boolean(values.remote), cloudUrl: cloud.url, linkPorts, name: it.name, port }), owner: isOwner, words: Number(values.words), pace: Number(values.pace), direct: values.direct, ...(values.direct && isOwner && { directPort, ...(saidPort !== undefined && { saidPort }) }), ...(values.fin && { fin: true }) }))
    if (started.signIn) await it.ask("fetch", { url: cloud.signInCallback(values.fin ? deviceNamed(started.signIn, it.name) : started.signIn) })
    const deviceId = TextSchema.parse(await it.ask("signedIn"))
    await it.ask("desk")
    return { ...started, deviceId }
  }
  if (values["stop-owner-early"]) {
    // Its start waits on a stand-in host that never signs in: once that host has started, the owner goes as it does in
    // `--fin`'s proof, and the run, still waiting on its sign-in, goes on until it's ended.
    await firstHost(owner, signIn(owner, ownerPort, true), 120_000, sleep)
    await stopOwner()
    progress("stopped the owner's device early")
    await new Promise<never>(() => undefined)
  }
  const [ownerHost, watcherHost] = await Promise.all([signIn(owner, ownerPort, true), signIn(watcher, watcherPort, false)])
  progress(`signed in: owner ${ownerHost.deviceId} (${owner.platform}), watcher ${watcherHost.deviceId} (${watcher.platform})`)

  const conversation = randomUUID()
  const approvals = randomUUID()
  const kinds = KindsSchema.parse(values.only?.split(",") ?? KINDS)
  // One route, for what the report names and what measuring waits on, which it names too (`watchedBy`).
  const route: Route = values.direct ? "direct" : "cloud"
  const watch = ownerWatched(route, (channel) => owner.ask("call", { channel, args: [] }))
  const head = { at: new Date().toISOString(), owner: owner.platform, watcher: watcher.platform, route, watchedBy: watch.reading, records: values["records-absent"] ? "absent" : "kept", cloudDelayMs: Number(values["cloud-delay"]), clockBound: Math.max(owner.bound, watcher.bound) }

  const idle = async (it: Peer, id: string, ms = 120_000) => {
    for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(100)) {
      const held = StatusSchema.parse(await it.ask("status", { conversation: id }))
      if (held?.status === "ready" || held?.status === "failed") return held.status
    }
    throw new Error(`${it.name}: ${id} never settled`)
  }
  // When the owner was asked to create each, by the driver's clock: how long the watcher's desk took to list it from
  // then is a person's wait.
  const created = new Map([[conversation, await stampedBefore(now, () => owner.ask("call", { channel: "mako:live-start", args: ["codex", ownerHost.api, { conversationId: conversation, modeId: "access:full", title: "Scorecard", initialRequest: { id: randomUUID(), text: "CARD-text-0 hello", attachments: [] } }] }))]])
  // The watcher's desk starts on the conversation as its owner creates it, as a window opening on the one the app last
  // showed: on a slow link it isn't listed there yet, and the start holds it for the listing.
  // Not under `--fin`, whose proof has the watcher's desk open what it checks, and ends before this would be awaited.
  const restoring = values.fin ? undefined : watcher.ask("restore", { conversation })
  // Awaited once the owner's first turn is done; a run that stops before then says why it stopped, not this.
  restoring?.catch(() => {})
  await owner.ask("open", { conversation })
  // The owner's turn must reach the stand-in model: a harness that found a real sign-in stops the scorecard here.
  let heard = false
  for (const deadline = Date.now() + 240_000; !heard && Date.now() < deadline; await sleep(250))
    heard = FlagSchema.parse(await owner.ask("heard", { text: "CARD-text-0" }))
  const firstTurn = heard ? await idle(owner, conversation) : "unheard"
  if (!heard) {
    const requests = JSON.stringify(await owner.ask("prompts")).length
    throw new Error(`the owner's first turn (${firstTurn}, ${requests} bytes of requests) never reached the stand-in model: its harness may have used a real sign-in; stopping`)
  }
  if (finRoot) {
    // The watcher on another computer clones the Fin's project from here, at an address that names it on both.
    const served = await servedProject({ ...wiring, carrying }, { remote: Boolean(values.remote), root: finRoot })
    const report = await placedFinProof(owner, watcher, conversation, watcher.name, finRoot, () => cloud.listed(), (id) => cloud.linkOf(id)?.up, stopOwner, served)
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2))
    await cleanUp()
    if (reportLost) progress(`the report couldn't be written out: ${reportLost}`)
    process.exit(report.ok && !cleanupFailed && !reportLost ? 0 : 1)
  }
  created.set(approvals, await stampedBefore(now, () => owner.ask("call", { channel: "mako:live-start", args: ["codex", ownerHost.api, { conversationId: approvals, modeId: "access:ask", title: "Scorecard approvals", initialRequest: { id: randomUUID(), text: "CARD-text-0 hello", attachments: [] } }] })))
  await owner.ask("open", { conversation: approvals })
  await idle(owner, approvals)
  progress(`tools offered: ${JSON.stringify(await owner.ask("tools"))}`)
  if (process.env.SCORECARD_PROMPTS) await owner.ask("dumpPrompt", { path: process.env.SCORECARD_PROMPTS })
  const restored = RestoredSchema.parse(await restoring)
  progress(`the watcher's desk opened the conversation at its start, ${restored.held ? "held until it was listed" : "listed already"}, read ${Math.round(restored.ms)} ms later`)
  // The watcher opens both, as a desk opening them from its rail: each once it's listed, waited for once. One whose
  // read then fails is said as not opened, so what it then didn't draw isn't taken for drawn nothing.
  const unopened: Opened = { listedMs: NaN }
  const opens = { main: unopened, approvals: unopened }
  for (const [name, id] of [["main", conversation], ["approvals", approvals]] as const) {
    // The device answers with the stack; its first line is the failure.
    const asked = await watcher.ask("open", { conversation: id, rail: true, name }).catch((error: Error) => {
      throw new Error(error.message.split("\n")[0])
    })
    const { listedAt, relisted, failed } = RailOpenedSchema.parse(asked)
    opens[name] = { listedMs: listedAfter(listedAt, watcher.offset, created.get(id) ?? NaN), ...relisted && { relisted }, ...failed !== undefined && { failed } }
    progress(`the watcher's desk listed ${listedWords(name, opens[name].listedMs, watcher.bound, relisted === true)} after its owner was asked to create it${failed === undefined ? "" : `; its read then failed (${failed}), so it isn't open`}`)
  }
  // Each read starts the watcher's host following the owner's stream of it. Measuring waits until the owner's host
  // knows, so the first item measured isn't waiting on that: until then the owner relays nothing of it. Through the
  // cloud, that's the cloud telling it (its sync readings' `owner.watched`), one cloud delay after the watcher's
  // subscribe reached the cloud; over `--direct`, a watcher of its own listener having them (`server.watching`), the
  // route the report names. Only the watcher watches, so the count is enough. The driver asks over its own channel to
  // the owner, which the cloud's delay doesn't slow.
  const watched = await untilWatched(watch, 2, 60_000, "main and approvals", { now, pause: sleep })
  progress(`the owner's host knew ${watched} of its conversations watched ${routeWords(route)} (${watch.reading}); measuring`)
  const notOpened = (kind: Kind) => opens[openedFor(kind)].failed !== undefined

  type Drawn = { kind?: string; sha256?: string; size?: number; error?: string }
  type Sample = { kind: Kind; round: number; disturbance: string; markers: string[]; ownerAt: Array<number | undefined>; watcherAt: Array<number | undefined>; complete: boolean | null; diff?: string; sameWords?: boolean; error?: string; outcome?: string; writeMs?: number; openMs?: number; image?: { owner: Drawn; watcher: Drawn }; ownerTurn?: string }
  const samples: Sample[] = []
  const markersOf = (kind: Kind, n: number): string[] => {
    switch (kind) {
      case "text": return words("text", n, Number(values.words))
      case "watcher-send": return [...words("sent", n, 1), ...words("reply", n, Number(values.words))]
      case "thinking": return words("thk", n, 40)
      case "command": return words("out", n, 2)
      case "large-output": return [`mkbig${n}w1`, `mkbig${n}w1500`]
      case "edit": return words("edit", n, 20)
      case "plan": return words("plan", n, 4)
      case "image": return [`mkimg${n}w1`]
      case "question": return words("quest", n, 3)
      case "approval": return [`mkask${n}w1`, `mkask${n}w2`]
    }
  }
  let n = 0
  /** One item of `kind`: made on the owner, timed on both desks, compared once both settle. */
  const item = async (kind: Kind, round: number, disturbance: "none" | "cut" | "stall" | "owner-stall" | "owner-blip") => {
    n += 1
    const id = kind === "approval" ? approvals : conversation
    const markers = markersOf(kind, n)
    const sample: Sample = { kind, round, disturbance, markers, ownerAt: [], watcherAt: [], complete: null }
    try {
      let answeredAt: number | undefined
      // The approval the watcher answered: an owner turn still asking it waits on an answer the watcher's route lost.
      let answered: string | undefined
      const text = `CARD-${kind}-${n} ${kind === "watcher-send" ? `mksent${n}w1 from the watcher` : "please"}`
      // The watcher's write is made while its link is down: the disturbance starts with it rather than after the prompt.
      const during = values["write-while-down"] && disturbance !== "none" && (kind === "approval" || kind === "question" || kind === "watcher-send")
      const disturb = async () => {
        if (disturbance === "cut" && during) {
          watcherLink.down()
          directLink?.down()
          await sleep(8_000)
          watcherLink.up()
          directLink?.up()
        } else if (disturbance === "cut") {
          watcherLink.cut()
          directLink?.cut()
        }
        if (disturbance === "stall") {
          watcherLink.freeze()
          directLink?.freeze()
          await sleep(8_000)
          watcherLink.thaw()
          directLink?.thaw()
        }
        if (disturbance === "owner-stall") {
          ownerLink.freeze()
          directLink?.freeze()
          await sleep(8_000)
          ownerLink.thaw()
          directLink?.thaw()
        }
        if (disturbance === "owner-blip") {
          // The owner's link drops with the watcher's write on its way to it (held in the frozen link, a second after
          // the write), and is back five seconds later: well within the account's quiet threshold, so never said quiet.
          ownerLink.freeze()
          directLink?.freeze()
          await sleep(2_000)
          ownerLink.down()
          directLink?.down()
          await sleep(5_000)
          ownerLink.up()
          directLink?.up()
        }
      }
      let disturbed = disturbance === "none" || during ? Promise.resolve() : sleep(200).then(disturb)
      /** The watcher's write, a second into the disturbance when `during`: whether it went through, and when it was made. */
      const write = async (channel: string, args: JsonValue[]) => {
        if (during) {
          disturbed = disturb()
          await sleep(1_000)
        }
        const at = now()
        sample.outcome = await watcher.ask("call", { channel, args }).then(() => "applied", (error: Error) => error.message.split("\n")[0]!)
        if (sample.outcome !== "applied") sample.error = `the watcher's write: ${sample.outcome}`
        return at
      }
      let sentAt = now()
      if (kind === "watcher-send") sentAt = await write("mako:live-prompt", [id, randomUUID(), text, []])
      else await owner.ask("call", { channel: "mako:live-prompt", args: [id, randomUUID(), text, []] })
      let questionLanded: Promise<number | undefined> | undefined
      if (kind === "question" && values["write-while-down"]) {
        // Asked on the owner; answered from the watcher's question form, as the person would. It goes as the request of its id.
        let question: z.infer<typeof QuestionSchema> | undefined
        for (const deadline = Date.now() + 60_000; !(question = MaybeQuestionSchema.parse(await watcher.ask("question", { conversation: id })) ?? undefined); await sleep(50))
          if (Date.now() > deadline) throw new Error("the watcher never drew the question")
        const asked = question
        const answers = Object.fromEntries(asked.native.questions.map((each) => [each.id, [each.options[0]?.value ?? each.options[0]?.label ?? "yes"]]))
        const answering = write("mako:live-permission", [id, asked.id, { kind: "answers", answers }])
        questionLanded = (async () => {
          for (const deadline = Date.now() + 90_000; Date.now() < deadline; await sleep(50))
            if (await owner.ask("holds", { conversation: id, request: asked.id })) return now()
          return undefined
        })()
        answeredAt = await answering
      }
      if (kind === "approval") {
        // Asked on the owner; answered from the watcher once its desk draws it and its computer is awake, as the person would.
        await disturbed
        for (const deadline = Date.now() + 60_000; !watcher.seen.has(`mkask${n}w1`); await sleep(50)) {
          if (Date.now() <= deadline) continue
          const status = StatusSchema.parse(await owner.ask("status", { conversation: id }))
          sample.ownerTurn = undrawnApproval(owner.seen.has(`mkask${n}w1`), status?.status)
          throw new Error(`the watcher never drew the approval; the owner ${owner.seen.has(`mkask${n}w1`) ? "drew" : "never drew"} it, asking ${JSON.stringify(await owner.ask("approval", { conversation: id }))}, status ${JSON.stringify(status)}`)
        }
        // The command shows in its call as its approval is asked: what's answered is the approval the watcher holds.
        let permission: z.infer<typeof PermissionSchema> | undefined
        for (const deadline = Date.now() + 30_000; !(permission = MaybePermissionSchema.parse(await watcher.ask("approval", { conversation: id })) ?? undefined); await sleep(50))
          if (Date.now() > deadline) throw new Error("the watcher drew the command but never its approval")
        const allow = permission.options.find((option) => option.kind === "allow_once") ?? permission.options[0]!
        answered = permission.id
        answeredAt = await write("mako:live-permission", [id, permission.id, { kind: "choice", optionId: allow.optionId }])
      }
      await disturbed
      await sleep(500)
      // A turn that failed on the owner draws nothing on either desk: say so, rather than leave it to look like a sync gap.
      let ended: string
      try {
        ended = await idle(owner, id)
      } catch (error) {
        const unsettled = await unsettledTurn(async () => MaybePermissionSchema.parse(await owner.ask("approval", { conversation: id }))?.id ?? null, answered)
        sample.ownerTurn = unsettled.ownerTurn
        throw new Error(`${error instanceof Error ? error.message : String(error)}: ${unsettled.why}`)
      }
      if (ended !== "ready") sample.ownerTurn = ended
      // What the watcher still has to catch up, after a disturbance or a slow link.
      for (const deadline = Date.now() + 30_000; Date.now() < deadline && markers.some((marker) => !watcher.seen.has(marker)); await sleep(100));
      await sleep(1_000)
      // A write from the watcher: from its call to the owner's desk drawing what it caused.
      const caused = kind === "approval" ? { from: answeredAt, marker: `mkask${n}w2` } : kind === "watcher-send" ? { from: sentAt, marker: `mksent${n}w1` } : undefined
      const landed = caused?.from !== undefined ? owner.seen.get(caused.marker) : questionLanded && await questionLanded
      const from = caused?.from ?? answeredAt
      if (from !== undefined && landed !== undefined) sample.writeMs = Math.round(landed - from)
      // A long output's rest is read when its row opens: opened on both, its last line is shown once it's read.
      if (kind === "large-output") {
        const opened = now()
        const [mineOpened, theirsOpened] = await Promise.all([owner.ask("expand", { conversation: id, call: `call_big${n}` }), watcher.ask("expand", { conversation: id, call: `call_big${n}` })])
        sample.openMs = Math.round(now() - opened)
        if (!mineOpened && !theirsOpened) sample.openMs = undefined
      }
      sample.ownerAt = markers.map((marker) => owner.seen.get(marker))
      sample.watcherAt = markers.map((marker) => watcher.seen.get(marker))
      const family = `${FAMILY[kind]}${n}`
      const [mine, theirs] = await Promise.all([owner.ask("items", { conversation: id }), watcher.ask("items", { conversation: id })]).then((both) => both.map((each) => ItemsSchema.parse(each)))
      const families = kind === "watcher-send" ? [`sent${n}`, `reply${n}`] : [family]
      const differs = families.filter((key) => mine?.[key] !== theirs?.[key])
      sample.complete = families.every((key) => mine?.[key] !== undefined) ? differs.length === 0 : null
      if (differs.length) sample.diff = differs.map((key) => difference(key, mine?.[key], theirs?.[key])).join("\n")
      // Whether what differs is only how the items are kept: the same words shown, under other ids on one of the two desks.
      if (differs.length) sample.sameWords = differs.every((key) => mine?.[key] !== undefined && theirs?.[key] !== undefined && shownWords(mine[key]) === shownWords(theirs[key]))
      if (kind === "image") {
        // An image is complete where the watcher's desk loads the same bytes the owner's does, however it's carried.
        const [ownerImage, watcherImage] = await Promise.all([owner.ask("media", { conversation: id, name: `mkimg${n}w1.png` }), watcher.ask("media", { conversation: id, name: `mkimg${n}w1.png` })]).then((both) => both.map((each) => MediaSchema.parse(each)))
        sample.image = { owner: ownerImage!, watcher: watcherImage! }
        sample.complete = Boolean(ownerImage!.sha256) && ownerImage!.sha256 === watcherImage!.sha256
      }
    } catch (error) {
      sample.error = error instanceof Error ? error.message : String(error)
    }
    samples.push(sample)
    const shown = sample.watcherAt.filter((at) => at !== undefined).length
    progress(`${kind} #${n} (${disturbance}): watcher drew ${shown}/${markers.length}, complete ${sample.complete}${sample.ownerTurn ? `, owner turn ${sample.ownerTurn}` : ""}${sample.error ? `, error ${sample.error}` : ""}`)
  }

  const steadyLoop = monitorEventLoopDelay({ resolution: 5 })
  const recordsBusyBefore = cloud.recordsBusy().ms
  steadyLoop.enable()
  const bytesBefore = { owner: { ...ownerLink.bytes }, watcher: { ...watcherLink.bytes }, direct: { ...directLink?.bytes } }
  const deliveredBefore = cloud.delivered()
  for (let round = 1; round <= Number(values.rounds); round++) for (const kind of kinds) await item(kind, round, "none")
  const deliveredAfter = cloud.delivered()
  steadyLoop.disable()
  const recordsBusySteady = cloud.recordsBusy().ms - recordsBusyBefore
  const watcherSteady = await watcher.ask("counts")
  // What the watcher's subscriptions were sent while nothing was disturbed, and how much of it was a resent history page.
  const delivered = {
    frames: deliveredAfter.frames - deliveredBefore.frames, bytes: deliveredAfter.bytes - deliveredBefore.bytes,
    baseFrames: deliveredAfter.baseFrames - deliveredBefore.baseFrames, baseBytes: deliveredAfter.baseBytes - deliveredBefore.baseBytes,
    replies: since(deliveredBefore.replies, deliveredAfter.replies),
    uploaded: since(deliveredBefore.uploaded, deliveredAfter.uploaded),
    // Each device's records under its role, so the owner's uploads aren't mixed with the watcher's.
    records: Object.fromEntries(Object.entries(since(deliveredBefore.records, deliveredAfter.records)).map(([key, taken]) => [key.replace(ownerHost.deviceId, "owner").replace(watcherHost.deviceId, "watcher"), taken])),
  } satisfies Delivered
  const steadyBytes = { ownerUp: ownerLink.bytes.up - bytesBefore.owner.up, watcherDown: watcherLink.bytes.down - bytesBefore.watcher.down, ...(directLink && { directDown: directLink.bytes.down - (bytesBefore.direct.down ?? 0) }), delivered }
  for (const disturbance of ["cut", "stall", "owner-stall", "owner-blip"] as const)
    for (let round = 0; round < DISTURB_ROUNDS; round++) for (const kind of kinds) await item(kind, round, disturbance)
  wholeLoop.disable()
  const ms = (ns: number) => Math.round(ns / 1e4) / 100
  const loopOf = (histogram: IntervalHistogram) => ({ p50Ms: ms(histogram.percentile(50)), p99Ms: ms(histogram.percentile(99)), maxMs: ms(histogram.max) })
  // The relay's loop, and of it the records routes' answers: a stand-in busy on uploads would hold every link it relays.
  const recordsBusy = cloud.recordsBusy()
  const driverLoop = {
    steady: { ...loopOf(steadyLoop), recordsBusyMs: Math.round(recordsBusySteady) },
    all: { ...loopOf(wholeLoop), recordsBusyMs: Math.round(recordsBusy.ms), recordsLongestMs: ms(recordsBusy.longestMs * 1e6) },
  }

  /* -- the scorecard */
  const pct = (xs: number[], p: number) => (xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]! * 10) / 10 : null)
  const card = kinds.map((kind) => {
    const steady = samples.filter((sample) => sample.kind === kind && sample.disturbance === "none")
    // A long output's last line is read when its row opens on each desk (`openMs`), so only its first line is pushed.
    const lags = steady.flatMap((sample) => sample.markers.flatMap((_, index) => {
      if (kind === "large-output" && index > 0) return []
      const mine = sample.ownerAt[index], theirs = sample.watcherAt[index]
      return mine === undefined || theirs === undefined ? [] : [theirs - mine]
    })).sort((a, b) => a - b)
    const drawn = steady.reduce((sum, sample) => sum + sample.watcherAt.filter((at) => at !== undefined).length, 0)
    const total = steady.reduce((sum, sample) => sum + sample.markers.length, 0)
    const survived = (disturbance: string) => caughtUp(samples.filter((each) => each.kind === kind && each.disturbance === disturbance))
    return {
      kind,
      shown: notOpened(kind) ? `not opened (${drawn}/${total})` : `${drawn}/${total}`,
      complete: steady.every((sample) => sample.complete === true) ? "yes" : steady.some((sample) => sample.complete === false) ? "no" : "unknown",
      p50: pct(lags, 50),
      p90: pct(lags, 90),
      cut: survived("cut"),
      stall: survived("stall"),
      ownerStall: survived("owner-stall"),
      ownerBlip: survived("owner-blip"),
      writeMs: steady.flatMap((sample) => (sample.writeMs === undefined ? [] : [sample.writeMs])),
      openMs: steady.flatMap((sample) => (sample.openMs === undefined ? [] : [sample.openMs])),
      // Each write the watcher made under a disturbance: whether it went through, and how long until the owner drew it.
      writes: samples.filter((sample) => sample.kind === kind && sample.disturbance !== "none" && sample.outcome !== undefined)
        .map(({ disturbance, outcome, writeMs }) => ({ disturbance, outcome, writeMs })),
      errors: steady.flatMap((sample) => (sample.error ? [sample.error] : [])),
    }
  })
  const table = ["| kind | shown | complete | p50 ms | p90 ms | link cut | watcher asleep | owner asleep | owner relinks |", "|---|---|---|---|---|---|---|---|---|",
    ...card.map((row) => `| ${row.kind} | ${row.shown} | ${row.complete} | ${row.p50 ?? "-"} | ${row.p90 ?? "-"} | ${row.cut ?? "-"} | ${row.stall ?? "-"} | ${row.ownerStall ?? "-"} | ${row.ownerBlip ?? "-"} |`),
    "", `listed by the watcher's desk after its owner was asked to create it: ${listedWords("main", opens.main.listedMs, watcher.bound, opens.main.relisted === true)}, ${listedWords("approvals", opens.approvals.listedMs, watcher.bound, opens.approvals.relisted === true)}`].join("\n")
  const report = {
    ...head,
    card,
    opens,
    steadyBytes,
    driverLoop,
    // What the owner's direct listener carried: none of the watcher's calls or updates means it went through the cloud.
    ...(values.direct && { direct: { port: directPort, carried: directLink?.bytes, reading: await owner.ask("call", { channel: "mako:direct-routes-reading", args: [] }) } }),
    watcherSteady,
    watcherCounts: await watcher.ask("counts"),
    ownerCounts: await owner.ask("counts"),
    samples: samples.map(({ ownerAt: _o, watcherAt: _w, ...rest }) => rest).filter((sample) => sample.diff || sample.error || sample.complete === false || sample.image || sample.ownerTurn),
    table,
  }
  process.stdout.write(`${table}\n\nsteady: owner sent ${steadyBytes.ownerUp} B, watcher took ${steadyBytes.watcherDown} B; its subscriptions ${delivered.frames} frames, ${delivered.bytes} B, of them ${delivered.baseFrames} carried a history page (${delivered.baseBytes} characters); replies ${JSON.stringify(delivered.replies)}; runtimes uploaded ${JSON.stringify(delivered.uploaded)}; records taken ${JSON.stringify(delivered.records)}; driver loop ${JSON.stringify(driverLoop)}\n`)
  for (const row of card) for (const each of row.writes) process.stdout.write(`write ${row.kind} (${each.disturbance}): ${each.outcome}${each.writeMs === undefined ? "" : ` in ${each.writeMs} ms`}\n`)
  if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2))
  await cleanUp()
  if (reportLost) progress(`the scorecard couldn't be written out: ${reportLost}`)
  process.exit(cleanupFailed || reportLost ? 1 : 0)
}

if (values.role === "device") await device()
else await driver().catch(async (error: Error) => {
  // A failed run leaves nothing behind either: its devices, their folders, tunnels and scheduled tasks go.
  runFailed = true
  await cleanUp()
  throw error
})
