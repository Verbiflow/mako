import assert from "node:assert/strict"
import * as childProcess from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  guardShellFolder,
  movedShellCommand,
  noteOnce,
  shellCommandIndex,
} from "@mako/host/harnesses/cursor/sdk/shell-folder"
import { routeShellCall } from "@mako/host/contracts/native-calls"
import { Writable } from "node:stream"

// The shapes SDK 1.0.31 starts its shell tool with; anything else is not one.
assert.equal(shellCommandIndex("/bin/zsh", ["-c", "wrapper", "--", "ls"]), 3)
assert.equal(shellCommandIndex("/bin/bash", ["-O", "extglob", "-c", "wrapper", "--", "ls"]), 5)
assert.equal(shellCommandIndex("/opt/sandbox-helper", ["--policy", "{}", "--", "/bin/zsh", "-c", "wrapper", "--", "ls"]), 7)
assert.equal(shellCommandIndex("/bin/sh", ["-lc", "hook.sh SessionStart"]), undefined, "a hook is not the shell tool")
assert.equal(shellCommandIndex("/usr/bin/git", ["log", "--", "path"]), undefined, "a path after -- is not a command")
assert.equal(shellCommandIndex("/bin/zsh", ["script.zsh", "--", "arg"]), undefined, "a script without -c is not the shell tool")

const root = mkdtempSync(join(tmpdir(), "mako-shell-folder-"))
const workspace = join(root, "it's the workspace")
const gone = join(root, "deleted")
mkdirSync(workspace)
const warnings: string[] = []
const routed: string[] = []
guardShellFolder(() => workspace, (message) => warnings.push(message), (command, cwd) => {
  routed.push(`${cwd}: ${command}`)
  const thread = { folder: workspace, recipe: { kind: "ready" as const, processes: ["web"] } }
  return routeShellCall(thread, { command, cwd })
})

function run(command: string, args: string[], cwd: string) {
  // The namespace the SDK imports sees the guard, not only `require`.
  const child = childProcess.spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
  let stdout = ""
  let stderr = ""
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString() })
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString() })
  return new Promise<{ code: number | null; stdout: string; stderr: string; error?: NodeJS.ErrnoException }>((resolve) => {
    child.once("error", (error: NodeJS.ErrnoException) => resolve({ code: null, stdout, stderr, error }))
    child.once("close", (code) => resolve({ code, stdout, stderr }))
  })
}

try {
  const wrapper = 'builtin eval "$1"; code=$?; builtin printf "pwd=%s\\n" "$(builtin pwd)"; builtin exit $code'
  // The shapes the SDK starts, each where its shell is installed: Linux runners have bash and not always zsh.
  const shells = ([
    ["/bin/zsh", ["-c", wrapper, "--"]],
    ["/bin/bash", ["-O", "extglob", "-c", wrapper, "--"]],
  ] as const).filter(([shell]) => existsSync(shell))
  const anyShell = shells[0]![0]
  for (const [shell, args] of shells) {
    const moved = await run(shell, [...args, "echo SHOULD-NOT-RUN"], gone)
    assert.equal(moved.error, undefined, `${shell}: a deleted folder no longer fails the spawn`)
    assert.ok(!moved.stdout.includes("SHOULD-NOT-RUN"), `${shell}: the command does not run somewhere the agent did not choose`)
    assert.match(moved.stderr, /was deleted, so this command did not run/)
    assert.ok(moved.stderr.includes(gone) && moved.stderr.includes(workspace), `${shell}: the notice names both folders`)
    assert.equal(moved.code, 1, `${shell}: the call fails, so the agent runs it again`)
    const recorded = /pwd=(.*)\n/.exec(moved.stdout)?.[1]
    assert.ok(recorded !== undefined && realpathSync(recorded) === realpathSync(workspace), `${shell}: the wrapper records the workspace for the next command`)
    const kept = await run(shell, [...args, "echo ran-here"], workspace)
    assert.ok(kept.stdout.includes("ran-here"), `${shell}: a shell in an existing folder is untouched`)
  }
  assert.equal(warnings.length, shells.length)
  const other = await run(process.execPath, ["-e", "0"], gone)
  assert.equal(other.error?.code, "ENOENT", "other processes fail as they would")
  assert.equal(warnings.length, shells.length)

  // Routing: a deny runs its notice instead of the command and fails; a warn prints its note and runs the command.
  for (const [shell, args] of shells) {
    const denied = await run(shell, [...args, "echo SHOULD-NOT-RUN && gh pr merge --squash"], workspace)
    assert.ok(!denied.stdout.includes("SHOULD-NOT-RUN"), `${shell}: nothing on a denied line runs`)
    assert.match(denied.stderr, /Call pull_request_merge instead/, `${shell}: the agent reads the redirect`)
    assert.equal(denied.code, 1, `${shell}: a denied command fails`)
    const warned = await run(shell, [...args, "lsof -i :1 ; echo it-ran"], workspace)
    assert.ok(warned.stdout.includes("it-ran"), `${shell}: a warned command runs`)
    // Said once per agent: the first shell hears the note, the rest run the same command without it.
    if (shell === shells[0]?.[0]) assert.match(warned.stderr, /Call `port_holder\(\{"port":1\}\)` instead: it names who holds the port/, `${shell}: and the agent reads the note, naming the call to make`)
    else assert.doesNotMatch(warned.stderr, /port_holder/, `${shell}: a note it heard isn't said again`)
    const plain = await run(shell, [...args, "echo plain"], workspace)
    assert.ok(plain.stdout.includes("plain") && !plain.stderr.trim(), `${shell}: an ordinary command is untouched`)
  }
  assert.ok(routed.every((line) => line.startsWith(`${workspace}: `)), "the route reads the shell's folder")

  // SDK 1.2.0's shape: the command arrives on descriptor 5, ended by a NUL, in one `end` after the shell starts.
  const piped = async (text: string, wrapped = false) => {
    const script = `IFS= builtin read -r -d '' __cursor_command <&5 2>/dev/null || builtin exit 126; exec 5<&-; builtin eval "$__cursor_command"`
    const args = ["-c", script, "--"]
    const child = childProcess.spawn(wrapped ? "/usr/bin/env" : anyShell, wrapped ? ["--", anyShell, ...args] : args, { cwd: workspace, stdio: ["ignore", "pipe", "pipe", "ignore", "ignore", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString() })
    const pipe = child.stdio.at(5)
    assert.ok(pipe instanceof Writable)
    pipe.end(`${text}\0`)
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve))
    return { code, stdout, stderr }
  }
  const wrapped = await piped("false && sleep 120", true)
  assert.match(wrapped.stderr, /wait/)
  assert.equal(wrapped.code, 1)
  const pipedDenied = await piped("echo SHOULD-NOT-RUN && gh pr merge --squash")
  assert.ok(!pipedDenied.stdout.includes("SHOULD-NOT-RUN"), "a piped command routing denies doesn't run")
  assert.match(pipedDenied.stderr, /Call pull_request_merge instead/)
  assert.equal(pipedDenied.code, 1)
  // Its rule's note was said above, so the piped command only runs; a rule not yet heard is said here.
  const pipedWarned = await piped("lsof -i :2 ; echo it-ran")
  assert.ok(pipedWarned.stdout.includes("it-ran") && !/port_holder/.test(pipedWarned.stderr), "a piped command whose rule's note was heard runs without it")
  const pipedNoted = await piped("gh run list >/dev/null 2>&1 ; echo it-ran")
  assert.ok(pipedNoted.stdout.includes("it-ran") && /pull_request_status/.test(pipedNoted.stderr), "a piped command routing warns of runs after its note")
  const pipedPlain = await piped("echo plain-piped")
  assert.ok(pipedPlain.stdout.includes("plain-piped") && !pipedPlain.stderr.trim(), "an ordinary piped command is untouched")

  const quoted = await run(anyShell, ["-c", movedShellCommand("/tmp/it's gone", "/tmp/now")], root)
  assert.match(quoted.stderr, /\/tmp\/it's gone was deleted/, "a quote in a folder name cannot break the notice")
} finally {
  rmSync(root, { recursive: true, force: true })
}
{
  // A note is said once per agent; a refusal every time.
  const once = noteOnce((command) => command.startsWith("warn") ? { kind: "warn", message: "use the tool" } : command.startsWith("deny") ? { kind: "deny", message: "no" } : { kind: "allow" })
  assert.equal(once("warn a", "/")?.kind, "warn")
  assert.equal(once("warn b", "/")?.kind, "allow", "the same note isn't said again")
  assert.equal(once("deny a", "/")?.kind, "deny")
  assert.equal(once("deny a", "/")?.kind, "deny", "a refusal stands every time")
}
console.log("Cursor shell folder: a shell whose folder was deleted refuses its command, names both folders and moves to the workspace; a routed command is refused or noted; other spawns are untouched")
