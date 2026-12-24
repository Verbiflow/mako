import assert from "node:assert/strict"
import { deviceCleanup, processesToEnd, runnerScript, sweep, type RemoteProcess, type RemoteRuns } from "./lib/scorecard-sweep.ts"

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

// A device still running when its cleanup comes is ended by its own processes: its task's headless console, the device
// (should its console have gone), and what each started, by parent and start time. Nothing else that names it.
const deviceRunner = `${folder}\\${dead}.cmd`
const deviceHome = `${temp}\\${dead}`
const at = (pid: number, parent: number, created: number, name: string, line: string): RemoteProcess => ({ pid, parent, created, name, line })
const device = `scripts/scorecard-sync.ts --role device --listen 47001 --run 0a1b2c3d --root ${deviceHome}`
const tree = [
  at(10, 1, 10, "explorer.exe", "C:\\WINDOWS\\Explorer.EXE"),
  at(100, 900, 1000, "conhost.exe", `C:\\WINDOWS\\system32\\conhost.exe --headless "${deviceRunner}"`),
  at(101, 100, 1001, "cmd.exe", `C:\\WINDOWS\\system32\\cmd.exe /c ""${deviceRunner}""`),
  at(102, 101, 1002, "node.exe", `node "C:\\work\\mako\\node_modules\\tsx\\dist\\cli.mjs" --tsconfig tsconfig.scripts.json ${device}`),
  at(103, 102, 1003, "node.exe", `node --require preflight.cjs --import loader.mjs ${device} --codex C:\\codex`),
  at(104, 103, 1004, "electron.exe", "electron.exe C:\\work\\mako\\dist-electron\\entry.js"),
  at(105, 104, 1005, "codex.exe", "codex.exe app-server"),
  at(200, 10, 2000, "notepad.exe", `notepad.exe ${deviceRunner}`),
  at(201, 10, 2001, "powershell.exe", `powershell.exe Get-Content -Wait ${folder}\\${dead}.log`),
  at(202, 104, 900, "chrome.exe", "chrome.exe"),
  at(203, 900, 1000, "conhost.exe", `conhost.exe --headless "${folder}\\MakoScorecard-0a1b2c3d-owner.cmd"`),
  at(204, 1, 1000, "node.exe", "node scripts/scorecard-sync.ts --role device --listen 47002 --run ffffffff --root C:\\x"),
  at(205, 1, 1000, "node.exe", `node scripts/scorecard-sync.ts --role device --listen 47002 --run 0a1b2c3d --root ${temp}\\MakoScorecard-0a1b2c3d-owner`),
  at(206, 900, 1000, "conhost.exe", `conhost.exe --headless "${deviceRunner}.bak"`),
  at(207, 900, 1000, "conhost.exe", `conhost.exe --headless "${deviceRunner}" --then "C:\\other.cmd"`),
]
const pids = (chosen: RemoteProcess[]) => chosen.map((process) => process.pid)
const ofDevice = { task: dead, runner: deviceRunner, home: deviceHome }
assert.deepEqual(pids(processesToEnd(tree, ofDevice)), [100, 101, 102, 103, 104, 105], "the device's own tree, parents first")
assert.deepEqual(pids(processesToEnd(tree, { ...ofDevice, runner: deviceRunner.toUpperCase() })), [100, 101, 102, 103, 104, 105], "its runner's path however it's cased")
assert.deepEqual(pids(processesToEnd(tree.filter((process) => process.pid > 101), ofDevice)), [102, 103, 104, 105], "the device itself, once its console has gone")
assert.deepEqual(pids(processesToEnd([...tree.filter((process) => process.pid >= 104), at(300, 103, 3000, "cmd.exe", "cmd.exe")], { ...ofDevice, ended: [{ pid: 103, created: 1003, at: 2500 }] })), [104, 105],
  "what a process it ended had started, and not what a process that took that id since started")
for (const task of ["", "MakoScorecard-0a1b2c3d", "MakoScorecard-0a1b2c3d-", "0a1b2c3d", "MakoScorecard-0a1b2c3d-nightly"])
  assert.deepEqual(processesToEnd(tree, { ...ofDevice, task }), [], `nothing for a name the scorecard doesn't give (${JSON.stringify(task)})`)

// Its cleanup: its processes only when it's still running, then its task, runner, log and folder, which --keep keeps.
const files = { task: dead, runner: deviceRunner, log: `${folder}\\${dead}.log`, home: deviceHome }
assert.deepEqual(deviceCleanup({ ...files, keep: false, ended: false }), { end: true, remove: { tasks: [dead], paths: [deviceRunner, files.log, deviceHome] } }, "a device still running")
assert.deepEqual(deviceCleanup({ ...files, keep: true, ended: true }), { end: false, remove: { tasks: [dead], paths: [deviceRunner, files.log] } }, "a device that ended, kept")

console.log("scorecard sweep: only an ended run's own task, runner, log and folder go; another tool's, or a live run's, stay; a device is ended by its own process tree only")
