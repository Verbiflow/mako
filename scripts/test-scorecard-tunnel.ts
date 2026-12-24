import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openTunnel, PortTaken } from "./lib/scorecard-command.ts"

// The scorecard's tunnels to another computer (scripts/scorecard-sync.ts) end with the driver that opened them, even
// one SIGKILLed, which runs no cleanup: a tunnel left behind holds its session and its listeners there, and a later
// run's port can land on one of them.
const folder = mkdtempSync(join(tmpdir(), "scorecard-tunnel-"))
const started: number[] = []
const held: number[] = []
const gone = (pid: number) => {
  try {
    process.kill(pid, 0)
  } catch {
    return true
  }
  // Exited, and not yet reaped by the process that adopted it.
  return spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim().startsWith("Z")
}
const goneWithin = async (pid: number, withinMs: number) => {
  for (const deadline = Date.now() + withinMs; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 100))) if (gone(pid)) return true
  return gone(pid)
}
try {
  // ssh, with cmd.exe running its command there: a forward to a port that's taken there ends it as ExitOnForwardFailure
  // does; `-N` runs no command and never ends by itself; a host that never answers never says anything. Otherwise its
  // command runs as cmd.exe runs these words of one, each of its `&`-joined commands in turn: `echo` says its words,
  // `more` reads its input to its end (none from `< nul`), `type nul` reads nothing, `rem` ends the line there, and cmd
  // goes on past one it doesn't know. Anything else cmd does isn't here; the command's exact words are asserted below.
  const ssh = join(folder, "ssh.mjs")
  writeFileSync(ssh, `const args = process.argv.slice(2)
const remote = args[args.indexOf("-R") + 1] ?? ""
if (args.includes("-R") && remote.startsWith("48123:")) {
  process.stderr.write("Error: remote port forwarding failed for listen port 48123\\n")
  process.exit(255)
}
if (args.includes("-N") || args.includes("silent.example.com")) setInterval(() => undefined, 60_000)
else {
  for (const command of args.at(-1).split("&").map((each) => each.trim())) {
    const [verb = "", ...words] = command.split(/\\s+/)
    if (/^rem$/i.test(verb)) break
    if (/^echo$/i.test(verb)) process.stdout.write(words.join(" ") + "\\r\\n")
    else if (/^more$/i.test(verb)) {
      if (!words.includes("<")) await new Promise((resolve) => process.stdin.on("data", () => undefined).once("end", resolve))
    } else if (!/^type$/i.test(verb)) process.stderr.write("'" + verb + "' is not recognized as an internal or external command\\r\\n")
  }
  process.exit(0)
}
`)
  // A pipe (a FIFO) held open here for as long as the test runs, whatever becomes of the processes reading it.
  const fifo = join(folder, "input")
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0, "mkfifo")
  const input = openSync(fifo, "r+")
  held.push(input)
  /**
   * A driver stand-in that opens a tunnel as `opening` does, says its ssh's pid, and waits to be killed. Its own input is
   * held open here, so a tunnel that took its driver's input rather than a pipe of its own would outlive it, as one
   * started from a terminal would.
   */
  const driver = (opening: string) => {
    const child = spawn(process.execPath, ["--import", "tsx", "-e", `
      import { spawn } from "node:child_process"
      import { openTunnel } from "./scripts/lib/scorecard-command.ts"
      const ssh = [${JSON.stringify(ssh)}, "-o", "ExitOnForwardFailure=yes", "-L", "47001:127.0.0.1:47001", "-R", "48001:127.0.0.1:48001", "example.com"]
      ${opening}
      setInterval(() => undefined, 60_000)
    `], { stdio: [input, "pipe", "inherit"] })
    // Ended once the test is, whatever it found.
    if (child.pid) started.push(child.pid)
    const { stdout } = child
    assert.ok(stdout, "the stand-in's output is a pipe")
    const pid = new Promise<number>((resolve, reject) => {
      let said = ""
      stdout.setEncoding("utf8").on("data", (chunk: string) => {
        const match = /^(\d+)$/m.exec((said += chunk))
        if (match) resolve(Number(match[1]))
      })
      child.once("close", (code) => reject(new Error(`the stand-in ended (${code}) before its tunnel was up: ${said}`)))
    })
    return { child, pid }
  }

  // The tunnel as the scorecard opens it: its driver SIGKILLed, its ssh goes within seconds.
  const opened = driver(`const tunnel = openTunnel(process.execPath, ssh, { run: "0a1b2c3d", what: "the tunnel" }); await tunnel.up; console.log(tunnel.child.pid)`)
  const tunnelPid = await opened.pid
  started.push(tunnelPid)
  assert.ok(!gone(tunnelPid), "its ssh is running while its driver is")
  assert.equal(spawnSync("ps", ["-o", "pgid=", "-p", String(tunnelPid)], { encoding: "utf8" }).stdout.trim(), String(tunnelPid), "in a group of its own, which a Ctrl-C at the terminal doesn't reach")
  opened.child.kill("SIGKILL")
  assert.ok(await goneWithin(tunnelPid, 5_000), "its ssh ends with its driver, SIGKILLed")

  // The tunnel it replaces, `-N` with no input: the same SIGKILL leaves its ssh running, which is what the check above
  // tells apart.
  const unwatched = driver(`console.log(spawn(process.execPath, [ssh[0], "-N", ...ssh.slice(1)], { stdio: "ignore", detached: true }).pid)`)
  const unwatchedPid = await unwatched.pid
  started.push(unwatchedPid)
  unwatched.child.kill("SIGKILL")
  assert.ok(!(await goneWithin(unwatchedPid, 1_500)), "a -N tunnel outlives its driver")

  // A forward whose port is taken there fails before it's up, and says which port, not what it later breaks.
  const taken = openTunnel(process.execPath, [ssh, "-o", "ExitOnForwardFailure=yes", "-R", "48123:127.0.0.1:48001", "example.com"], { run: "0a1b2c3d", what: "the tunnel -R 48123" })
  await assert.rejects(taken.up, (error) => error instanceof PortTaken && error.message === "the tunnel -R 48123 ended (255): port 48123 on the remote computer is taken, or its ssh server refuses to listen there, before it was up")
  assert.equal(await taken.ended, "the tunnel -R 48123 ended (255): port 48123 on the remote computer is taken, or its ssh server refuses to listen there")

  // One never up in its time is ended, not left to hold whatever it did set up.
  const silent = openTunnel(process.execPath, [ssh, "silent.example.com"], { run: "0a1b2c3d", what: "the tunnel", upWithinMs: 300 })
  if (silent.child.pid) started.push(silent.child.pid)
  await assert.rejects(silent.up, /^Error: the tunnel wasn't up in 0.3 s$/)
  assert.ok(silent.child.pid && (await goneWithin(silent.child.pid, 2_000)), "and its ssh is ended")

  // Its command names its run, for a sweep there to see the run is alive, and reads its input, which is what ends it.
  const named = openTunnel(process.execPath, [ssh, "example.com"], { run: "0a1b2c3d", what: "the tunnel" })
  await named.up
  if (named.child.pid) started.push(named.child.pid)
  assert.equal(named.child.spawnargs.at(-1), "echo up& more > nul & rem MakoScorecard-0a1b2c3d")
  assert.ok(named.child.stdin, "its input is a pipe of its own")
  named.child.stdin.end()
  const late = new Promise<string>((resolve) => setTimeout(() => resolve("still running"), 5_000).unref())
  assert.equal(await Promise.race([named.ended, late]), "the tunnel ended (0)", "its input closed, it ends")
} finally {
  for (const pid of started) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // Gone already.
    }
  }
  for (const fd of held) closeSync(fd)
  rmSync(folder, { recursive: true, force: true })
}

console.log("scorecard tunnel: ends with its driver, SIGKILLed too, and a taken port says so")
