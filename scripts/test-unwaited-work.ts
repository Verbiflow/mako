import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JsonValue } from "@mako/host/contracts/json"
import { RemoteControl, type AccountDevice } from "@mako/host/control/remote-control"
import { UnwaitedWork, unwaitedNote } from "@mako/host/conversations/unwaited-work"
import { z } from "zod"
import { AgentsWorld } from "./lib/agents-world.ts"

/**
 * A turn that ends with work still running and no wait of its agent's is told once, at its next turn's start, what it
 * left (`UnwaitedWork`): an app check, a command or transfer on another device, a Fin started with `wake: never`. The
 * same work is never named twice, a turn that armed a wait hears nothing, and a Fin whose result wakes its Apex anyway
 * isn't counted.
 */

/** An app check the stub says is under way. */
interface CheckUnderWay {
  tier: "quick" | "full"
  since: number
}

/** A device call as the stand-in for the account's link hears it. */
const Sent = z.looseObject({ action: z.string(), cmd: z.string().optional(), job: z.string().optional() })

const root = mkdtempSync(join(tmpdir(), "mako-unwaited-"))
try {
  // ── The bookkeeping: once per piece of work, whatever turns it outlives.
  {
    const work = new UnwaitedWork()
    assert.equal(work.take("c"), undefined, "nothing left, nothing said")
    work.left("c", [{ key: "check:full:1", words: "the full app check" }])
    work.left("c", [{ key: "check:full:1", words: "the full app check" }, { key: "job:j", words: "`npm test` on studio" }])
    assert.equal(work.take("c"), unwaitedNote([{ key: "check:full:1", words: "the full app check" }, { key: "job:j", words: "`npm test` on studio" }]))
    assert.equal(work.take("c"), undefined, "said once")
    work.left("c", [{ key: "check:full:1", words: "the full app check" }])
    assert.equal(work.take("c"), undefined, "the same check, still running at the next turn's end, isn't named again")
    work.left("c", [{ key: "check:full:2", words: "the full app check" }])
    assert.match(work.take("c") ?? "", /^Your last turn ended with the full app check still running, and no wait: nothing wakes you when it ends\./, "a new run of it is")
    work.left("c", [{ key: "job:k", words: "x" }])
    work.forget("c")
    assert.equal(work.take("c"), undefined, "an archived conversation keeps nothing")
  }
  console.log("unwaited work: said once per piece of work, a new run of it again")

  // ── A device's commands as the calling host hears them.
  {
    const now = { at: Date.parse("2026-12-03T12:00:00Z") }
    const devices: AccountDevice[] = [
      { id: "here", name: "Kitchen Mac", kind: "desktop", platform: "mac", lastSeenAt: new Date(now.at).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
      { id: "studio-id", name: "studio", kind: "desktop", platform: "mac", lastSeenAt: new Date(now.at).toISOString(), createdAt: "2026-01-01T00:00:00Z" },
    ]
    const answers: Record<string, JsonValue> = {}
    const remote = new RemoteControl({
      devices: async () => ({ devices, current: "here" }),
      call: async (_device, _channel, args) => {
        const command = Sent.parse(args[1])
        return answers[command.action === "exec" ? `exec:${command.cmd}` : `${command.action}:${command.job}`] ?? null
      },
      caller: () => ({ thread: "t-1", label: "Release", tier: "full" }),
      dataDir: () => undefined,
      now: () => now.at,
    })
    const signal = new AbortController().signal
    answers["exec:npm test"] = { job: "j1", from: 0, next: 10, output: "…", running: true }
    answers["exec:make lint"] = { job: "j2", from: 0, next: 10, output: "…", running: true }
    answers["exec:echo hi"] = { job: "j3", from: 0, next: 3, output: "hi\n", running: false, exitCode: 0 }
    await remote.call("conv", "studio", { action: "exec", cmd: "npm test" }, signal)
    await remote.call("conv", "studio", { action: "exec", cmd: "make lint" }, signal)
    await remote.call("conv", "studio", { action: "exec", cmd: "echo hi" }, signal)
    assert.deepEqual(remote.left("conv").map((each) => each.key), ["job:j1", "job:j2"], "what still runs, never what ended at once")
    assert.match(remote.left("conv")[0]!.words, /^`npm test` on studio/)
    answers["exec-read:j1"] = { job: "j1", from: 10, next: 20, output: "done", running: false, exitCode: 0 }
    await remote.call("conv", "studio", { action: "exec-read", job: "j1", after: 10 }, signal)
    answers["exec-stop:j2"] = { stopped: true }
    await remote.call("conv", "studio", { action: "exec-stop", job: "j2" }, signal)
    assert.deepEqual(remote.left("conv"), [], "read to its end, or stopped: nothing left")
    answers["exec:sleep 99999"] = { job: "j4", from: 0, next: 0, output: "", running: true }
    await remote.call("conv", "studio", { action: "exec", cmd: "sleep 99999" }, signal)
    assert.deepEqual(remote.left("other"), [], "another Thread's commands aren't this one's")
    now.at += 25 * 3_600_000
    assert.deepEqual(remote.left("conv"), [], "a command heard running a day ago has ended there")
  }
  console.log("device work: commands started and heard running, dropped once read ended, stopped or a day old")

  // ── A turn's end, as an Apex's next turn hears it.
  {
    const running: CheckUnderWay[] = []
    const world = new AgentsWorld({
      root: join(root, "world"),
      checksUnderWay: async () => running,
      script: async (turn) => {
        if (/You're fin:/.test(turn.text)) await turn.world.hold(turn.conversation)
        return "ok"
      },
    })
    try {
      const apex = await world.apex("claude", "full")
      const prompts = () => world.prompts.filter((prompt) => prompt.conversation === apex.conversation)
      const lastPrompt = () => prompts().at(-1)!.text
      // The Apex's own turns, run to their end: its Fins stay at work throughout, so the world never settles.
      const turn = async (text: string) => {
        const request = world.say(apex.conversation, text)
        for (const deadline = Date.now() + 20_000; world.live.snapshot(apex.conversation)?.requests.find((each) => each.id === request)?.status !== "completed"; await new Promise((next) => setTimeout(next, 20)))
          if (Date.now() > deadline) throw new Error(`the Apex's turn "${text}" didn't end`)
        // What its end left is read once the check's answer is in.
        await new Promise((next) => setTimeout(next, 100))
      }
      await turn("Plan it.")
      // A Fin whose result wakes its Apex isn't work left unwaited; one started with wake: never is.
      const told = await world.agents.start(apex.caller, { brief: { objective: "Fix the parser" }, harness: "codex", name: "parser", clientKey: "p", cwd: world.root })
      assert.ok(!("refused" in told), JSON.stringify(told))
      const quiet = await world.agents.start(apex.caller, { brief: { objective: "Index the repo" }, harness: "codex", name: "index", wake: "never", clientKey: "i", cwd: world.root })
      assert.ok(!("refused" in quiet), JSON.stringify(quiet))
      running.splice(0, running.length, { tier: "full", since: 1 })
      await turn("Go on.")
      assert.doesNotMatch(lastPrompt(), /Your last turn ended with/, "the first turn left nothing")
      await turn("And?")
      const note = lastPrompt()
      assert.match(note, /Your last turn ended with fin:index, started with wake: never \(wait on \{fin: "index"\}\); the full app check \(wait on \{check: "full"\}\) still running, and no wait/)
      assert.doesNotMatch(note.split("\n").find((line) => line.startsWith("Your last turn ended with"))!, /fin:parser/, "a Fin whose result wakes its Apex isn't named")
      await turn("Anything else?")
      assert.doesNotMatch(lastPrompt(), /Your last turn ended with/, "the same work isn't named twice")
      // A turn that arms a wait of its own hears nothing of what it waits on.
      running.splice(0, running.length, { tier: "full", since: 2 })
      const armed = await world.agents.turnWait(apex.caller, { action: "start", description: "Waiting a minute", seconds: 60, clientKey: "w" })
      assert.equal("outcome" in armed && armed.outcome, "armed", JSON.stringify(armed))
      await turn("Still there?")
      await turn("Hello?")
      assert.doesNotMatch(lastPrompt(), /Your last turn ended with/, "a wait was armed when the turn ended")
    } finally {
      await world.close()
    }
  }
  console.log("a turn's end: the next turn hears what it left running once; a wait of its own, or a Fin that wakes it, says nothing")
} finally {
  rmSync(root, { recursive: true, force: true })
}
