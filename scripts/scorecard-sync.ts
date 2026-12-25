import { execFile, spawn, type ChildProcess } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { connect, createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"
import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks"
import { deflateSync } from "node:zlib"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { holdHostLease } from "@mako/host/base/host-idle"
import { createMakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { decodeRuntimeEvent, decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { invokeRuntime, invokeRuntimeEncoded, runtimeFile, runtimeInfo, subscribeRuntime } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { WINDOW_LIVE_FORM } from "@mako/protocol/live-form"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { fakeCloud, type Delivered } from "./lib/sync-bench-cloud.ts"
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
 * An item is complete when the watcher draws exactly what the owner draws for it, compared once the watcher holds the
 * revision the owner's desk held as its turn ended: a turn's last items carry no marker (its closing words, a call's
 * result), and how long after the owner the watcher held them is `lastMs`; one that never held it in 30 s is `behind`,
 * counted per kind and failing the disturbance it was in. Where the two differ, they're read
 * again for up to 30 s (`settle`): the revision each held as they were compared, and when they drew the same, or how
 * they still differ, say whether the watcher drew the item late or never.
 *
 * Kinds: streamed text, thinking, a command and its output, a large output (its rest read as its row opens), a file edit
 * and its diff, a plan, an image a tool viewed (complete when both desks load the same bytes), a question, an approval
 * (asked on the owner, answered from the watcher), and a message sent from the watcher.
 * Then each kind again while the watcher's link is cut, while it is stalled as a sleeping computer's is, and while the
 * owner's is. The
 * report says which is shown, complete, its p50 and p90, and whether it survived.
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
 * Before it measures anything the owner's first turn must reach the stand-in model, or the run stops: a harness that
 * found a real sign-in would answer it instead.
 *
 *   npm run scorecard:sync -- --remote <ssh host> --remote-dir <checkout there> [--owner local|remote] [--out <file>]
 *     [--direct --cloud-delay 30] [--rounds 3] [--only text,image] [--codex <folder with codex>] [--records-absent]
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
    words: { type: "string", default: "120" },
    pace: { type: "string", default: "20" },
    only: { type: "string" },
    listen: { type: "string" },
    keep: { type: "boolean", default: false },
    direct: { type: "boolean", default: false },
    /**
     * With `--direct` on one computer: the direct route goes through a link of its own, cut and stalled with the
     * cloud's, as it is between two computers (the owner says its route is on the link's port).
     */
    "disturb-direct": { type: "boolean", default: false },
    /** Milliseconds each way the cloud is from both devices: a real gateway is tens off, which a direct route beats. */
    "cloud-delay": { type: "string", default: "0" },
    "records-absent": { type: "boolean", default: false },
  },
})

const now = () => performance.timeOrigin + performance.now()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const progress = (line: string) => process.stderr.write(`${line}\n`)
const MARKER = /\bmk([a-z]+)(\d+)w(\d+)\b/g
/** How long two desks that differ are read again for, to tell an item drawn late from one never drawn. */
const SETTLE_MS = 30_000

/* ---------------------------------------------------------- the kinds */

/** The item kinds a round produces, in order, each in one turn of the owner's Thread. */
const KINDS = ["text", "thinking", "command", "large-output", "edit", "plan", "image", "question", "approval", "watcher-send"] as const
type Kind = (typeof KINDS)[number]

// Each schema is made once here: one made in a function is made and compiled again on every call.
const HeldSchema = z.object({ base: z.object({ entries: z.array(z.unknown()) }).loose().nullish(), blocks: z.array(z.unknown()).optional() }).loose().nullable()
const TextSchema = z.string()
const CountSchema = z.number()
const MaybeCountSchema = z.number().optional()
const FlagSchema = z.boolean()
const JsonSchema = z.json()
const JsonListSchema = z.array(z.json())
const KindSchema = z.enum(KINDS)
const KindsSchema = z.array(KindSchema)
const WhySchema = z.object({ why: z.string().optional() }).loose()
const AddressSchema = z.object({ port: z.number() })
const StartedSchema = z.object({ api: z.string(), signIn: z.string().optional(), status: z.string() }).loose()
const StatusSchema = z.object({ status: z.string(), revision: z.number().optional() }).loose().nullable()
/** An attachment the desk draws, carried inline or as a file. */
const AttachmentSchema = z.object({ name: z.string(), source: z.union([z.object({ kind: z.literal("inline"), data: z.string() }).loose(), z.object({ kind: z.literal("file"), path: z.string() }).loose()]) }).loose()
const ToolsSchema = z.object({ tools: z.array(z.object({ type: z.string().optional(), name: z.string().optional(), tools: z.array(z.object({ name: z.string().optional() }).loose()).optional(), parameters: z.object({ properties: z.record(z.string(), z.unknown()).optional() }).loose().optional() }).loose()) }).loose()
const PermissionSchema = z.object({ id: z.string(), options: z.array(z.object({ optionId: z.string(), kind: z.string().optional() }).loose()) }).loose()
const MaybePermissionSchema = PermissionSchema.nullable()
const ItemsSchema = z.record(z.string(), z.string())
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
type DeviceLine = { id: number; value: Answer } | { id: number; error: string } | { ev: "ready"; at: number; platform: string } | { ev: "seen"; marker: string; at: number } | { ev: "revision"; conversation: string; revision: number; at: number } | { ev: "events-ended"; at: number }
type Op = (args: JsonObject) => Promise<Answer>
const AccountSchema = z.object({
  state: z.object({ status: z.string(), url: z.string().optional(), device: z.object({ id: z.string() }).loose().optional(), account: z.object({ entitlements: z.array(z.string()) }).loose().optional() }).loose(),
}).loose()

/**
 * One device: its host, and a desk's state following conversations on it. Answers the driver's commands on stdin, one
 * JSON line each, and says what its desk drew as it drew it (`seen`), stamped with this computer's clock.
 */
async function device(): Promise<void> {
  // Over stdio, or, where the driver can't hold this process's stdio (a scheduled task), one loopback connection.
  const channel = values.listen ? await accepted(Number(values.listen)) : { input: process.stdin, output: process.stdout }
  const say = (message: DeviceLine) => channel.output.write(`${JSON.stringify(message)}\n`)
  const root = values.root ? (mkdirSync(values.root, { recursive: true }), mkdtempSync(join(values.root, "run-"))) : mkdtempSync(join(tmpdir(), "mako-scorecard-"))
  let child: ChildProcess | undefined
  let socket = ""
  let call: (channel: string, args: JsonValue[]) => ReturnType<typeof invokeRuntime> = async () => {
    throw new Error("no host yet")
  }
  const client = randomUUID()
  let release: (() => Promise<void>) | undefined
  let count = Number(values.words)
  const prompts: string[] = []
  /** Bytes the desk's host sent its window, by event type, and what its reads answered. */
  const carried = { events: new Map<string, { n: number; bytes: number }>(), reads: { n: 0, bytes: 0 } }
  const followed = new Set<string>()
  const seen = new Map<string, number>()
  const rereads: Array<{ at: number; why: string; bytes: number }> = []
  let state: typeof import("../src/state/live-recovery.ts") | undefined
  let acp: typeof import("../src/state/acp-state.ts") | undefined
  let projection: typeof import("../src/state/live-projection.ts") | undefined

  /** What the desk draws of `conversation`, as text: its transcript, its plan and files, the approval it asks and its Fins. */
  const drawn = (conversation: string) => {
    const held = acp?.acpStore.get().conversations[conversation]
    if (!held || held.kind !== "live" || !projection) return ""
    const shown = projection.projectAcp(held)
    return JSON.stringify({ messages: shown.messages, plan: shown.plan, files: shown.files, permission: held.permission, fins: held.nativeAgents })
  }
  /** The newest revision the desk has said it holds of each conversation. */
  const held = new Map<string, number>()
  const scan = () => {
    const at = now()
    for (const conversation of followed) {
      const revision = acp?.acpStore.get().conversations[conversation]?.revision
      if (revision !== undefined && revision > (held.get(conversation) ?? -1)) {
        held.set(conversation, revision)
        say({ ev: "revision", conversation, revision, at })
      }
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
      if (owner) {
        const model = await scriptedModel({
          pace: Number(args.pace ?? values.pace),
          received: (text) => void prompts.push(text.slice(0, 200_000)),
          reply: (heard) => cardReply(heard, count),
        })
        modelUrl = model.url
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
      ;({ socket } = runtimeLocation(dataRoot))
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
        CODEX_HOME: join(home, ".codex"), HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost,::1",
        ...(values.codex && { PATH: `${values.codex}${delimiter}${process.env.PATH ?? ""}` }),
      }
      for (const variable of ["CLAUDE_CONFIG_DIR", "XDG_DATA_HOME", "OPENCODE_DB", "MAKO_THREAD_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL"]) delete env[variable]
      const electron = TextSchema.parse(createRequire(import.meta.url)("electron"))
      const command = hostCommand({ executable: electron, args: [process.cwd()], env })
      child = spawn(command.executable, command.args, { env: command.env, stdio: "ignore" })
      let failed = ""
      for (const deadline = Date.now() + 120_000; !(await runtimeInfo((socket = runtimeLocation(dataRoot).socket)).catch((error: Error) => void (failed = error.message))); await sleep(250))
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
      const bridge = createMakoBridge({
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
      projection = await import("../src/state/live-projection.ts")
      const desk = state
      subscribeRuntime(socket, client, (packet) => {
        if (!("payload" in packet)) return
        const type = packet.type ?? "other"
        const counted = carried.events.get(type) ?? { n: 0, bytes: 0 }
        counted.n += 1
        counted.bytes += packet.payload.length
        carried.events.set(type, counted)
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
    /** Opens a conversation in the desk, as a window opening its Thread does, and keeps its focus lease. */
    open: async (args) => {
      const conversation = TextSchema.parse(args.conversation)
      followed.add(conversation)
      if (!state || !acp) throw new Error("no desk")
      acp.acpStore.set({ activeKey: conversation })
      const opened = await state.hydrateLive(conversation, false, false, true, "open")
      const lease = () => void call("mako:thread-watched", [conversation, true]).catch(() => undefined)
      lease()
      setInterval(lease, 20_000).unref()
      scan()
      return opened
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
    status: async (args) => {
      const held = acp?.acpStore.get().conversations[TextSchema.parse(args.conversation)]
      return held?.kind === "live" ? { status: held.session.status, revision: held.revision } : null
    },
    counts: async () => ({ events: Object.fromEntries(carried.events), reads: carried.reads, rereads }),
    // What this host holds of the conversation, read as its own window reads it, and the host process's resident memory.
    held: async (args) => {
      const snapshot = HeldSchema.parse(await call("mako:live-snapshot", [TextSchema.parse(args.conversation)]))
      const base = JSON.stringify(snapshot?.base ?? null)
      const rss = process.platform === "win32" || !child?.pid ? undefined
        : Number(await new Promise<string>((resolve) => execFile("ps", ["-o", "rss=", "-p", String(child!.pid)], (_, out) => resolve(out))).then((out) => out.trim())) * 1024
      return { baseBytes: base.length, baseEntries: snapshot?.base?.entries.length ?? 0, inlineImages: base.split('"kind":"inline"').length - 1,
        blockBytes: JSON.stringify(snapshot?.blocks ?? []).length, ...(rss && { rss }) }
    },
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
      child?.kill("SIGKILL")
      await release?.()
      setTimeout(() => {
        if (!values.keep) rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        process.exit(0)
      }, 1_500)
      return true
    },
  } satisfies Record<string, Op>
  process.once("exit", () => child?.kill("SIGKILL"))
  say({ ev: "ready", at: now(), platform: process.platform })
  for await (const line of createInterface({ input: channel.input })) {
    const command = CommandSchema.safeParse(JSON.parse(line))
    if (!command.success) continue
    const { id, op, args } = command.data
    // SAFETY: `op` is checked as one of the commands' own names first.
    const run: Op | undefined = Object.hasOwn(ops, op) ? ops[op as keyof typeof ops] : undefined
    if (!run) {
      say({ id, error: `no op ${op}` })
      continue
    }
    run(args).then((value) => say({ id, value: value ?? null }), (error: Error) => say({ id, error: error.stack ?? error.message }))
  }
  child?.kill("SIGKILL")
  process.exit(0)
}

/** The first connection to `port` on loopback, as a device's channel to its driver. */
function accepted(port: number): Promise<{ input: Socket; output: Socket }> {
  return new Promise((resolve) => {
    const server = createServer((connection) => {
      server.close()
      connection.setNoDelay(true)
      resolve({ input: connection, output: connection })
    })
    server.listen(port, "127.0.0.1")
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
  const bytes = { up: 0, down: 0 }
  // Timers of one length fire in the order they were set, so a delayed stream keeps its order.
  const carry = (to: Socket, chunk: Buffer) => (delayMs ? void setTimeout(() => void (to.destroyed || to.write(chunk)), delayMs) : void to.write(chunk))
  const server: Server = createServer({ noDelay: true }, (a) => {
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

type Peer = {
  name: string
  ask: (op: string, args?: JsonObject) => Promise<JsonValue>
  /** This device's clock less the driver's, and the error bound of that. */
  offset: number
  bound: number
  /** When its desk first drew each marker, on the driver's clock. */
  seen: Map<string, number>
  /** When its desk first held each revision of each conversation, on the driver's clock, oldest first. */
  revisions: Map<string, Array<{ revision: number; at: number }>>
  platform: string
}

/** When `it`'s desk first held `conversation` at `revision` or later, on the driver's clock. */
function reached(it: Peer, conversation: string, revision: number): number | undefined {
  return it.revisions.get(conversation)?.find((held) => held.revision >= revision)?.at
}

/** A device whose channel is a process's stdio, or a loopback connection to it through a tunnel. */
type Channel = { input: NodeJS.ReadableStream; output: NodeJS.WritableStream; log?: NodeJS.ReadableStream; exited: Promise<string>; process?: ChildProcess }

function spawned(command: string, args: string[]): Channel {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] })
  return { input: child.stdout!, output: child.stdin!, log: child.stderr!, exited: new Promise((resolve) => child.once("exit", (code) => resolve(`exited ${code}`))), process: child }
}

/** A loopback connection to `port`; one a tunnel accepted for a device not listening yet closes at once. */
function connected(port: number): Promise<Channel> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: "127.0.0.1", noDelay: true })
    socket.once("connect", () => resolve({ input: socket, output: socket, exited: new Promise((done) => socket.once("close", () => done("closed its connection"))) }))
    socket.once("error", reject)
  })
}

function peer(name: string, channel: Channel): Promise<Peer> {
  const waiting = new Map<number, { resolve: (value: JsonValue) => void; reject: (error: Error) => void; op: string }>()
  let next = 1
  const seen = new Map<string, number>()
  const revisions = new Map<string, Array<{ revision: number; at: number }>>()
  const it: Peer = { name, offset: 0, bound: 0, seen, revisions, platform: "",
    ask: (op, askArgs = {}) => new Promise((resolve, reject) => {
      const id = next++
      waiting.set(id, { resolve, reject, op })
      channel.output.write(`${JSON.stringify({ id, op, args: askArgs })}\n`)
    }),
  }
  channel.log?.on("data", (chunk: Buffer) => progress(`[${name}] ${chunk.toString().trimEnd()}`))
  return new Promise((resolve, reject) => {
    void channel.exited.then((why) => {
      reject(new Error(`${name} ${why}`))
      for (const held of waiting.values()) held.reject(new Error(`${name} ${why} before answering ${held.op}`))
    })
    createInterface({ input: channel.input }).on("line", (line) => {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        return progress(`[${name}] ${line}`)
      }
      if (message.ev === "ready") {
        it.platform = message.platform
        return resolve(it)
      }
      if (message.ev === "seen") return void (seen.has(message.marker) || seen.set(message.marker, message.at - it.offset))
      if (message.ev === "revision") {
        const held = revisions.get(message.conversation) ?? []
        held.push({ revision: message.revision, at: message.at - it.offset })
        revisions.set(message.conversation, held)
        return
      }
      if (message.ev) return progress(`[${name}] ${line}`)
      const held = waiting.get(message.id)
      if (!held) return
      waiting.delete(message.id)
      if (message.error) held.reject(new Error(`${name} ${held.op}: ${message.error}`))
      else held.resolve(JsonSchema.parse(message.value ?? null))
    })
  })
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

async function driver(): Promise<void> {
  const cloud = await fakeCloud({ records: !values["records-absent"] })
  // How long this process's loop, which relays every link and answers as the cloud, kept them waiting: from the start, and steady.
  const wholeLoop = monitorEventLoopDelay({ resolution: 5 })
  wholeLoop.enable()
  const cloudPort = Number(new URL(cloud.url).port)
  await cloud.account()
  const tsx = join(process.cwd(), "node_modules", ".bin", "tsx")
  const script = ["--tsconfig", "tsconfig.scripts.json", "scripts/scorecard-sync.ts", "--role", "device"]
  const ownerRemote = values.owner === "remote"
  if (ownerRemote && !values.remote) throw new Error("--owner remote needs --remote <ssh host> and --remote-dir")
  const ownerLink = link("owner", cloudPort, Number(values["cloud-delay"]))
  const watcherLink = link("watcher", cloudPort, Number(values["cloud-delay"]))
  const ownerPort = await ownerLink.listen()
  const watcherPort = await watcherLink.listen()

  /** A device on this computer, or over SSH with a reverse tunnel to its link on the same port number there. */
  const tunnels: ChildProcess[] = []
  const tasks: string[] = []
  const ssh = (...args: string[]) => new Promise<string>((resolve, reject) => {
    const child = spawn("ssh", [TextSchema.parse(values.remote), ...args], { stdio: ["ignore", "pipe", "pipe"] })
    let text = ""
    child.stdout.on("data", (chunk: Buffer) => void (text += chunk))
    child.stderr.on("data", (chunk: Buffer) => void (text += chunk))
    child.once("exit", (code) => (code === 0 ? resolve(text) : reject(new Error(`ssh ${args.join(" ")}: ${code} ${text}`))))
  })
  /**
   * A device on this computer, or on the remote one. There a Windows host's pipe admits only its owner's logon, which
   * an SSH session isn't, so the device runs as a scheduled task of the person's (headless: nothing shows on their
   * screen) and is reached on a loopback port through a tunnel that also carries its link back here.
   */
  const start = async (name: string, remote: boolean, port: number) => {
    // A device here keeps its data where the driver's is asked to be, and past the run with `--keep`, as one over SSH does.
    if (!remote) return peer(name, spawned(tsx, [...script, ...(values.root ? ["--root", values.root] : []), ...(values.codex ? ["--codex", values.codex] : []), ...(values.keep ? ["--keep"] : [])]))
    const dir = TextSchema.parse(values["remote-dir"])
    const devicePort = 47_000 + Math.floor(Math.random() * 900)
    const remoteArgs = [...script, "--listen", String(devicePort), ...(values["remote-root"] ? ["--root", values["remote-root"]] : []), ...(values["remote-codex"] ? ["--codex", values["remote-codex"]] : []), ...(values.keep ? ["--keep"] : [])]
    const task = `MakoScorecard-${name}-${devicePort}`
    const runner = `${dir}\\..\\${task}.cmd`
    await ssh(`echo cd /d ${dir} ^&^& node_modules\\.bin\\tsx.cmd ${remoteArgs.join(" ")} ^> ..\\${task}.log 2^>^&1 > ${runner}`)
    await ssh(`schtasks /Create /F /TN ${task} /SC ONCE /ST 00:00 /TR "conhost.exe --headless ${runner}"`)
    tasks.push(task)
    await ssh(`schtasks /Run /TN ${task}`)
    const tunnel = spawn("ssh", ["-N", "-o", "ExitOnForwardFailure=yes", "-L", `${devicePort}:127.0.0.1:${devicePort}`, "-R", `${port}:127.0.0.1:${port}`, TextSchema.parse(values.remote)], { stdio: "ignore" })
    tunnels.push(tunnel)
    for (const deadline = Date.now() + 180_000; ; await sleep(1_000)) {
      try {
        return await peer(name, await connected(devicePort))
      } catch (error) {
        if (Date.now() > deadline) throw new Error(`the ${name} device never answered: ${String(error)}; its log is ${dir}\\..\\${task}.log`)
      }
    }
  }
  const owner = await start("owner", ownerRemote, ownerPort)
  const watcher = await start("watcher", !ownerRemote && Boolean(values.remote), watcherPort)
  await Promise.all([align(owner), align(watcher)])
  progress(`owner ${owner.platform} offset ${owner.offset.toFixed(1)} ±${owner.bound.toFixed(1)} ms; watcher ${watcher.platform} offset ${watcher.offset.toFixed(1)} ±${watcher.bound.toFixed(1)} ms`)

  // Direct: the owner listens on a port chosen here, which reaches it through `directLink`, so a cut or a stall takes
  // the direct route down with the cloud's. Both on this computer, the watcher reaches it as it is, undisturbed, unless
  // `--disturb-direct`: then the owner listens on another port and says its route is on the link's.
  const directPort = 46_000 + Math.floor(Math.random() * 900)
  let directLink: ReturnType<typeof link> | undefined
  let saidPort: number | undefined
  if (values.direct && !values.remote && values["disturb-direct"]) {
    saidPort = 45_000 + Math.floor(Math.random() * 900)
    directLink = link("direct", directPort)
    await directLink.listen(saidPort)
  }
  if (values.direct && values.remote) {
    const carried = 45_000 + Math.floor(Math.random() * 900)
    if (ownerRemote) {
      tunnels.push(spawn("ssh", ["-N", "-o", "ExitOnForwardFailure=yes", "-L", `${carried}:127.0.0.1:${directPort}`, TextSchema.parse(values.remote)], { stdio: "ignore" }))
      directLink = link("direct", carried)
      await directLink.listen(directPort)
    } else {
      directLink = link("direct", directPort)
      await directLink.listen(carried)
      tunnels.push(spawn("ssh", ["-N", "-o", "ExitOnForwardFailure=yes", "-R", `${directPort}:127.0.0.1:${carried}`, TextSchema.parse(values.remote)], { stdio: "ignore" }))
    }
  }
  const signIn = async (it: Peer, port: number, isOwner: boolean) => {
    const started = StartedSchema.parse(await it.ask("start", { name: it.name, cloud: `http://127.0.0.1:${port}`, owner: isOwner, words: Number(values.words), pace: Number(values.pace), direct: values.direct, ...(values.direct && isOwner && { directPort, ...(saidPort !== undefined && { saidPort }) }) }))
    if (started.signIn) await it.ask("fetch", { url: cloud.signInCallback(started.signIn) })
    const deviceId = TextSchema.parse(await it.ask("signedIn"))
    await it.ask("desk")
    return { ...started, deviceId }
  }
  const [ownerHost, watcherHost] = await Promise.all([signIn(owner, ownerPort, true), signIn(watcher, watcherPort, false)])
  progress(`signed in: owner ${ownerHost.deviceId} (${owner.platform}), watcher ${watcherHost.deviceId} (${watcher.platform})`)

  const conversation = randomUUID()
  const approvals = randomUUID()
  const kinds = KindsSchema.parse(values.only?.split(",") ?? KINDS)
  const head = { at: new Date().toISOString(), owner: owner.platform, watcher: watcher.platform, route: values.direct ? "direct" : "cloud", records: values["records-absent"] ? "absent" : "kept", cloudDelayMs: Number(values["cloud-delay"]), clockBound: Math.max(owner.bound, watcher.bound) }

  const idle = async (it: Peer, id: string, ms = 120_000) => {
    for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(100)) {
      const held = StatusSchema.parse(await it.ask("status", { conversation: id }))
      if (held?.status === "ready" || held?.status === "failed") return held.status
    }
    throw new Error(`${it.name}: ${id} never settled`)
  }
  await owner.ask("call", { channel: "mako:live-start", args: ["codex", ownerHost.api, { conversationId: conversation, modeId: "access:full", title: "Scorecard", initialRequest: { id: randomUUID(), text: "CARD-text-0 hello", attachments: [] } }] })
  await owner.ask("open", { conversation })
  // The owner's turn must reach the stand-in model: a harness that found a real sign-in stops the scorecard here.
  let heard = false
  for (const deadline = Date.now() + 240_000; !heard && Date.now() < deadline; await sleep(250))
    heard = FlagSchema.parse(await owner.ask("heard", { text: "CARD-text-0" }))
  const firstTurn = heard ? await idle(owner, conversation) : "unheard"
  if (!heard) {
    const requests = JSON.stringify(await owner.ask("prompts")).length
    await Promise.allSettled([owner.ask("stop"), watcher.ask("stop")])
    throw new Error(`the owner's first turn (${firstTurn}, ${requests} bytes of requests) never reached the stand-in model: its harness may have used a real sign-in; stopping`)
  }
  await owner.ask("call", { channel: "mako:live-start", args: ["codex", ownerHost.api, { conversationId: approvals, modeId: "access:ask", title: "Scorecard approvals", initialRequest: { id: randomUUID(), text: "CARD-text-0 hello", attachments: [] } }] })
  await owner.ask("open", { conversation: approvals })
  await idle(owner, approvals)
  progress(`tools offered: ${JSON.stringify(await owner.ask("tools"))}`)
  if (process.env.SCORECARD_PROMPTS) await owner.ask("dumpPrompt", { path: process.env.SCORECARD_PROMPTS })
  // The watcher opens both, as a desk opening them from its rail.
  for (const id of [conversation, approvals])
    for (let attempt = 0; ; attempt++) {
      try {
        await watcher.ask("open", { conversation: id })
        break
      } catch (error) {
        if (attempt > 40) throw error
        await sleep(500)
      }
    }
  await sleep(2_000)

  type Drawn = { kind?: string; sha256?: string; size?: number; error?: string }
  /** The revisions the two desks held as they were compared, and when they drew the same after (`ms`), or how they still differed. */
  type Settle = { ownerRevision?: number; watcherRevision?: number; ms?: number; diff?: string }
  type Sample = { kind: Kind; round: number; disturbance: string; markers: string[]; ownerAt: Array<number | undefined>; watcherAt: Array<number | undefined>; complete: boolean | null; diff?: string; sameWords?: boolean; wordsDiff?: string; settle?: Settle; lastMs?: number; behind?: { owner: number; watcher: number | null }; error?: string; writeMs?: number; openMs?: number; image?: { owner: Drawn; watcher: Drawn } }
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
  const item = async (kind: Kind, round: number, disturbance: "none" | "cut" | "stall" | "owner-stall") => {
    n += 1
    const id = kind === "approval" ? approvals : conversation
    const markers = markersOf(kind, n)
    const sample: Sample = { kind, round, disturbance, markers, ownerAt: [], watcherAt: [], complete: null }
    try {
      let answeredAt: number | undefined
      const sentAt = now()
      const text = `CARD-${kind}-${n} ${kind === "watcher-send" ? `mksent${n}w1 from the watcher` : "please"}`
      const disturb = async () => {
        if (disturbance === "cut") {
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
      }
      const disturbed = disturbance === "none" ? Promise.resolve() : sleep(200).then(disturb)
      if (kind === "watcher-send") await watcher.ask("call", { channel: "mako:live-prompt", args: [id, randomUUID(), text, []] })
      else await owner.ask("call", { channel: "mako:live-prompt", args: [id, randomUUID(), text, []] })
      if (kind === "approval") {
        // Asked on the owner; answered from the watcher once its desk draws it and its computer is awake, as the person would.
        await disturbed
        for (const deadline = Date.now() + 60_000; !watcher.seen.has(`mkask${n}w1`); await sleep(50))
          if (Date.now() > deadline) throw new Error(`the watcher never drew the approval; the owner ${owner.seen.has(`mkask${n}w1`) ? "drew" : "never drew"} it, asking ${JSON.stringify(await owner.ask("approval", { conversation: id }))}, status ${JSON.stringify(await owner.ask("status", { conversation: id }))}`)
        // The command shows in its call as its approval is asked: what's answered is the approval the watcher holds.
        let permission: z.infer<typeof PermissionSchema> | undefined
        for (const deadline = Date.now() + 30_000; !(permission = MaybePermissionSchema.parse(await watcher.ask("approval", { conversation: id })) ?? undefined); await sleep(50))
          if (Date.now() > deadline) throw new Error("the watcher drew the command but never its approval")
        const allow = permission.options.find((option) => option.kind === "allow_once") ?? permission.options[0]!
        answeredAt = now()
        await watcher.ask("call", { channel: "mako:live-permission", args: [id, permission.id, { kind: "choice", optionId: allow.optionId }] })
      }
      await disturbed
      await sleep(500)
      await idle(owner, id)
      // What the watcher still has to catch up, after a disturbance or a slow link: every marker, and the turn's last
      // items, which carry none (its closing words, a call's result), held once it holds the revision the owner does.
      for (const deadline = Date.now() + 30_000; Date.now() < deadline && markers.some((marker) => !watcher.seen.has(marker)); await sleep(100));
      const last = StatusSchema.parse(await owner.ask("status", { conversation: id }))?.revision
      // Asked of the desk, as every device's answers; when it first held it is said by a device of this build.
      const held = async () => StatusSchema.parse(await watcher.ask("status", { conversation: id }))?.revision ?? null
      if (last !== undefined) {
        let holds = false
        for (const deadline = Date.now() + 30_000; Date.now() < deadline && !(holds = ((await held()) ?? -1) >= last); await sleep(50));
        // A watcher that never caught up is said, not only missing its time: the items it compares may lack the turn's end.
        if (!holds) sample.behind = { owner: last, watcher: await held() }
        const mineAt = reached(owner, id, last), theirsAt = reached(watcher, id, last)
        if (mineAt !== undefined && theirsAt !== undefined) sample.lastMs = Math.round(theirsAt - mineAt)
      } else {
        // The owner's desk says no revision: compare after a second, as before there was one to wait for. Nothing says
        // the watcher is behind, so the sample stands on what the two draw.
        await sleep(1_000)
      }
      // A write from the watcher: from its call to the owner's desk drawing what it caused.
      const caused = kind === "approval" ? { from: answeredAt, marker: `mkask${n}w2` } : kind === "watcher-send" ? { from: sentAt, marker: `mksent${n}w1` } : undefined
      const landed = caused?.from !== undefined ? owner.seen.get(caused.marker) : undefined
      if (caused?.from !== undefined && landed !== undefined) sample.writeMs = Math.round(landed - caused.from)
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
      // Where the words part, with how each item is kept left out: what differs in what they draw, past any id.
      if (sample.sameWords === false) sample.wordsDiff = differs.flatMap((key) => {
        const [shownMine, shownTheirs] = [mine?.[key], theirs?.[key]].map((text) => text === undefined ? undefined : shownWords(text))
        return shownMine === shownTheirs ? [] : [difference(key, shownMine, shownTheirs)]
      }).join("\n")
      if (differs.length) {
        // Whether the watcher draws it late or never: the revision each desk holds as they're compared (a watcher behind
        // the owner's hasn't had its last batch yet), and how long after that the two drew the same, read again until then.
        const [mineAt, theirsAt] = await Promise.all([owner.ask("status", { conversation: id }), watcher.ask("status", { conversation: id })]).then((both) => both.map((each) => StatusSchema.parse(each)))
        const from = now()
        let still = sample.diff
        for (const deadline = from + SETTLE_MS; still !== undefined && now() < deadline; ) {
          await sleep(250)
          const [mineNow, theirsNow] = await Promise.all([owner.ask("items", { conversation: id }), watcher.ask("items", { conversation: id })]).then((both) => both.map((each) => ItemsSchema.parse(each)))
          const left = families.filter((key) => mineNow?.[key] !== theirsNow?.[key])
          still = left.length ? left.map((key) => difference(key, mineNow?.[key], theirsNow?.[key])).join("\n") : undefined
        }
        sample.settle = { ownerRevision: mineAt?.revision, watcherRevision: theirsAt?.revision, ...(still === undefined ? { ms: Math.round(now() - from) } : { diff: still }) }
      }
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
    progress(`${kind} #${n} (${disturbance}): watcher drew ${shown}/${markers.length}, complete ${sample.complete}${sample.error ? `, error ${sample.error}` : ""}`)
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
  const ownerHeld = await owner.ask("held", { conversation })
  const steadyBytes = { ownerUp: ownerLink.bytes.up - bytesBefore.owner.up, watcherDown: watcherLink.bytes.down - bytesBefore.watcher.down, ...(directLink && { directDown: directLink.bytes.down - (bytesBefore.direct.down ?? 0) }), delivered }
  for (const disturbance of ["cut", "stall", "owner-stall"] as const) for (const kind of kinds) await item(kind, 0, disturbance)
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
    const survived = (disturbance: string) => {
      const sample = samples.find((each) => each.kind === kind && each.disturbance === disturbance)
      if (!sample) return null
      return sample.watcherAt.every((at) => at !== undefined) && sample.complete !== false && !sample.error && !sample.behind
    }
    return {
      kind,
      shown: `${drawn}/${total}`,
      complete: steady.every((sample) => sample.complete === true) ? "yes" : steady.some((sample) => sample.complete === false) ? "no" : "unknown",
      p50: pct(lags, 50),
      p90: pct(lags, 90),
      cut: survived("cut"),
      stall: survived("stall"),
      ownerStall: survived("owner-stall"),
      writeMs: steady.flatMap((sample) => (sample.writeMs === undefined ? [] : [sample.writeMs])),
      openMs: steady.flatMap((sample) => (sample.openMs === undefined ? [] : [sample.openMs])),
      lastMs: steady.flatMap((sample) => (sample.lastMs === undefined ? [] : [sample.lastMs])),
      // Samples, of every disturbance, whose watcher never held the owner's revision.
      behind: samples.filter((sample) => sample.kind === kind && sample.behind).length,
      errors: steady.flatMap((sample) => (sample.error ? [sample.error] : [])),
    }
  })
  const table = ["| kind | shown | complete | p50 ms | p90 ms | link cut | watcher asleep | owner asleep |", "|---|---|---|---|---|---|---|---|",
    ...card.map((row) => `| ${row.kind} | ${row.shown} | ${row.complete} | ${row.p50 ?? "-"} | ${row.p90 ?? "-"} | ${row.cut ?? "-"} | ${row.stall ?? "-"} | ${row.ownerStall ?? "-"} |`)].join("\n")
  const report = {
    ...head,
    card,
    steadyBytes,
    ownerHeld,
    driverLoop,
    // What the owner's direct listener carried: none of the watcher's calls or updates means it went through the cloud.
    ...(values.direct && { direct: { port: directPort, carried: directLink?.bytes, reading: await owner.ask("call", { channel: "mako:direct-routes-reading", args: [] }) } }),
    watcherSteady,
    watcherCounts: await watcher.ask("counts"),
    ownerCounts: await owner.ask("counts"),
    samples: samples.map(({ ownerAt: _o, watcherAt: _w, ...rest }) => rest).filter((sample) => sample.diff || sample.error || sample.complete === false || sample.behind || sample.image),
    table,
  }
  process.stdout.write(`${table}\n\nsteady: owner sent ${steadyBytes.ownerUp} B, watcher took ${steadyBytes.watcherDown} B; its subscriptions ${delivered.frames} frames, ${delivered.bytes} B, of them ${delivered.baseFrames} carried a history page (${delivered.baseBytes} characters); replies ${JSON.stringify(delivered.replies)}; runtimes uploaded ${JSON.stringify(delivered.uploaded)}; records taken ${JSON.stringify(delivered.records)}; driver loop ${JSON.stringify(driverLoop)}; the owner holds ${JSON.stringify(ownerHeld)}\n`)
  if (values.out) writeFileSync(values.out, JSON.stringify(report, null, 2))
  await Promise.allSettled([owner.ask("stop"), watcher.ask("stop")])
  await sleep(2_000)
  for (const tunnel of tunnels) tunnel.kill()
  for (const task of tasks) await ssh(`schtasks /Delete /F /TN ${task}`, "&", "del", `${TextSchema.parse(values["remote-dir"])}\\..\\${task}.cmd`).catch((error: Error) => progress(error.message))
  ownerLink.close()
  watcherLink.close()
  directLink?.close()
  await cloud.close()
  process.exit(0)
}

if (values.role === "device") await device()
else await driver()
