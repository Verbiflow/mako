import assert from "node:assert/strict"
import { cleanUpDevice, commandLine, deviceCommand, deviceRoots, endDevice, lingering, portShared, runnerScript, strayListeners, sweep, type RemoteProcess, type RemoteProcesses, type RemoteRuns } from "./lib/scorecard-sweep.ts"

// What the scorecard's sweep takes on a remote Windows computer (scripts/scorecard-sync.ts): only what a scorecard
// run provably made and ended without its cleanup, never another tool's task or file, nor a live run's.
const folder = "C:\\work"
const temp = "C:\\Users\\someone\\AppData\\Local\\Temp"
const runner = (name: string, run: string, home = `${temp}\\${name}`) =>
  runnerScript({ dir: "C:\\work\\mako", args: ["--tsconfig", "tsconfig.scripts.json", "scripts/scorecard-sync.ts", "--role", "device", "--listen", "47001", "--run", run, "--root", home], log: `${folder}\\${name}.log`, home })
const task = (name: string, { state = "Ready", lastResult = 0, execute = "conhost.exe", runnerAt = `${folder}\\${name}.cmd`, path = "\\" } = {}) =>
  ({ name, path, state, execute, arguments: `--headless "${runnerAt}"`, lastResult })
const runs = (more: Partial<RemoteRuns>): RemoteRuns => ({ folder, temp, liveKnown: true, live: [], tasks: [], files: [], listenersKnown: true, ports: [], listeners: [], ...more })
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

// A device still running when its cleanup comes is ended by its own node processes only: node.exe, whose command line
// ends with the device's own command. Nothing that only names it, nor its console or runner, nor what it started.
const deviceHome = `${temp}\\${dead}`
const deviceRunner = `${folder}\\${dead}.cmd`
const deviceArgs = deviceCommand({ port: 47001, run: "0a1b2c3d", home: deviceHome, codex: undefined, keep: false })
// Its command names its port, its run and its folder, which is how its processes are told from any other.
assert.deepEqual(deviceArgs, ["scripts/scorecard-sync.ts", "--role", "device", "--listen", "47001", "--run", "0a1b2c3d", "--root", deviceHome])
assert.deepEqual(deviceCommand({ port: 47001, run: "0a1b2c3d", home: deviceHome, codex: "C:\\codex.exe", keep: true }).slice(9), ["--codex", "C:\\codex.exe", "--keep"])
const command = "scripts/scorecard-sync.ts --role device --listen 47001 --run 0a1b2c3d --root " + deviceHome
const at = (pid: number, created: number, name: string, line: string, path = ""): RemoteProcess => ({ pid, created, name, line, path })
// 102 is the tsx CLI's node, whose command line is the runner's text as cmd passed it on; 103 is the node tsx starts,
// whose line Node quoted. Both end with the device's command here, its folder having no character the two quote
// differently (see commandLine); when it has one, only 102 matches, and ending it ends 103 with its job.
const processes = [
  at(100, 1000, "conhost.exe", `C:\\WINDOWS\\system32\\conhost.exe --headless "${deviceRunner}"`),
  at(101, 1001, "cmd.exe", `C:\\WINDOWS\\system32\\cmd.exe /c ""${deviceRunner}"" ${command}`),
  at(102, 1002, "node.exe", `"C:\\Program Files\\nodejs\\node.exe" "C:\\work\\mako\\node_modules\\tsx\\dist\\cli.mjs" --tsconfig tsconfig.scripts.json ${command}`),
  at(103, 1003, "node.exe", `"C:\\Program Files\\nodejs\\node.exe" --require preflight.cjs --import loader.mjs ${command} `),
  at(104, 1004, "electron.exe", `electron.exe C:\\work\\mako\\dist-electron\\entry.js ${command}`),
  at(200, 2000, "notepad.exe", `notepad.exe ${deviceRunner}`),
  at(201, 2001, "powershell.exe", `powershell.exe Get-Content -Wait ${folder}\\${dead}.log ${command}`),
  at(202, 2002, "NODE.EXE", `node.exe -e "console.log('${command}')"`),
  at(203, 2003, "node.exe", `node.exe watch.js ${command} --then`),
  at(204, 2004, "node.exe", `node.exe ${command.replace("--listen 47001", "--listen 47002")}`),
  at(205, 2005, "node.exe", `node.exe x${command}`),
  at(206, 2006, "Node.EXE", `"C:\\Program Files\\nodejs\\Node.EXE" cli.mjs ${command}`),
]
const pids = (chosen: RemoteProcess[]) => chosen.map((process) => process.pid)
assert.deepEqual(pids(deviceRoots(processes, { task: dead, deviceArgs })), [102, 103, 206], "the device's own node processes (Windows names them in any case), and nothing else")
for (const task of ["", "MakoScorecard-0a1b2c3d", "MakoScorecard-0a1b2c3d-", "0a1b2c3d", "MakoScorecard-0a1b2c3d-nightly", "MakoScorecard-ffffffff-watcher"])
  assert.deepEqual(deviceRoots(processes, { task, deviceArgs }), [], `nothing for a name the scorecard doesn't give, or another run's (${JSON.stringify(task)})`)
// Its command as its runner wrote it: a path with a space in quotes, so its processes are known by it.
const spacedArgs = [...deviceArgs.slice(0, -1), "C:\\Users\\someone\\My Runs\\x"]
assert.deepEqual(pids(deviceRoots([at(300, 3000, "node.exe", `node.exe cli.mjs ${commandLine(spacedArgs)}`)], { task: dead, deviceArgs: spacedArgs })), [300], "a folder with a space, quoted")
assert.deepEqual(deviceRoots([at(301, 3001, "node.exe", `node.exe cli.mjs ${spacedArgs.join(" ")}`)], { task: dead, deviceArgs: spacedArgs }), [], "and not unquoted")

// Ending it: listed, ended, and listed again; anything short of that says why, and then nothing of it may be removed.
const listing = (list: RemoteProcess[]): RemoteProcesses => ({ known: true, processes: list })
const ending = async (lists: (RemoteProcesses | Error)[], { endFails = false } = {}) => {
  const asked: { pid: number; created: number }[][] = []
  const outcome = await endDevice({
    list: async () => {
      const next = lists.shift()
      if (!next || next instanceof Error) throw next ?? new Error("listed too often")
      return next
    },
    end: async (targets) => {
      asked.push(targets)
      if (endFails) throw new Error("ending on the remote computer didn't answer in 120 s")
    },
    task: dead, deviceArgs,
  })
  return { outcome, asked }
}
const gone = processes.filter((process) => ![102, 103, 206].includes(process.pid))
assert.deepEqual(await ending([listing(processes), listing(gone)]), { outcome: { ended: true, what: ["node.exe 102", "node.exe 103", "Node.EXE 206"] }, asked: [[{ pid: 102, created: 1002 }, { pid: 103, created: 1003 }, { pid: 206, created: 2006 }]] }, "ended, and checked")
assert.deepEqual(await ending([listing(gone)]), { outcome: { ended: true, what: [] }, asked: [] }, "nothing to end")
assert.deepEqual((await ending([listing(processes), listing([...gone, at(103, 1003, "node.exe", "anything")])])).outcome, { ended: false, why: "node.exe 103 still running" }, "one still there")
assert.deepEqual((await ending([listing(processes), listing([...gone, at(103, 5000, "node.exe", "another")])])).outcome.ended, true, "its id taken by another since is no longer it")
// Its start read two ways, within 10 µs, is the same process; a process given its id since started long after.
assert.deepEqual((await ending([listing(processes), listing([...gone, at(103, 1013, "node.exe", "")])])).outcome, { ended: false, why: "node.exe 103 still running" }, "its start, read a few µs apart")
assert.deepEqual((await ending([listing(processes), listing([...gone, at(103, 993, "node.exe", "")])])).outcome.ended, false, "or a few µs earlier")
assert.deepEqual((await ending([listing(processes), listing([...gone, at(103, 1014, "node.exe", "")])])).outcome.ended, true, "but not further apart")
assert.deepEqual((await ending([{ known: false, processes: [] }])), { outcome: { ended: false, why: "its processes couldn't be listed" }, asked: [] }, "a listing that failed there")
assert.deepEqual((await ending([listing(processes), { known: false, processes: [] }])).outcome, { ended: false, why: "its processes couldn't be listed once ended" }, "and once ended")
assert.deepEqual((await ending([new Error("listing processes on the remote computer: 255 Connection closed")])).outcome, { ended: false, why: "listing processes on the remote computer: 255 Connection closed" }, "a dropped link")
assert.deepEqual((await ending([listing(processes)], { endFails: true })).outcome, { ended: false, why: "ending on the remote computer didn't answer in 120 s" }, "an ending past its deadline")
assert.deepEqual((await ending([listing(processes), new SyntaxError("Unexpected end of JSON input")])).outcome, { ended: false, why: "Unexpected end of JSON input" }, "a cut-off answer")

// What outlived a device: anything naming its task (its folder, runner or log) in its command line or program path, in
// any case; not what names only its run (the run's tunnels, its other device).
const codex = at(400, 4000, "codex.exe", `codex.exe mcp-server`, `${deviceHome}\\data\\bin\\codex.exe`)
const shell = at(401, 4001, "pwsh.exe", `pwsh.exe -Command "Get-ChildItem ${deviceHome.toUpperCase()}\\data"`)
const tunnelShell = at(402, 4002, "cmd.exe", "cmd.exe /c echo up& more > nul & rem MakoScorecard-0a1b2c3d")
const owner = at(403, 4003, "node.exe", `node.exe cli.mjs --root ${temp}\\MakoScorecard-0a1b2c3d-owner`)
const notes = at(404, 4004, "notepad.exe", `notepad.exe ${folder}\\${dead}.log`)
assert.deepEqual(pids(lingering([codex, shell, tunnelShell, owner, notes], dead)), [400, 401, 404], "what names its folder, or its log")

// Its cleanup: stopped, and its runner given 30 s to go; a device whose runner stays is ended by its own processes and
// its runner given 30 s more; nothing is removed unless both are certain; what outlived it keeps its folder, named and
// never ended; then its task, runner, log and folder, which --keep keeps.
// Once it's gone, what's there names nothing of it.
const others = [at(500, 5000, "explorer.exe", "C:\\WINDOWS\\explorer.exe", "C:\\WINDOWS\\explorer.exe")]
const files = { task: dead, runner: deviceRunner, log: `${folder}\\${dead}.log`, home: deviceHome }
const removedAll = `remove ${dead} ${deviceRunner} ${files.log} ${deviceHome}`
const removedButHome = `remove ${dead} ${deviceRunner} ${files.log}`
const cleanUp = async ({ runnerGoesAt = 0, lists = [listing(others)], keep = false, made = true }: { runnerGoesAt?: number; lists?: (RemoteProcesses | Error)[]; keep?: boolean; made?: boolean }) => {
  let clock = 0
  const steps: string[] = []
  const said: string[] = []
  await cleanUpDevice({
    ...files, keep, deviceArgs,
    stop: made ? async () => void steps.push("stop") : undefined,
    afterStop: async (ended) => void steps.push(`after stop, ${ended ? "ended" : "running"}`),
    has: async (path) => path === deviceRunner && clock < runnerGoesAt,
    list: async () => {
      const next = lists.length > 1 ? lists.shift() : lists[0]
      if (!next || next instanceof Error) throw next ?? new Error("never listed")
      return next
    },
    end: async (targets) => void steps.push(`end ${targets.map((target) => target.pid).join(" ")}`),
    remove: async (what) => (steps.push(`remove ${[...what.tasks, ...what.paths].join(" ")}`), []),
    leftBehind: (what) => void said.push(what),
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
  })
  return { steps, said }
}
assert.deepEqual(await cleanUp({ runnerGoesAt: 4_000 }), { steps: ["stop", "after stop, ended", removedAll], said: [] }, "a device that ended when stopped")
assert.deepEqual(await cleanUp({ runnerGoesAt: 29_000 }), { steps: ["stop", "after stop, ended", removedAll], said: [] }, "its runner has 30 s to go")
assert.deepEqual((await cleanUp({ keep: true })).steps, ["stop", "after stop, ended", removedButHome], "kept")
assert.deepEqual((await cleanUp({ made: false })).steps, ["after stop, ended", removedAll], "one never made has nothing to stop")
const stillRunning = `${dead}'s device was still running; ending its processes`
assert.deepEqual(await cleanUp({ runnerGoesAt: 40_000, lists: [listing(processes), listing(others)] }),
  { steps: ["stop", "after stop, running", "end 102 103 206", removedAll], said: [stillRunning] }, "a device still running past 30 s is ended, and its runner then goes")
assert.deepEqual(await cleanUp({ runnerGoesAt: Infinity, lists: [listing(processes), { known: false, processes: [] }] }),
  { steps: ["stop", "after stop, running", "end 102 103 206"], said: [stillRunning, `${dead}'s device may still be running (its processes couldn't be listed once ended), so its task, runner, log and folder stay`] }, "nothing is removed unless its end is certain")
assert.deepEqual(await cleanUp({ runnerGoesAt: Infinity, lists: [listing(others)] }),
  { steps: ["stop", "after stop, running"], said: [stillRunning, `${dead}'s device may still be running (none of its processes was recognised, and its runner is still there), so its task, runner, log and folder stay`] }, "none recognised while its runner stays is no proof it ended")
assert.deepEqual(await cleanUp({ runnerGoesAt: Infinity, lists: [listing(processes), listing(others)] }),
  { steps: ["stop", "after stop, running", "end 102 103 206"], said: [stillRunning, `${dead}'s device may still be running (node.exe 102, node.exe 103, Node.EXE 206 ended, but its runner is still there), so its task, runner, log and folder stay`] }, "nor its node processes ended while its runner stays")
// What its host started that outlived it: given 10 s while its host's job closes, then named and its folder kept.
assert.deepEqual(await cleanUp({ lists: [listing([...others, codex])] }),
  { steps: ["stop", "after stop, ended", removedButHome], said: [`codex.exe 400 outlived ${dead}'s device and still name its folder, so ${deviceHome} stays; never ended here`] }, "what outlived it keeps its folder")
assert.deepEqual(await cleanUp({ lists: [listing([...others, codex]), listing([...others, codex]), listing(others)] }),
  { steps: ["stop", "after stop, ended", removedAll], said: [] }, "what ends within its time doesn't")
assert.deepEqual(await cleanUp({ lists: [new Error("listing processes on the remote computer: 255 Connection closed")] }),
  { steps: ["stop", "after stop, ended", removedButHome], said: [`what ${dead}'s device started couldn't be listed, so its folder ${deviceHome} stays`] }, "as when that can't be told")

// A port an ssh session holds there that runs no scorecard tunnel (a killed driver's -N tunnel) is said, once a session,
// with each of its ports; a live tunnel's (its command names its run) isn't, nor anything when none is held.
assert.deepEqual(strayListeners(runs({})), [], "nothing held")
assert.deepEqual(strayListeners(runs({ listeners: [{ port: 48123, pid: 700, run: "0a1b2c3d" }] })), [], "a live tunnel's port")
assert.deepEqual(
  strayListeners(runs({ listeners: [{ port: 50001, pid: 700, run: "" }, { port: 50001, pid: 700, run: "" }, { port: 46002, pid: 700, run: "" }, { port: 50003, pid: 701, run: "" }, { port: 48123, pid: 702, run: "0a1b2c3d" }] })),
  [
    "ssh session 700 holds ports 50001, 46002 on the remote computer and runs no scorecard tunnel: a stale tunnel's, left by a killed driver whose tunnel ran no command, or someone's own",
    "ssh session 701 holds port 50003 on the remote computer and runs no scorecard tunnel: a stale tunnel's, left by a killed driver whose tunnel ran no command, or someone's own",
  ],
  "each stale session, its ports once each (127.0.0.1 and ::1 are one port)",
)
assert.deepEqual(strayListeners(runs({ listenersKnown: false })), ["its listening ports couldn't be listed, so a port a stale tunnel holds there can't be told"], "a listing that failed is said")

// A tunnel's port there that another process listens on too is taken, and says so; one of its own, or one that can't be
// told, isn't.
assert.equal(portShared(48123, { known: true, owners: [700] }), undefined, "its own")
assert.equal(portShared(48123, { known: false, owners: [] }), undefined, "can't be told")
assert.equal(portShared(48123, { known: true, owners: [700, 912] }), "port 48123 on the remote computer is taken: processes 700, 912 all listen on it")

console.log("scorecard sweep: only an ended run's own task, runner, log and folder go; another tool's, or a live run's, stay; a device is ended by its own node processes only, and nothing of it removed unless that's certain")
