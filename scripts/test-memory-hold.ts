import assert from "node:assert/strict"
import { BUILD_WAIT_MOST_MS, type BuildPass, type BuildWait } from "@mako/host/contracts/build-gate"
import { windowsMemoryPressure } from "@mako/host/base/machine-load"
import { BuildLane } from "@mako/host/conversations/build-lane"
import { memoryKept } from "@mako/host/conversations/fin-capacity"
import { buildCommand, treeBytes } from "@mako/host/conversations/fin-cost-sampler"
import { lightCommand, MEMORY_LOOK_MS, MEMORY_RELEASE_MS, MemoryHold, type MemoryHoldLook } from "@mako/host/conversations/memory-hold"
import { conversationGateAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { CallBounds } from "@mako/host/harnesses/call-bounds"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { claudeCallHooks } from "@mako/host/harnesses/claude/call-hooks"
import { WriteHolds } from "@mako/host/harnesses/write-holds"

/**
 * Commands held while the machine is out of memory (`npm run test:memory-hold`), on a fake clock and machine:
 * - the freeze of a 32 GB PC replayed: nine renders one Thread's script started, then another Thread's six;
 * - what goes at once whatever the memory: a command that only reads, tidies or stops something, or says to run anyway;
 * - a held call waits its hook's own time and is refused with what holds the memory, and goes if memory comes back;
 * - held calls go one at a time, a cancelled one leaves, and the person's own programs hold nothing back;
 * - each harness's gate turns a refusal into its own words for one.
 */
const GB = 1024 ** 3
const NONE: MemoryHoldLook = { critical: false, held: new Map() }

/** Time passes only where a call sleeps, and every sleeper due goes before it passes further. */
function clock() {
  let now = 0
  const sleepers = new Set<{ at: number; wake: () => void }>()
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  return {
    now: () => now,
    sleep: (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
      const sleeper = { at: now + ms, wake: () => { sleepers.delete(sleeper); resolve() } }
      sleepers.add(sleeper)
      signal?.addEventListener("abort", sleeper.wake, { once: true })
    }),
    async advance(ms: number) {
      const end = now + ms
      await settle()
      for (;;) {
        const due = [...sleepers].filter((sleeper) => sleeper.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        now = due.at
        due.wake()
        await settle()
      }
      now = end
      await settle()
    },
  }
}

function world(look: () => MemoryHoldLook) {
  const time = clock()
  const rows = new Map<string, BuildWait>()
  const entered: string[] = []
  const hold = new MemoryHold({
    lane: { enter: async (conversation) => { entered.push(conversation); return { kind: "not-build" } }, ended: () => {} },
    look: async () => look(),
    waits: (conversation, wait) => void (wait ? rows.set(conversation, wait) : rows.delete(conversation)),
    now: time.now,
    sleep: time.sleep,
  })
  return { hold, rows, entered, ...time }
}

// ── The freeze, replayed: a 32 GB PC with 14 GB free. At 0 s one Thread's script starts nine renders that grow to
//    3.2 GB each over a minute and run 511 s. At 86 s another Thread runs a script that starts six more, for 259 s.
//    Neither line names a render or a build.
{
  const FIRST = "for i in 1 2 3; do python render_all.py $i & done; wait"
  const SECOND = "python stills.py 6 out"
  assert.ok(!buildCommand(FIRST) && !buildCommand(SECOND), "the build lane has no name for either")
  const replay = async (holds: boolean) => {
    const time = clock()
    const renders: { conversation: string; at: number; ends: number }[] = []
    const machine = () => {
      const running = renders.filter((render) => time.now() >= render.at && time.now() < render.ends)
      const grown = running.map((render) => ({ ...render, bytes: 3.2 * GB * Math.min(1, (time.now() - render.at) / 60_000) }))
      const wanted = grown.reduce((sum, render) => sum + render.bytes, 0)
      // Past what's free, the rest goes to the page file, whose charge counts all of it.
      const memory = { availableBytes: Math.max(0.3 * GB, 14 * GB - wanted), physicalBytes: 32 * GB, commitAvailableBytes: Math.max(0, 50 * GB - wanted), commitLimitBytes: 91 * GB }
      return { memory, grown, wanted }
    }
    const lane = new BuildLane({ room: async () => ({ freeBytes: machine().memory.availableBytes, peakBytes: 4 * GB, leaveBytes: memoryKept(32 * GB), pressed: false, slots: 1, running: [] }), now: time.now })
    const hold = new MemoryHold({
      lane,
      look: async () => {
        const { memory, grown } = machine()
        // The renders as the process table shows them, each under the shell of the Thread that ran its script.
        const table = grown.map((render, index) => ({ pid: 100 + index, ppid: render.conversation === "a" ? 10 : 20, rssKb: render.bytes / 1024, cpuPercent: 0, cpuSeconds: 0, command: "render.exe -b scene" }))
        const shells = [10, 20].map((pid) => ({ pid, ppid: 1, rssKb: 1024, cpuPercent: 0, cpuSeconds: 0, command: "agent" }))
        return { critical: windowsMemoryPressure(memory) === "critical", held: treeBytes([...shells, ...table], [{ pid: 10, owner: "a" }, { pid: 20, owner: "b" }]) }
      },
      now: time.now,
      sleep: time.sleep,
    })
    const gate = holds ? hold : lane
    const run = async (conversation: string, command: string, count: number, ms: number) => {
      const pass = await gate.enter(conversation, command, BUILD_WAIT_MOST_MS)
      if (pass.kind !== "refused") for (let index = 0; index < count; index++) renders.push({ conversation, at: time.now(), ends: time.now() + ms })
      return pass
    }
    let most = 0
    const watch = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 2_000) {
        await time.advance(2_000)
        most = Math.max(most, machine().wanted)
      }
    }
    assert.equal((await run("a", FIRST, 9, 511_000)).kind, "not-build", "the first script starts: the machine has room as it does")
    await watch(86_000)
    const answers: { at: number; pass: BuildPass }[] = []
    const second = () => void run("b", SECOND, 6, 259_000).then((pass) => answers.push({ at: time.now(), pass }))
    second()
    await watch(BUILD_WAIT_MOST_MS)
    if (holds) {
      // Its agent reads why and tries again, as it's told; the renders end at 511 s and it goes.
      second()
      await watch(BUILD_WAIT_MOST_MS)
      second()
      await watch(BUILD_WAIT_MOST_MS)
    }
    return { most, answers }
  }
  const before = await replay(false)
  const after = await replay(true)
  assert.equal(before.answers[0]!.at, 86_000, "without the hold the second script starts among the first's renders")
  assert.ok(before.most > 45 * GB, `and together they want ${(before.most / GB).toFixed(1)} GB`)
  assert.ok(after.most < 29 * GB, `with it the machine never holds more than the first script's: ${(after.most / GB).toFixed(1)} GB`)
  const [refused, again, went] = after.answers
  assert.equal(refused!.pass.kind, "refused")
  assert.ok(refused!.at - 86_000 <= BUILD_WAIT_MOST_MS, "within the wait's bound")
  assert.equal(again!.pass.kind, "refused")
  assert.ok(went && went.pass.kind === "not-build" && went.at >= 511_000 && went.at <= 511_000 + MEMORY_LOOK_MS * 2, `the renders over, it runs: ${JSON.stringify(went)}`)
  console.log(`memory hold: replayed, the renders wanted ${(before.most / GB).toFixed(0)} GB at once without it and ${(after.most / GB).toFixed(0)} GB with it`)
}

// ── What goes at once however short memory is, and what doesn't.
for (const [command, light] of [
  ["git status && git add -A && git commit -m 'Say why'", true],
  ["rg render scripts | head", true],
  ["taskkill /PID 4120 /T /F", true],
  ["pkill -f render.py; ps aux | grep render", true],
  ["Stop-Process -Name render -Force", true],
  ["Get-Process | Sort-Object WS -Descending | Select-Object -First 5", true],
  ["mkdir -p out && mv a.png out/", true],
  ["python stills.py 6", false],
  ["git pull && npm run build", false],
  ["echo $(python stills.py)", false],
  ["Get-ChildItem | ForEach-Object { python render.py $_ }", false],
  ["Start-Process render.exe", false],
  ["node server.js &", false],
] as const) assert.equal(lightCommand(command), light, command)

// ── Held to the bound: its row says so, and its agent reads what holds the memory and how to go on.
{
  const { hold, rows, entered, advance } = world(() => ({ critical: true, held: new Map([["a", 21 * GB], ["b", 0.2 * GB]]) }))
  assert.equal((await hold.enter("b", "git commit -m x", BUILD_WAIT_MOST_MS)).kind, "not-build")
  assert.equal((await hold.enter("b", "MAKO_NATIVE=1 python small.py", BUILD_WAIT_MOST_MS)).kind, "not-build")
  assert.equal((await hold.enter("b", "$env:MAKO_NATIVE=1; python small.py", BUILD_WAIT_MOST_MS)).kind, "not-build")
  assert.deepEqual(entered, ["b", "b", "b"])
  const passes: BuildPass[] = []
  void hold.enter("b", "python stills.py 6", BUILD_WAIT_MOST_MS).then((answer) => passes.push(answer))
  await advance(BUILD_WAIT_MOST_MS - 1)
  assert.equal(passes.length, 0)
  assert.deepEqual(rows.get("b"), { conversation: "b", command: "python stills.py 6", since: 0, until: BUILD_WAIT_MOST_MS, running: 0, memory: true })
  await advance(1)
  const pass = passes[0]
  assert.ok(pass?.kind === "refused")
  assert.equal(pass.waitedMs, BUILD_WAIT_MOST_MS)
  assert.match(pass.reason, /out of memory, and another Thread's commands hold 21 GB\. It waited 180 s .* run this again in a few minutes\..*MAKO_NATIVE=1/)
  assert.equal(rows.size, 0)
  assert.equal(entered.length, 3, "a refused call never reaches the build lane")
  // The Thread whose own commands hold it is told so. A hook that can't be held is answered at once.
  const own = await hold.enter("a", "python more.py", 0)
  assert.ok(own.kind === "refused" && own.waitedMs === 0)
  assert.match(own.reason, /what this Thread already runs holds 21 GB\. Let what you started finish, or stop some of it/)
}

// ── Memory back: the held calls go in order, one at a time, and a new one joins behind them.
{
  let look: MemoryHoldLook = { critical: true, held: new Map([["a", 9 * GB]]) }
  const { hold, entered, advance, now } = world(() => look)
  const went: [string, number][] = []
  const enter = (id: string) => void hold.enter(id, "python render.py", BUILD_WAIT_MOST_MS).then(() => went.push([id, now()]))
  await advance(60_000)
  for (const id of ["b", "c", "d"]) enter(id)
  await advance(20_000)
  assert.equal(went.length, 0)
  look = NONE
  await advance(MEMORY_LOOK_MS)
  assert.deepEqual(went.map(([id]) => id), ["b"], "one goes at the next look")
  enter("e")
  await advance(MEMORY_RELEASE_MS)
  assert.deepEqual(went.map(([id]) => id), ["b", "c"], "the next once the first's memory would show")
  // Memory short again: the rest wait on.
  look = { critical: true, held: new Map([["b", 9 * GB]]) }
  await advance(30_000)
  assert.equal(went.length, 2)
  look = NONE
  await advance(MEMORY_RELEASE_MS + MEMORY_LOOK_MS * 2)
  assert.deepEqual(entered, ["b", "c", "d", "e"])
}

// ── A cancelled call leaves at once; one nobody's agent can free memory for, or that can't be read, goes.
{
  const { hold, rows, entered, advance } = world(() => ({ critical: true, held: new Map([["a", 9 * GB]]) }))
  const stop = new AbortController()
  let pass: BuildPass | undefined
  void hold.enter("b", "python render.py", BUILD_WAIT_MOST_MS, stop.signal).then((answer) => (pass = answer))
  await advance(3_000)
  stop.abort()
  await advance(0)
  assert.equal(pass?.kind, "cancelled")
  assert.equal(rows.size + entered.length, 0)
  const person = world(() => ({ critical: true, held: new Map([["a", 0.6 * GB], ["b", 0.4 * GB]]) }))
  assert.equal((await person.hold.enter("b", "python render.py", BUILD_WAIT_MOST_MS)).kind, "not-build", "the person's own programs hold it: waiting on agents would free nothing")
  const unread = world(() => { throw new Error("no reading") })
  assert.equal((await unread.hold.enter("b", "python render.py", BUILD_WAIT_MOST_MS)).kind, "not-build")
}

// ── The gates: a refusal reaches each harness as its own hook refuses a call.
{
  const gate = { enter: async (): Promise<BuildPass> => ({ kind: "refused", waitedMs: 5, reason: "out of memory" }), ended: () => {} }
  const context = { thread: { folder: "/w" }, conversation: "c", binding: "c", notes: new CallNotes(), pending: new PendingNotes(), holds: new WriteHolds(), builds: { gate, waitMs: 5_000 } }
  const refused = { decision: "block", reason: "out of memory", hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "out of memory" } }
  assert.deepEqual(await conversationGateAnswer("before", { tool_name: "Bash", tool_input: { command: "python render.py" } }, context), refused)
  assert.deepEqual(await conversationGateAnswer("hook", { hookEventName: "PreToolUse", conversationId: "x", toolCall: { name: "run_command", args: { CommandLine: "python render.py" } } }, context), { decision: "deny", reason: "out of memory" })
  const hooks = claudeCallHooks(new CallBounds("c"), undefined, () => assert.fail("a refused call waits for no checkpoint"), { gate, conversation: "c" })
  const answer = await hooks.pre({ tool_use_id: "t", session_id: "s", transcript_path: "/t", cwd: "/w", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "python render.py" } }, "t", { signal: new AbortController().signal })
  assert.deepEqual(answer, { hookSpecificOutput: refused.hookSpecificOutput })
}
console.log("PASS: with the machine out of memory, new commands wait or are refused, whatever they're called, and nothing running is touched")
