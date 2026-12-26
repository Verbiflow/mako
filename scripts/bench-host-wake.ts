import { withoutAccounts } from "./lib/account-variables.mjs"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { platform, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { invokeRuntime, probeRuntime } from "@mako/host/transport/connection"
import { runtimeLocation } from "@mako/host/transport/service"
import { HOST_NODE_OPTIONS } from "@mako/host/base/process-warnings"
import { scriptedModel } from "./scripted-model.ts"

/**
 * How soon a woken host answers its first message: a cloud machine is woken for one and its host started then, so
 * what the person waits for is the host's start, its core, the harness's start and the turn's first call to the model.
 * Each run spawns this checkout's headless host (`packages/host/dist/mako-host.js`, as a Linux device and a cloud
 * machine run it) in a scratch home with no window, sends a Claude Code message the moment `/health` answers, and
 * times from the spawn: `/health`, the call accepted (`mako:live-start`, which waits for the core), and the scripted
 * model hearing the message (`scripted-model.ts`: no account, nothing leaves this machine). The first run writes the
 * compile cache and is reported apart; the runs after it are every later wake.
 *
 *   npm run bench:host-wake -- [--runs 7] [--json <file>]
 *
 * It needs a built checkout (`npm run build:electron`) and asserts nothing.
 */
const { values } = parseArgs({ options: { runs: { type: "string", default: "7" }, json: { type: "string" } } })
const runs = Number(values.runs)
const repo = resolve(import.meta.dirname, "..")
const entry = join(repo, "packages/host/dist/mako-host.js")
const say = (line: string) => process.stderr.write(`${line}\n`)

const heardAt = new Map<string, number>()
const model = await scriptedModel({
  reply: (heard) => {
    for (const match of heard.matchAll(/WAKE-(\d+)/g)) if (!heardAt.has(match[1]!)) heardAt.set(match[1]!, performance.now())
    return { text: "Done." }
  },
})
// Under macOS's long temp folder the catalog reader's socket passes the 104-byte limit.
const scratch = realpathSync(mkdtempSync(join(platform() === "darwin" ? "/tmp" : tmpdir(), "mako-wake-")))
let running: ChildProcess | undefined
process.on("exit", () => running?.kill("SIGKILL"))
try {
  const home = join(scratch, "home")
  const dataRoot = join(scratch, "data")
  const project = join(scratch, "project")
  for (const folder of [home, project, join(scratch, "tmp"), join(scratch, "bin"), join(home, ".claude")]) mkdirSync(folder, { recursive: true })
  // A sealed Claude Code, its own settings pointing it at the stand-in, as bench-host-load seals it.
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "mako-wake", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" } }), { mode: 0o600 })
  writeFileSync(join(home, ".claude.json"), "{}")
  symlinkSync(process.execPath, join(scratch, "bin", "node"))
  const { directory, socket } = runtimeLocation(dataRoot)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const env = Object.fromEntries(Object.entries(withoutAccounts(process.env)).filter(([name]) =>
    !/^(MAKO_|npm_|ELECTRON_|NODE_OPTIONS$|VITE_|TSX_)/.test(name)))
  Object.assign(env, {
    HOME: home, TMPDIR: join(scratch, "tmp"), MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket, MAKO_PROD: "1", MAKO_TELEMETRY: "off",
    MAKO_HARNESS_BUILDS: "none", PATH: [join(scratch, "bin"), "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
  })

  const samples: { healthMs: number; acceptedMs: number; heardMs: number }[] = []
  for (let run = 0; run <= runs; run += 1) {
    const began = performance.now()
    const host = spawn(process.execPath, [...HOST_NODE_OPTIONS, entry], { env, stdio: ["ignore", "ignore", "pipe"] })
    running = host
    let output = ""
    host.stderr!.on("data", (data) => { output = (output + data).slice(-4000) })
    for (const deadline = Date.now() + 60_000; ; await delay(5)) {
      if (host.exitCode !== null) throw new Error(`The host exited while starting: ${output}`)
      if (Date.now() > deadline) throw new Error(`The host didn't answer /health within 60 s: ${output}`)
      if ((await probeRuntime(socket, { timeoutMs: 1_000 }).catch(() => undefined))?.state === "ready") break
    }
    const healthMs = performance.now() - began
    const tag = String(run)
    await invokeRuntime(socket, randomUUID(), "mako:live-start", ["claude", project, {
      conversationId: randomUUID(), modeId: "default", title: "Wake", initialRequest: { id: randomUUID(), text: `WAKE-${tag} hello`, attachments: [] },
    }], 1, { timeoutMs: 120_000 })
    const acceptedMs = performance.now() - began
    for (const deadline = Date.now() + 120_000; !heardAt.has(tag); await delay(2))
      if (Date.now() > deadline) throw new Error(`Claude Code never asked the stand-in model: ${output}`)
    const sample = { healthMs: Math.round(healthMs), acceptedMs: Math.round(acceptedMs), heardMs: Math.round(heardAt.get(tag)! - began) }
    say(`${run === 0 ? "cold" : `warm ${run}`}: /health ${sample.healthMs} ms, accepted ${sample.acceptedMs} ms, model heard ${sample.heardMs} ms`)
    samples.push(sample)
    const exited = once(host, "exit")
    host.kill("SIGTERM")
    if (!await Promise.race([exited.then(() => true), delay(20_000).then(() => false)])) {
      host.kill("SIGKILL")
      await exited
    }
    running = undefined
  }
  const warm = samples.slice(1)
  const median = (key: keyof (typeof samples)[number]) => warm.map((sample) => sample[key]).sort((a, b) => a - b)[Math.floor(warm.length / 2)]
  const result = { node: process.version, platform: `${platform()}-${process.arch}`, cold: samples[0], warm, median: { healthMs: median("healthMs"), acceptedMs: median("acceptedMs"), heardMs: median("heardMs") } }
  console.log(`wake, warm median of ${warm.length}: /health ${result.median.healthMs} ms, message accepted ${result.median.acceptedMs} ms, model heard ${result.median.heardMs} ms`)
  if (values.json) writeFileSync(values.json, JSON.stringify(result, null, 2))
} finally {
  running?.kill("SIGKILL")
  await model.close()
  rmSync(scratch, { recursive: true, force: true })
}
