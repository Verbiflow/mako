import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { boundedCommand, SSH_OPTIONS, tunnelArgs } from "./lib/scorecard-command.ts"

// How the scorecard (scripts/scorecard-sync.ts) runs a command on another computer: its answer whole, and never longer
// than its deadline, nor at the cost of the scorecard itself.
const node = (code: string) => ["-e", code]

// A character split between two chunks comes through whole, and what was said on stdin reaches the command.
assert.equal(await boundedCommand(process.execPath, node("process.stdout.write(Buffer.from([0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9])), 50)"), { what: "split", input: "", withinMs: 5_000 }), "é", "one UTF-8 stream")
assert.equal(await boundedCommand(process.execPath, node("process.stdin.pipe(process.stdout)"), { what: "echo", input: "carried", withinMs: 5_000 }), "carried", "its input")

// A byte-order mark PowerShell may put first isn't part of the answer.
assert.equal(await boundedCommand(process.execPath, node("process.stdout.write('\\uFEFF{}')"), { what: "marked", input: "", withinMs: 5_000 }), "{}", "no byte-order mark")
// The answer is all of what was said, even what's said after the command itself has exited (by what it started).
assert.equal(await boundedCommand(process.execPath, node("require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => process.stdout.write(\\'late\\'), 300)'], { stdio: ['ignore', 'inherit', 'inherit'] }).unref(); process.stdout.write('early ')"), { what: "late", input: "", withinMs: 5_000 }), "early late", "all of its output")

// A command that hangs is ended at its deadline, and said to have: it, and what it started (as a ProxyCommand would be),
// are gone, its whole process group.
const started = Date.now()
// Known by a mark of this run's own in its command and its child's, so the check finds them and nothing else.
const mark = `hanging-${randomUUID()}`
const hanging = `/* ${mark} */ require("node:child_process").spawn(process.execPath, ["-e", "/* ${mark} */ setTimeout(() => {}, 5_000)"], { stdio: "ignore" }); setTimeout(() => {}, 5_000)`
await assert.rejects(boundedCommand(process.execPath, node(hanging), { what: "hanging", input: "", withinMs: 500 }), /^Error: hanging didn't answer in 0.5 s$/)
assert.ok(Date.now() - started < 2_000, "at its deadline")
await new Promise((resolve) => setTimeout(resolve, 200))
assert.equal(spawnSync("pgrep", ["-f", mark], { encoding: "utf8" }).stdout.trim(), "", "and its processes are gone")

// Each ssh session its own connection, never through a master shared with the person's own sessions, and never asking.
for (const option of ["BatchMode=yes", "ControlMaster=no", "ControlPath=none", "ServerAliveInterval=5"])
  assert.equal(SSH_OPTIONS[SSH_OPTIONS.indexOf(option) - 1], "-o", `ssh is given ${option}`)

// A program that can't be started fails at once, and its deadline then signals nothing: with no process of its own, it
// would signal group 0, this process's own. Run in a process group of its own, so a mistake ends only that.
const child = spawn(process.execPath, ["--import", "tsx", "-e", `
  import { boundedCommand } from "./scripts/lib/scorecard-command.ts"
  await boundedCommand("./no-such-scorecard-program", [], { what: "missing", input: "", withinMs: 100 }).catch((error) => console.log(error.message))
  await new Promise((resolve) => setTimeout(resolve, 400))
  console.log("still here")
`], { stdio: ["ignore", "pipe", "pipe"], detached: true })
let said = ""
child.stdout.setEncoding("utf8").on("data", (chunk: string) => void (said += chunk))
child.stderr.setEncoding("utf8").on("data", (chunk: string) => void (said += chunk))
const survivor = await new Promise<{ signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve) => child.once("close", (_code, signal) => resolve({ signal, stdout: said, stderr: "" })))
assert.equal(survivor.signal, null, `a program that can't be started never ends the scorecard (${survivor.signal})`)
assert.match(survivor.stdout, /^missing: spawn \.\/no-such-scorecard-program ENOENT\nstill here\n$/, survivor.stdout + survivor.stderr)

// A tunnel's ssh ends when a forward fails, rather than going on with only some of them; its host comes last.
assert.deepEqual(tunnelArgs(["-L", "47001:127.0.0.1:47001", "-R", "48001:127.0.0.1:48001"], "pc.example.com"), [...SSH_OPTIONS, "-o", "ExitOnForwardFailure=yes", "-L", "47001:127.0.0.1:47001", "-R", "48001:127.0.0.1:48001", "pc.example.com"])

console.log("scorecard command: its answer whole, ended at its deadline, and a program that can't start ends nothing")
