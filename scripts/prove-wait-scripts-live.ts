import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { createServer } from "vite"
import { z } from "zod"
import { accessModeId } from "@mako/host/contracts/access"
import type { JsonObject } from "@mako/host/contracts/json"
import { invokeRuntime } from "@mako/host/transport/connection"
import { webHostProxy } from "../electron/web-dev-proxy.mjs"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { makoToolCalls } from "./lib/mako-tool-calls.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

type Call = NonNullable<ScriptedReply["call"]>
/** A command each harness's own tool leaves running past the turn that starts it (`prove-background-rows-live.ts`). */
function ownBackground(harness: string, command: string, id: string): Call {
  switch (harness) {
    case "claude": return { id, name: "Bash", arguments: { command, description: "Run it", run_in_background: true } }
    case "codex": return { id, name: "exec", input: `text(JSON.stringify(await tools.exec_command(${JSON.stringify({ cmd: command, yield_time_ms: 250 })})))` }
    case "grok": return { id, name: "run_terminal_command", arguments: { command, description: "Run it", block_until_ms: 0 } }
    case "opencode": return { id, name: "shell", arguments: { command, background: true } }
    case "devin": return { id, name: "exec", arguments: { command, shell_id: id, timeout: 1 } }
    case "antigravity": return { id, name: "run_command", arguments: { CommandLine: command, WaitMsBeforeAsync: 500, toolSummary: "Run it" } }
    default: throw new Error(`no background command for ${harness}`)
  }
}
/** How a finished command can wake its agent: through Mako's wait, through the harness itself, and through both. */
const WAKES = ["wait", "own", "own-and-time", "own-and-passes"] as const
/** Claude Code's own request after a turn, for what the person might type next: no wake. */
const SUGGESTION = /\[SUGGESTION MODE:/
/** Long enough after a command's end for every note of it to have come, a wait on a time 4 s later among them. */
const HEARD_BY_MS = 9_000

/**
 * An agent waiting on a command and on a condition through Mako's `wait`, on Mako's own pinned builds of the harnesses
 * that run sealed: the model starts a build with `{run}` and ends its turn, is woken with its exit code and output,
 * waits on a file with `{passes}`, and is woken once it's there. A second Thread, on an access that asks, asks to run
 * one: nothing runs until the person allows it. Each wake is timed from the thing itself, the command's last act or the
 * file's writing, to the model hearing Mako's note.
 *
 * For each harness: a host of this checkout's build in a scratch home, its harness pointed at the scripted model (no
 * account, nothing leaves this machine). Cursor's model sits behind Cursor's service, so it has no sealed run here.
 *
 *   npm run build:control-runtime && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-wait-scripts-live.ts --out <file> [--harnesses claude,codex,…] [--desk <port> --seconds 60]
 *
 * `--desk` serves this checkout's desk on that host, for its waiting line to be seen, and `--seconds` makes the build
 * run that long. `MAKO_PROOF_BUILDS=<a kept .mako/harness-builds>` reuses Mako's copies from an earlier run.
 */
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"]
const { values } = parseArgs({ options: { out: { type: "string" }, harnesses: { type: "string", default: HARNESSES.join(",") }, desk: { type: "string" }, seconds: { type: "string", default: "8" }, said: { type: "boolean" } } })
assert.ok(values.out, "Pass --out <file> for the evidence")
const out = resolve(values.out)
const harnesses = values.harnesses.split(",").filter(Boolean)
for (const harness of harnesses) assert.ok(HARNESSES.includes(harness), `${harness} has no sealed run here`)
const seconds = Number(values.seconds)

const pinned = await pinnedProof(harnesses)
/** The modes a harness's Threads start in: its own ids where its modes are its own (Claude Code's, Devin's), else Mako's. */
const FULL = new Map([["claude", "bypassPermissions"], ["devin", "bypass"]])
const ASKS = new Map([["claude", "default"], ["devin", "accept-edits"], ["antigravity", "default"]])
const SnapshotSchema = z.object({
  requests: z.array(z.object({ status: z.string() }).loose()).optional(),
  /** The harness's own card for the call to `wait`, on an access that asks before a tool. */
  permissions: z.array(z.object({ id: z.string(), options: z.array(z.object({ optionId: z.string(), kind: z.string().optional() })) }).loose()).optional(),
  turnWait: z.object({ description: z.string(), items: z.array(z.object({ words: z.string() })) }).loose().nullish(),
  control: z.object({ asks: z.array(z.object({ id: z.string(), want: z.object({ kind: z.string() }).loose() }).loose()).optional() }).loose().optional(),
}).loose()
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

interface Row {
  harness: string
  version: string
  ran: string[]
  /** What the person's waiting line said while each held. */
  lines: string[]
  /** From the command's last act, and from the file's writing, to the model hearing the note. */
  commandMs?: number
  conditionMs?: number
  /** On an access that asks: not run before the allow, run after it, its end heard. */
  asked: { waited: boolean; ran: boolean; heard: boolean; card?: true }
  /** The turns each way of waiting on one finished command woke its agent for. */
  wakes: Partial<Record<(typeof WAKES)[number], number>>
  ok: boolean
  error?: string
}
const evidence: Row[] = []

for (const harness of harnesses) {
  const folder = mkdtempSync(join(tmpdir(), `mako-wait-scripts-${harness}-`))
  const project = join(folder, "project")
  const row: Row = { harness, version: pinned.builds[harness]!.version, ran: [], lines: [], asked: { waited: false, ran: false, heard: false }, wakes: {}, ok: false }
  const heard: { text: string; at: number }[] = []
  /** Each line of the model's script: what it hears, and the call it answers with, once. */
  const script: [heard: string, call: JsonObject, id: string][] = [
    ["WAIT-ON-THE-BUILD", { description: "Waiting for the build", on: [{ run: "node build.cjs" }], clientKey: "build" }, "call_build"],
    ['the wait "Waiting for the build" is over', { description: "Waiting for the deploy", on: [{ passes: "test -f deployed && echo live", every: 1 }], clientKey: "deploy" }, "call_deploy"],
    ["WAIT-WITH-LEAVE", { description: "Waiting for the migration", on: [{ run: "node migrate.cjs" }], clientKey: "leave" }, "call_leave"],
  ]
  /** What the counted Thread does on each message: starts one command, its own way, and maybe a wait beside it. */
  const counted = new Map<string, Call[]>(WAKES.map((way) => {
    const command = `node ${way}.cjs`
    const own = ownBackground(harness, command, `call_${way.replaceAll("-", "_")}`)
    const wait = (on: JsonObject) => makoToolCalls(harness, "wait", { description: "Waiting for the tests", clientKey: way, ...on }, `call_wait_${way.replaceAll("-", "_")}`)
    switch (way) {
      case "wait": return [`COUNT:${way}:`, wait({ on: [{ run: command }] })]
      case "own": return [`COUNT:${way}:`, [own]]
      case "own-and-time": return [`COUNT:${way}:`, [own, ...wait({ seconds: 9 })]]
      case "own-and-passes": return [`COUNT:${way}:`, [own, ...wait({ on: [{ passes: `test -f ${way}.done`, every: 1 }] })]]
    }
  }))
  const steps: Call[] = []
  const reply = (said: string): ScriptedReply => {
    // Some harnesses' requests reach the model as JSON inside JSON.
    const text = said.replaceAll('\\"', '"')
    heard.push({ text, at: Date.now() })
    const line = script.find(([on]) => text.includes(on))
    if (line) {
      script.splice(script.indexOf(line), 1)
      steps.push(...makoToolCalls(harness, "wait", line[1], line[2]))
    }
    for (const [mark, calls] of counted) {
      if (!text.includes(mark)) continue
      counted.delete(mark)
      steps.push(...calls)
    }
    const call = steps.shift()
    return call ? { call } : { text: "OK." }
  }
  const hears = async (words: string, what: string): Promise<number> => {
    for (const deadline = Date.now() + 120_000 + seconds * 1000; ; await pause(50)) {
      const found = heard.find(({ text }) => text.includes(words))
      if (found) return found.at
      if (Date.now() > deadline) throw new Error(`the model never heard ${what}; last: ${heard.at(-1)?.text.slice(-600)}; host: ${host?.said()}`)
    }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply, allowsMcp: true }) : await scriptedModel({ reply, answers: SCRIPTED_GETS, aside: "Wait on the build" })
  let host: ReturnType<typeof startBenchHost> | undefined
  let desk: Awaited<ReturnType<typeof createServer>> | undefined
  const watch = pinned.watch()
  try {
    const home = seedScratchHome(folder, {})
    Object.assign(home.env, { PATH: process.env.PATH, ...pinned.env })
    await pointAt(harness, { root: folder, home: home.home, project, env: home.env, scrub: (text) => text }, model.url, home.env, `wait-scripts-${harness}`)
    assertScratchEnvironment(home.env, `prove-wait-scripts ${harness}`)
    mkdirSync(project, { recursive: true })
    const program = (says: string, ms: number, marks: string) => `setTimeout(() => { console.log(${JSON.stringify(says)}); require("node:fs").writeFileSync(${JSON.stringify(marks)}, String(Date.now())) }, ${ms})\n`
    writeFileSync(join(project, "build.cjs"), program("built 339 modules", seconds * 1000, "built"))
    writeFileSync(join(project, "migrate.cjs"), program("migrated 12 tables", 3_000, "migrated"))
    for (const way of WAKES) writeFileSync(join(project, `${way}.cjs`), program(`ran ${way}`, 5_000, `${way}.done`))
    if (harness === "grok") {
      mkdirSync(join(home.home, ".grok"), { recursive: true })
      writeFileSync(join(home.home, ".grok", "trusted_folders.toml"), `[folders.${JSON.stringify(realpathSync(project))}]\ntrusted = true\n`)
    }
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env, encoding: "utf8" })
    git("init", "-q", "-b", "main")
    git("add", "-A")
    git("-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "Start")
    host = startBenchHost({ dataRoot: join(folder, "data"), env: { ...home.env, MAKO_SECRET_KEY_FILE: join(folder, "secret-key") } })
    await benchHostReady(host)
    if (values.desk) {
      desk = await createServer({ cacheDir: join(folder, "vite"), envFile: false, plugins: [webHostProxy(host.socket)], root: process.cwd(), logLevel: "error",
        define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true", "import.meta.env.MAKO_SHARED_RUNTIME": "true", "import.meta.env.MAKO_CLIENT_PROFILE": JSON.stringify("proof"), "import.meta.env.MAKO_SOURCE_ROOT": JSON.stringify(process.cwd()) },
        server: { host: "127.0.0.1", port: Number(values.desk), strictPort: true } })
      await desk.listen()
      process.stdout.write(`desk: http://127.0.0.1:${values.desk}\n`)
    }
    const client = randomUUID()
    const call = (channel: string, ...args: unknown[]) => invokeRuntime(host!.socket, client, channel, args, 1, { timeoutMs: 120_000 })
    const start = async (mode: string, title: string, text: string) => {
      const id = randomUUID()
      await call("mako:live-start", harness, project, { conversationId: id, modeId: mode, title, initialRequest: { id: randomUUID(), text, attachments: [] } })
      return id
    }
    const snapshot = async (id: string) => SnapshotSchema.parse(await call("mako:live-snapshot", id))
    const line = async (id: string, description: string) => {
      for (const deadline = Date.now() + 120_000; ; await pause(100)) {
        const { turnWait } = await snapshot(id)
        if (turnWait?.description === description) return void row.lines.push(`${turnWait.description}: ${turnWait.items.map((item) => item.words).join(", ")}`)
        if (Date.now() > deadline) throw new Error(`no waiting line says ${description}; last heard: ${heard.at(-1)?.text.slice(-600)}`)
      }
    }
    const settled = async (id: string) => {
      for (const deadline = Date.now() + 60_000; ; await pause(100)) {
        const { requests } = await snapshot(id)
        if (!steps.length && requests?.length && requests.every(({ status }) => status !== "dispatching" && status !== "queued" && status !== "running")) return
        if (Date.now() > deadline) throw new Error(`its turn never settled: ${JSON.stringify(requests)}`)
      }
    }
    // A host runs Grok's own sign-in without a key its environment holds, so the stand-in's is an account of its own.
    if (harness === "grok") await call("mako:account-add-key", harness, `xai-${harness}-stand-in-key`)
    await call("mako:open-tab", { cwd: project })
    const thread = await start(FULL.get(harness) ?? accessModeId("full"), "Wait on the build", "Build it, then tell me once it's deployed. WAIT-ON-THE-BUILD")
    await line(thread, "Waiting for the build")
    const told = await hears('the wait "Waiting for the build" is over', "that the build ended")
    assert.ok(heard.some(({ text }) => /finished, exit 0, after /.test(text) && text.includes("built 339 modules")), "with its code and output")
    row.commandMs = told - Number(readFileSync(join(project, "built"), "utf8"))
    await line(thread, "Waiting for the deploy")
    await pause(values.desk ? 10_000 : 2_500)
    const deployed = Date.now()
    writeFileSync(join(project, "deployed"), "")
    row.conditionMs = await hears('the wait "Waiting for the deploy" is over', "that it's deployed") - deployed
    const asks = await start(ASKS.get(harness) ?? accessModeId("ask"), "Migrate the data", "Migrate it. WAIT-WITH-LEAVE")
    const ask = await (async () => {
      for (const deadline = Date.now() + 60_000; ; await pause(100)) {
        const { control, permissions } = await snapshot(asks)
        const permission = permissions?.[0]
        const found = control?.asks?.find((each) => each.want.kind === "command")
        if (found) return found.id
        const allow = permission?.options.find((option) => option.kind === "allow_once") ?? permission?.options[0]
        if (permission && allow) {
          row.asked.card = true
          await call("mako:live-permission", asks, permission.id, { kind: "choice", optionId: allow.optionId }).catch(() => undefined)
        }
        if (Date.now() > deadline) throw new Error(`nothing was asked: ${JSON.stringify(await snapshot(asks)).slice(-1_500)}; last heard: ${heard.at(-1)?.text.slice(-600)}`)
      }
    })()
    await pause(values.desk ? 10_000 : 4_000)
    row.asked.waited = !existsSync(join(project, "migrated"))
    await call("mako:agent-ask-answer", asks, ask, true)
    await hears('the wait "Waiting for the migration" is over', "that the migration ended")
    row.asked.ran = existsSync(join(project, "migrated"))
    row.asked.heard = heard.some(({ text }) => text.includes("migrated 12 tables"))
    const count = await start(FULL.get(harness) ?? accessModeId("full"), "Count the wakes", "Say OK.")
    for (const way of WAKES) {
      await settled(count)
      await call("mako:live-prompt", count, randomUUID(), `COUNT:${way}: run it, then stop until it's over.`, [])
      const done = join(project, `${way}.done`)
      for (const deadline = Date.now() + 40_000; !existsSync(done); await pause(50)) if (Date.now() > deadline) throw new Error(`${way}: its command never ended; last heard: ${heard.at(-1)?.text.slice(-600)}`)
      const ended = Number(readFileSync(done, "utf8"))
      await pause(HEARD_BY_MS)
      row.wakes[way] = heard.filter(({ at, text }) => at >= ended && !SUGGESTION.test(text)).length
      if (values.said) for (const [index, { at, text }] of heard.filter((each) => each.at >= ended).entries()) writeFileSync(`${out}.${way}.${index}.txt`, `${at - ended} ms\n${text}`)
    }
    for (const id of [thread, asks, count]) await call("mako:live-close", id).catch(() => undefined)
    row.ran = pinned.assertRanPinned(harness, await watch.stop())
    row.ok = Object.values(row.asked).every(Boolean) && row.commandMs < 5_000 && row.conditionMs < 5_000
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error)
  } finally {
    await watch.stop()
    await desk?.close()
    if (host) {
      host.child.kill("SIGTERM")
      await pause(1_500)
      if (host.child.exitCode === null) host.child.kill("SIGKILL")
    }
    await model.close()
    if (values.said) copyFileSync(join(folder, "data", "logs", "host.log"), `${out}.host.log`)
    rmSync(folder, { recursive: true, force: true })
  }
  evidence.push(row)
  console.log(`${row.ok ? "PASS" : "FAIL"} ${harness} ${row.version}: command ${row.commandMs} ms, condition ${row.conditionMs} ms, asked ${JSON.stringify(row.asked)}, wakes ${JSON.stringify(row.wakes)}, line ${JSON.stringify(row.lines)}${row.error ? ` error ${row.error}` : ""}`)
}
mkdirSync(resolve(out, ".."), { recursive: true })
writeFileSync(out, `${JSON.stringify({ proof: "an agent waiting on a command and on a condition through Mako's wait, each wake timed from the thing itself to the model hearing the note; below full access nothing runs before the person allows it", harnesses: evidence }, null, 2)}\n`)
await pinned.remove()
process.exit(evidence.every((row) => row.ok) ? 0 : 1)
