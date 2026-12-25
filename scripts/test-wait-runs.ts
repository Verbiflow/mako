import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WAIT_OUTPUT_MAX } from "@mako/host/contracts/turn-waits"
import { WAIT_RUNS_AT_ONCE, WaitRuns, type WaitRunEnd } from "@mako/host/workspaces/wait-runs"
import { waitStep } from "./lib/wait-step.ts"

/*
 * What a wait runs (`npm run test:turn-waits`), on real processes: a command to its end with its exit code and output,
 * killed, stopped with everything it started, and taken up by the next host; and a script's one try, passed, not yet,
 * unable to run, or too long.
 */

const root = mkdtempSync(join(tmpdir(), "mako-wait-runs-"))
const windows = process.platform === "win32"
// The host's looks never hold its process open; a test with nothing else to do holds its own.
const holding = setInterval(() => {}, 1_000)
const never = new AbortController().signal
const jobs = { every: () => {} }
const step = waitStep(root)
const open = (extra: { now?: () => number; tryMs?: number } = {}) => new WaitRuns({ root: join(root, "wait-commands"), environment: async () => undefined, stopGraceMs: 500, ...extra })
let runs = open()
await runs.open(jobs)
const start = async (command: string, conversation = "c1"): Promise<string> => {
  const started = await runs.start({ conversation, thread: "t1", command, cwd: root })
  assert.ok("job" in started, JSON.stringify(started))
  return started.job
}
const ended = async (job: string): Promise<WaitRunEnd> => {
  const end = await runs.ended(job, AbortSignal.timeout(20_000))
  assert.ok(end, "it ended")
  return end
}

try {
  await Promise.all([
    (async () => {
      const end = await ended(await start(step(["say hello", "sleep 300", "say done"])))
      assert.equal(end.code, 0)
      assert.equal(end.output, "hello\ndone")
      assert.ok(end.ms >= 300 && end.ms < 15_000, `how long it ran: ${end.ms}`)
      assert.match(readFileSync(end.log, "utf8"), /hello/, "its log is whole, where the note says")
    })(),
    (async () => {
      const end = await ended(await start(step(["say broke", "exit 3"])))
      assert.equal(end.code, 3)
      assert.equal(end.output, "broke")
    })(),
    (async () => {
      const end = await ended(await start(step(["lines 500"])))
      assert.ok(end.output.length <= WAIT_OUTPUT_MAX, "the end of a long output, cut")
      assert.match(end.output, /line 500 x+$/)
    })(),
  ])
  process.stdout.write("a command: its end, exit code, time, output and whole log\n")

  {
    // Mako ends one with all it started, and whoever waits on it hears why.
    const late = join(root, "late")
    const job = await start(step(["sleep 1500", `touch ${late}`]))
    assert.deepEqual(runs.left("c1").map((each) => each.job), [job], "running, as a turn's end reads it")
    assert.equal(await runs.commandOf("c2", job), undefined, "another Thread's command is none of this one's")
    const waiting = ended(job)
    await runs.stop(job, "its wait was cancelled")
    assert.equal((await waiting).stopped, "its wait was cancelled")
    assert.deepEqual(runs.left("c1"), [])
    await new Promise((resolve) => setTimeout(resolve, 1_600))
    assert.equal(existsSync(late), false, "nothing of it went on")
  }
  if (!windows) {
    const end = await ended(await start("kill -9 $$"))
    assert.ok(end.code === undefined || end.code === 137, `killed: ${end.code}`)
  }
  {
    const held = await Promise.all(Array.from({ length: WAIT_RUNS_AT_ONCE }, (_, nth) => start(step([`sleep ${20_000 + nth}`]), "many")))
    assert.equal(await start(step(["sleep 20000"]), "many"), held[0], "the same command is waited on, not run beside itself")
    const over = await runs.start({ conversation: "many", thread: "t1", command: step([]), cwd: root })
    assert.ok("why" in over && /running already/.test(over.why), "a Thread's commands are held to a number")
    await runs.stopOf("many", "its Thread was stopped")
    assert.ok((await Promise.all(held.map(ended))).every((end) => end.stopped === "its Thread was stopped"))
  }
  process.stdout.write("stopped with everything it started, killed, held to a number at once\n")

  {
    // The host stops mid-run: the command goes on, and the next host hears its end. One that ended between is heard too.
    // Long enough to outlast starting the other, the stop and the next host on a slow Windows runner, where 1.2 s didn't.
    const long = await start(step(["sleep 4000", "say over", "exit 4"]))
    const short = await start(step(["sleep 100", "say short"]))
    const cut = runs.ended(long, never)
    runs.close()
    assert.equal(await cut, undefined, "a host that stops says nothing of it")
    await new Promise((resolve) => setTimeout(resolve, 600))
    runs = open()
    await runs.open(jobs)
    assert.ok(runs.left("c1").some((each) => each.job === long), "taken up by the next host")
    const [first, second] = await Promise.all([ended(long), ended(short)])
    assert.deepEqual([first.code, first.output, second.code, second.output], [4, "over", 0, "short"])
  }
  {
    let days = 0
    const later = open({ now: () => Date.now() + days * 24 * 60 * 60_000 })
    const before = readdirSync(join(root, "wait-commands")).length
    assert.ok(before > 0)
    await later.sweep()
    assert.equal(readdirSync(join(root, "wait-commands")).length, before, "a log is kept for its agent to read")
    days = 8
    await later.sweep()
    assert.equal(readdirSync(join(root, "wait-commands")).length, 0, "and cleared a week on")
    later.close()
  }
  process.stdout.write("a restart: the command goes on and the next host hears its end; old logs are cleared\n")

  {
    const quick = open({ tryMs: 400 })
    const attempt = (script: string, signal = never) => quick.attempt("c1", script, root, signal)
    const flag = join(root, "flag")
    const notYet = await runs.attempt("c1", step([`until ${flag}`]), root, never)
    assert.deepEqual([notYet.outcome, notYet.words], ["not-yet", "exit 1"])
    writeFileSync(flag, "")
    assert.equal((await runs.attempt("c1", step(["say here", `until ${flag}`]), root, never)).outcome, "passed")
    assert.equal((await runs.attempt("c1", "no-such-program-here", root, never)).outcome, "broken", "a program that isn't there is no \"not yet\"")
    const slow = await attempt(step(["sleep 20000"]))
    assert.equal(slow.outcome, "broken")
    assert.match(slow.words, /no answer in/)
    const loud = await runs.attempt("c1", step(["lines 500", "exit 1"]), root, never)
    assert.ok(loud.output.length <= WAIT_OUTPUT_MAX && /line 500/.test(loud.output))
    const secret = await runs.attempt("c1", step(["say password=hunter2hunter2", "exit 1"]), root, never)
    assert.doesNotMatch(secret.output, /hunter2/, "secrets are masked in what a note carries")
    quick.close()
    mkdirSync(join(root, "sub"))
    assert.deepEqual(await runs.folder(root, "sub"), { folder: join(root, "sub") })
    assert.ok("why" in await runs.folder(root, "nowhere"))
    if (!windows) assert.match(await runs.syntax("if then") ?? "", /syntax|unexpected/i)
    assert.equal(await runs.syntax("test -f x && echo yes"), undefined)
  }
  process.stdout.write("a script's try: passed, not yet, unable to run, too long, its output cut and masked\n")
} finally {
  await runs.stopOf("c1", "the test ended")
  runs.close()
  clearInterval(holding)
  rmSync(root, { recursive: true, force: true })
}
