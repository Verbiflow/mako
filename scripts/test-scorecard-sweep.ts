import assert from "node:assert/strict"
import { sweep, type RemoteRuns } from "./lib/scorecard-sweep.ts"

// What the scorecard's sweep takes on a remote Windows computer (scripts/scorecard-sync.ts): only what a scorecard
// run provably made and ended without its cleanup, never another tool's task or file, nor a live run's.
const folder = "C:\\work"
const temp = "C:\\Users\\someone\\AppData\\Local\\Temp"
const runner = (name: string, run: string, home = `${temp}\\${name}`) =>
  `@echo off\r\ncd /d "C:\\work\\mako" && call node_modules\\.bin\\tsx.cmd --tsconfig tsconfig.scripts.json scripts/scorecard-sync.ts --role device --listen 47001 --run ${run} --root "${home}" > "C:\\work\\${name}.log" 2>&1\r\nrmdir /s /q "${home}" 2>nul\r\n`
const task = (name: string, { state = "Ready", lastResult = 0, execute = "conhost.exe", path = `${folder}\\${name}.cmd` } = {}) =>
  ({ name, state, execute, arguments: `--headless "${path}"`, lastResult })
const runs = (more: Partial<RemoteRuns>): RemoteRuns => ({ folder, temp, live: [], tasks: [], files: [], ...more })
const nothing = { tasks: [], paths: [] }

// Another tool's task and file that happen to share the prefix are never touched.
assert.deepEqual(sweep(runs({
  tasks: [{ name: "MakoScorecard-nightly", state: "Ready", execute: "wscript.exe", arguments: "C:\\tools\\nightly.vbs", lastResult: 0 }],
  files: [{ name: "MakoScorecard-nightly.cmd", text: "@echo off\r\ncall C:\\tools\\nightly.cmd\r\n" }],
})), nothing, "a task and a file the scorecard didn't make stay")

// A task named as the scorecard's, but not its action or not its runner, stays too.
const dead = "MakoScorecard-0a1b2c3d-watcher"
assert.deepEqual(sweep(runs({ tasks: [task(dead, { execute: "wscript.exe" })] })), nothing, "another action")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { path: "C:\\elsewhere\\MakoScorecard-0a1b2c3d-watcher.cmd" })] })), nothing, "a runner elsewhere")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { path: `${folder}\\MakoScorecard-0a1b2c3d-owner.cmd` })] })), nothing, "another task's runner")
assert.deepEqual(sweep(runs({ tasks: [task("MakoScorecard-0a1b2c3d-extra")] })), nothing, "a name the scorecard never gives")
assert.deepEqual(sweep(runs({ tasks: [task(dead)], files: [{ name: `${dead}.cmd`, text: "@echo off\r\ncall something-else.cmd\r\n" }] })), nothing, "a runner it didn't write")

// A run that ended: its task and log go; a runner still there (its device was killed with it) goes with its folder.
assert.deepEqual(sweep(runs({ tasks: [task(dead)] })), { tasks: [dead], paths: [`${folder}\\${dead}.log`] }, "an ended task whose runner went")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { lastResult: 1 })], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })),
  { tasks: [dead], paths: [`${folder}\\${dead}.cmd`, `${folder}\\${dead}.log`, `${temp}\\${dead}`] }, "an ended task whose runner was killed")

// A run still going keeps everything: its task running, its tunnel up, or its task not yet run.
assert.deepEqual(sweep(runs({ tasks: [task(dead, { state: "Running" })] })), nothing, "a running task")
assert.deepEqual(sweep(runs({ live: ["0a1b2c3d"], tasks: [task(dead)], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })), nothing, "a live run's")
assert.deepEqual(sweep(runs({ tasks: [task(dead, { lastResult: 267011 })], files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })), nothing, "a task being set up")

// A runner left without a task goes with its log and folder, and a log left alone goes, each only if it's the scorecard's.
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d") }] })),
  { tasks: [], paths: [`${folder}\\${dead}.cmd`, `${folder}\\${dead}.log`, `${temp}\\${dead}`] }, "a runner without a task")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "ffffffff") }] })), nothing, "a runner naming another run")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d", "C:\\Users\\someone\\Documents") }] })),
  { tasks: [], paths: [`${folder}\\${dead}.cmd`, `${folder}\\${dead}.log`] }, "a folder that isn't the run's own stays")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.log`, text: `its folder is ${temp}\\${dead}\\run-abc\r\n` }] })), { tasks: [], paths: [`${folder}\\${dead}.log`] }, "a log left alone")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.log`, text: "someone else's notes" }] })), nothing, "a log it didn't write")

console.log("scorecard sweep: only an ended run's own task, runner, log and folder go; another tool's, or a live run's, stay")
