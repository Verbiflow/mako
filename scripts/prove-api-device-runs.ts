import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomInt, randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { createServer, type IncomingMessage } from "node:http"
import { request as httpsRequest } from "node:https"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import type { Duplex } from "node:stream"
import { connect as tlsConnect } from "node:tls"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import type { JsonValue } from "@mako/host/contracts/json"
import type { RuntimeValue } from "@mako/host/contracts/runtime"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * Public API runs on the person's own devices, live against a deployed cloud: Mako's half. Two hosts of this checkout's
 * build (`mako-host`), each on a scratch home and data root of its own with no sign-in of the person's, joined to one
 * account as two devices with a code each, their OpenCode answered by a scripted model on this computer:
 *
 * - the first (`Studio-…`), which whoever drives the proof turns "Accept API runs" on for, reaches the cloud through
 *   a relay on this computer's loopback, so `CUT` takes it off the network while its host runs and `RESTORE` brings it
 *   back, as a closed lid and an opened one;
 * - the second (`Laptop-…`) reaches the cloud directly and is left not accepting API runs.
 *
 * It prints `JOIN {"device","url","code"}` for each device, then `READY {"studio","laptop","tag"}`. The driver (the
 * cloud's `scripts/api-device-runs-proof.ts`) then starts runs with a key, and asks here, one line on stdin each:
 *
 * - `CUT` / `RESTORE`: the first device off the network and back (`CUT {}` / `RESTORED {}` once its host says so);
 * - `ACCEPT <studio|laptop> <on|off>`: change Accept API runs through that host's own connection.
 * - `CUT link` leaves HTTP available so Studio can turn off acceptance while its runtime is unreachable.
 * - `FIN <place>`: the newest API run on the first device starts a Fin at `place` as its agent would
 *   (`mako:agents-start` with the run's session as the caller): `FIN {"answer"}`;
 * - `MOVE <child>`: that run's agent moves its Fin `child` to OpenCode (`mako:agents-move`, as `FIN` calls):
 *   `MOVE {"answer"}`;
 * - `APEX <studio|laptop> <name>`: the person makes a deliberate Apex called `name` on that device, in a project of
 *   its own with a remote, at full access so its Fins start without asking them (`mako:apex-create`): `APEX {"answer"}`;
 * - `SEND <to> <word>`: that run's agent asks `to` (`apex:<name>`) to reply with `word` (`mako:agents-send`, as `FIN`
 *   calls): `SEND {"answer"}`;
 * - `HAND <to> <word> <place>`: that run's agent hands `to` work: put one Fin at `place` that answers `word`, wait for
 *   its report, and answer with it (`mako:agents-send`): `HAND {"answer"}`. That Apex's model calls `agents_start`, then
 *   `agents_wait` until the Fin's `<word>-DONE` is in, then replies `Its Fin reported <word>-DONE.`, which the run's
 *   agent hears as `REPORTED-<word>`;
 * - `RUNS`: the API runs each device's host started, from its log: `RUNS {"studio":[…],"laptop":[…]}`;
 * - `HEARD`: the words each device's model was asked for: `HEARD {"studio":[…],"laptop":[…]}`;
 * - `RELEASE`: the held words' turns answer, and the next held word waits again;
 * - `END`, or stdin's close: both devices leave the account, their hosts stop, and the root goes unless `--keep`.
 *
 * Its model answers "Reply with the single word X." with X; a word that starts `FILE` first runs a shell command that
 * writes `/tmp/mako-proof-<word>.txt`, a file the run's artifacts carry; a word that starts `HOLD` waits for `RELEASE`;
 * a word that starts `STEP` runs a shell command first, then waits for `RELEASE` with its tool call done, so a run's
 * event stream has a turn half done when its device drops off the network; a word that starts `ROLL` (a `HAND`'s Fin)
 * is answered `<word>-DONE`.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-api-device-runs.ts --root <empty folder> --out <folder> \
 *     --cloud https://… --relay-port <port> [--keep]
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    out: { type: "string" },
    cloud: { type: "string" },
    "relay-port": { type: "string" },
    keep: { type: "boolean", default: false },
  },
})
if (!values.root || !values.out || !values.cloud || !values["relay-port"]) throw new Error("--root, --out, --cloud and --relay-port are required")
const root = resolve(values.root)
const out = resolve(values.out)
const cloud = new URL(values.cloud)
if (cloud.protocol !== "https:") throw new Error("--cloud is a deployed gateway, on https")
const relayPort = Number(values["relay-port"])
if ((await readdir(root).catch(() => [])).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
await mkdir(out, { recursive: true })
const run = promisify(execFile)
/** The remote the person's project on each device has, the repository the driver's runs clone. */
const PROJECT_REMOTE = "https://github.com/octocat/Hello-World.git"
const say = (word: string, value?: JsonValue) => console.log(value === undefined ? word : `${word} ${JSON.stringify(value)}`)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const tag = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("")
const ONE_WORD = /Reply with the single word ([A-Za-z0-9-]+)\./g
/** A `HAND`'s work, as the Apex it's handed to reads it: the word, and the place for its Fin. */
const HANDED = /Put one Fin at (\S+) that answers ([A-Za-z0-9-]+), wait for its report, and answer with it\./g
/** The Apex's answer to a `HAND`, as the run's agent hears it. */
const REPORTED = /Its Fin reported ([A-Za-z0-9-]+)-DONE\./g
/** How many times a `HAND`'s Apex waits on its Fin before it answers without its report. */
const HAND_WAITS = 6
const mako = join(process.cwd(), "packages", "host", "dist", "mako-host.js")
const AcceptSchema = z.tuple([z.enum(["studio", "laptop"]), z.enum(["on", "off"])])
const SignedInDeviceSchema = z.object({ state: z.object({ device: z.object({ id: z.uuid() }) }) })
const AccountSchema = z.object({ state: z.object({ status: z.string(), connection: z.string().optional() }).loose() }).loose()
const SnapshotSchema = z.object({ sessionId: z.string().optional() }).loose()
const AnswerSchema = z.json()

// The first device's network: an http relay on this computer's loopback to the cloud's https, sockets and all.
let linkDown = false
const carried = new Set<Duplex>()
const keep = (socket: Duplex) => {
  carried.add(socket)
  socket.once("close", () => carried.delete(socket))
  socket.on("error", () => socket.destroy())
}
const upstream = { host: cloud.hostname, port: Number(cloud.port) || 443 }
const relay = createServer((inbound, outbound) => {
  const onward = httpsRequest({ ...upstream, method: inbound.method, path: inbound.url, headers: { ...inbound.headers, host: cloud.host } }, (answer) => {
    outbound.writeHead(answer.statusCode ?? 502, answer.headers)
    answer.pipe(outbound)
  })
  onward.on("error", () => outbound.destroy())
  inbound.pipe(onward)
})
relay.on("connection", keep)
relay.on("upgrade", (inbound: IncomingMessage, socket: Duplex, head: Buffer) => {
  if (linkDown) return socket.destroy()
  keep(socket)
  const onward = tlsConnect({ ...upstream, servername: cloud.hostname, ALPNProtocols: ["http/1.1"] }, () => {
    const lines = [`${inbound.method} ${inbound.url} HTTP/1.1`]
    for (let at = 0; at < inbound.rawHeaders.length; at += 2) {
      const name = inbound.rawHeaders[at]!
      lines.push(`${name}: ${name.toLowerCase() === "host" ? cloud.host : inbound.rawHeaders[at + 1]}`)
    }
    onward.write(`${lines.join("\r\n")}\r\n\r\n`)
    if (head.length) onward.write(head)
    socket.pipe(onward).pipe(socket)
  })
  keep(onward)
  onward.once("close", () => socket.destroy())
  socket.once("close", () => onward.destroy())
})
const listen = () => new Promise<void>((done, fail) => relay.once("error", fail).listen(relayPort, "127.0.0.1", () => (relay.off("error", fail), done())))
const cut = () => {
  const closed = new Promise<void>((done) => relay.close(() => done()))
  for (const socket of carried) socket.destroy()
  return closed
}
await listen()
const relayUrl = `http://127.0.0.1:${relayPort}`

/** A gate the held words' turns wait at, so a stop or a cut lands while one works; `RELEASE` opens it and sets another. */
let releaseHeld: () => void = () => {}
let heldGate: Promise<void> = Promise.resolve()
const arm = () => {
  heldGate = new Promise<void>((resolve) => {
    releaseHeld = resolve
  })
}
arm()

/** What the scripted Apex passes `agents_start`: one Fin answering a word, here or at a place. */
type FinStart = { name: string; brief: { objective: string }; harness: "opencode"; clientKey: string; place?: string }
/** What it passes `agents_wait`: the Fins it waits on, and for how long. */
type FinWait = { children: string[]; timeoutMs: number }

/** A call of one of Mako's tools as OpenCode 2's model makes it: through Code Mode's `execute`, never by its name alone. */
const makoTool = (id: string, tool: "agents_start" | "agents_wait", input: FinStart | FinWait) => ({ id, name: "execute", arguments: { code: `return await tools.mako.${tool}(${JSON.stringify(input)})` } })

/** What a device's model answers: the word asked for, noted in `heard`; a `FILE` word writes its file first, a `HOLD` word waits. */
function answers(heard: string[]): (text: string) => Promise<ScriptedReply> {
  const wrote = new Set<string>()
  const stepped = new Set<string>()
  const waits = new Map<string, number>()
  // A held word waits for its release once: a later turn of its conversation (a Fin's report, an Apex's reply) reads
  // the same word in its history, and held again it would wedge that turn, and every report after it, for good.
  const released = new Set<string>()
  const hold = async (word: string) => {
    if (released.has(word)) return
    await heldGate
    released.add(word)
  }
  return async (text): Promise<ScriptedReply> => {
    // Handed work, in the Apex's own conversation: its Fin first, then waits until the Fin's report is in.
    // The newest handed work: a conversation's history holds every one before it, each already answered.
    const hand = [...text.matchAll(HANDED)].at(-1)
    if (hand) {
      const place = hand[1] ?? "here"
      const asked = hand[2] ?? ""
      const name = `roll-${asked.toLowerCase()}`
      const waited = waits.get(asked)
      if (waited === undefined) {
        waits.set(asked, 0)
        const start: FinStart = { name, brief: { objective: `Reply with the single word ${asked}.` }, harness: "opencode", clientKey: name }
        return { text: "Starting its Fin.", call: makoTool(`call_start_${asked}`, "agents_start", place === "here" ? start : { ...start, place }) }
      }
      if (!text.includes(`${asked}-DONE`) && waited < HAND_WAITS) {
        waits.set(asked, waited + 1)
        return { text: "Waiting for it.", call: makoTool(`call_wait_${asked}_${waited}`, "agents_wait", { children: [name], timeoutMs: 30_000 }) }
      }
      return { text: text.includes(`${asked}-DONE`) ? `Its Fin reported ${asked}-DONE.` : "Its Fin didn't report." }
    }
    const reported = [...text.matchAll(REPORTED)].map((each) => each[1]).find((each) => !heard.includes(`REPORTED-${each}`))
    if (reported && !heard.includes(`REPORTED-${reported}`)) {
      heard.push(`REPORTED-${reported}`)
      return { text: "Noted." }
    }
    const word = [...text.matchAll(ONE_WORD)].at(-1)?.[1]
    if (!word) return { text: "OK" }
    if (word.startsWith("HOLD")) await hold(word)
    if (word.startsWith("STEP")) {
      if (!stepped.has(word)) {
        stepped.add(word)
        return { text: "Looking first.", call: { id: `call_${word.toLowerCase()}`, name: "shell", arguments: { command: `echo ${word}` } } }
      }
      await hold(word)
    }
    if (word.startsWith("FILE") && !wrote.has(word)) {
      wrote.add(word)
      return { text: "Writing it.", call: { id: `call_${word.toLowerCase()}`, name: "shell", arguments: { command: `echo ${word} > /tmp/mako-proof-${word}.txt` } } }
    }
    heard.push(word)
    // A Fin's word for work handed down (`ROLL…`, or a continued Thread's `CONT…`) comes back marked done to its lead.
    return { text: /^(ROLL|CONT)/.test(word) ? `${word}-DONE` : word }
  }
}

interface ProofDevice {
  name: string
  /** A project folder on it (a repository with the proof's remote), for an Apex the person makes there. */
  folder: string
  heard: string[]
  call(channel: string, args: JsonValue[]): Promise<RuntimeValue>
  log(): Promise<string[]>
  stop(): Promise<void>
}

async function makeDevice(key: string, name: string, reach: string): Promise<ProofDevice> {
  const scratch = seedScratchHome(join(root, key), {}, { keep: values.keep })
  const home = scratch.home
  const heard: string[] = []
  const model = await scriptedModel({ reply: answers(heard), aside: "API device runs proof" })
  await mkdir(join(home, ".config", "opencode"), { recursive: true })
  await writeFile(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", enabled_providers: ["anthropic"], provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: "api-device-runs-proof" } } } }, null, 2))
  const dataRoot = join(home, "mako-data")
  const folder = join(root, key, "work")
  await mkdir(folder, { recursive: true })
  // A project of the person's with a remote, as theirs are: a Fin its Apex places on another device works in that
  // device's own checkout of it, which a folder with no remote has none of.
  await run("git", ["init", "-q", folder])
  await run("git", ["-C", folder, "remote", "add", "origin", PROJECT_REMOTE])
  await run("git", ["-C", folder, "-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-q", "--allow-empty", "-m", "Start"])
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
  const joining = spawn(process.execPath, [mako, "join", "--name", name, "--cloud", reach], { env, stdio: ["ignore", "pipe", "pipe"] })
  let printed = ""
  let announced = false
  await new Promise<void>((done, fail) => {
    const read = (chunk: Buffer) => {
      printed += chunk.toString()
      const url = /^\s+(https?:\/\/\S+)$/m.exec(printed)?.[1]
      const code = /confirm the code (\S+) there/.exec(printed)?.[1]
      if (url && code && !announced) {
        announced = true
        say("JOIN", { device: name, url: url.replace(relayUrl, cloud.origin), code })
      }
    }
    joining.stdout.on("data", read)
    joining.stderr.on("data", read)
    joining.once("exit", (exit) => (exit === 0 ? done() : fail(new Error(`mako-host join ended ${exit}: ${printed.trim().slice(-600)}`))))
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
  const logFile = join(dataRoot, "logs", "host.log")
  return {
    name,
    folder,
    heard,
    call,
    log: async () => (await readFile(logFile, "utf8").catch(() => "")).split("\n").filter(Boolean),
    stop: async () => {
      await run(process.execPath, [mako, "leave"], { env }).catch(() => undefined)
      const exited = host.exitCode === null && host.signalCode === null ? new Promise((done) => host.once("exit", done)) : Promise.resolve()
      host.kill("SIGTERM")
      await Promise.race([exited, pause(30_000)])
      if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL")
      await release()
      await model.close()
      await copyFile(logFile, join(out, `${key}.host.log`)).catch(() => undefined)
      // A file a run's turn wrote, for the driver to compare with its artifact.
      scratch.dispose()
    },
  }
}

async function connected(device: ProofDevice, want: boolean, ms = 3 * 60_000) {
  for (const deadline = Date.now() + ms; ; await pause(1_000)) {
    const account = AccountSchema.safeParse(await device.call("mako:cloud-account", []).catch(() => null)).data
    if ((account?.state.status === "signed-in" && account.state.connection === "connected") === want) return
    if (Date.now() > deadline) throw new Error(`${device.name} wasn't ${want ? "connected" : "off the network"} within ${ms / 1000} s`)
  }
}

/** The API runs a device's host started, from its log (`key=value` fields): each with its conversation, key, harness and access. */
async function runsOn(device: ProofDevice): Promise<Array<Record<string, string>>> {
  return (await device.log()).flatMap((line) => {
    if (!line.includes("an API run started here")) return []
    return [Object.fromEntries([...line.matchAll(/\b(conversation|key|harness|access)=(\S+)/g)].map((match) => [match[1]!, match[2]!.replace(/^"|"$/g, "")]))]
  })
}

const devices: ProofDevice[] = []
try {
  const names = { studio: `Studio-${tag}`, laptop: `Laptop-${tag}` }
  const studio = await makeDevice("studio", names.studio, relayUrl)
  devices.push(studio)
  const laptop = await makeDevice("laptop", names.laptop, cloud.origin)
  devices.push(laptop)
  await connected(studio, true)
  await connected(laptop, true)
  say("READY", { studio: names.studio, laptop: names.laptop, tag })

  const lines = createInterface({ input: process.stdin })
  await new Promise<void>((done) => {
    lines.on("line", (line) => {
      const [word = "", ...rest] = line.trim().split(" ")
      const answer = async () => {
        if (word === "END") return done()
        if (word === "CUT") {
          await cut()
          if (rest[0] === "link") {
            linkDown = true
            await listen()
          }
          await connected(studio, false)
          return say("CUT", {})
        }
        if (word === "RESTORE") {
          if (linkDown) linkDown = false
          else await listen()
          await connected(studio, true)
          return say("RESTORED", {})
        }
        if (word === "ACCEPT") {
          const [which, choice] = AcceptSchema.parse(rest)
          const host = which === "studio" ? studio : laptop
          const { state } = SignedInDeviceSchema.parse(await host.call("mako:cloud-account", []))
          return say(word, await host.call("mako:device-api-runs-set", [state.device.id, choice === "on"]))
        }
        if (word === "RELEASE") {
          releaseHeld()
          arm()
          return say("RELEASED", {})
        }
        if (word === "HEARD") return say("HEARD", { studio: studio.heard, laptop: laptop.heard })
        if (word === "RUNS") return say("RUNS", { studio: await runsOn(studio), laptop: await runsOn(laptop) })
        if (word === "FILE") {
          const path = `/tmp/mako-proof-${rest[0]}.txt`
          return say("FILE", { path, text: await readFile(path, "utf8").catch(() => null), bytes: await stat(path).then((each) => each.size, () => null) })
        }
        if (word === "APEX") {
          const on = rest[0] === "laptop" ? laptop : studio
          const made = on.call("mako:apex-create", [{ name: rest[1] ?? `Apex-${tag}`, description: "Takes what the proof hands it.", cwd: on.folder, harness: "opencode", modeId: "access:full", clientKey: `apex-${rest[0]}-${rest[1]}` }])
          return say(word, { answer: AnswerSchema.parse(await made.catch((error: Error) => ({ error: error.message }))) })
        }
        if (word === "FIN" || word === "MOVE" || word === "SEND" || word === "HAND") {
          // The newest API run here, as its agent: the session its harness's Mako tools carry.
          const newest = (await runsOn(studio)).at(-1)
          const conversation = newest?.conversation
          if (!conversation) return say(word, { answer: null, why: "no API run on the first device" })
          const session = SnapshotSchema.parse(await studio.call("mako:live-snapshot", [conversation])).sessionId
          if (!session) return say(word, { answer: null, why: "the run has no session yet" })
          const caller = { kind: "agent", session }
          const call = word === "FIN"
            ? studio.call("mako:agents-start", [caller, { brief: { objective: `Reply with the single word PLACED${tag}.` }, harness: "opencode", name: `placed-${randomUUID().slice(0, 4)}`, place: rest.join(" "), clientKey: `fin-${randomUUID()}` }])
            : word === "MOVE"
              ? studio.call("mako:agents-move", [caller, { child: rest[0], harness: "opencode", clientKey: `move-${randomUUID()}` }])
              : word === "HAND"
                ? studio.call("mako:agents-send", [caller, { to: rest[0] ?? "", text: `Put one Fin at ${rest[2] ?? "here"} that answers ${rest[1] ?? `ROLL${tag}`}, wait for its report, and answer with it.`, clientKey: `hand-${randomUUID()}` }])
                : studio.call("mako:agents-send", [caller, { to: rest[0] ?? "", text: `Reply with the single word ${rest[1] ?? `HANDED${tag}`}.`, clientKey: `send-${randomUUID()}` }])
          return say(word, { answer: AnswerSchema.parse(await call.catch((error: Error) => ({ error: error.message }))) })
        }
        return say("UNKNOWN", { line })
      }
      void answer().catch((error: Error) => say("PROBLEM", { word, why: error.message }))
    })
    lines.once("close", done)
  })
  lines.close()
  say("DONE", { ok: true })
} finally {
  for (const device of devices.reverse()) await device.stop().catch(() => undefined)
  await cut().catch(() => undefined)
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
process.exit(0)
