import { shellCommand } from "@mako/host/base/shell-command"
/**
 * How the host finds and starts programs and ends their trees, on every platform it runs on, with Windows' own cases
 * where the runner is Windows: PATHEXT and any-case `Path` (`base/executable.ts`), npm `.cmd` shims run as Node on
 * their script and other batch files through ComSpec with each word intact (`base/windows-launch.ts`), and a process
 * tree ended whole (`base/process-tree.ts`).
 *
 *   npx tsx scripts/test-windows-launch.ts
 */
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { realpathSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { conptyCommand } from "@mako/host/base/conpty-command"
import { commandNames, environmentVariable, resolveExecutable } from "@mako/host/base/executable"
import { branchSince } from "@mako/host/base/checkout-since"
import { largeResumeBranch, resumeAfterAccountRemoval } from "./lib/large-resume-branch.ts"
import { HostStopping } from "@mako/host/base/host-stopping"
import { isWindowsTableProbe, windowsTableArgs } from "@mako/host/base/probe-programs"
import { windowsPowerShell } from "@mako/host/base/system-tools"
import { windowsListening } from "@mako/host/workspaces/app-probe"
import { hostCommand, hostSpawn, hostSpawnTree, ranInJob, windowsTableProbe } from "@mako/host/base/host-command"
import { isLaunchedProgram } from "@mako/host/base/process-liveness"
import { processTreeAlive, signalProcessTree } from "@mako/host/base/process-tree"
import { windowsHelper } from "@mako/host/base/windows-helper"
import { BatchLaunchError, cmdArgument, npmShimScript, windowsLaunch } from "@mako/host/base/windows-launch"
import { parseFileHolders, windowsProcessesNamed } from "@mako/host/base/windows-processes"
import { probeOpenFiles } from "@mako/host/harnesses/open-files-probe"

const windows = process.platform === "win32"
const scratch = await mkdtemp(join(tmpdir(), "mako-windows-launch-"))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// The watcher accepts only the two fixed reads, never an arbitrary command or an extra argument.
for (const table of ["processes", "listeners"] as const) {
  const args = windowsTableArgs(table)
  assert.ok(isWindowsTableProbe(windowsPowerShell(), args))
  assert.ok(!isWindowsTableProbe("powershell.exe", args))
  assert.ok(!isWindowsTableProbe(windowsPowerShell(), [...args, "extra"]))
  assert.ok(!isWindowsTableProbe(windowsPowerShell(), [...args.slice(0, -1), "other"]))
}

try {
  // A temporary install marker makes the host take the job path. The reader never runs a program.
  const installed = process.env.MAKO_HOST_EXECUTABLE
  const owner = new HostStopping()
  const reads: string[] = []
  owner.probes = {
    startedAt: async () => { throw new Error("Unexpected start time read") },
    async run(file, args, options) {
      assert.ok(isWindowsTableProbe(file, args))
      assert.equal(options.signal, owner.signal)
      assert.equal(options.timeout, 30_000)
      reads.push(args.at(-1)!)
      if (reads.length === 1) return { stdout: "1234|42\r\n1234|42\r\n", stderr: "" }
      throw new Error("Lost the reader")
    },
  }
  try {
    await writeFile(join(scratch, "mako-windows.exe"), "")
    process.env.MAKO_HOST_EXECUTABLE = join(scratch, "host.exe")
    await owner.run(async () => {
      assert.deepEqual(await windowsListening(), [{ port: 1234, pid: 42 }])
      await assert.rejects(windowsTableProbe("processes", 1024), /Lost the reader/)
      await owner.stop()
      await assert.rejects(async () => windowsTableProbe("listeners", 1024), owner.signal.reason)
      assert.deepEqual(reads, [windowsTableArgs("listeners")[3], windowsTableArgs("processes")[3]])
    })
  } finally {
    if (installed === undefined) delete process.env.MAKO_HOST_EXECUTABLE
    else process.env.MAKO_HOST_EXECUTABLE = installed
    await rm(join(scratch, "mako-windows.exe"), { force: true })
  }

  // The same executable, checkout and environment work when the paths travel over stdin.
  const repo = join(scratch, "resume branch")
  const paths = largeResumeBranch(repo, 420)
  const args = ["log", "--name-only", "-n", "10", "HEAD^..origin/main", "--", ...paths, "new 東京.txt"]
  if (windows) await assert.rejects(async () => hostCommand("git", args, { cwd: repo }), { code: "ENAMETOOLONG" })
  const [branch] = await branchSince(repo, Date.UTC(2000, 0))
  assert.equal(branch?.name, ".")
  assert.deepEqual(branch?.base?.touching.map(({ subject, files }) => ({ subject, files })), [
    { subject: "Update shared assets", files: [paths.at(-1), "new 東京.txt"] },
  ])
  console.log(`ok   Git resume with ${args.join(" ").length} characters before quoting, longest path ${paths.at(-1)!.length}`)
  await resumeAfterAccountRemoval(repo, "report")
  const failed = join(scratch, "provider failure")
  largeResumeBranch(failed, 420)
  await resumeAfterAccountRemoval(failed, "provider")
  console.log("ok   both reported and provider failures resumed on the explicitly chosen default account after its pin disappeared")

  // The names a command is looked for by.
  assert.deepEqual(commandNames("grok", { PATHEXT: ".COM;.EXE;.CMD" }, true), ["grok.com", "grok.exe", "grok.cmd"])
  assert.deepEqual(commandNames("grok.CMD", { PATHEXT: ".COM;.EXE;.CMD" }, true), ["grok.CMD"], "a command with its extension is looked for as it is")
  assert.deepEqual(commandNames("grok", {}, true), ["grok.com", "grok.exe", "grok.bat", "grok.cmd"], "PATHEXT's default")
  assert.deepEqual(commandNames("grok", { PATHEXT: ".EXE" }, false), ["grok"], "elsewhere a command is its own name")
  assert.equal(environmentVariable({ Path: "C:\\bin" }, "PATH", true), "C:\\bin", "Windows' Path in any case")
  assert.equal(environmentVariable({ Path: "C:\\bin" }, "PATH", false), undefined, "elsewhere PATH is PATH")

  // npm's shims, both shapes, and a batch file that is no shim.
  const modern = `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@xai-official\\grok\\bin\\grok.js" %*\r\n`
  const older = `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\tool\\cli.mjs" %*\r\n) ELSE (\r\n  node  "%~dp0\\..\\tool\\cli.mjs" %*\r\n)\r\n`
  const shim = "C:\\Users\\someone\\AppData\\Roaming\\npm\\grok.cmd"
  assert.equal(npmShimScript(shim, modern), "C:\\Users\\someone\\AppData\\Roaming\\npm\\node_modules\\@xai-official\\grok\\bin\\grok.js")
  assert.equal(npmShimScript(shim, older), "C:\\Users\\someone\\AppData\\Roaming\\tool\\cli.mjs")
  assert.equal(npmShimScript(shim, "@echo off\r\necho hello %*\r\n"), undefined)

  // Words for cmd.exe: quoted, metacharacters escaped once for the line and once more for the batch file's %*.
  assert.equal(cmdArgument("plain", false), '^"plain^"')
  assert.equal(cmdArgument("a b&c", false), '^"a^ b^&c^"')
  assert.equal(cmdArgument('say "hi"\\', false), '^"say^ \\^"hi\\^"\\\\^"')
  assert.equal(cmdArgument("%PATH%"), '^^^"^^^%PATH^^^%^^^"')
  const plain = windowsLaunch("C:\\tools\\grok.exe", ["a b"], {}, "node")
  assert.deepEqual(plain, { file: "C:\\tools\\grok.exe", args: ["a b"], verbatim: false }, "a program is started as it is")
  // A batch file only by its whole path, never with a word cmd.exe would end its line at, and delayed expansion off.
  assert.throws(() => windowsLaunch("grok.cmd", [], {}, "node"), BatchLaunchError, "a bare batch file is refused")
  for (const word of ["two\nlines", "carriage\rreturn", "nul\0byte"])
    assert.throws(() => windowsLaunch("C:\\tools\\grok.cmd", ["fine", word], { ComSpec: "C:\\Windows\\System32\\cmd.exe" }, "node"), BatchLaunchError, `${JSON.stringify(word)} is refused`)
  const command = '"C:\\Program Files\\tool.exe" "one & two!"'
  const shell = shellCommand(command, true)
  assert.equal(shell.windowsVerbatimArguments, true)
  assert.deepEqual(shell.args, ["/d", "/v:off", "/s", "/c", `"${command}"`])
  const batch = windowsLaunch("C:\\tools\\grok.cmd", ["a"], { ComSpec: "cmd.exe" }, "node")
  assert.deepEqual(batch.args.slice(0, 4), ["/d", "/v:off", "/s", "/c"])
  assert.match(batch.file, /^[A-Za-z]:\\.*cmd\.exe$/i, "a relative ComSpec is never run: the system's cmd.exe by its whole path")
  console.log("ok   command names, npm shims and cmd.exe quoting")

  if (windows) {
    // Only a successful registration prints ready. No interface or route needs to change for this check.
    const helper = windowsHelper()
    assert.ok(helper, "the Windows helper was built")
    const monitor = hostSpawn(helper, ["watch-network"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true })
    const lines = createInterface({ input: monitor.stdout })
    const ready = Promise.withResolvers<void>()
    lines.on("line", (line) => { if (line === "ready") ready.resolve() })
    const closed = once(monitor, "close", { signal: AbortSignal.timeout(10_000) })
    try {
      await Promise.race([ready.promise, closed.then(() => assert.fail("network listener exited before registration"))])
      assert.equal(await Promise.race([closed, delay(250, "listening")]), "listening", "the listener stays alive with stdin open")
      monitor.stdin.end()
      assert.deepEqual(await closed, [0, null], "the listener unregisters and exits successfully on EOF")
      console.log("ok   the network listener stays until its host closes stdin")
    } finally {
      lines.close()
      if (monitor.exitCode === null && monitor.signalCode === null) monitor.kill()
    }

    const bin = join(scratch, "program files")
    await mkdir(join(bin, "node_modules", "echo"), { recursive: true })
    // A script that prints the words it was given, as JSON: what each launch below must hand it unchanged.
    const echo = join(bin, "node_modules", "echo", "echo.mjs")
    await writeFile(echo, "process.stdout.write(JSON.stringify(process.argv.slice(2)))\n")
    // An npm shim (the modern shape above, pointing at the echo script), and a batch file of another shape.
    await writeFile(join(bin, "echo-shim.cmd"), modern.replace("node_modules\\@xai-official\\grok\\bin\\grok.js", "node_modules\\echo\\echo.mjs"))
    await writeFile(join(bin, "echo-batch.cmd"), `@echo off\r\n"${process.execPath}" "${echo}" %*\r\n`)
    await writeFile(join(bin, "echo-batch"), "#!/bin/sh\necho the extensionless script npm writes beside a shim\n")
    const env: NodeJS.ProcessEnv = { ...process.env, Path: [bin, process.env.Path ?? process.env.PATH].join(delimiter), PATHEXT: ".COM;.EXE;.BAT;.CMD" }
    delete env.PATH
    // A program is found by where it really is: the temp folder's long name, not the `RUNNER~1` it may be named by.
    const real = (path: string) => realpathSync.native(path).toLowerCase()
    assert.equal(resolveExecutable("echo-batch", env)?.toLowerCase(), real(join(bin, "echo-batch.cmd")), "PATHEXT finds the .cmd, never the extensionless script")
    assert.equal(resolveExecutable("echo-shim", env)?.toLowerCase(), real(join(bin, "echo-shim.cmd")))

    const words = ["plain", "two words", 'a "quoted" word', "trailing\\", "a&b|c<d>e^f", "%PATH%", "!bang!", "(paren)", ""]
    const heard = (file: string) => new Promise<{ spawnfile: string; argv: string[] }>((done, fail) => {
      const child = hostSpawn(file, words, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
      let out = ""
      let err = ""
      child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()))
      child.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()))
      child.once("error", fail)
      child.once("close", (code) => (code === 0 ? done({ spawnfile: child.spawnfile, argv: JSON.parse(out) }) : fail(new Error(`${file} exited ${code}: ${err}`))))
    })
    const viaShim = await heard(join(bin, "echo-shim.cmd"))
    assert.deepEqual(viaShim.argv, words, "an npm shim's script hears every word as given")
    assert.doesNotMatch(viaShim.spawnfile, /cmd\.exe$/i, "an npm shim runs as Node, no shell between")
    const viaBatch = await heard(join(bin, "echo-batch.cmd"))
    assert.deepEqual(viaBatch.argv, words, "a batch file through ComSpec hears every word as given")
    assert.match(viaBatch.spawnfile, /cmd\.exe$/i, "another batch file runs through ComSpec")
    console.log("ok   .cmd launches: an npm shim as Node, another through ComSpec, every word intact")

    // A sign-in's terminal: the program under a ConPTY, read and written through the bridge's pipes.
    const terminal = conptyCommand(join(bin, "echo-batch.cmd"), ["under a pty"], env)
    const screen = await new Promise<string>((done, fail) => {
      const child = spawn(terminal.executable, terminal.args, { env: terminal.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
      let out = ""
      child.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString()
        out += text
        // A terminal answers where its cursor is, as the sign-in does (TERMINAL_ANSWERS).
        if (text.includes("\u001b[6n")) child.stdin.write("\u001b[1;1R")
      })
      child.once("error", fail)
      const timer = setTimeout(() => { child.kill(); fail(new Error(`the ConPTY bridge said: ${JSON.stringify(out)}`)) }, 30_000)
      child.once("close", (code) => { clearTimeout(timer); return code === 0 ? done(out) : fail(new Error(`the bridge exited ${code}: ${JSON.stringify(out)}`)) })
    })
    assert.match(screen, /under a pty/, "the program's screen comes through the bridge")
    console.log("ok   a program under a ConPTY, through the sign-in's bridge")
  }

  // A tree ended whole: a parent, its child and the child's child, from the parent's pid.
  const pids = join(scratch, "tree.json")
  const grandchild = `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }); setInterval(() => {}, 1000)`
  const child = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); require("node:fs").writeFileSync(${JSON.stringify(pids)}, JSON.stringify([process.pid, c.pid])); setInterval(() => {}, 1000)`
  const parent = spawn(process.execPath, ["-e", child], { stdio: "ignore", detached: !windows, windowsHide: true })
  let tree: number[] = []
  for (const deadline = Date.now() + 10_000; !tree.length && Date.now() < deadline; await delay(100))
    // SAFETY: the child above writes this file once, as a JSON array of its own pid and its child's.
    tree = await readFile(pids, "utf8").then((text) => JSON.parse(text) as number[], () => [])
  await delay(500)
  // The grandchild's own child, found by its parent.
  const descendants = windows
    ? (await new Promise<string>((done) => execFile("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${tree[1]}").ProcessId`], (_, out) => done(out)))).split(/\s+/).filter(Boolean).map(Number)
    : []
  const all = [...tree, ...descendants]
  assert.ok(all.every(alive), "the whole tree runs")
  assert.ok(processTreeAlive(parent.pid!), "the tree is alive")
  if (windows) {
    // A pid only heard of, not held: ended only when its start, read again, is the one recorded.
    signalProcessTree(parent.pid!, "SIGKILL", { held: false })
    signalProcessTree(parent.pid!, "SIGKILL", { held: false, startedAt: 1_000 })
    await delay(4_000)
    assert.ok(all.every(alive), "a pid neither held nor proved by its start is left alone")
  }
  signalProcessTree(parent.pid!, "SIGKILL")
  for (const deadline = Date.now() + 10_000; all.some(alive) && Date.now() < deadline; ) await delay(100)
  assert.deepEqual(all.filter(alive), [], "every process of the tree ended")
  assert.equal(processTreeAlive(parent.pid!), false)
  console.log(`ok   a tree of ${all.length} processes ended from its root's pid${windows ? " (taskkill /T /F)" : " (its process group)"}`)

  // A program a provider's start launches names its own pid (OpenCode's server does), and on Windows the launched
  // child is the job helper: the program is still known as the one launched, and another process isn't.
  const program = hostSpawnTree(process.execPath, ["-e", "console.log(process.pid); process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] })
  const named = await new Promise<number>((resolve, reject) => {
    program.stdout!.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim())))
    program.once("error", reject)
  })
  assert.equal(ranInJob(program), windows && windowsHelper() !== undefined, "on Windows with the helper, the program runs under it")
  if (ranInJob(program)) assert.notEqual(named, program.pid, "the helper's pid isn't the program's")
  assert.equal(await isLaunchedProgram(program, named), true, "the program naming its own pid is the one launched")
  assert.equal(await isLaunchedProgram(program, process.pid), false, "another process is not")
  program.stdin!.end()
  await new Promise((resolve) => program.once("exit", resolve))
  console.log(`ok   a launched program known by the pid it names${ranInJob(program) ? ", under the job helper" : ""}`)

  // Before a harness's session is reopened, the host asks who has its file open: lsof on a Mac, the helper's Restart
  // Manager query on Windows. Without an answer the session waits, so on Windows every one waited (2026-12-18).
  assert.deepEqual(parseFileHolders(["holder 12", "holder 40", "done"]), { kind: "known", pids: [12, 40] })
  assert.deepEqual(parseFileHolders(["done"]), { kind: "known", pids: [] }, "nobody holds it")
  assert.deepEqual(parseFileHolders(["holder 12"]), { kind: "unknown", reason: "failed" }, "a list with no end is no answer")
  assert.deepEqual(parseFileHolders(["failed list 234"]), { kind: "unknown", reason: "failed" })
  assert.deepEqual(parseFileHolders(undefined), { kind: "unknown", reason: "failed" }, "nor is a helper that failed")
  await writeFile(join(scratch, "rollout-session.jsonl"), "{}\n")
  // As a harness's probe asks: by the file's real path, which lsof names (a Mac's temporary folder is a link).
  const session = await realpath(join(scratch, "rollout-session.jsonl"))
  const opened = (signal: AbortSignal) => probeOpenFiles({ processNames: ["codex"], sourcePath: session, signal, accept: (path) => path === session })
  const holder = spawn(process.execPath, ["-e", "require('fs').openSync(process.argv[1], 'a'); process.stdout.write('held'); process.stdin.resume()", session], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true })
  await new Promise((resolve, reject) => {
    holder.stdout!.once("data", resolve)
    holder.once("error", reject)
  })
  const held = await opened(AbortSignal.timeout(20_000))
  assert.equal(held.kind, "available", `who holds a file is known${windows ? " on Windows, by the helper" : ""}`)
  if (held.kind === "available") {
    assert.deepEqual(held.paths, [session], "a process with the session's file open holds it")
    assert.ok(held.pids.includes(holder.pid!), `the holder is named (${held.pids.join(", ")})`)
  }
  holder.stdin!.end()
  await new Promise((resolve) => holder.once("exit", resolve))
  const released = await opened(AbortSignal.timeout(20_000))
  assert.deepEqual(released.kind === "available" && released.paths, [], "once it's closed, nothing holds it")
  if (windows) {
    const named = await windowsProcessesNamed(["node.exe"], AbortSignal.timeout(20_000))
    assert.ok(named.some((one) => one.pid === process.pid && one.startedMs > 0), "a process is found by its name, with when it started")
    const running = await probeOpenFiles({ processNames: ["/^node$/"], signal: AbortSignal.timeout(20_000), accept: () => false, processesOnly: true })
    assert.ok(running.kind === "available" && running.pids.includes(process.pid), "and the processes of a name are known without reading their files")
  }
  console.log(`ok   who holds a session's file: ${windows ? "the helper's Restart Manager query" : "lsof"}, while held and once closed`)
  console.log("PASS: executable lookup, batch-file launches and process-tree ends")
} finally {
  await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
