import assert from "node:assert/strict"
import { BUILD_WAIT_MOST_MS, buildWaitOf, buildWaitUrl, type BuildGate, type BuildPass, type BuildWait } from "@mako/host/contracts/build-gate"
import { BUILD_HOLD_MOST_MS, BUILD_LOOK_MS, BuildLane, buildFits, type BuildHolding, type BuildRoom } from "@mako/host/conversations/build-lane"
import { memoryKept, PRIOR_COST } from "@mako/host/conversations/fin-capacity"
import { FinCapacity } from "@mako/host/conversations/fin-capacity-host"
import { FinCostModel } from "@mako/host/conversations/fin-cost"
import { buildCommand, buildProcess } from "@mako/host/conversations/fin-cost-sampler"
import { CallBounds } from "@mako/host/harnesses/call-bounds"
import { conversationGateAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { claudeCallHooks } from "@mako/host/harnesses/claude/call-hooks"
import { GROK_CALL_HOOKS } from "@mako/host/harnesses/grok/call-hooks"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import type { MacReading } from "@mako/host/conversations/mac-capacity"

/**
 * The build lane (`npm run test:build-lane`), with fake memory readings and a fake clock:
 * - which shell lines are builds, as an agent writes them;
 * - the rule, by table: the only build never waits, pressure holds the rest, and free memory less what running builds
 *   may still take must hold one more peak;
 * - with room, three builds start at once and none waits for a look;
 * - short of memory, the third waits, its row says so, and it runs the moment a slot frees, or when its bound passes;
 * - a build of a conversation that holds a slot (nested, or another call of its turn) takes no second one;
 * - a call cancelled while it waits leaves the line and holds nothing.
 */
const GB = 1024 ** 3

// ── How long a hook says the gate may hold it.
assert.equal(buildWaitOf(buildWaitUrl("http://127.0.0.1:1/calls/pre")), BUILD_WAIT_MOST_MS)
assert.equal(buildWaitOf("/calls/pre"), 0, "a hook that doesn't say isn't held for a build")
assert.equal(buildWaitOf("/calls/pre?wait=99999999"), BUILD_WAIT_MOST_MS, "and none is held past the lane's bound")

// ── Which shell lines are builds.
for (const [line, expected] of [
  ["npm run typecheck", true],
  ["cd mako && npm run -s typecheck 2>&1 | tail -20", true],
  ["npx tsc --noEmit -p .", true],
  ["pnpm exec vitest run", true],
  ["bash -lc 'cargo test --workspace'", true],
  ["FOO=1 timeout 600 npm test", true],
  ["npx tsx scripts/test-build-lane.ts", false],
  ["git status && ls", false],
  ["npm install", false],
  ["rg buildCommand packages", false],
  ["npm run dev", false],
  ["python3 -B -m pytest tests", true],
  ["'C:\\tools\\cargo.exe' build", false],
] as const) assert.equal(buildCommand(line, false), expected, line)

// ── On Windows an agent writes them for PowerShell, cmd.exe or Bash, and Codex reports each inside its shell.
for (const [line, expected] of [
  ["cargo build --release *> build.log", true],
  ["npm.cmd run build", true],
  ["& $py23 -B -m pytest -q tests", true],
  ['"$PYO3_PYTHON" -B -m pytest', true],
  ["if (Test-Path Cargo.toml) {cargo build --release}", true],
  ['& "C:\\Program Files\\Rust\\cargo.exe" build', true],
  ["C:\\tools\\cmake\\bin\\cmake.exe --build out", true],
  ['powershell -NoProfile -Command "cargo test"', true],
  ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command cargo build", true],
  ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo -ExecutionPolicy Bypass -Command npm test', true],
  ["cmd /c npm run build", true],
  ["cd /c/work && npx tsc --noEmit", true],
  ["Get-Content .\\cargo.log | Select-String test", false],
  ['rg "cargo test" src\\build', false],
  ["python render.py --out C:\\renders\\build", false],
  ["git status; Get-ChildItem", false],
] as const) assert.equal(buildCommand(line, true), expected, line)
assert.equal(buildProcess('"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\node_modules\\typescript\\bin\\tsc" --noEmit', true), true, "a compiler as Windows lists it")
assert.equal(buildProcess('"C:\\Program Files\\nodejs\\node.exe" server.js', true), false)

// ── The rule, by table.
{
  const peak = 4 * GB
  const at = (freeGb: number | undefined, running: BuildRoom["running"], more: Partial<BuildRoom> = {}): BuildRoom => ({
    ...(freeGb !== undefined && { freeBytes: freeGb * GB }), peakBytes: peak, leaveBytes: memoryKept(36 * GB), pressed: false, slots: 2, running, ...more,
  })
  const table: [what: string, room: BuildRoom, fits: boolean][] = [
    ["the only build, on a machine with nothing free", at(0.5, []), true],
    ["the only build under pressure", at(1, [], { pressed: true }), true],
    ["a second with 20 GB free", at(20, [{}]), true],
    ["a second under pressure, whatever is free", at(20, [{}], { pressed: true }), false],
    ["a third with 15 GB free and two that haven't grown yet", at(15, [{}, {}]), true],
    ["a third with 12 GB free and two that haven't grown yet", at(12, [{}, {}]), false],
    ["a third with 8 GB free and two at their peak", at(8, [{ usedBytes: peak }, { usedBytes: peak }]), true],
    ["a third with 6 GB free and two at their peak", at(6, [{ usedBytes: peak }, { usedBytes: peak }]), false],
    ["a second where free memory can't be read, within capacity's slots", at(undefined, [{}]), true],
    ["a third where free memory can't be read, past capacity's slots", at(undefined, [{}, {}]), false],
  ]
  for (const [what, room, fits] of table) assert.equal(buildFits(room), fits, what)
  assert.equal(memoryKept(36 * GB), 2.25 * GB, "a sixteenth of 36 GB is left free")
  assert.equal(memoryKept(8 * GB), GB, "and at least 1 GB")
}

/** A clock and timers the test moves by hand. */
function fakeClock() {
  let now = 1_000_000
  const timers = new Set<{ at: number; run: () => void }>()
  return {
    now: () => now,
    setTimer(run: () => void, ms: number) {
      const timer = { at: now + ms, run }
      timers.add(timer)
      return { cancel: () => timers.delete(timer) }
    },
    async advance(ms: number) {
      const end = now + ms
      for (;;) {
        const due = [...timers].filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        timers.delete(due)
        now = due.at
        due.run()
        await settle()
      }
      now = end
      await settle()
    },
  }
}

/** Lets every promise the lane chained resolve: a macrotask runs only once the microtasks before it have. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A lane over a fake machine: what's free, a build's peak, and the rows it tells. */
function world(freeGb: number) {
  const clock = fakeClock()
  const machine = { freeBytes: freeGb * GB, pressed: false, others: 0, looks: 0 }
  const rows = new Map<string, BuildWait>()
  const lane = new BuildLane({
    room: async (holders: readonly BuildHolding[]) => {
      machine.looks += 1
      return { freeBytes: machine.freeBytes, peakBytes: 4 * GB, leaveBytes: memoryKept(36 * GB), pressed: machine.pressed, slots: 2, running: [...holders.map(() => ({})), ...Array.from({ length: machine.others }, () => ({}))] }
    },
    others: () => machine.others,
    waits: (conversation, wait) => (wait ? rows.set(conversation, wait) : rows.delete(conversation)),
    now: clock.now,
    setTimer: clock.setTimer,
  })
  return { clock, machine, rows, lane }
}

// ── With room: three builds start at once, none waits, and only the later two take a look.
{
  const { lane, machine, rows } = world(28)
  const passes = await Promise.all(["a", "b", "c"].map((id) => lane.enter(id, "npm run typecheck", BUILD_WAIT_MOST_MS)))
  assert.deepEqual(passes, [{ kind: "room", waitedMs: 0 }, { kind: "room", waitedMs: 0 }, { kind: "room", waitedMs: 0 }])
  assert.equal(lane.holding().length, 3)
  assert.equal(rows.size, 0, "no row says it waits")
  assert.ok(machine.looks <= 2, "the first build goes without a look")
  assert.deepEqual(await lane.enter("a", "ls", BUILD_WAIT_MOST_MS), { kind: "not-build" })
  console.log("build lane: with room, three builds start at once with no wait")
}

// ── Short of memory, three asking together: each reads the room after the one before took its slot.
{
  const { lane, rows } = world(12)
  const passes: BuildPass[] = []
  for (const id of ["a", "b", "c"]) void lane.enter(id, "npm run typecheck", BUILD_WAIT_MOST_MS).then((pass) => passes.push(pass))
  await settle()
  assert.deepEqual(passes.map((pass) => pass.kind), ["room", "room"], "two builds asking at once with a third fit; the third doesn't")
  assert.deepEqual([...rows.keys()], ["c"], "the third says it waits")
  lane.ended("a", "npm run typecheck")
  await settle()
  assert.equal(passes.length, 3, "a slot freed: the third runs")
}

// ── Short of memory: the third waits, says so, and runs the moment a slot frees.
{
  const { lane, machine, rows, clock } = world(12)
  assert.equal((await lane.enter("a", "npm run typecheck", BUILD_WAIT_MOST_MS)).kind, "room")
  assert.equal((await lane.enter("b", "npm run typecheck", BUILD_WAIT_MOST_MS)).kind, "room", "12 GB holds a second 4 GB build past the margin")
  let third: BuildPass | undefined
  void lane.enter("c", "npm run typecheck", BUILD_WAIT_MOST_MS).then((pass) => (third = pass))
  await settle()
  assert.equal(third, undefined, "12 GB less two builds still to grow can't hold a third")
  assert.deepEqual(rows.get("c"), { conversation: "c", command: "npm run typecheck", since: clock.now(), until: clock.now() + BUILD_WAIT_MOST_MS, running: 2 }, "its row says it waits, behind two builds, until when")
  // A nested build of a conversation that holds a slot takes no second one, and waits for nothing.
  assert.deepEqual(await lane.enter("a", "npx tsc -p packages/host", BUILD_WAIT_MOST_MS), { kind: "held" })
  await clock.advance(BUILD_LOOK_MS * 3)
  assert.equal(third, undefined, "looks while nothing changed leave it waiting")
  const looks = machine.looks
  lane.ended("a", "ls")
  await settle()
  assert.equal(third, undefined, "a's other call ending frees nothing: its build still runs")
  lane.ended("a", "cd mako && npm run typecheck")
  await settle()
  assert.deepEqual(third, { kind: "room", waitedMs: BUILD_LOOK_MS * 3 }, "a's build ended: c runs at once, not at the next look")
  assert.equal(machine.looks, looks + 1)
  assert.equal(rows.size, 0, "its row no longer says it waits")
  assert.deepEqual(lane.holding().map((held) => held.conversation), ["b", "c"])
  console.log(`build lane: short of memory the third waited ${(BUILD_LOOK_MS * 3 / 1000).toFixed(0)} s and ran when a slot freed`)
}

// ── Memory frees without a slot freeing (other work ended): the next look lets it through.
{
  const { lane, machine, clock } = world(12)
  await lane.enter("a", "npm run typecheck", BUILD_WAIT_MOST_MS)
  await lane.enter("b", "npm run typecheck", BUILD_WAIT_MOST_MS)
  let third: BuildPass | undefined
  void lane.enter("c", "npm run typecheck", BUILD_WAIT_MOST_MS).then((pass) => (third = pass))
  await settle()
  machine.freeBytes = 20 * GB
  await clock.advance(BUILD_LOOK_MS)
  assert.deepEqual(third, { kind: "room", waitedMs: BUILD_LOOK_MS })
}

// ── Under pressure with no slot freeing: the bound passes and it runs anyway, holding a slot.
{
  const { lane, machine, rows, clock } = world(30)
  await lane.enter("a", "npm run typecheck", BUILD_WAIT_MOST_MS)
  machine.pressed = true
  let second: BuildPass | undefined
  void lane.enter("b", "npm run typecheck", BUILD_WAIT_MOST_MS).then((pass) => (second = pass))
  await settle()
  await clock.advance(BUILD_WAIT_MOST_MS - 1)
  assert.equal(second, undefined)
  await clock.advance(1)
  assert.deepEqual(second, { kind: "bound", waitedMs: BUILD_WAIT_MOST_MS }, "three minutes and it runs anyway")
  assert.equal(rows.size, 0)
  assert.equal(lane.holding().length, 2, "a build past its bound holds a slot like any other")
  // A hook that can wait less than the lane's bound (its own timeout) is let go within it.
  let third: BuildPass | undefined
  void lane.enter("c", "npm run typecheck", 5_000).then((pass) => (third = pass))
  await settle()
  await clock.advance(5_000)
  assert.deepEqual(third, { kind: "bound", waitedMs: 5_000 })
  // One that can't wait at all runs at once, and still counts.
  assert.deepEqual(await lane.enter("d", "npm run typecheck", 0), { kind: "bound", waitedMs: 0 })
  assert.equal(lane.holding().length, 4)
  console.log("build lane: under pressure a build waits its bound, then runs anyway")
}

// ── Order, a cancelled waiter, the app checks' slots and a slot whose end was never heard.
{
  const { lane, machine, rows, clock } = world(4)
  machine.others = 1
  const first: BuildPass[] = []
  void lane.enter("a", "npm run typecheck", BUILD_WAIT_MOST_MS).then((pass) => first.push(pass))
  await settle()
  assert.equal(first.length, 0, "a running app check is a build: the lane's first waits for room beside it")
  const stop = new AbortController()
  let cancelled: BuildPass | undefined
  void lane.enter("b", "npm run typecheck", BUILD_WAIT_MOST_MS, stop.signal).then((pass) => (cancelled = pass))
  const order: string[] = []
  void lane.enter("c", "npm run typecheck", BUILD_WAIT_MOST_MS).then(() => order.push("c"))
  await settle()
  assert.deepEqual([...rows.keys()], ["a", "b", "c"])
  stop.abort()
  await settle()
  assert.equal(cancelled?.kind, "cancelled")
  assert.deepEqual([...rows.keys()], ["a", "c"], "a cancelled call leaves the line")
  machine.others = 0
  machine.freeBytes = 7 * GB
  await clock.advance(BUILD_LOOK_MS)
  assert.equal(first[0]?.kind, "room", "the app check ended: the first in line goes")
  assert.equal(order.length, 0, "and the one behind it waits its turn")
  assert.ok(!lane.holding().some((held) => held.conversation === "b"), "the cancelled call holds nothing")
  await clock.advance(BUILD_HOLD_MOST_MS)
  assert.ok(order.includes("c"), "past its bound c ran")
  assert.equal(lane.holding().filter((held) => held.conversation === "a").length, 0, "a slot whose end was never heard frees after the longest hold")
}

// ── What capacity tells the lane: a build's measured peak, its builds, and memory read short in the last half minute.
{
  let now = 1_000_000
  let reading: MacReading = { cores: 14, memoryBytes: 36 * GB }
  const capacity = new FinCapacity({ read: async () => reading, costs: new FinCostModel(), hardware: () => ({ cores: 14, memoryBytes: 36 * GB }), now: () => now })
  assert.deepEqual(capacity.buildReading(), { peakBytes: PRIOR_COST.buildMemoryBytes, slots: 1, totalBytes: 36 * GB, pressed: false }, "before anything is measured: the prior peak")
  reading = { ...reading, memoryPressure: "warning" }
  await capacity.look()
  assert.equal(capacity.buildReading().pressed, true, "a reading short of memory holds the next build")
  now += 30_000
  assert.equal(capacity.buildReading().pressed, false, "half a minute on, that reading says nothing of now")
}

// ── The gates: a hooked shell call waits as its hook allows, a refused one never, and its end frees the slot.
{
  const seen: string[] = []
  const gate: BuildGate = {
    enter: async (conversation, command, budgetMs) => {
      seen.push(`enter ${conversation} ${command} ${budgetMs}`)
      return { kind: "room", waitedMs: 0 }
    },
    ended: (conversation, command) => void seen.push(`ended ${conversation} ${command}`),
  }
  const context = { thread: { folder: "/w" }, conversation: "c", binding: "c", notes: new CallNotes(), pending: new PendingNotes(), holds: new WriteHolds(), builds: { gate, waitMs: 5_000 } }
  await conversationGateAnswer("pre", { tool_name: "Bash", tool_input: { command: "npm test" } }, context)
  await conversationGateAnswer("before", { tool_name: "exec_command", tool_input: { command: ["npm", "run", "build"] } }, context)
  await conversationGateAnswer("pre", { tool_name: "Bash", tool_input: { command: "gh pr merge 1 --squash" } }, context)
  await conversationGateAnswer("pre", { tool_name: "Read", tool_input: { file_path: "/w/a" } }, context)
  await conversationGateAnswer("post", { tool_name: "Bash", tool_input: { command: "npm test" } }, context)
  await conversationGateAnswer("hook", { hookEventName: "PreToolUse", conversationId: "x", toolCall: { name: "run_command", args: { CommandLine: "cargo test" } } }, context)
  await conversationGateAnswer("hook", { hookEventName: "PostToolUse", conversationId: "x", toolCall: { name: "run_command", args: { CommandLine: "cargo test" } } }, context)
  assert.deepEqual(seen, ["enter c npm test 5000", "enter c 'npm' 'run' 'build' 5000", "ended c npm test", "enter c cargo test 5000", "ended c cargo test"], "a refused call and a read never reach the lane")

  seen.length = 0
  const hooks = claudeCallHooks(new CallBounds("c"), undefined, undefined, { gate, conversation: "c" })
  const base = { tool_use_id: "t", session_id: "s", transcript_path: "/t", cwd: "/w" }
  const signal = { signal: new AbortController().signal }
  await hooks.pre({ ...base, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "npm run typecheck" } }, "t", signal)
  await hooks.pre({ ...base, hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: { file_path: "/w/a" } }, "t", signal)
  await hooks.post({ ...base, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "npm run typecheck" }, tool_response: "", duration_ms: 1 }, "t", signal)
  assert.deepEqual(seen, [`enter c npm run typecheck ${BUILD_WAIT_MOST_MS}`, "ended c npm run typecheck"], "Claude's hook, in process, waits the lane's whole bound")
  // Grok's client hooks over ACP: its shell's line before and after, and a hook that outlasts the wait.
  const run = (hookEventName: string, toolName: string, command: string) => ({ hookEventName, sessionId: "s", toolName, toolInput: { command } })
  assert.deepEqual(GROK_CALL_HOOKS.shell?.(run("pre_tool_use", "run_terminal_command", "npm test")), { command: "npm test", before: true })
  assert.deepEqual(GROK_CALL_HOOKS.shell?.(run("post_tool_use", "run_terminal_command", "npm test")), { command: "npm test", before: false })
  assert.equal(GROK_CALL_HOOKS.shell?.(run("pre_tool_use", "write_file", "x")), undefined)
  assert.match(JSON.stringify(GROK_CALL_HOOKS.meta), /"pre_tool_use":\[\{"matcher":"\.\*","hookCallbackIds":\["mako-pre"\],"timeout":200\}/)
  console.log("build lane: the call gate and Claude's hook hold a build and free its slot after it")
}

console.log("build lane: builds classified, the rule by table, room, waits, bounds, nesting and cancels")
