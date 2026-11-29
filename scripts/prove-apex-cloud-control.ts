import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { randomInt, randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import type { JsonValue } from "@mako/host/contracts/json"
import type { RuntimeValue } from "@mako/host/contracts/runtime"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel } from "./scripted-model.ts"

/**
 * An Apex that moves to the cloud with a Fin it placed on another device (S9), live against a deployed cloud, set up
 * for whoever drives it to exercise the Apex there: two hosts of this checkout's build (`mako-host`), each on a scratch
 * home and data root of its own with no sign-in of the person's, joined to one account as two devices with a code each
 * (`mako-host join --name`), their OpenCode answered by a scripted model on this computer.
 *
 * - On the second device, a deliberate Apex, Backend, which the account lists with its description.
 * - On the first, an Apex in a clone of `--repository`, made deliberate too, starts a Fin with
 *   `place: device:<the second>`; the Fin's turn ends there, its result wakes the Apex, and its record is kept with the
 *   account.
 * - The Apex moves to the cloud (`mako:thread-move`), carrying the Fin's record; its machine runs it from then.
 *
 * Then it prints `MOVED {"cloudThread","session","thread","fin","finName","peer","words"}` and waits, its hosts running,
 * while the driver calls the Apex's machine through the account as a client (`agents_list scope: apexes`,
 * `agents_send` to Backend and to the Fin, `agents_read`, `agents_stop`) and prints `CHECK <name>` lines on this
 * proof's stdin, each answered with `CHECKED {"name","ok",…}` from what only the second device can show: the Fin heard
 * its Apex in the cloud, Backend heard the cloud Apex's ask, the Fin was stopped there. `END` on stdin, or its close,
 * ends the run: both devices leave the account, their hosts stop, and the root is removed unless `--keep`.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-apex-cloud-control.ts --root <empty folder> --out <folder> \
 *     --cloud https://… [--repository https://github.com/octocat/Hello-World] [--keep]
 *
 * It prints `JOIN {"device","url","code"}` for each device, `STEP …` lines, `MOVED …`, `CHECKED …`, then `DONE {"ok",…}`.
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    out: { type: "string" },
    cloud: { type: "string" },
    repository: { type: "string", default: "https://github.com/octocat/Hello-World" },
    keep: { type: "boolean", default: false },
  },
})
if (!values.root || !values.out || !values.cloud) throw new Error("--root, --out and --cloud are required")
const root = resolve(values.root)
const out = resolve(values.out)
const cloud = new URL(values.cloud)
if (cloud.protocol !== "https:") throw new Error("--cloud is a deployed gateway, on https")
if ((await readdir(root).catch(() => [])).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
await mkdir(out, { recursive: true })
const run = promisify(execFile)
const say = (word: string, value?: JsonValue) => console.log(value === undefined ? word : `${word} ${JSON.stringify(value)}`)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
// Letters alone: the scripted models hear "single word X" for X in capitals.
const tag = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("")
const WORDS = { apex: `ALPHA${tag}`, fin: `FOXTROT${tag}`, peer: `PAPA${tag}`, relayed: `ROMEO${tag}`, asked: `QUEBEC${tag}` }
const ONE_WORD = /Reply with the single word ([A-Za-z0-9-]+)\./g
const mako = join(process.cwd(), "packages", "host", "dist", "mako-host.js")

type Step = { name: string; at: string; ms: number; ok: boolean; detail?: JsonValue; problem?: string }
const steps: Step[] = []
async function step<T>(name: string, work: () => Promise<T>, describe?: (value: T) => JsonValue): Promise<T> {
  const record: Step = { name, at: new Date().toISOString(), ms: 0, ok: false }
  steps.push(record)
  const began = performance.now()
  try {
    const value = await work()
    record.ok = true
    record.detail = z.json().parse(JSON.parse(JSON.stringify(describe ? describe(value) : value ?? null)))
    return value
  } catch (error) {
    record.problem = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    record.ms = Math.round(performance.now() - began)
    say("STEP", { name, ok: record.ok, ms: record.ms, ...(record.problem && { problem: record.problem }) })
  }
}
async function until<T>(what: string, read: () => Promise<T | undefined>, ms = 3 * 60_000): Promise<T> {
  for (const deadline = Date.now() + ms; ; await pause(500)) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`${what} didn't happen within ${Math.round(ms / 1000)} s`)
  }
}

interface ProofDevice {
  name: string
  home: string
  dataRoot: string
  env: NodeJS.ProcessEnv
  /** Every word its scripted model was asked for and answered, in order: which turns ran on this device. */
  heard: string[]
  call(channel: string, args: JsonValue[]): Promise<RuntimeValue>
  stop(): Promise<void>
}

async function makeDevice(key: string, name: string): Promise<ProofDevice> {
  const scratch = seedScratchHome(join(root, key), {}, { keep: values.keep })
  const home = scratch.home
  const heard: string[] = []
  const model = await scriptedModel({
    reply: async (text) => {
      const word = [...text.matchAll(ONE_WORD)].at(-1)?.[1]
      if (!word) return { text: "OK" }
      heard.push(word)
      return { text: word }
    },
    aside: "Apex cloud control proof",
  })
  await mkdir(join(home, ".config", "opencode"), { recursive: true })
  await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "apex-cloud-proof" } } } }, null, 2))
  const dataRoot = join(home, "mako-data")
  const env: NodeJS.ProcessEnv = {
    ...scratch.env,
    MAKO_DATA_ROOT: dataRoot,
    MAKO_PROD: "1",
    MAKO_SCREENLESS: "1",
    MAKO_SECRET_KEY_FILE: join(root, key, "host-key"),
    MAKO_GATEWAY_TRACE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
  }
  assertScratchEnvironment(env, `the proof's ${name}`)
  const join_ = spawn(process.execPath, [mako, "join", "--name", name, "--cloud", cloud.origin], { env, stdio: ["ignore", "pipe", "pipe"] })
  let printed = ""
  let announced = false
  await new Promise<void>((done, fail) => {
    const read = (chunk: Buffer) => {
      printed += chunk.toString()
      const url = /^\s+(https?:\/\/\S+)$/m.exec(printed)?.[1]
      const code = /confirm the code (\S+) there/.exec(printed)?.[1]
      if (url && code && !announced) {
        announced = true
        say("JOIN", { device: name, url, code })
      }
    }
    join_.stdout.on("data", read)
    join_.stderr.on("data", read)
    join_.once("exit", (exit) => (exit === 0 ? done() : fail(new Error(`mako-host join ended ${exit}: ${printed.trim().slice(-600)}`))))
  })
  const hostLog = createWriteStream(join(out, `${key}.host.out`))
  const host: ChildProcess = spawn(process.execPath, [mako], { env, stdio: ["ignore", "pipe", "pipe"] })
  host.stdout?.pipe(hostLog)
  host.stderr?.pipe(hostLog)
  const location = runtimeLocation(dataRoot)
  for (const deadline = Date.now() + 90_000; !(await runtimeInfo(location.socket).catch(() => null)); await pause(250)) {
    if (host.exitCode !== null) throw new Error(`${name}'s host ended ${host.exitCode} as it started`)
    if (Date.now() > deadline) throw new Error(`${name}'s host didn't start within 90 s`)
  }
  const release = await holdHostLease(location.directory)
  const client = randomUUID()
  const call = (channel: string, args: JsonValue[]) => invokeRuntime(location.socket, client, channel, args)
  await assertOwnHarnessStores((channel, args) => invokeRuntime(location.socket, client, channel, args), dataRoot)
  return {
    name,
    home,
    dataRoot,
    env,
    heard,
    call,
    stop: async () => {
      await run(process.execPath, [mako, "leave"], { env }).catch(() => undefined)
      const exited = host.exitCode === null && host.signalCode === null ? new Promise((done) => host.once("exit", done)) : Promise.resolve()
      host.kill("SIGTERM")
      await Promise.race([exited, pause(30_000)])
      if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL")
      await release()
      await model.close()
      await copyFile(join(dataRoot, "logs", "host.log"), join(out, `${key}.host.log`)).catch(() => undefined)
      scratch.dispose()
    },
  }
}

const AccountSchema = z.object({ state: z.object({ status: z.string(), connection: z.string().optional(), device: z.object({ id: z.string(), name: z.string() }).loose().optional() }).loose() }).loose()
const SnapshotSchema = z.object({
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  elsewhere: z.string().optional(),
  requests: z.array(z.object({ id: z.string(), status: z.string(), text: z.string().optional(), digest: z.object({ notices: z.array(z.object({ id: z.string() }).loose()) }).loose().optional() }).loose()).default([]),
}).loose()
const StartedSchema = z.object({ child: z.string().optional(), name: z.string().optional(), refused: z.string().optional(), why: z.string().optional() }).loose()
const OutcomeSchema = z.object({ kind: z.string(), cloudThread: z.string().optional(), reason: z.string().optional() }).loose()
const EdgeRowSchema = z.object({ closed_at: z.number().nullable(), record: z.string() }).loose()
const PlacedRecordSchema = z.object({ placed: z.object({ recorded: z.literal(true).optional() }).loose().optional() }).loose()

/** A Fin's edge as a device's store keeps it, read straight from its database: closed, and whether the account has its record. */
function edgeOn(device: ProofDevice, child: string): { closed: boolean; recorded: boolean } | undefined {
  const store = new DatabaseSync(join(device.dataRoot, "threads.sqlite"), { readOnly: true })
  try {
    const row = EdgeRowSchema.safeParse(store.prepare("SELECT closed_at, record FROM thread_parents WHERE child_thread = ?").get(child)).data
    if (!row) return undefined
    return { closed: row.closed_at !== null, recorded: PlacedRecordSchema.safeParse(JSON.parse(row.record)).data?.placed?.recorded === true }
  } finally {
    store.close()
  }
}

const devices: ProofDevice[] = []
let ok = false
/** What the proof writes down: its words, each step, what the driver asked of the second device, and the move. */
interface ProofReport {
  run: string
  cloud: string
  words: typeof WORDS
  steps: Step[]
  checks: Checked[]
  ok: boolean
  moved?: JsonValue
}
/** One of the driver's checks, answered from what the second device shows. */
type Checked = { name: string; ok: boolean; detail?: JsonValue; problem?: string }
const report: ProofReport = { run: tag, cloud: cloud.origin, words: WORDS, steps, checks: [], ok: false }
try {
  const names = { apex: `proof-mac-${tag.toLowerCase()}`, place: `Proof-Studio-${tag}` }
  const mac = await step("the first device joins and its host starts", () => makeDevice("mac", names.apex), (made) => made.name)
  devices.push(mac)
  const studio = await step("the second device joins and its host starts", () => makeDevice("studio", names.place), (made) => made.name)
  devices.push(studio)
  const linked = (device: ProofDevice) => until(`${device.name}'s link`, async () => {
    const account = AccountSchema.parse(await device.call("mako:cloud-account", []))
    return account.state.status === "signed-in" && account.state.connection === "connected" && account.state.device ? account.state.device : undefined
  })
  const listed = await step("both devices are connected", async () => ({ mac: await linked(mac), studio: await linked(studio) }))

  const snapshot = async (device: ProofDevice, conversation: string) => SnapshotSchema.parse(await device.call("mako:live-snapshot", [conversation]))
  const turn = async (device: ProofDevice, conversation: string, folder: string, title: string, word: string) => {
    const request = randomUUID()
    await device.call("mako:live-start", ["opencode", folder, { conversationId: conversation, title, initialRequest: { id: request, text: `Reply with the single word ${word}.`, attachments: [] } }])
    await until(`${title}'s first turn`, async () => {
      const status = (await snapshot(device, conversation)).requests.find((entry) => entry.id === request)?.status
      if (status === "failed") throw new Error(`${title}'s first turn failed`)
      return status === "completed" ? true : undefined
    })
    const shot = await snapshot(device, conversation)
    if (!shot.sessionId || !shot.threadId) throw new Error(`${title} has no Thread`)
    return { conversation, thread: shot.threadId, session: shot.sessionId }
  }

  const clone = async (device: ProofDevice) => {
    const project = join(device.home, "projects", new URL(values.repository).pathname.split("/").at(-1) ?? "project")
    await mkdir(join(device.home, "projects"), { recursive: true })
    await run("git", ["clone", "-q", values.repository, project], { env: { ...device.env } })
    return project
  }
  const projects = await step("the project is cloned on each device", async () => ({ mac: await clone(mac), studio: await clone(studio) }))

  // A deliberate Apex on the Studio, which the account lists with what it handles.
  const peer = await step("a deliberate Apex, Backend, on the second device", async () => {
    const opened = await turn(studio, randomUUID(), projects.studio, `Backend ${tag}`, WORDS.peer)
    const promoted = await studio.call("mako:apex-promote", [opened.conversation, { name: `Backend ${tag}`, description: "The API and its database.\nCovers: /v2/orders.\nNot: the apps." }])
    return { ...opened, promoted }
  }, (made) => ({ thread: made.thread, session: made.session }))

  const apex = await step("an Apex on the first device, on OpenCode, made deliberate", async () => {
    const opened = await turn(mac, randomUUID(), projects.mac, `Mobile ${tag}`, WORDS.apex)
    await mac.call("mako:apex-promote", [opened.conversation, { name: `Mobile ${tag}`, description: "The iOS and Android apps.\nNot: the API." }])
    return opened
  })
  const caller = { kind: "agent", session: apex.session }
  const where = `device:${names.place}`
  const fin = await step(`the Apex starts a Fin with place ${where}`, async () => {
    const answer = StartedSchema.parse(await mac.call("mako:agents-start", [caller, { brief: { objective: `Reply with the single word ${WORDS.fin}.` }, harness: "opencode", name: "placed", place: where, clientKey: `fin-${tag}` }]))
    if (answer.refused || !answer.child) throw new Error(`the start was refused: ${answer.refused}: ${answer.why}`)
    return { child: answer.child, name: answer.name ?? "placed" }
  })
  await step("the Fin's turn ends on the second device and wakes the Apex; its record is kept with the account", async () => {
    await until("the Apex's wake", async () => (await snapshot(mac, apex.conversation)).requests.find((request) => request.digest && request.status === "completed"))
    if (!studio.heard.includes(WORDS.fin)) throw new Error("the Fin's turn didn't run on the second device")
    // The edge says once the account answered that it keeps the Fin's record (`Placed.recorded`).
    const recorded = await until("the Fin's record", async () => (edgeOn(mac, fin.child)?.recorded ? true : undefined))
    return { recorded, heardOnStudio: [...studio.heard] }
  })

  const moved = await step("the Apex moves to the cloud with its tree", async () => {
    const outcome = OutcomeSchema.parse(await mac.call("mako:thread-move", [apex.conversation, randomUUID()]))
    if (outcome.kind !== "moved" || !outcome.cloudThread) throw new Error(`the move answered ${JSON.stringify(outcome)}`)
    await until("the Apex's conversation to read as the cloud's", async () => ((await snapshot(mac, apex.conversation)).elsewhere ? true : undefined))
    return { cloudThread: outcome.cloudThread }
  })
  report.moved = { cloudThread: moved.cloudThread, session: apex.session, thread: apex.thread, fin: fin.child }
  say("MOVED", { cloudThread: moved.cloudThread, session: apex.session, thread: apex.thread, conversation: apex.conversation, fin: fin.child, finName: fin.name, peer: `Backend ${tag}`, peerThread: peer.thread, studio: listed.studio.id, words: WORDS })

  // What only the second device shows, as the driver asks for it.
  const checks = {
    "fin-heard": async () => until("the Fin to hear its Apex in the cloud", async () => (studio.heard.includes(WORDS.relayed) ? { heard: [...studio.heard] } : undefined)),
    "peer-heard": async () => until("Backend to hear the cloud Apex's ask", async () => (studio.heard.includes(WORDS.asked) ? { heard: [...studio.heard] } : undefined)),
    "fin-stopped": async () => until("the Fin to be stopped on the second device", async () => (edgeOn(studio, fin.child)?.closed ? { closed: true } : undefined)),
  }
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim() === "END") break
    const name = /^CHECK (\S+)$/.exec(line.trim())?.[1]
    if (!name) continue
    // SAFETY: `name in checks` was just checked, and `checks` has no keys but its own.
    const check = name in checks ? checks[name as keyof typeof checks] : undefined
    const result: Checked = check
      ? await check().then((detail): Checked => ({ name, ok: true, detail }), (error: Error): Checked => ({ name, ok: false, problem: error.message }))
      : { name, ok: false, problem: "no such check" }
    report.checks.push(result)
    say("CHECKED", z.json().parse(JSON.parse(JSON.stringify(result))))
  }
  ok = report.checks.length > 0 && report.checks.every((each) => each.ok)
} catch (error) {
  say("STEP", { name: "the run stopped", ok: false, problem: error instanceof Error ? error.message : String(error) })
} finally {
  report.ok = ok
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2)).catch(() => undefined)
  for (const device of devices) await device.stop().catch((error: Error) => say("STEP", { name: `stop ${device.name}`, ok: false, problem: error.message }))
  if (!values.keep) await rm(root, { recursive: true, force: true })
  say("DONE", { ok, report: join(out, "report.json"), steps: steps.length, failed: steps.filter((each) => !each.ok).map((each) => each.name) })
}
process.exit(ok ? 0 : 1)
