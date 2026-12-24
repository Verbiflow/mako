import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { boundedCommand } from "./lib/scorecard-command.ts"

// How the scorecard (scripts/scorecard-sync.ts) runs a command on another computer: its answer whole, and never longer
// than its deadline, nor at the cost of the scorecard itself.
const node = (code: string) => ["-e", code]

// A character split between two chunks comes through whole, and what was said on stdin reaches the command.
assert.equal(await boundedCommand(process.execPath, node("process.stdout.write(Buffer.from([0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9])), 50)"), { what: "split", input: "", withinMs: 5_000 }), "é", "one UTF-8 stream")
assert.equal(await boundedCommand(process.execPath, node("process.stdin.pipe(process.stdout)"), { what: "echo", input: "carried", withinMs: 5_000 }), "carried", "its input")

// A command that hangs is ended at its deadline, and said to have.
const started = Date.now()
await assert.rejects(boundedCommand(process.execPath, node("setTimeout(() => {}, 5_000)"), { what: "hanging", input: "", withinMs: 200 }), /^Error: hanging didn't answer in 0.2 s$/)
assert.ok(Date.now() - started < 2_000, "at its deadline")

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

console.log("scorecard command: its answer whole, ended at its deadline, and a program that can't start ends nothing")
