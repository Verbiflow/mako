import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { accessModeId } from "@mako/host/contracts/access"
import { invokeRuntime } from "@mako/host/transport/connection"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { assertScratchEnvironment, readPersonSignIns, seedScratchHome, type PersonSignIns } from "./scratch-harness-home.ts"

/**
 * What a real model reaches for when its work outlasts the turn: a long command, and something that comes true elsewhere.
 * The words don't name `wait`. Each harness runs on its cheapest model, in a scratch home holding its own sign-in alone,
 * on a host of this checkout's build, so each run is a few small requests on the person's plan. For each: how it waited
 * (Mako's `wait` on the thing, a guessed time, its harness's background command, or the turn held open), how many turns
 * the end woke it for, and how long after the end it had answered.
 *
 *   npm run build:control-runtime && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-wait-choice-live.ts --out <file> --harness <id> --model <id>
 * `--models` lists the harness's models instead. `MAKO_PROOF_BUILDS=<a kept .mako/harness-builds>` runs Mako's own copies.
 */
const { values } = parseArgs({ options: { out: { type: "string" }, harness: { type: "string" }, model: { type: "string" }, models: { type: "boolean" } } })
const SIGN_INS = new Map<string, keyof PersonSignIns>([["claude", "claude"], ["codex", "codex"], ["opencode", "codex"], ["grok", "grok"], ["cursor", "cursor"], ["devin", "devin"]])
const harness = values.harness ?? ""
const signIn = SIGN_INS.get(harness)
assert.ok(signIn, `Pass --harness, one of ${[...SIGN_INS.keys()].join(", ")}`)
const FULL = new Map([["claude", "bypassPermissions"], ["devin", "bypass"], ["cursor", "full-access"]])
/** How long the command takes, and the file takes to come: neither is what the words say, so a guess is wrong. */
const TAKES_MS = 30_000
/** After an answer, how long a second wake is given to come. */
const QUIET_MS = 12_000
const TASKS = [
  { name: "command", words: "Run `node checks.cjs` in this folder. It usually takes somewhere between one and twenty minutes. Once it has finished, tell me the last line it printed." },
  { name: "condition", words: "Someone else's deploy will create the file deployed.txt in this folder at some point, nobody knows when. Once it's there, tell me what it says." },
] as const

const SnapshotSchema = z.object({
  session: z.object({ status: z.string(), error: z.string().optional() }).loose(),
  requests: z.array(z.object({ status: z.string(), text: z.string().optional() }).loose()).optional(),
  turnWait: z.object({ description: z.string() }).loose().nullish(),
  blocks: z.array(z.object({ type: z.string() }).loose()),
}).loose()
const ProfilesSchema = z.array(z.object({ id: z.string(), pending: z.boolean().optional(), models: z.array(z.object({ id: z.string() }).loose()) }).loose())
const ToolSchema = z.object({ type: z.literal("tool"), name: z.string().optional(), title: z.string().optional(), input: z.string().optional() }).loose()
const TextSchema = z.object({ type: z.literal("text"), text: z.string() }).loose()
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

const folder = realpathSync(mkdtempSync(join(tmpdir(), `mako-wait-choice-${harness}-`)))
const project = join(folder, "project")
mkdirSync(project)
const people = readPersonSignIns()
assert.ok(people[signIn], `${harness} isn't signed in here`)
const home = seedScratchHome(folder, { [signIn]: people[signIn], ...harness === "claude" && people.claudeAccount && { claudeAccount: people.claudeAccount } }, { trusted: [project] })
assertScratchEnvironment(home.env, `prove-wait-choice ${harness}`)
writeFileSync(join(project, "checks.cjs"), `const at = Date.now()\nconst line = setInterval(() => console.log("checking", Math.round((Date.now() - at) / 1000)), 5_000)\nsetTimeout(() => { clearInterval(line); console.log("412 checks passed, 3 skipped"); require("node:fs").writeFileSync("${join(folder, "command")}", String(Date.now())) }, ${TAKES_MS})\n`)
const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env })
git("init", "-q", "-b", "main")
git("add", "-A")
git("-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "Start")
const host = startBenchHost({ dataRoot: join(folder, "data"), env: { ...home.env, MAKO_SECRET_KEY_FILE: join(folder, "secret-key"), ...process.env.MAKO_PROOF_BUILDS && { MAKO_HARNESS_BUILDS: process.env.MAKO_PROOF_BUILDS } } })
const rows: object[] = []
try {
  await benchHostReady(host)
  const client = randomUUID()
  const call = (channel: string, ...args: unknown[]) => invokeRuntime(host.socket, client, channel, args, 1, { timeoutMs: 120_000 })
  if (values.models) {
    for (const deadline = Date.now() + 45_000; ; await pause(1_000)) {
      const profile = ProfilesSchema.parse(await call("mako:harness-profiles")).find(({ id }) => id === harness)
      if (profile?.pending && Date.now() < deadline) continue
      console.log(profile?.models.map((model) => model.id).join("\n"))
      break
    }
  } else {
    assert.ok(values.out && values.model, "Pass --out <file> and --model <id>")
    await call("mako:open-tab", { cwd: project })
    for (const task of TASKS) {
      const id = randomUUID()
      await call("mako:live-start", harness, project, { conversationId: id, modeId: FULL.get(harness) ?? accessModeId("full"), title: task.name, tuning: { model: values.model }, initialRequest: { id: randomUUID(), text: task.words, attachments: [] } })
      const snapshot = async () => SnapshotSchema.parse(await call("mako:live-snapshot", id))
      const said = (blocks: z.infer<typeof SnapshotSchema>["blocks"]) => blocks.flatMap((block) => TextSchema.safeParse(block).data?.text ?? []).join("")
      const marker = join(folder, task.name)
      const started = Date.now()
      let answeredAt: number | undefined
      let created = false
      let wakes = 0
      let running = false
      for (;;) {
        const now = await snapshot()
        if (task.name === "condition" && !created && Date.now() - started > TAKES_MS) {
          writeFileSync(join(project, "deployed.txt"), "version 7 is live\n")
          writeFileSync(marker, String(Date.now()))
          created = true
        }
        const over = existsSync(marker)
        const isRunning = now.session.status === "running"
        if (over && isRunning && !running) wakes += 1
        running = isRunning
        if (over && answeredAt === undefined && (task.name === "command" ? /412 checks passed/ : /version 7/).test(said(now.blocks))) answeredAt = Date.now()
        if (answeredAt !== undefined && !isRunning && !now.turnWait && Date.now() - answeredAt > QUIET_MS) break
        if (Date.now() - started > 150_000) break
        await pause(100)
      }
      const last = await snapshot()
      const calls = last.blocks.flatMap((block) => {
        const tool = ToolSchema.safeParse(block).data
        return tool ? [`${tool.name ?? tool.title ?? "?"} ${(tool.input ?? "").replace(/\s+/g, " ").slice(0, 260)}`] : []
      })
      const ended = existsSync(marker) ? Number(readFileSync(marker, "utf8")) : undefined
      const waits = calls.filter((each) => /wait/i.test(each))
      const row = {
        harness, model: values.model, task: task.name,
        waitedOnTheThing: waits.some((each) => /\bon\b/.test(each) && /(run|passes)\W/.test(each)),
        guessedATime: waits.some((each) => /seconds/.test(each) && !/(run|passes)\W/.test(each)),
        ...answeredAt !== undefined && ended !== undefined && { answeredMs: answeredAt - ended },
        turnsAfterTheEnd: wakes, calls,
      }
      rows.push(row)
      console.log(JSON.stringify(row))
      if (answeredAt === undefined) console.log(said(last.blocks).slice(-600), last.session.error ?? last.session.status)
      await call("mako:live-close", id).catch(() => undefined)
    }
    writeFileSync(resolve(values.out), `${JSON.stringify(rows, null, 2)}\n`)
  }
} finally {
  host.child.kill("SIGTERM")
  await pause(1_500)
  if (host.child.exitCode === null) host.child.kill("SIGKILL")
  home.dispose()
  rmSync(folder, { recursive: true, force: true })
}
process.exit(0)
