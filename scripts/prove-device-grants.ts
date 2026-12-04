import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomInt, randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import type { JsonValue } from "@mako/host/contracts/json"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"

/**
 * Device grants live against a deployed cloud (`@mako/protocol/device-trust`): two hosts of this checkout's build
 * (`mako-host`) as two of the person's devices, `a` and `b`, each on a scratch home and data root of its own with no
 * sign-in of the person's, joined to the account with a code (`mako-host join`). `a` starts the person's key list and
 * a cloud Thread at full access, so its machine runs a harness with a control session; whoever drives the proof makes
 * the machine's calls on `a`, and answers for the person on either device over stdin:
 *
 *   ACT <a|b> <DeviceTrustAct JSON>   one of Settings › Devices' changes      → ACTED <a|b> {error?, view}
 *   VIEW <a|b>                        its grants, asks and pairings           → VIEW <a|b> {view}
 *   AUDIT <a|b>                       the newest calls it took                → AUDIT <a|b> [entries]
 *   REPLAYS <a|b>                     each request checked a second time      → REPLAYS <a|b> [lines]
 *   THREAD [access]                   another cloud Thread, from `a`, at full access or the one named (`edits`, `ask`),
 *                                     whose calls that act on a device each ask the person there → THREAD {conversation}
 *   TURN <conversation>               another turn, for its control session   → TURNED
 *   END                               leave the account, stop, clean up
 *
 * `AGENTS <a|b> <apex>` makes an Apex call (`mako:agents-list`) from that device on the other, as an Apex there would
 * (`mako:device-trust-proof-call`, a proof's host only) → AGENTED {value|error}.
 *
 * `a` runs with grants that last `--grant-ms` (a checkout's host only, `MAKO_DEVICE_GRANT_MS`) so one is seen to
 * expire, and checks each request it took a second time as a replay would come (`MAKO_DEVICE_TRUST_PROOF`).
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-device-grants.ts --root <empty folder> --out <folder> \
 *     --cloud https://… [--repository https://github.com/octocat/Hello-World] [--grant-ms 120000] [--keep]
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    out: { type: "string" },
    cloud: { type: "string" },
    repository: { type: "string", default: "https://github.com/octocat/Hello-World" },
    "grant-ms": { type: "string", default: "120000" },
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
const tag = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("")
const mako = join(process.cwd(), "packages", "host", "dist", "mako-host.js")
const DescriptorSchema = z.array(z.object({ provider: z.string(), modes: z.array(z.object({ id: z.string(), access: z.string().optional() }).loose()).default([]) }).loose())
const ActedSchema = z.record(z.string(), z.json())
const DeviceIdSchema = z.object({ state: z.object({ device: z.object({ id: z.string() }).loose() }).loose() }).loose()
const AnyJson = z.json()
const AccountSchema = z.object({ state: z.object({ status: z.string(), connection: z.string().optional() }).loose() }).loose()

type Device = { key: "a" | "b"; name: string; home: string; dataRoot: string; env: NodeJS.ProcessEnv; host?: ChildProcess; release?: () => Promise<void>; call?: (channel: string, args: JsonValue[]) => Promise<JsonValue>; dispose: () => void }

function makeDevice(key: "a" | "b", name: string, extra: NodeJS.ProcessEnv): Device {
  const scratch = seedScratchHome(join(root, key), {}, { keep: values.keep })
  const dataRoot = join(scratch.home, "mako-data")
  const env: NodeJS.ProcessEnv = { ...scratch.env, MAKO_DATA_ROOT: dataRoot, MAKO_PROD: "1", MAKO_SCREENLESS: "1", MAKO_SECRET_KEY_FILE: join(root, key, "host-key"), ...extra }
  assertScratchEnvironment(env, `the proof's device ${key}`)
  return { key, name, home: scratch.home, dataRoot, env, dispose: () => scratch.dispose() }
}

/** A device joined with a code the driver confirms, then its host started, signed in and connected. */
async function bring(device: Device): Promise<void> {
  const joining = spawn(process.execPath, [mako, "join", "--name", device.name, "--cloud", cloud.origin], { env: device.env, stdio: ["ignore", "pipe", "pipe"] })
  let printed = ""
  let announced = false
  await new Promise<void>((done, fail) => {
    const read = (chunk: Buffer) => {
      printed += chunk.toString()
      const url = /^\s+(https?:\/\/\S+)$/m.exec(printed)?.[1]
      const code = /confirm the code (\S+) there/.exec(printed)?.[1]
      if (url && code && !announced) {
        announced = true
        say("JOIN", { device: device.name, url, code })
      }
    }
    joining.stdout.on("data", read)
    joining.stderr.on("data", read)
    joining.once("exit", (exit) => (exit === 0 ? done() : fail(new Error(`mako-host join ended ${exit}: ${printed.trim().slice(-600)}`))))
  })
  const log = createWriteStream(join(out, `${device.key}.host.out`))
  const started = spawn(process.execPath, [mako], { env: device.env, stdio: ["ignore", "pipe", "pipe"] })
  device.host = started
  started.stdout?.pipe(log)
  started.stderr?.pipe(log)
  const location = runtimeLocation(device.dataRoot)
  for (const deadline = Date.now() + 90_000; !(await runtimeInfo(location.socket).catch(() => null)); await pause(250)) {
    if (started.exitCode !== null) throw new Error(`${device.name}'s host ended ${started.exitCode} as it started`)
    if (Date.now() > deadline) throw new Error(`${device.name}'s host didn't start within 90 s`)
  }
  device.release = await holdHostLease(location.directory)
  const client = randomUUID()
  device.call = async (channel, args) => AnyJson.parse(await invokeRuntime(location.socket, client, channel, args))
  for (const deadline = Date.now() + 120_000; ; await pause(1_000)) {
    const account = AccountSchema.safeParse(await device.call("mako:cloud-account", []).catch(() => null)).data
    if (account?.state.status === "signed-in" && account.state.connection === "connected") break
    if (Date.now() > deadline) throw new Error(`${device.name} didn't connect to the account within two minutes`)
  }
}

const a = makeDevice("a", `Proof Mac ${tag}`, { MAKO_DEVICE_GRANT_MS: values["grant-ms"], MAKO_DEVICE_TRUST_PROOF: "1" })
const b = makeDevice("b", `Proof Box ${tag}`, { MAKO_DEVICE_TRUST_PROOF: "1" })
const devices = { a, b }

/**
 * A cloud Thread from `a` at `access` (full by default), its turn a long sleep, so its machine's control session stays
 * granted. Below full access its command may wait for the person on `a` instead, which keeps the turn going too.
 */
async function cloudThread(access = "full"): Promise<string> {
  const call = a.call!
  const modes = DescriptorSchema.parse(await call("mako:harness-descriptors", [])).find((descriptor) => descriptor.provider === "opencode")?.modes ?? []
  const mode = modes.find((each) => each.access === access)?.id
  if (!mode) throw new Error(`OpenCode offers no ${access} mode here`)
  const project = join(a.home, "projects", `proof-${randomInt(1_000_000)}`)
  await mkdir(project, { recursive: true })
  const conversation = randomUUID()
  await call("mako:live-start", ["opencode", project, { conversationId: conversation, modeId: mode, initialRequest: { id: randomUUID(), text: "Use your bash tool once, with its timeout set to 600000 milliseconds, to run exactly this command and wait for it to finish: sleep 590", attachments: [] }, cloud: { repository: { url: values.repository } } }])
  return conversation
}

try {
  await bring(a)
  // `a` is the person's first device on grants: it starts their key list before `b` is there.
  await a.call!("mako:device-trust-act", [{ kind: "refresh" }])
  await bring(b)
  const conversation = await cloudThread()
  say("READY", { a: a.name, b: b.name, conversation, grantMs: Number(values["grant-ms"]) })

  const lines = createInterface({ input: process.stdin })
  await new Promise<void>((done) => {
    lines.on("line", (line) => {
      const [word, which, ...rest] = line.trim().split(" ")
      const device = which === "a" || which === "b" ? devices[which] : undefined
      const answer = async () => {
        switch (word) {
          case "END":
            return done()
          case "ACT":
            return say("ACTED", { device: which ?? "", ...(ActedSchema.parse(await device!.call!("mako:device-trust-act", [JSON.parse(rest.join(" "))]))) })
          case "VIEW":
            return say("VIEW", { device: which ?? "", view: AnyJson.parse(await device!.call!("mako:device-trust", [])) })
          case "AUDIT":
            return say("AUDIT", { device: which ?? "", recent: AnyJson.parse(await device!.call!("mako:device-access", [])) })
          case "REPLAYS":
            return say("REPLAYS", { device: which ?? "", lines: (await readFile(join(device!.dataRoot, "devices", "replay-checks.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean) })
          case "AGENTS": {
            // An Apex on `which` driving its Fins on the other device: signed there, relayed by the account, checked here.
            const other = which === "a" ? b : a
            const id = DeviceIdSchema.parse(await other.call!("mako:cloud-account", [])).state.device.id
            const answered = await device!.call!("mako:device-trust-proof-call", [id, "mako:agents-list", rest[0] ?? "proof-apex"]).then((value) => ({ value }), (error: Error) => ({ error: error.message }))
            return say("AGENTED", { device: which ?? "", ...answered })
          }
          case "THREAD":
            return say("THREAD", { conversation: await cloudThread(which) })
          case "TURN":
            await a.call!("mako:live-prompt", [which ?? conversation, randomUUID(), "Use your bash tool, with its timeout set to 600000 milliseconds, to run exactly this command and wait for it: sleep 590", []])
            return say("TURNED")
        }
      }
      void answer().catch((error: Error) => say("FAILED", { line: line.slice(0, 200), why: error.message }))
    })
    lines.once("close", done)
  })
  lines.close()
  say("DONE", { ok: true })
} finally {
  for (const device of [a, b]) {
    await run(process.execPath, [mako, "leave"], { env: device.env }).catch(() => undefined)
    const host = device.host
    if (host && host.exitCode === null && host.signalCode === null) {
      const exited = new Promise((done) => host.once("exit", done))
      host.kill("SIGTERM")
      await Promise.race([exited, pause(30_000)])
      if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL")
    }
    await device.release?.()
    await copyFile(join(device.dataRoot, "logs", "host.log"), join(out, `${device.key}.host.log`)).catch(() => undefined)
    await copyFile(join(device.dataRoot, "devices", "audit.jsonl"), join(out, `${device.key}.audit.jsonl`)).catch(() => undefined)
    device.dispose()
  }
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
