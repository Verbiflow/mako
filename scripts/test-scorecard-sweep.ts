import assert from "node:assert/strict"
import { PortTaken } from "./lib/scorecard-command.ts"
import { cleanUpDevice, commandLine, deviceCommand, deviceRoots, drawPort, END_PROCESSES, endDevice, endProcessesInput, forwardPort, LIST_RUNS, lingering, listProcessesHere, outlasting, portShared, runnerScript, shellProblem, START_SKEW_US, strayListeners, sweep, type RemoteProcess, type RemoteProcesses, type RemoteRuns } from "./lib/scorecard-sweep.ts"

// What the scorecard's sweep takes on a remote Windows computer (scripts/scorecard-sync.ts): only what a scorecard
// run provably made and ended without its cleanup, never another tool's task or file, nor a live run's.
const folder = "C:\\work"
const temp = "C:\\Users\\someone\\AppData\\Local\\Temp"
const runner = (name: string, run: string, home = `${temp}\\${name}`) =>
  runnerScript({ dir: "C:\\work\\mako", args: ["--tsconfig", "tsconfig.scripts.json", "scripts/scorecard-sync.ts", "--role", "device", "--listen", "47001", "--run", run, "--root", home], log: `${folder}\\${name}.log`, home })
const task = (name: string, { state = "Ready", lastResult = 0, execute = "conhost.exe", runnerAt = `${folder}\\${name}.cmd`, path = "\\" } = {}) =>
  ({ name, path, state, execute, arguments: `--headless "${runnerAt}"`, lastResult })
const runs = (more: Partial<RemoteRuns>): RemoteRuns => ({ folder, temp, liveKnown: true, live: [], tasks: [], files: [], listenersKnown: true, ports: [], listeners: [], shell: "", ...more })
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
// Read line by line in UTF-8; it deletes its log only when its device says its driver went (3), never on a failure. It
// never removes its device's folder, which only goes once nothing names it: it only names it, for a later sweep.
const odd = "C:\\My Dir\\100% done"
const written = runnerScript({ dir: "C:\\My Dir\\mako", args: ["--run", "0a1b2c3d", "--root", odd], log: "C:\\My Dir\\x.log", home: odd })
assert.deepEqual(written.split("\r\n"), [
  "@echo off",
  "chcp 65001 >nul",
  'cd /d "C:\\My Dir\\mako" && call node_modules\\.bin\\tsx.cmd --run 0a1b2c3d --root "C:\\My Dir\\100%% done" > "C:\\My Dir\\x.log" 2>&1',
  'if errorlevel 3 if not errorlevel 4 del "C:\\My Dir\\x.log"',
  'rem its folder is "C:\\My Dir\\100%% done"',
  '(goto) 2>nul & del "%~f0"',
  "",
], "the runner, its paths quoted and its % doubled")
assert.doesNotMatch(written, /rmdir|rd |del .*100/i, "the runner removes no folder")
assert.doesNotMatch(runnerScript({ dir: "C:\\work\\mako", args: [], log: "C:\\work\\x.log", home: undefined }), /its folder/, "nor names one that's kept")
// A runner an older scorecard wrote names its folder in the line that removed it, which the sweep still reads.
assert.equal(sweep(runs({ files: [{ name: `${dead}.cmd`, text: runner(dead, "0a1b2c3d").replace(/^rem its folder is (.*)$/m, "rmdir /s /q $1 2>nul") }] })).paths.at(-1), `${temp}\\${dead}`, "an older runner's folder")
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
// A device killed outright, its driver gone too: its log, which its runner kept, names its folder, which goes once the
// run is over (nothing naming it is left: `live`), only where a run's folder goes, and never one that was kept.
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.log`, text: `its folder is ${temp}\\${dead}\r\nstarting\r\n` }] })), { tasks: [], paths: [`${folder}\\${dead}.log`, `${temp}\\${dead}`] }, "the folder a lone log names")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.log`, text: `its folder is ${temp}\\${dead} (kept)\r\n` }] })).paths, [`${folder}\\${dead}.log`], "but not one kept")
assert.deepEqual(sweep(runs({ files: [{ name: `${dead}.log`, text: `its folder is C:\\Users\\someone\\Documents\r\n` }] })).paths, [`${folder}\\${dead}.log`], "nor one that isn't the run's own")
assert.deepEqual(sweep(runs({ live: ["0a1b2c3d"], files: [{ name: `${dead}.log`, text: `its folder is ${temp}\\${dead}\r\n` }] })), nothing, "nor while anything names it")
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
const cleanUp = async ({ runnerGoesAt = 0, lists = [listing(others)], keep = false, made = true, lookingFails = false }: { runnerGoesAt?: number; lists?: (RemoteProcesses | Error)[]; keep?: boolean; made?: boolean; lookingFails?: boolean }) => {
  let clock = 0
  const steps: string[] = []
  const said: string[] = []
  await cleanUpDevice({
    ...files, keep, deviceArgs,
    stop: made ? async () => void steps.push("stop") : undefined,
    afterStop: async (ended) => void steps.push(`after stop, ${ended ? "ended" : "running"}`),
    has: async (path) => {
      if (lookingFails) throw new Error("looking on the remote computer: 255 Connection closed")
      return path === deviceRunner && clock < runnerGoesAt
    },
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

// A runner that can't be looked for (a dropped link) counts as still there: nothing is removed on it.
assert.deepEqual((await cleanUp({ lookingFails: true, lists: [listing(processes), listing(others)] })).steps, ["stop", "after stop, running", "end 102 103 206"], "a runner that can't be looked for is still there")

// The one rule every removal of a folder keeps: what still names it, but those named, given its time to end.
{
  let clock = 0
  const timing = { sleep: async (ms: number) => void (clock += ms), now: () => clock }
  const queue = (lists: RemoteProcesses[]) => async () => (lists.length > 1 ? lists.shift() : lists[0]) ?? listing([])
  assert.deepEqual(pids((await outlasting({ list: queue([listing([codex, owner])]), mark: deviceHome, besides: [], ...timing })) ?? []), [400], "what names it")
  assert.deepEqual(await outlasting({ list: queue([listing([codex])]), mark: deviceHome, besides: [400], ...timing }), [], "but the device itself and its parent")
  clock = 0
  assert.deepEqual(await outlasting({ list: queue([listing([codex]), listing([codex]), listing([])]), mark: deviceHome, ...timing }), [], "given its time")
  assert.equal(clock, 2_000, "a second apart")
  assert.equal(await outlasting({ list: queue([{ known: false, processes: [] }]), mark: deviceHome, ...timing }), undefined, "or nothing to go on")
}
// And this computer's processes are read as they are (here, through ps).
{
  const mark = `scorecard-listing-${process.pid}-${Date.now()}`
  const { spawn } = await import("node:child_process")
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10_000)", mark], { stdio: "ignore" })
  await new Promise((resolve) => setTimeout(resolve, 300))
  const here = await listProcessesHere()
  child.kill()
  assert.ok(here.known && here.processes.some((each) => each.pid === child.pid && each.line.includes(mark)), "a process here, by its command line")
}

// A port the run has the remote computer listen on: drawn away from what listens there, the tunnel's alone once up,
// another drawn for one taken or shared, its ssh ended, three times at most; anything else fails as what it is.
{
  type Fake = { up: Promise<void>; child: { kill: () => boolean } }
  const run = async (outcomes: (string | Error)[], { taken = new Set<number>(), owners = (_port: number): { known: boolean; owners: number[] } => ({ known: true, owners: [1] }), span = 10, attempts = 3 } = {}) => {
    const opened: number[] = []
    const killed: number[] = []
    const said: string[] = []
    let draw = 0
    const result = await forwardPort<Fake>({
      taken, range: { from: 48_000, span }, attempts, say: (line) => void said.push(line),
      random: () => [0.95, 0.05, 0.5, 0.25][draw++ % 4] ?? 0,
      owners: async (port) => owners(port),
      open: (port) => {
        opened.push(port)
        const outcome = outcomes.shift() ?? "up"
        return { up: outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(), child: { kill: () => (killed.push(port), true) } }
      },
    }).then(({ port }) => port, (error: Error) => error)
    return { result, opened, killed, said, taken }
  }
  const takenThere = (port: number) => new PortTaken(`the tunnel ended (255): port ${port} on the remote computer is taken, before it was up`)
  assert.deepEqual(await run(["up"]), { result: 48_009, opened: [48_009], killed: [], said: [], taken: new Set([48_009]) }, "one drawn, up, its own")
  const busy = new Set([48_009, 48_000])
  assert.deepEqual((await run(["up"], { taken: busy })).opened, [48_008], "never one something listens on there")
  const twice = await run([takenThere(48_009), "up"])
  assert.deepEqual([twice.result, twice.opened, twice.killed], [48_000, [48_009, 48_000], [48_009]], "a taken port given up, its ssh ended, for another")
  assert.deepEqual(twice.said, ["the tunnel ended (255): port 48009 on the remote computer is taken, before it was up; trying another port there"])
  assert.deepEqual([...twice.taken], [48_009, 48_000], "and neither drawn again")
  const shared = await run(["up", "up"], { owners: (port) => ({ known: true, owners: port === 48_009 ? [700, 912] : [700] }) })
  assert.deepEqual([shared.result, shared.killed], [48_000, [48_009]], "a port another process listens on too is given up")
  const always = await run([takenThere(1), takenThere(2), takenThere(3), "up"])
  assert.ok(always.result instanceof PortTaken && always.opened.length === 3 && always.killed.length === 3, `three tries at most (${String(always.result)})`)
  const refused = await run([new Error("the tunnel ended (255): Permission denied (publickey)")])
  assert.deepEqual([String(refused.result), refused.opened.length, refused.killed, refused.said], ["Error: the tunnel ended (255): Permission denied (publickey)", 1, [48_009], []], "anything else fails at once, as what it is")
  const unknown = await run(["up"], { owners: () => ({ known: false, owners: [] }) })
  assert.deepEqual([unknown.result, unknown.said], [48_009, ["couldn't tell whether anything else listens on port 48009 on the remote computer; using it"]], "one whose listeners can't be told is said to be")
  const full = await run(["up"], { taken: new Set(Array.from({ length: 10 }, (_, at) => 48_000 + at)) })
  assert.deepEqual([String(full.result), full.opened], ["Error: no port from 48000 to 48009 is free on the remote computer", []], "and none drawn when none is free")
  assert.equal(drawPort(new Set([47_001]), { from: 47_000, span: 2 }, () => 0.9), 47_000, "a device's port is drawn the same way")
}

// The tunnels' command is cmd.exe's, which the remote computer's ssh server has to run.
assert.equal(shellProblem(""), undefined, "OpenSSH's default")
assert.equal(shellProblem("C:\\Windows\\System32\\cmd.exe"), undefined, "cmd.exe named")
assert.equal(shellProblem("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"), "the remote computer's ssh server runs commands in C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe (OpenSSH's DefaultShell), and the scorecard's tunnels need cmd.exe, its default")
assert.ok(shellProblem("C:\\Program Files\\PowerShell\\7\\pwsh.exe"), "nor pwsh")

// What the PowerShell scripts hold that only Windows runs: the skew they end a process within, which the driver gives
// them; listeners counted only on loopback and not the ssh service's own.
assert.deepEqual(endProcessesInput([{ pid: 1, created: 2 }]), { targets: [{ pid: 1, created: 2 }], skew: START_SKEW_US })
assert.match(END_PROCESSES, /if \(\[Math\]::Abs\(\[int64\]\$\(.*\) - \[int64\]\$target\.created\) -le \[int64\]\$v\.skew\) \{ \$process\.Kill\(\)/, "ended only within its skew")
assert.match(LIST_RUNS, /-notlike 'sshd\*' -or @\('127\.0\.0\.1', '::1'\) -notcontains \[string\]\$socket\.LocalAddress\) \{ continue \}/, "listeners on loopback, of ssh")
assert.match(LIST_RUNS, /ParentProcessId\]\.Name -eq 'services\.exe'\) \{ continue \}/, "not the ssh service's own")

console.log("scorecard sweep: only an ended run's own task, runner, log and folder go; another tool's, or a live run's, stay; a device is ended by its own node processes only, and nothing of it removed unless that's certain")
