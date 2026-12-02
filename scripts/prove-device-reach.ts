import "./lib/scratch-git.mjs"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { randomBytes, randomInt, randomUUID } from "node:crypto"
import { chmodSync, createWriteStream, mkdirSync, writeFileSync } from "node:fs"
import { copyFile, mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { holdHostLease } from "@mako/host/base/host-idle"
import type { JsonValue } from "@mako/host/contracts/json"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores } from "./lib/proof-host.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"

/**
 * A cloud Thread using a device of the person's, live against a deployed cloud: one host of this checkout's build
 * (`mako-host`) as the device, on a scratch home and data root of its own with no sign-in of the person's, joined to
 * the account with a code (`mako-host join --name`). On it, a folder of `--bytes` (most of it in large files, the rest
 * in many small ones) and a dev server on its loopback. It starts a cloud Thread on `--repository` with OpenCode, so
 * the machine runs a harness with a control session, and prints
 * `READY {"device","conversation","folder","bytes","devPort","devText"}`; whoever drives it then measures, from the
 * machine, `control.device(<device>)`: a command's round trip, the folder pulled twice, and the dev server through a
 * forward. `END` on stdin, or its close, ends the run: the device leaves the account, its host stops and the root is
 * removed unless `--keep`.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-device-reach.ts --root <empty folder> --out <folder> \
 *     --cloud https://… [--repository https://github.com/octocat/Hello-World] [--bytes 1073741824] [--keep]
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    out: { type: "string" },
    cloud: { type: "string" },
    repository: { type: "string", default: "https://github.com/octocat/Hello-World" },
    bytes: { type: "string", default: String(1024 ** 3) },
    keep: { type: "boolean", default: false },
  },
})
if (!values.root || !values.out || !values.cloud) throw new Error("--root, --out and --cloud are required")
const root = resolve(values.root)
const out = resolve(values.out)
const cloud = new URL(values.cloud)
if (cloud.protocol !== "https:") throw new Error("--cloud is a deployed gateway, on https")
if ((await readdir(root).catch(() => [])).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
const bytes = Number(values.bytes)
if (!Number.isSafeInteger(bytes) || bytes < 1024 * 1024) throw new Error("--bytes is a whole number of at least 1 MiB")
await mkdir(out, { recursive: true })
const run = promisify(execFile)
const say = (word: string, value?: JsonValue) => console.log(value === undefined ? word : `${word} ${JSON.stringify(value)}`)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("")
const name = `Proof Mac ${tag}`
const mako = join(process.cwd(), "packages", "host", "dist", "mako-host.js")
const DescriptorSchema = z.array(z.object({ provider: z.string(), modes: z.array(z.object({ id: z.string(), access: z.string().optional() }).loose()).default([]) }).loose())
const AccountSchema = z.object({ state: z.object({ status: z.string(), connection: z.string().optional() }).loose() }).loose()
const Listening = z.object({ port: z.number() })

const scratch = seedScratchHome(join(root, "mac"), {}, { keep: values.keep })
const home = scratch.home
const dataRoot = join(home, "mako-data")
// A stand-in `gh` on the device, signed in to github.com with a fake token: what a sign-in's copy takes, never the person's.
const fakeToken = `FAKE-PROOF-TOKEN-${tag}`
const bin = join(root, "mac", "bin")
mkdirSync(bin, { recursive: true })
writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ "$1 $2" = "auth token" ] && [ "$4" = "github.com" ] && echo ${fakeToken} && exit 0\nexit 1\n`)
chmodSync(join(bin, "gh"), 0o755)
const env: NodeJS.ProcessEnv = {
  ...scratch.env,
  MAKO_DATA_ROOT: dataRoot,
  MAKO_PROD: "1",
  MAKO_SCREENLESS: "1",
  MAKO_SECRET_KEY_FILE: join(root, "mac", "host-key"),
  PATH: `${bin}:${scratch.env.PATH ?? process.env.PATH ?? ""}`,
}
assertScratchEnvironment(env, "the proof's device")
let host: ChildProcess | undefined
let release: (() => Promise<void>) | undefined
const devServer = createServer((request, response) => {
  if (request.url === "/big") return response.end(Buffer.alloc(8 * 1024 * 1024, 7))
  response.end(`device dev server ${tag}`)
})

try {
  // The folder the cloud Thread pulls: big files that are most of its size, and a few thousand small ones.
  const folder = join(home, "proof-folder")
  await mkdir(join(folder, "small"), { recursive: true })
  const smallCount = 2_000
  const smallBytes = 4 * 1024
  const bigCount = 16
  const bigBytes = Math.floor((bytes - smallCount * smallBytes) / bigCount)
  for (let i = 0; i < bigCount; i += 1) {
    const file = createWriteStream(join(folder, `big-${i}.bin`))
    for (let left = bigBytes; left > 0; left -= 4 * 1024 * 1024) file.write(randomBytes(Math.min(left, 4 * 1024 * 1024)))
    await new Promise((done) => file.end(done))
  }
  for (let i = 0; i < smallCount; i += 1) await writeFile(join(folder, "small", `${i}.txt`), randomBytes(smallBytes))
  await new Promise<void>((done) => devServer.listen(0, "127.0.0.1", done))
  const devPort = Listening.parse(devServer.address()).port

  // The device joins the account with a code, confirmed by whoever drives the proof.
  const joining = spawn(process.execPath, [mako, "join", "--name", name, "--cloud", cloud.origin], { env, stdio: ["ignore", "pipe", "pipe"] })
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
    joining.stdout.on("data", read)
    joining.stderr.on("data", read)
    joining.once("exit", (exit) => (exit === 0 ? done() : fail(new Error(`mako-host join ended ${exit}: ${printed.trim().slice(-600)}`))))
  })
  const hostLog = createWriteStream(join(out, "mac.host.out"))
  const started = spawn(process.execPath, [mako], { env, stdio: ["ignore", "pipe", "pipe"] })
  host = started
  started.stdout?.pipe(hostLog)
  started.stderr?.pipe(hostLog)
  const location = runtimeLocation(dataRoot)
  for (const deadline = Date.now() + 90_000; !(await runtimeInfo(location.socket).catch(() => null)); await pause(250)) {
    if (started.exitCode !== null) throw new Error(`the device's host ended ${started.exitCode} as it started`)
    if (Date.now() > deadline) throw new Error("the device's host didn't start within 90 s")
  }
  release = await holdHostLease(location.directory)
  const client = randomUUID()
  const call = (channel: string, args: JsonValue[]) => invokeRuntime(location.socket, client, channel, args)
  await assertOwnHarnessStores((channel, args) => invokeRuntime(location.socket, client, channel, args), dataRoot)
  for (const deadline = Date.now() + 120_000; ; await pause(1_000)) {
    const account = AccountSchema.safeParse(await call("mako:cloud-account", []).catch(() => null)).data
    if (account?.state.status === "signed-in" && account.state.connection === "connected") break
    if (Date.now() > deadline) throw new Error("the device didn't connect to the account within two minutes")
  }

  // A cloud Thread at full access, so its machine runs a harness with a control session the driver can use.
  const modes = DescriptorSchema.parse(await call("mako:harness-descriptors", [])).find((descriptor) => descriptor.provider === "opencode")?.modes ?? []
  const full = modes.find((mode) => mode.access === "full")?.id
  if (!full) throw new Error("OpenCode offers no full-access mode here")
  const project = join(home, "projects", "proof")
  await mkdir(project, { recursive: true })
  const conversation = randomUUID()
  await call("mako:live-start", ["opencode", project, { conversationId: conversation, modeId: full, initialRequest: { id: randomUUID(), text: "Use your bash tool once, with its timeout set to 600000 milliseconds, to run exactly this command and wait for it to finish: sleep 590", attachments: [] }, cloud: { repository: { url: values.repository } } }])
  say("READY", { device: name, conversation, fakeToken, folder, bytes: bigCount * bigBytes + smallCount * smallBytes, devPort, devText: `device dev server ${tag}` })

  // Until the driver is done: END on stdin, or its close.
  const lines = createInterface({ input: process.stdin })
  await new Promise<void>((done) => {
    lines.on("line", (line) => {
      if (line.trim() === "END") done()
      // Another turn of the cloud Thread's, when the driver's measurements need its control session's grant again.
      if (line.trim() === "TURN") void call("mako:live-prompt", [conversation, randomUUID(), "Use your bash tool, with its timeout set to 600000 milliseconds, to run exactly this command and wait for it: sleep 590", []]).then(() => say("TURNED"), (error: Error) => say("TURN-FAILED", { why: error.message }))
    })
    lines.once("close", done)
  })
  lines.close()
  say("DONE", { ok: true })
} finally {
  devServer.close()
  await run(process.execPath, [mako, "leave"], { env }).catch(() => undefined)
  if (host && host.exitCode === null && host.signalCode === null) {
    const exited = new Promise((done) => host?.once("exit", done))
    host.kill("SIGTERM")
    await Promise.race([exited, pause(30_000)])
    if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL")
  }
  await release?.()
  await copyFile(join(dataRoot, "logs", "host.log"), join(out, "mac.host.log")).catch(() => undefined)
  scratch.dispose()
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
