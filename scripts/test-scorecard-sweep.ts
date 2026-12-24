import assert from "node:assert/strict"
import { runnerScript, sweep, type RemoteRuns } from "./lib/scorecard-sweep.ts"

// What the scorecard's sweep takes on a remote Windows computer (scripts/scorecard-sync.ts): only what a scorecard
// run provably made and ended without its cleanup, never another tool's task or file, nor a live run's.
const folder = "C:\\work"
const temp = "C:\\Users\\someone\\AppData\\Local\\Temp"
const runner = (name: string, run: string, home = `${temp}\\${name}`) =>
  runnerScript({ dir: "C:\\work\\mako", args: ["--tsconfig", "tsconfig.scripts.json", "scripts/scorecard-sync.ts", "--role", "device", "--listen", "47001", "--run", run, "--root", home], log: `${folder}\\${name}.log`, home })
const task = (name: string, { state = "Ready", lastResult = 0, execute = "conhost.exe", runnerAt = `${folder}\\${name}.cmd`, path = "\\" } = {}) =>
  ({ name, path, state, execute, arguments: `--headless "${runnerAt}"`, lastResult })
const runs = (more: Partial<RemoteRuns>): RemoteRuns => ({ folder, temp, liveKnown: true, live: [], tasks: [], files: [], ...more })
const nothing = { tasks: [], paths: [] }

// Another tool's task and file that happen to share the prefix are never touched.
assert.deepEqual(sweep(runs({
  tasks: [{ name: "MakoScorecard-nightly", path: "\\", state: "Ready", execute: "wscript.exe", arguments: "C:\\tools\\nightly.vbs", lastResult: 0 }],
  files: [{ name: "MakoScorecard-nightly.cmd", text: "@echo off\r\ncall C:\\tools\\nightly.cmd\r\n" }],
})), nothing, "a task and a file the scorecard didn't make stay")

// A task named as the scorecard's, but not its action or not its runner, stays too.
const dead = "MakoScorecard-0a1b2c3d-watcher"
assert.deepEqual(sweep(runs({ tasks: [task(dead, { execute: "wscript.exe" })] })), nothing, "another action")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { runnerAt: "C:\\elsewhere\\MakoScorecard-0a1b2c3d-watcher.cmd" })] })), nothing, "a runner elsewhere")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { runnerAt: `${folder}\\MakoScorecard-0a1b2c3d-owner.cmd` })] })), nothing, "another task's runner")
assert.deepEqual(sweep(runs({ tasks: [task("MakoScorecard-0a1b2c3d-extra")] })), nothing, "a name the scorecard never gives")
assert.deepEqual(sweep(runs({ tasks: [task(`${dead}-old`)] })), nothing, "a name that only starts as the scorecard's")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { path: "\\Other\\" })] })), nothing, "a task of that name in another task folder")
assert.deepEqual(sweep(runs({ tasks: [task(dead)], files: [{ name: `${dead}.cmd`, text: "@echo off\r\ncall something-else.cmd\r\n" }] })), nothing, "a runner it didn't write")

// A run that ended: its task and log go; a runner still there (its device was killed with it) goes with its folder.
assert.deepEqual(sweep(runs({ tasks: [task(dead)] })), { tasks: [dead], paths: [`${folder}\\${dead}.log`] }, "an ended task whose runner went")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { lastResult: 1 })], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })),
  { tasks: [dead], paths: [`${folder}\\${dead}.cmd`, `${folder}\\${dead}.log`, `${temp}\\${dead}`] }, "an ended task whose runner was killed")

// Its folder goes only where a run's folder goes, the temp folder or the root asked for, named exactly after its task.
const spaced = `C:\\Users\\someone\\My Runs\\${dead}`
const ended = (home: string, homes?: string[]) => sweep(runs({ tasks: [task(dead, { lastResult: 1 })], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d", home) }] }), { homes }).paths.at(-1)
assert.equal(ended(spaced, [temp, "C:\\Users\\someone\\My Runs"]), spaced, "a folder under the root asked for, a space and all")
assert.equal(ended(spaced), `${folder}\\${dead}.log`, "but not one under a root this run didn't ask for")
assert.equal(ended(`C:\\x\\${dead}`), `${folder}\\${dead}.log`, "nor one of its name anywhere else")
assert.equal(ended(`${temp}\\${dead}-old`), `${folder}\\${dead}.log`, "nor one whose name only starts with it")
assert.equal(ended(`${temp}\\${dead.toUpperCase()}`), `${temp}\\${dead.toUpperCase()}`, "however its name is cased")

// The runner holds a path with a space, or a `%`, as written.
// Read line by line in UTF-8; it deletes its log only when its device says its driver went (3), never on a failure.
const odd = "C:\\My Dir\\100% done"
const written = runnerScript({ dir: "C:\\My Dir\\mako", args: ["--run", "0a1b2c3d", "--root", odd], log: "C:\\My Dir\\x.log", home: odd })
assert.deepEqual(written.split("\r\n"), [
  "@echo off",
  "chcp 65001 >nul",
  'cd /d "C:\\My Dir\\mako" && call node_modules\\.bin\\tsx.cmd --run 0a1b2c3d --root "C:\\My Dir\\100%% done" > "C:\\My Dir\\x.log" 2>&1',
  'if errorlevel 3 if not errorlevel 4 del "C:\\My Dir\\x.log"',
  'rmdir /s /q "C:\\My Dir\\100%% done" 2>nul',
  '(goto) 2>nul & del "%~f0"',
  "",
], "the runner, its paths quoted and its % doubled")
assert.equal(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d", `${odd}\\${dead}`) }] }), { homes: [odd] }).paths.at(-1), `${odd}\\${dead}`, "and the sweep reads its folder back as it is")

// A run still going keeps everything: a process of it there, its task running, or its task not yet run. So does every
// run when the processes couldn't be listed.
assert.deepEqual(sweep(runs({ tasks: [task(dead, { state: "Running" })] })), nothing, "a running task")
assert.deepEqual(sweep(runs({ live: ["0a1b2c3d"], tasks: [task(dead)], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })), nothing, "a live run's")
assert.deepEqual(sweep(runs({ live: ["0a1b2c3d"], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }, { name: `${dead}.log`, text: "its folder is x" }] })), nothing, "a live run's whose task Windows deleted")
assert.deepEqual(sweep(runs({ liveKnown: false, tasks: [task(dead)], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })), nothing, "anything, when no run can be told to be over")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { lastResult: 267011 })], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })), nothing, "a task being set up")

// A runner left without a task goes with its log and folder, and a log left alone goes, each only if it's the scorecard's.
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })),
  { tasks: [], paths: [`${folder}\\${dead}.cmd`, `${folder}\\${dead}.log`, `${temp}\\${dead}`] }, "a runner without a task")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "ffffffff") }] })), nothing, "a runner naming another run")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d", "C:\\Users\\someone\\Documents") }] })),
  { tasks: [], paths: [`${folder}\\${dead}.cmd`, `${folder}\\${dead}.log`] }, "a folder that isn't the run's own stays")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.log`, text: `its folder is ${temp}\\${dead}\\run-abc\r\n` }] })), { tasks: [], paths: [`${folder}\\${dead}.log`] }, "a log left alone")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.log`, text: "someone else's notes" }] })), nothing, "a log it didn't write")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.cmd`, text: "@echo off\r\n" }, { name: `${dead}.log`, text: "its folder is x" }] })), nothing, "a log beside a runner that isn't the scorecard's")
assert.deepEqual(sweep(runs({ files: [{ name: "MakoScorecard-0a1b2c3d-nightly.log", text: "its folder is x" }] })), nothing, "a log of a name the scorecard never gives")

console.log("scorecard sweep: only an ended run's own task, runner, log and folder go; another tool's, or a live run's, stay")
