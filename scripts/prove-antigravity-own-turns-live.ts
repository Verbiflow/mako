// Runs the real agy through Mako's ACP driver, in scratch homes, against a scripted Gemini endpoint, and checks the turns
// agy starts itself (`antigravityOwnTurns`), which it announces nowhere over ACP and whose end only its store says:
//
//   schedule  a standing cron (`schedule` with `IsDaemon`) fires after the turn that set it: its run is a turn of agy's
//             own, worded from the trigger with its prompt to open, its call and answer inside it, ended when the store
//             says so, its spend counted; saved history draws the same turn
//   stopped   Stop while such a run streams ends it, interrupted
//   restart   agy SIGKILLed while a daemon command ran, then the session loaded again, as the next message does. Up to
//             agy 1.5.30 the run agy starts after the load is a turn of its own, worded from its notice; the one it ran
//             inside the load is history, which saved history draws as a turn of its own too. agy 1.5.32 starts nothing:
//             it tells its model in the next message's run, which stays the person's turn, live and saved
//
//   MAKO_AGY=/path/to/agy npx tsx scripts/prove-antigravity-own-turns-live.ts [schedule] [stopped] [restart]
//
// Loads the host from its dist (`npx tsgo -b packages/sessions packages/host` first). A few minutes: a cron fires at
// the top of a minute.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, symlinkSync } from "node:fs"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { createAcpEngine } from "@mako/host/harnesses/acp"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { AntigravityProvider, agyConversationPath } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import { admitted } from "./fixtures/admitted-start.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { scriptedModel, USAGE, type ScriptedReply } from "./scripted-model.ts"

const agy = process.env.MAKO_AGY ?? ""
if (!agy) {
  console.log("SKIP: set MAKO_AGY to an agy executable (1.5.22 or later)")
  process.exit(0)
}
const chosen = new Set(process.argv.slice(2))
const providerHost = createHarnessHost(detachedHarnessContext(new NativeStores(false)))

interface Seen { at: number; event: LiveDriverEvent }

/** One conversation on Mako's real driver, in its own scratch home, its model answering `script` a request at a time. */
async function conversation<T>(label: string, script: ScriptedReply[], work: (run: Run) => Promise<T>): Promise<T> {
  return sandboxed(`agy-own-${label}`, "antigravity", async (sandbox) => {
    let step = 0
    const heard: string[] = []
    const model = await scriptedModel({ reply: (text) => { heard.push(text); return script[step++] ?? { text: "Done." } }, aside: "A title" })
    // Mako's source runs the first `agy` on PATH; Mako's pinned build is a file named for its harness.
    const bin = join(sandbox.home, ".agy-bin")
    mkdirSync(bin, { recursive: true })
    symlinkSync(agy, join(bin, "agy"))
    const env: NodeJS.ProcessEnv = { ...sandbox.env, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, GEMINI_API_KEY: "mako-own-turns", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" }
    const acp = createAcpEngine(antigravityAcp, { processes: providerHost.discovery, servesMcp: () => false, appRoot: process.cwd(), approvalRoot: join(sandbox.home, ".approvals") })
    const id = randomUUID()
    const events: Seen[] = []
    try {
      return await work(new Run(label, sandbox, env, acp, id, events, () => step, heard))
    } finally {
      await acp.close(id).catch(() => undefined)
      await model.close()
    }
  })
}

class Run {
  constructor(
    readonly label: string, readonly sandbox: Sandbox, readonly env: NodeJS.ProcessEnv, readonly acp: ReturnType<typeof createAcpEngine>,
    readonly id: string, readonly events: Seen[], readonly steps: () => number, readonly heard: string[],
  ) {}

  start(resume?: string): Promise<LiveSessionState> {
    return this.acp.start(this.sandbox.project, admitted("antigravity", {
      conversationId: this.id, modeId: "access:full", ...resume && { resume },
      emit: (event: LiveDriverEvent) => this.events.push({ at: performance.now(), event }),
      mcpSnapshot: async () => ({ cwd: this.sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env: this.env }))
  }

  session(): LiveSessionState | undefined {
    const seen = this.events.findLast(({ event }) => event.type === "live-session")?.event
    return seen?.type === "live-session" ? seen.session : undefined
  }

  async until(what: string, ok: () => boolean, ms: number): Promise<void> {
    for (const deadline = performance.now() + ms; !ok(); await delay(100))
      if (performance.now() > deadline) throw new Error(`${this.label}: ${what} within ${ms / 1000}s; status ${this.session()?.status}`)
  }

  async prompt(text: string): Promise<void> {
    const sent = this.events.length
    await this.acp.prompt(this.id, text, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    await this.until("the turn ended", () => this.events.slice(sent).some(({ event }) => event.type === "live-session" && (event.session.status === "ready" || event.session.status === "failed")), 60_000)
  }

  /** The next turn of agy's own after event `from`: what opened it, what it drew, and the state it ended in. */
  async ownTurn(from: number, ms: number) {
    const opened = () => this.events.findIndex(({ event }, index) => index >= from && event.type === "live-update" && event.update.kind === "provider-turn")
    await this.until("agy started a turn of its own", () => opened() >= 0, ms)
    const open = opened()
    const ended = () => this.events.findIndex(({ event }, index) => index > open && event.type === "live-session" && event.session.status !== "running")
    await this.until("its turn ended", () => ended() >= 0, 60_000)
    const opener = this.events[open]!.event
    assert.ok(opener.type === "live-update" && opener.update.kind === "provider-turn")
    const before = this.events.slice(0, open).findLast(({ event }) => event.type === "live-session")?.event
    const end = this.events[ended()]!.event
    assert.ok(end.type === "live-session" && before?.type === "live-session")
    const drawn = this.events.slice(open + 1, ended()).flatMap(({ event }): LiveUpdate[] => event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : [])
    return { opener: opener.update, before: before.session, drawn, end: end.session, index: ended(), took: Math.round(this.events[ended()]!.at - this.events[open]!.at) }
  }

  async saved(): Promise<Entry[]> {
    const nativeId = this.session()?.nativeId
    const path = nativeId ? agyConversationPath(this.env, nativeId) : undefined
    assert.ok(path, "the session has a store")
    return (await new AntigravityProvider(new NativeStores(false), join(this.sandbox.home, ".gemini")).read(path))?.entries ?? []
  }
}

/** Tokens the meter counted, input and output. */
const counted = (state: LiveSessionState | undefined) => {
  const tokens = state?.usage?.tokens
  return (tokens?.input ?? 0) + (tokens?.output ?? 0)
}
const ONE_CALL = USAGE.input + USAGE.output
const words = (drawn: LiveUpdate[]) => drawn.flatMap((update) => update.kind === "text" ? [update.text] : update.kind === "tool" ? [`[${update.name ?? update.title}]`] : []).join("").trim()
const savedLines = (entries: Entry[]) => entries.flatMap((entry) => entry.type === "provider-turn" ? [`turn: ${entry.reason}`] : entry.type === "user" ? [`user: ${entry.text}`] : entry.type === "text" ? [`text: ${entry.text.trim()}`] : entry.type === "tool" ? [`tool: ${entry.name}`] : [])

async function scheduled(): Promise<string> {
  return conversation("schedule", [
    { call: { id: "c1", name: "schedule", arguments: { CronExpression: "* * * * *", Prompt: "Check the build now.", IsDaemon: true } } },
    { text: "Scheduled." },
    { call: { id: "c2", name: "run_command", arguments: { CommandLine: "echo checked", WaitMsBeforeAsync: 3000, toolSummary: "Check the build" } } },
    { text: "The build is green." },
  ], async (run) => {
    await run.start()
    await run.prompt("Check the build every minute.")
    const own = await run.ownTurn(run.events.length, 75_000)
    console.log(`  schedule: ${JSON.stringify(own.opener)} drew "${words(own.drawn)}", ended ${own.end.status}/${own.end.lastStop} after ${own.took} ms; counted ${counted(own.before)} → ${counted(own.end)}`)
    assert.equal(own.opener.cause?.kind, "task", "a schedule's firing is a background task's")
    assert.equal(own.opener.cause?.kind === "task" && own.opener.cause.outcome, "progress", "a standing cron reports progress")
    assert.match(own.opener.reason, /Cron trigger #1/, "worded from agy's trigger")
    assert.match(own.opener.body ?? "", /Check the build now\./, "its prompt opens under it")
    assert.match(words(own.drawn), /\[run_command\]|\[Check the build\]/, "its call is the turn's")
    assert.match(words(own.drawn), /The build is green\./, "and its answer")
    assert.equal(own.end.status, "ready")
    assert.equal(own.end.lastStop, "completed", "ended as agy's store says")
    assert.equal(counted(own.end) - counted(own.before), 2 * ONE_CALL, "its two model calls are counted")
    const saved = savedLines(await run.saved())
    const turn = saved.findIndex((line) => line.startsWith("turn: ") && line.includes("Cron trigger #1"))
    assert.ok(turn > saved.indexOf("text: Scheduled."), `saved history draws it as a turn of its own after the first: ${saved.join(" | ")}`)
    assert.ok(saved.slice(turn).includes("text: The build is green."), "with its answer")
    await run.acp.cancel(run.id)
    return `schedule: "${own.opener.reason}" opened, drew its call and "The build is green.", ended ${own.end.lastStop} ${own.took} ms on, ${counted(own.end) - counted(own.before)} tokens counted; saved: ${saved.slice(turn, turn + 3).join(" | ")}`
  })
}

async function stopped(): Promise<string> {
  const slow = "Checking every service one at a time, which takes a while to say out loud, word by word, slowly."
  return conversation("stopped", [
    { call: { id: "c1", name: "schedule", arguments: { CronExpression: "* * * * *", Prompt: "Check the build now.", IsDaemon: true } } },
    { text: "Scheduled." },
    { text: slow, pace: 400 },
  ], async (run) => {
    await run.start()
    await run.prompt("Check the build every minute.")
    const from = run.events.length
    await run.until("agy started a turn of its own", () => run.events.slice(from).some(({ event }) => event.type === "live-update" && event.update.kind === "provider-turn"), 75_000)
    await run.until("its answer began", () => run.events.slice(from).some(({ event }) => event.type === "live-update" && event.update.kind === "text"), 10_000)
    const stopAt = performance.now()
    await run.acp.cancel(run.id)
    const own = await run.ownTurn(from, 1_000)
    const took = Math.round(run.events[own.index]!.at - stopAt)
    console.log(`  stopped: ended ${own.end.status}/${own.end.lastStop} (${own.end.error}) ${took} ms after Stop, drew "${words(own.drawn)}"`)
    assert.equal(own.end.status, "ready")
    assert.equal(own.end.lastStop, "interrupted", "Stop ended it, as the store says")
    assert.ok(took < 5_000, "soon after the Stop")
    assert.ok(words(own.drawn).length < slow.length, "before it said everything")
    return `stopped: Stop ended agy's own turn ${took} ms on, interrupted`
  })
}

async function restarted(): Promise<string> {
  const daemon = `sleep ${6000 + Math.floor(Math.random() * 999)}`
  return conversation("restart", [
    { call: { id: "c1", name: "run_command", arguments: { CommandLine: daemon, WaitMsBeforeAsync: 500, toolSummary: "Wait in the background", IsDaemon: true } } },
    { text: "Started the wait." },
    { text: "Picked up after the restart." },
    { call: { id: "c2", name: "run_command", arguments: { CommandLine: "echo restarted", WaitMsBeforeAsync: 3000, toolSummary: "Restart the wait" } } },
    { text: "Restarted what was stopped." },
  ], async (run) => {
    // The daemon agy's death leaves running is the command-groups work's to end; this one is the proof's, however the
    // proof ends: left running, it holds the scratch home, and removing that fails over it, hiding the proof's error.
    try {
      await run.start()
      await run.prompt("Start the long wait in the background.")
      const nativeId = run.session()?.nativeId
      assert.ok(nativeId)
      // agy dies as a crash or a kill takes it: Mako sees its process exit.
      const pids = execFileSync("pgrep", ["-P", String(process.pid)], { encoding: "utf8" }).split("\n").filter(Boolean)
      const agyPid = pids.find((pid) => execFileSync("ps", ["-o", "args=", "-p", pid], { encoding: "utf8" }).includes(" acp "))
      assert.ok(agyPid, "agy runs under this process")
      process.kill(Number(agyPid), "SIGKILL")
      await run.until("Mako saw agy exit", () => run.session()?.connection === "disconnected", 10_000)
      await run.acp.close(run.id)
      const from = run.events.length
      await run.start(nativeId)
      // agy up to 1.5.30 runs its model by itself as the session loads; 1.5.32 waits, and tells the model in the run of
      // the next message instead.
      const ownOpened = () => run.events.slice(from).some(({ event }) => event.type === "live-update" && event.update.kind === "provider-turn")
      await run.until("agy started a turn of its own", ownOpened, 20_000).catch(() => undefined)
      if (ownOpened()) {
        const own = await run.ownTurn(from, 0)
        const opened = run.events.findIndex(({ event }, index) => index >= from && event.type === "live-session" && event.session.status === "ready")
        console.log(`  restart: ${JSON.stringify(own.opener).slice(0, 300)} drew "${words(own.drawn)}", ended ${own.end.status}/${own.end.lastStop} after ${own.took} ms; counted ${counted(own.before)} → ${counted(own.end)}`)
        assert.ok(opened >= 0 && opened < run.events.indexOf(run.events.find(({ event }, index) => index >= from && event.type === "live-update" && event.update.kind === "provider-turn")!), "after the session opened")
        assert.equal(own.opener.cause?.kind, "command", "its background command was stopped")
        assert.equal(own.opener.cause?.kind === "command" && own.opener.cause.outcome, "stopped")
        assert.match(own.opener.reason, /background tasks have been stopped due to server restart/)
        assert.match(own.opener.body ?? "", /Please resume your work/)
        assert.match(words(own.drawn), /\S/, "its answer is its own turn's")
        assert.equal(own.end.status, "ready")
        assert.equal(own.end.lastStop, "completed")
        assert.ok(counted(own.end) - counted(own.before) >= ONE_CALL, "its spend is counted")
        const saved = savedLines(await run.saved())
        const turns = saved.filter((line) => line.startsWith("turn: "))
        assert.equal(turns.length, 2, `saved history draws agy's two runs after the restart as turns of its own: ${saved.join(" | ")}`)
        return `restart: "${own.opener.reason}" opened after the load, drew "${words(own.drawn)}", ended ${own.end.lastStop} ${own.took} ms on; saved: ${saved.join(" | ")}`
      }
      assert.equal(run.session()?.status, "ready", "nothing ran while agy waited")
      const asked = run.events.length
      const heard = run.heard.length
      await run.prompt("Go on.")
      const after = run.events.slice(asked)
      const drawn = after.flatMap(({ event }): LiveUpdate[] => event.type === "live-update" ? [event.update] : event.type === "live-updates" ? event.updates : [])
      assert.ok(!drawn.some((update) => update.kind === "provider-turn"), "the next message's run is the person's turn")
      assert.match(run.heard.slice(heard).join("\n"), /background tasks have been stopped due to server restart/, "agy told its model in that run")
      assert.match(words(drawn), /Picked up after the restart\./, "and its answer is the person's turn's")
      assert.equal(run.session()?.lastStop, "end_turn", "it ended as the person's turns do")
      const saved = savedLines(await run.saved())
      assert.ok(!saved.some((line) => line.startsWith("turn: ")), `saved history draws no turn of agy's own: ${saved.join(" | ")}`)
      assert.ok(saved.indexOf("text: Picked up after the restart.") > saved.indexOf("user: Go on."), "the answer stays under the message")
      return `restart: agy started nothing after the load, and told its model with the next message, whose turn it stayed; saved: ${saved.join(" | ")}`
    } finally {
      try { execFileSync("pkill", ["-xf", daemon]) } catch { /* Ended already. */ }
    }
  })
}

const results: string[] = []
if (!chosen.size || chosen.has("schedule")) results.push(await scheduled())
if (!chosen.size || chosen.has("stopped")) results.push(await stopped())
if (!chosen.size || chosen.has("restart")) results.push(await restarted())
console.log(`PASS: the turns agy starts itself are turns of its own in Mako:\n${results.map((line) => `  ${line}`).join("\n")}`)
