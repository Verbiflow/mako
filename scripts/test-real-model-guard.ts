import assert from "node:assert/strict"
import { exec, execFile, execFileSync, execSync, spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { mock } from "node:test"
import { promisify } from "node:util"
import { accessSync, appendFileSync, chmodSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir, userInfo } from "node:os"
import { basename, delimiter, dirname, join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"
import { conptyCommand } from "@mako/host/base/conpty-command"
import { HOST_NODE_OPTIONS } from "@mako/host/base/process-warnings"
import { accountFetch, hostFetch } from "@mako/host/base/host-fetch"
import { SEALED_VARIABLE } from "@mako/host/base/sealed-host"
import { NativeRuns } from "@mako/host/conversations/native-runs"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { SIGN_IN_FILE } from "@mako/host/harnesses/antigravity/sign-in-file"
import { runAgyUsage } from "@mako/host/harnesses/antigravity/usage"
import { MANAGED } from "@mako/host/harnesses/claude/managed-settings"
import { claudeOAuthUsage } from "@mako/host/harnesses/claude/accounts"
import { claudeProbeUsage } from "@mako/host/harnesses/claude/usage-probe"
import { chatGptUsage } from "@mako/host/harnesses/chatgpt-usage"
import { CursorSdkClient, cursorSdkChildEntry } from "@mako/host/harnesses/cursor/sdk/client"
import { accountAdmission, withExecutionAdmission } from "@mako/host/harnesses/execution-admission"
import { grokInspect } from "@mako/host/harnesses/grok/person-code"
import { createHarnessHost, detachedHarnessContext, harnessModules } from "@mako/host/harnesses/harness-host"
import { toolHarnesses } from "@mako/host/harnesses/tool-harnesses"
import { createProviderHost } from "@mako/host/harnesses/host"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { HARNESSES as HARNESS_LIST, HARNESS_RUNS_AS } from "@mako/host/harnesses/harness-list"
import { HARNESS_MODEL_ENDPOINTS, modelEndpointOf } from "@mako/host/harnesses/model-endpoints"
import { runOneShot } from "@mako/host/harnesses/one-shot"
import { OneShotRoutes, utilityLaunch } from "@mako/host/harnesses/one-shot-routes"
import { spawnProviderProcess } from "@mako/host/harnesses/provider-process"
import { launchHome, placed, type SealedLaunch } from "@mako/host/harnesses/sealed-launch"
import { assertSealedSpawn } from "@mako/host/harnesses/sealed-spawn"
import type { ThreadRef } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { z } from "zod"
import { sandboxed } from "./harness-sandbox.ts"
import { PackagedApp } from "./lib/packaged-app.mjs"
import { proofDataRoot } from "./lib/proof-host.ts"
import { IF_REAL_MODELS_FLAG, REAL_MODELS_VARIABLE, shellApiKey } from "./lib/real-models.mjs"
import { sealed, shimsFiles, shimsFolder, shimsId } from "./lib/harness-launch-check.mjs"
import { openCodeFreeModels } from "./opencode-free-models.ts"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { openCodeStandIn, pointAt, pointNowhere, type OpenCodeStandIn } from "./scripted-harness-env.ts"
import { enterScratchHome, personSignInFile, readPersonSignIns, scratchHarnessHome, scratchHostHome } from "./scratch-harness-home.ts"

/**
 * Nothing sends to a real model or a real harness account unless the person opted in with `MAKO_REAL_MODELS=1`
 * (`lib/real-models.mjs`). A Fin once ran `npm run test:live`, which chained `test:acp-registry`, which ran a Devin
 * check on the person's own account. This holds the mechanism, by running it:
 *
 * - every way a script reaches the person's accounts or a real model is a chokepoint that takes the opt-in itself:
 *   their sign-ins (`readPersonSignIns`, so every scratch home and packaged app signed in as them), their credential
 *   files (`personSignInFile`), this shell's API keys (`shellApiKey`), OpenCode's hosted free models
 *   (`openCodeFreeModels`). Each refuses before it makes or reads anything;
 * - the guard refuses (exit 1), or skips in a chain (exit 0), before anything else runs, and the chokepoint refuses
 *   the person's own home without the opt-in while a test's stand-in person's is read;
 * - a harness started with no stand-in for its model is refused, however a script starts it: a sealed home keeps it off
 *   the person's accounts but not off a hosted model, such as OpenCode Zen's free ones, which need no account. The
 *   launch guard reads where each harness's model is the one way a sealed host does (each harness's `modelEndpoint` and
 *   `runsAs`), and puts its shims first on every child's PATH, so a harness started by name from anything at all is
 *   checked too;
 * - a sealed host refuses a harness on a hosted model or in the user's own home, however it launches one.
 *
 * Which scripts load the guard is the seal's to hold at run time (`.npmrc`, CI's entries; `test:credential-seal`). What
 * would reach a real model if it weren't there is an advisory lint, `npm run check:real-model-reach`, never run by CI.
 * A script run on the person's sign-in in their own home (no chokepoint to pass) is held by `test-scratch-home.ts`:
 * it must be named there, in `onTheirSignIn`, and call `requireRealModels`.
 */

const scripts = import.meta.dirname
const root = join(scripts, "..")

/** Where a chokepoint called below would make its home: it must refuse before anything is made there. */
const untouched = join(tmpdir(), `mako-real-model-guard-${process.pid}`)
/**
 * The chokepoints, each called as a script calls it. A script that calls one is refused there without the opt-in,
 * however it was run: by name, in a chain or in CI. Each is called below and must refuse, so this list can't name one
 * that doesn't take the opt-in.
 */
const CHOKEPOINT_CALLS = {
  readPersonSignIns: () => readPersonSignIns(),
  scratchHarnessHome: () => scratchHarnessHome(join(untouched, "harness"), []),
  scratchHostHome: () => scratchHostHome(join(untouched, "host")),
  enterScratchHome: () => enterScratchHome(join(untouched, "entered")),
  personSignInFile: () => personSignInFile(".local", "share", "devin", "credentials.toml"),
  shellApiKey: () => shellApiKey("MAKO_GUARD_PROBE_API_KEY", "nothing"),
  openCodeFreeModels: () => openCodeFreeModels(join(untouched, "opencode"), {}, untouched),
  proofDataRoot: () => proofDataRoot(join(untouched, "data"), "the probe's proof"),
  PackagedApp: () => new PackagedApp({ executable: "/usr/bin/false", root: join(untouched, "app"), workspace: untouched }).environment(),
} satisfies Record<string, () => void>
/** The launch guard, as a script imports it. */
const LAUNCH_GUARD = "lib/harness-launch-guard.mjs"

// The guard itself, in a child: its refusal and skip exit the process.
const quiet = { ...process.env }
delete quiet[REAL_MODELS_VARIABLE]
const box = mkdtempSync(join(tmpdir(), "mako-real-model-guard-"))
try {
  const probe = join(box, "probe.mjs")
  writeFileSync(probe, [
    `import { requireRealModels } from ${JSON.stringify(pathToFileURL(join(scripts, "lib", "real-models.mjs")).href)}`,
    `requireRealModels("the probe", "one prompt to a stand-in")`,
    `console.log("ran " + JSON.stringify(process.argv.slice(2)))`,
  ].join("\n"))
  const run = (args: string[], env: NodeJS.ProcessEnv) => spawnSync(process.execPath, [probe, ...args], { env, encoding: "utf8" })

  const refused = run(["--x"], quiet)
  assert.equal(refused.status, 1, "refused without the opt-in")
  assert.doesNotMatch(refused.stdout, /ran/, "and nothing after the guard ran")
  assert.match(refused.stderr, /^the probe: refused, it sends one prompt to a stand-in\. It runs only with MAKO_REAL_MODELS=1/)

  const skipping = run(["--x", IF_REAL_MODELS_FLAG], quiet)
  assert.equal(skipping.status, 0, "a chained part skips")
  assert.equal(skipping.stdout.trim(), "the probe: skipped, it sends one prompt to a stand-in (MAKO_REAL_MODELS=1 runs it)")

  assert.equal(run(["--x"], { ...quiet, [REAL_MODELS_VARIABLE]: "true" }).status, 1, "only 1 opts in")
  const ran = run(["--x", IF_REAL_MODELS_FLAG], { ...quiet, [REAL_MODELS_VARIABLE]: "1" })
  assert.equal(ran.status, 0)
  assert.equal(ran.stdout.trim(), `ran ["--x"]`, "opted in, it runs with its own arguments")
} finally {
  rmSync(box, { recursive: true, force: true })
}

// The chokepoints: each refuses without the opt-in before it makes or reads anything. The person's own sign-ins aren't
// read, nor through a stand-in folder while this process's HOME (where their keychain is found) is theirs; a stand-in
// person with a HOME of its own is read.
const saved = { optIn: process.env[REAL_MODELS_VARIABLE], home: process.env["HOME"], cursor: process.env["CURSOR_API_KEY"] }
const nobody = join(tmpdir(), "mako-real-model-guard-nobody")
delete process.env[REAL_MODELS_VARIABLE]
try {
  for (const [name, call] of Object.entries(CHOKEPOINT_CALLS))
    await assert.rejects(async () => { await call() }, /: refused .*: it sends .* It runs only with MAKO_REAL_MODELS=1/, `${name} refuses without the opt-in`)
  assert.equal(existsSync(untouched), false, "and none made anything first")
  const refusal = /refused a run signed in as the person: it sends prompts to the person's own harness accounts\. It runs only with MAKO_REAL_MODELS=1/
  assert.throws(() => readPersonSignIns(userInfo().homedir), refusal, "their home")
  if (process.platform !== "win32") {
    const link = join(tmpdir(), `mako-real-model-guard-link-${process.pid}`)
    symlinkSync(userInfo().homedir, link)
    try {
      assert.throws(() => readPersonSignIns(link), refusal, "their home through a link")
    } finally {
      rmSync(link, { force: true })
    }
    if (process.platform === "darwin") assert.throws(() => readPersonSignIns(userInfo().homedir.toUpperCase()), refusal, "their home in another case")
    // This process's HOME is the seal's own: as the person's, the refusal comes before their keychain is read.
    process.env["HOME"] = userInfo().homedir
    assert.throws(() => readPersonSignIns(nobody), refusal, "a stand-in folder under their HOME")
    process.env["HOME"] = nobody
    process.env["CURSOR_API_KEY"] = "this-shell's-cursor-key"
    const standIn = readPersonSignIns(nobody)
    assert.equal(standIn.codex, undefined, "a stand-in person's home is read")
    assert.equal(standIn.cursor, undefined, "and takes no Cursor key from this shell, whose key is the person's")
  }
} finally {
  if (saved.cursor === undefined) delete process.env["CURSOR_API_KEY"]
  else process.env["CURSOR_API_KEY"] = saved.cursor
  if (saved.optIn !== undefined) process.env[REAL_MODELS_VARIABLE] = saved.optIn
  if (saved.home === undefined) delete process.env["HOME"]
  else process.env["HOME"] = saved.home
}

// A sealed home takes none of this shell's account variables: Google's (Antigravity, Vertex), OpenRouter's and AWS's
// (OpenCode's providers, Bedrock) and any token, as well as each harness's own (`lib/account-variables.mjs`).
const shellAccounts = {
  GOOGLE_API_KEY: "shell", GOOGLE_APPLICATION_CREDENTIALS: "/shell.json", GOOGLE_GENAI_USE_VERTEXAI: "true", OPENROUTER_API_KEY: "shell",
  AWS_ACCESS_KEY_ID: "shell", CLAUDE_CODE_OAUTH_TOKEN: "shell", ANTHROPIC_AUTH_TOKEN: "shell", CURSOR_API_KEY: "shell",
  // No harness names these: any key, token, secret or password is one.
  UNLISTED_SERVICE_API_KEY: "shell", UNLISTED_SERVICE_TOKEN: "shell", UNLISTED_SERVICE_SECRET: "shell", UNLISTED_SERVICE_PASSWORD: "shell",
}
const unlisted = Object.keys(shellAccounts).filter((name) => name.startsWith("UNLISTED_"))
assert.deepEqual(unlisted.filter((name) => [...HARNESS_RUNS_AS.values()].some((runsAs) => runsAs.accountVariables.test(name))), [], "no harness declares the unlisted ones, so only the rule for any secret holds them")
const beforeAccounts = Object.fromEntries(Object.keys(shellAccounts).map((name) => [name, process.env[name]]))
Object.assign(process.env, shellAccounts)
try {
  await sandboxed("mako-account-variables", "any", async (sandbox) => {
    assert.deepEqual(Object.keys(shellAccounts).filter((name) => name in sandbox.env), [], "a sealed home takes no account variable from this shell")
  })
} finally {
  for (const [name, value] of Object.entries(beforeAccounts)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

// Harness launches. Every harness the host installs declares what it runs as (`runsAs`) and where it reads its model
// (`modelEndpoint`), and the launch guard and a sealed host read those same declarations, one reader per harness.
const HARNESSES: string[] = HARNESS_LIST.map(({ provider }) => provider)
assert.deepEqual(Object.keys(HARNESS_MODEL_ENDPOINTS).sort(), [...HARNESSES].sort(), "a reader for each harness on the one list")
assert.equal(harnessModules.length, HARNESSES.length, "and the host installs each harness on it")
/** Whether `harness`'s model is a stand-in on this computer for this launch, as its one reader reads it. */
function standsIn(harness: string, launch: { env: NodeJS.ProcessEnv; cwd?: string; args?: string[] }): boolean {
  const endpoint = modelEndpointOf(harness)
  assert.ok(endpoint, `a reader for ${harness}`)
  return endpoint.read({ ...launch, home: launchHome(launch.env) }).here
}
/** The name `harness`'s command goes by first. */
function executableOf(harness: string): string {
  const executable = HARNESS_RUNS_AS.get(harness)?.executables[0]
  assert.ok(executable, `an executable for ${harness}`)
  return executable
}
const launchRefusal = (harness: string) => new RegExp(`refused starting ${harness} \\(.*\\) with no stand-in for its model .*: it sends prompts to .*, which isn't on this computer\\. It runs only with MAKO_REAL_MODELS=1`)
const inPersonsHome = (harness: string, variable: string) => new RegExp(`refused starting ${harness} \\(.*\\) in the person's own home \\(its ${variable}\\)`)
let launches = 0
let probes = 0
const notInstalled: string[] = []
const onWindows = process.platform === "win32"
const local = "http://127.0.0.1:9"
const shelf = mkdtempSync(join(tmpdir(), "mako-launch-guard-"))
/**
 * Each harness's executable for these launches does nothing, and isn't a test's stand-in script, so the guard holds it
 * as the real harness: a link to the system's `true`, which takes any arguments; on Windows, where there's none, Node
 * linked under the harness's name and started on a script that exits (`lead`).
 */
const trueBinary = existsSync("/usr/bin/true") ? "/usr/bin/true" : "/bin/true"
const exits = join(shelf, "exits.js")
writeFileSync(exits, "")
const lead: string[] = onWindows ? [exits] : []
for (const name of new Set([...HARNESS_RUNS_AS.values()].flatMap((runsAs) => [...runsAs.executables, ...(runsAs.launchers ?? []).map(({ program }) => program)]))) {
  if (!onWindows) symlinkSync(trueBinary, join(shelf, name))
  else try { linkSync(process.execPath, join(shelf, `${name}.exe`)) } catch { copyFileSync(process.execPath, join(shelf, `${name}.exe`)) }
}
/** A stand-in script a test writes into the temporary folder: a shell script, or a batch file on Windows. */
function standInScript(folder: string, name: string, lines: string[]): string {
  const path = join(folder, onWindows ? `${name}.cmd` : name)
  writeFileSync(path, onWindows ? ["@echo off", ...lines, ""].join("\r\n") : ["#!/bin/sh", ...lines, ""].join("\n"))
  chmodSync(path, 0o755)
  return path
}
type Launch = { env: NodeJS.ProcessEnv; cwd: string }
/** Runs `line` in this platform's shell, as a program that isn't Node starts one: sh, or cmd on Windows. */
function inShell(line: string, options: Launch): Buffer {
  const ran = onWindows
    ? spawnSync(process.env["ComSpec"] ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { ...options, windowsVerbatimArguments: true })
    : spawnSync("/bin/sh", ["-c", line], options)
  if (ran.status !== 0) throw new Error(`${line} exited ${ran.status}: ${ran.stderr.toString()}`)
  return ran.stdout
}
/** Starts `executable` by name from a shell, with these arguments as they are: what its shim on the PATH is for. */
function byNameInShell(executable: string, args: string[], options: Launch): Buffer {
  if (onWindows) return inShell([executable, ...lead, ...args].map((arg) => `"${arg}"`).join(" "), options)
  return execFileSync("/bin/sh", ["-c", 'exec "$0" "$@"', executable, ...args], { ...options, stdio: "pipe" })
}
/** Whether `program` is on this launch's PATH, as a probe of it needs. */
function installed(program: string, env: NodeJS.ProcessEnv): boolean {
  const extensions = onWindows ? [".exe", ".cmd", ".bat", ""] : [""]
  // A program, not a folder by its name: the shims' own folder holds a `zsh` folder (their ZDOTDIR), first on the PATH of
  // a child of a guarded process, where zsh itself may not be installed (a Linux runner).
  const runnable = (path: string) => { try { return statSync(path).isFile() && (onWindows || (accessSync(path, constants.X_OK), true)) } catch { return false } }
  return (env["PATH"] ?? env["Path"] ?? "").split(delimiter).some((folder) => folder && extensions.some((extension) => runnable(join(folder, program + extension))))
}
/** What a process run with V8 and process-wide flags says of the workers it starts. */
const WORKER_REPORT = z.object({
  workers: z.array(z.object({ guarded: z.boolean(), gc: z.string(), execArgv: z.array(z.string()) })),
  shared: z.string(),
  execArgv: z.array(z.string()),
  before: z.string(),
  after: z.string(),
  thrown: z.string(),
  afterThrow: z.string(),
  child: z.string(),
  badEnv: z.string(),
  functionEnv: z.string(),
  raced: z.array(z.number()),
  afterRace: z.string(),
  unsetAfter: z.string().nullable(),
  unsetChild: z.string(),
})
/** A launch through `command` refused: what it printed (its own output or a terminal's) says so, whatever it exited with. */
function refusedThrough(how: string, refusal: RegExp, command: string, args: string[], options: Launch, input?: string): void {
  if (!installed(command, options.env) && !command.includes("/") && !command.includes("\\")) {
    notInstalled.push(how)
    return
  }
  // Its input, or none at all (a terminal's program reads no pipe).
  const ran = spawnSync(command, args, { ...options, encoding: "utf8", timeout: 60_000, ...input === undefined ? { stdio: ["ignore", "pipe", "pipe"] } : { input } })
  assert.match(`${ran.stdout}${ran.stderr}`, refusal, `${how}: ${ran.error?.message ?? ""}${ran.stdout}${ran.stderr}`)
  probes += 1
}
try {
  for (const harness of HARNESSES) {
    await sandboxed("mako-launch-guard", harness, async (sandbox) => {
      const env: NodeJS.ProcessEnv = { ...sandbox.env, PATH: `${shelf}${delimiter}${sandbox.env["PATH"] ?? ""}` }
      const executable = executableOf(harness)
      const options = { env, cwd: sandbox.project }
      const start = (launch: { args?: string[]; env?: NodeJS.ProcessEnv } = {}) => execFileSync(executable, [...lead, ...launch.args ?? [], "-p", "hi"], { ...options, env: launch.env ?? env, stdio: "pipe" })
      assert.equal(standsIn(harness, { env, cwd: sandbox.project }), false, `${harness}'s own default is a hosted model`)
      assert.throws(() => start(), launchRefusal(harness), `${harness} by name, from Node, with nothing pointing it at a stand-in, is refused`)
      assert.throws(() => execFileSync(join(shelf, onWindows ? `${executable}.exe` : executable), [...lead, "-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal(harness), `${harness} by its path, from Node`)
      assert.throws(() => byNameInShell(executable, ["-p", "hi"], options), launchRefusal(harness), `${harness} by name from a shell, through its shim`)
      execFileSync(executable, ["--version"], options)
      byNameInShell(executable, ["--version"], options)
      const nowhere = pointNowhere(harness)
      const pointed = { ...env, ...nowhere.env }
      assert.equal(standsIn(harness, { args: nowhere.args, env: pointed, cwd: sandbox.project }), true, `${harness} pointed nowhere reads as a stand-in (pointNowhere and its reader agree)`)
      start({ args: nowhere.args, env: pointed })
      if (!onWindows) byNameInShell(executable, [...nowhere.args, "-p", "hi"], { ...options, env: pointed })
      if (harness === "cursor") env["CURSOR_BACKEND_URL"] = local
      else await pointAt(harness, sandbox, local, env, "launch-guard")
      assert.equal(standsIn(harness, { env, cwd: sandbox.project }), true, `${harness} pointed at a stand-in reads as one (pointAt and its reader agree)`)
      start()
      byNameInShell(executable, ["-p", "hi"], options)
      launches += 1
    })
  }

  // However a script starts it: by name from anything at all finds its shim first on the PATH, which checks the
  // launch; Node anywhere below loads the guard. OpenCode with nothing set answers from OpenCode Zen's hosted free
  // models, so each is refused. A probe of a program this computer doesn't have is counted as not run.
  await sandboxed("mako-launch-guard", "wrapped", async (sandbox) => {
    const options = { env: { ...sandbox.env, PATH: `${shelf}${delimiter}${sandbox.env["PATH"] ?? ""}` }, cwd: sandbox.project }
    const zen = launchRefusal("opencode")
    const line = "opencode run hi"
    const own = join(sandbox.root, "bin")
    mkdirSync(own)
    assert.throws(() => execFileSync("opencode", [...lead, "run", "hi"], { ...options, stdio: "pipe" }), zen, "execFileSync")
    assert.throws(() => spawnSync("opencode", [...lead, "run", "hi"], options), zen, "spawnSync")
    assert.throws(() => spawn("opencode", [...lead, "run", "hi"], options), zen, "spawn")
    assert.throws(() => execFile("opencode", [...lead, "run", "hi"], options), zen, "execFile")
    await assert.rejects(promisify(exec)(`cd . && ${line}`, options), zen, "exec, a shell's line")
    assert.throws(() => execSync(`OPENCODE_X=1 ${line}`, { ...options, stdio: "pipe" }), zen, "execSync, a shell's line")
    const shellSpawn = spawnSync(line, { ...options, shell: true, encoding: "utf8" })
    assert.match(shellSpawn.stderr, zen, "spawnSync with a shell")
    // Mako's ConPTY bridge on Windows: Node running inline code that starts the program it's given.
    const pty = conptyCommand(join(shelf, onWindows ? "opencode.exe" : "opencode"), [...lead, "run", "hi"], options.env)
    assert.throws(() => execFileSync(pty.executable, pty.args, { ...options, env: pty.env, stdio: "pipe" }), zen, "the ConPTY bridge")
    const nodeChild = `require('node:child_process').execFileSync('opencode', ${JSON.stringify([...lead, "run", "hi"]).replace(/"/g, "'")})`
    refusedThrough("a Node child", zen, process.execPath, ["-e", nodeChild], options)
    // A worker thread loads the guard as a process does: from NODE_OPTIONS in a child, and in this process, which
    // imported it, through Worker itself. Each runs the harness by its path, which no shim sees.
    const opencodeFile = join(shelf, onWindows ? "opencode.exe" : "opencode")
    const byPath = `require('node:child_process').execFileSync(${JSON.stringify(opencodeFile)}, ${JSON.stringify([...lead, "run", "hi"])})`
    const inWorker = (code: string) => `new (require('node:worker_threads').Worker)(${JSON.stringify(code)}, { eval: true })`
    refusedThrough("a worker thread in a Node child", zen, process.execPath, ["-e", inWorker(byPath)], options)
    const ownWorker = (workerOptions: { execArgv?: string[] }) => new Promise<string>((done) => {
      const worker = new Worker(byPath, { eval: true, env: options.env, stderr: true, ...workerOptions })
      let said = ""
      worker.stderr.on("data", (chunk: Buffer) => { said += chunk.toString() })
      worker.on("error", (error) => done(`${said}${error.message}`))
      worker.on("exit", () => done(said))
    })
    assert.match(await ownWorker({}), zen, "a worker thread of this process")
    assert.match(await ownWorker({ execArgv: [] }), zen, "and one given an execArgv of its own")
    // A process run with V8 flags and process-wide ones, as the host is (HOST_NODE_OPTIONS), and with process-wide
    // options in its NODE_OPTIONS: each worker starts with the flags Node gives it and loads the guard, and one sharing
    // its environment and options, which can't, is refused rather than started without it.
    const probe = "const { parentPort } = require('node:worker_threads'); parentPort.postMessage({ guarded: Boolean(globalThis[Symbol.for('mako.harnessLaunchGuard')]), gc: typeof gc, execArgv: process.execArgv })"
    const asks = `const ask = (options) => new Promise((done, fail) => { const worker = new Worker(${JSON.stringify(probe)}, { eval: true, ...options }); worker.once('message', done); worker.once('error', fail) })`
    // A thread that shares the environment makes workers while this one does: each guarded, whichever writes first.
    const racer = `const { Worker, parentPort } = require('node:worker_threads'); ${asks}; Promise.all(Array.from({ length: 30 }, () => ask({}))).then((all) => parentPort.postMessage(all.filter((each) => each.guarded).length))`
    const flagged = [
      "const { Worker, SHARE_ENV } = require('node:worker_threads')",
      "const before = process.env.NODE_OPTIONS",
      asks,
      "const shared = () => { try { new Worker('', { eval: true, env: SHARE_ENV }).terminate(); return 'started' } catch (error) { return error.message } }",
      "const code = (make) => { try { make(); return 'started' } catch (error) { return error.code } }",
      // A worker started with the guard starts one sharing its environment and options with it.
      `const nested = ${JSON.stringify(`const { Worker, SHARE_ENV, parentPort } = require('node:worker_threads'); const inner = new Worker(${JSON.stringify(probe)}, { eval: true, env: SHARE_ENV }); inner.once('message', (said) => parentPort.postMessage(said))`)}`,
      "const report = {}",
      "Promise.all([ask({}), ask({ execArgv: ['--no-warnings'] }), ask({ env: { PATH: process.env.PATH ?? '' } }), ask({ env: SHARE_ENV, execArgv: [] }), new Promise((done, fail) => { const worker = new Worker(nested, { eval: true }); worker.once('message', done); worker.once('error', fail) })])",
      "  .then((workers) => {",
      "    Object.assign(report, { workers, shared: shared(), execArgv: process.execArgv, before, after: process.env.NODE_OPTIONS })",
      "    report.thrown = code(() => new Worker('', { eval: true, execArgv: ['--not-a-node-option'] }))",
      "    report.afterThrow = process.env.NODE_OPTIONS",
      "    report.child = require('node:child_process').execFileSync(process.execPath, ['-p', 'process.env.NODE_OPTIONS'], { encoding: 'utf8' }).trim()",
      "    report.badEnv = code(() => new Worker('', { eval: true, env: 'not-an-environment' }))",
      "    report.functionEnv = code(() => new Worker('', { eval: true, env: () => ({}) }))",
      `    const racing = new Promise((done, fail) => { const worker = new Worker(${JSON.stringify(racer)}, { eval: true, env: SHARE_ENV, execArgv: [] }); worker.once('message', done); worker.once('error', fail) })`,
      "    return Promise.all([Promise.all(Array.from({ length: 30 }, () => ask({}))).then((all) => all.filter((each) => each.guarded).length), racing])",
      "  })",
      "  .then((raced) => {",
      "    Object.assign(report, { raced, afterRace: process.env.NODE_OPTIONS })",
      "    delete process.env.NODE_OPTIONS",
      "    return ask({})",
      "  })",
      "  .then((unset) => {",
      "    const unsetChild = require('node:child_process').execFileSync(process.execPath, ['-p', 'process.env.NODE_OPTIONS'], { encoding: 'utf8' }).trim()",
      "    console.log(JSON.stringify({ ...report, unsetAfter: unset.guarded ? process.env.NODE_OPTIONS ?? null : 'unguarded', unsetChild }))",
      "  })",
    ].join("\n")
    const flags = ["--max-old-space-size=256", "--stack-size=900", "--expose-gc", "--title=mako-guard-probe", ...HOST_NODE_OPTIONS]
    const flaggedRun = WORKER_REPORT.parse(JSON.parse(execFileSync(process.execPath, [...flags, "-e", flagged], { ...options, env: { ...options.env, NODE_OPTIONS: "--v8-pool-size=4 --use-openssl-ca" }, encoding: "utf8" })))
    assert.deepEqual(flaggedRun.workers.map(({ guarded }) => guarded), [true, true, true, true, true], "each worker of a process run with V8 and process-wide flags loads the guard: inheriting its options, given an execArgv, an environment, sharing it with an execArgv, or sharing it and its options with a worker that started with the guard")
    assert.deepEqual(flaggedRun.workers[0]!.execArgv, flaggedRun.execArgv, "one inheriting its options has them all, as Node gives them")
    assert.equal(flaggedRun.workers[0]!.gc, "function", "with the V8 flags in force")
    assert.deepEqual(flaggedRun.workers[1]!.execArgv, ["--no-warnings"], "and one given an execArgv has its own alone")
    assert.match(flaggedRun.shared, /can't load into a worker thread that shares this process's environment/, "one sharing its environment and options is refused")
    // This process's NODE_OPTIONS keep the guard once a worker given them is made, as Node takes a process-wide option
    // in a worker's only when they read as its parent's: added once, and never undone, so a thread sharing the
    // environment can't undo another's. A child gets them without it.
    const workerGuard = `--require=${join(scripts, LAUNCH_GUARD)}`
    const asNodeOption = /[ "]/.test(workerGuard) ? `"${workerGuard.replace(/[\\"]/g, "\\$&")}"` : workerGuard
    assert.equal(flaggedRun.after, `${flaggedRun.before} ${asNodeOption}`, "this process's NODE_OPTIONS take the guard once a worker given them is made")
    assert.deepEqual([flaggedRun.thrown, flaggedRun.afterThrow], ["ERR_WORKER_INVALID_EXEC_ARGV", flaggedRun.after], "a worker Node refuses leaves them as they were")
    // The race lost the guard only now and then under the old swap of NODE_OPTIONS and back; `after` above, which the
    // swap left as `before`, is what holds the add-only write.
    assert.deepEqual(flaggedRun.raced, [30, 30], "every worker two threads sharing the environment make at once loads the guard")
    assert.equal(flaggedRun.afterRace, flaggedRun.after, "and the guard stays in them once, whoever wrote it")
    assert.equal(flaggedRun.unsetAfter, asNodeOption, "a process with no NODE_OPTIONS gets the guard alone, never the word undefined")
    assert.ok(flaggedRun.unsetChild.startsWith("--import=") && !flaggedRun.unsetChild.includes("--require=") && flaggedRun.child.endsWith(` ${flaggedRun.unsetChild}`), `and a child of it, whose NODE_OPTIONS start with the worker's guard, gets the guard a process loads alone: ${flaggedRun.unsetChild}`)
    assert.ok(flaggedRun.child.includes("--import=") && !flaggedRun.child.includes("--require="), `a child takes the guard as a process does, not a worker's: ${flaggedRun.child}`)
    assert.deepEqual([flaggedRun.badEnv, flaggedRun.functionEnv], ["ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_TYPE"], "an environment that isn't one, a string or a function, is Node's to refuse")
    refusedThrough("a worker thread in a Node child run with V8 and process-wide flags", zen, process.execPath, [...flags, "-e", inWorker(byPath)], { ...options, env: { ...options.env, NODE_OPTIONS: "--v8-pool-size=4" } })
    // The bindings Node's own spawns go through, reached directly, from a process and from a worker thread: each launch
    // is checked, and its child sealed whatever environment it's given.
    const stdio = "[{ type: 'ignore' }, { type: 'ignore' }, { type: 'ignore' }]"
    // The asynchronous one takes its launch as one object, or since Node 24.19 as its parts in order: the probe calls
    // it as Node's own ChildProcess does (read from Node's own source).
    const throughBinding = (kind: "spawn_sync" | "process_wrap", file: string, args: string[], envPairs: string) => {
      const argv = JSON.stringify([file, ...args])
      const launch = `{ file: ${JSON.stringify(file)}, args: ${argv}, envPairs: ${envPairs}, stdio: ${stdio} }`
      if (kind === "spawn_sync") return `process.binding('spawn_sync').spawn(${launch})`
      const parts = `${JSON.stringify(file)}, ${argv}, undefined, ${envPairs}, ${stdio}, 0`
      return [
        "const inParts = /_handle\\.spawn\\(\\s*options\\.file/.test(process.binding('natives')['internal/child_process'])",
        "const child = new (process.binding('process_wrap').Process)()",
        "child.onexit = () => child.close()",
        `const failed = inParts ? child.spawn(${parts}) : child.spawn(${launch})`,
        "if (failed) throw new Error('spawn failed: ' + failed)",
      ].join("\n")
    }
    const allPairs = "Object.entries(process.env).map(([name, value]) => name + '=' + value)"
    const unsealed = [`PATH=${options.env["PATH"] ?? ""}`, ...(process.env["SystemRoot"] ? [`SystemRoot=${process.env["SystemRoot"]}`] : [])]
    for (const kind of ["spawn_sync", "process_wrap"] as const) {
      const launch = throughBinding(kind, opencodeFile, [...lead, "run", "hi"], allPairs)
      refusedThrough(`process.binding's ${kind}`, zen, process.execPath, ["-e", launch], options)
      refusedThrough(`process.binding's ${kind} in a worker thread`, zen, process.execPath, ["-e", inWorker(launch)], options)
      for (const where of ["process", "worker"] as const) {
        const said = join(sandbox.root, `${kind}-${where}.json`)
        const reports = `require('node:fs').writeFileSync(${JSON.stringify(said)}, JSON.stringify([process.env.MAKO_SEALED ?? null, Boolean(globalThis[Symbol.for('mako.harnessLaunchGuard')]), process.env.MAKO_PROBE_MARK ?? null]))`
        const run = (envPairs: string) => {
          const sealing = throughBinding(kind, process.execPath, ["-e", reports], envPairs)
          execFileSync(process.execPath, ["-e", where === "process" ? sealing : inWorker(sealing)], { ...options, env: { ...options.env, MAKO_PROBE_MARK: "kept" }, stdio: "pipe" })
          return JSON.parse(readFileSync(said, "utf8"))
        }
        assert.deepEqual(run(JSON.stringify(unsealed)), ["1", true, null], `a child through ${kind} from a ${where}, given an environment without the seal, is sealed and loads the guard`)
        assert.deepEqual(run("undefined"), ["1", true, "kept"], `and one given none has the ${where}'s own, sealed`)
      }
    }
    // `agent`, which Cursor's installer and Grok's both put on the PATH, is a harness's name: Cursor's, unless the file
    // it links to is Grok's (below).
    assert.throws(() => execFileSync("agent", [...lead, "-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal("cursor"), "agent by name, from Node")
    assert.throws(() => execSync("agent -p hi", { ...options, stdio: "pipe" }), launchRefusal("cursor"), "and in a shell's line")
    // And Cursor's installer puts a `cursor` on the PATH that runs its agent for `cursor agent`; given anything else
    // it's the editor's, which starts no harness.
    assert.throws(() => execFileSync("cursor", ["agent", "-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal("cursor"), "cursor agent, from Node")
    assert.throws(() => execFileSync(join(shelf, onWindows ? "cursor.exe" : "cursor"), ["agent", "-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal("cursor"), "and by its path, which no shim sees")
    assert.throws(() => execSync("cursor agent -p hi", { ...options, stdio: "pipe" }), launchRefusal("cursor"), "and in a shell's line, through its shim")
    execFileSync("cursor", [...lead, "--list-extensions"], { ...options, stdio: "pipe" })
    // A link of another name to Cursor's launcher is it too, by the file the link names.
    if (!onWindows) {
      const launcher = join(own, "cursor-install", "cursor")
      mkdirSync(dirname(launcher))
      copyFileSync(trueBinary, launcher)
      symlinkSync(launcher, join(own, "cur"))
      assert.throws(() => execFileSync(join(own, "cur"), ["agent", "-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal("cursor"), "cursor agent through a link of another name")
      execFileSync(join(own, "cur"), ["--list-extensions"], { ...options, stdio: "pipe" })
      assert.throws(() => assertSealedSpawn(join(own, "cur"), ["agent", "-p", "hi"], options.env, sandbox.project), /A sealed host \(MAKO_SEALED=1\) starts cursor only/, "and in a sealed host")
    }
    byNameInShell("cursor", [...lead, "."], options)
    refusedThrough("Node behind a shell", zen, onWindows ? process.env["ComSpec"] ?? "cmd.exe" : "/bin/sh", onWindows ? ["/d", "/s", "/c", `"${process.execPath}" -e "${nodeChild}"`] : ["-c", `"${process.execPath}" -e "${nodeChild}"`], options)
    const optedIn = spawnSync(process.execPath, ["--import", pathToFileURL(join(scripts, LAUNCH_GUARD)).href, "-e", nodeChild], { ...options, env: { ...options.env, [REAL_MODELS_VARIABLE]: "1" }, encoding: "utf8" })
    assert.equal(optedIn.status, 0, `with the opt-in it starts: ${optedIn.stderr}`)
    if (onWindows) {
      refusedThrough("cmd /c", zen, "cmd.exe", ["/d", "/s", "/c", line], options)
      refusedThrough("powershell -Command", zen, "powershell.exe", ["-NoProfile", "-Command", line], options)
      refusedThrough("pwsh -EncodedCommand", zen, "pwsh", ["-NoProfile", "-EncodedCommand", Buffer.from(line, "utf16le").toString("base64")], options)
      const ps1 = join(own, "runs-opencode.ps1")
      writeFileSync(ps1, `${line}\r\nexit $LASTEXITCODE\r\n`)
      refusedThrough("pwsh -File, a .ps1", zen, "pwsh", ["-NoProfile", "-File", ps1], options)
      refusedThrough("powershell -File, a .ps1", zen, "powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps1], options)
      refusedThrough("a batch file that runs it", zen, "cmd.exe", ["/d", "/s", "/c", standInScript(own, "runs-opencode", [line])], options)
    } else {
      const script = standInScript(own, "runs-opencode", [line])
      const wrapped: [string, string, string[], string?][] = [
        ["nice", "nice", ["-n", "5", "opencode", "run", "hi"]],
        ["env, its options and a variable", "env", ["-u", "NOTHING", "OPENCODE_X=1", "opencode", "run", "hi"]],
        ["env -S", "env", ["-S", line]],
        ["timeout", "timeout", ["--signal", "TERM", "5", "opencode", "run", "hi"]],
        ["gtimeout", "gtimeout", ["5", "opencode", "run", "hi"]],
        ["nohup", "nohup", ["opencode", "run", "hi"]],
        ["caffeinate", "caffeinate", ["-i", "opencode", "run", "hi"]],
        ...process.platform === "darwin" ? [["arch", "arch", [`-${process.arch === "arm64" ? "arm64" : "x86_64"}`, "-e", "X=1", "opencode", "run", "hi"]] satisfies [string, string, string[]]] : [],
        ["npx -c", "npx", ["-c", line]],
        ["sh -c exec", "sh", ["-c", `exec ${line}`]],
        ["bash -ec", "bash", ["-ec", line]],
        ["bash -ic", "bash", ["-ic", line]],
        ["zsh -lc, a login shell", "zsh", ["-lc", line]],
        ["fish -c", "fish", ["-c", line]],
        ["$(which …)", "sh", ["-c", "$(which opencode) run hi"]],
        ["`command -v …`", "sh", ["-c", "`command -v opencode` run hi"]],
        ["eval", "sh", ["-c", `eval "${line}"`]],
        ["a variable as the command", "sh", ["-c", "X=opencode; $X run hi"]],
        ["bash -x on a script", "bash", ["-x", script]],
        ["sh -e on a script", "sh", ["-e", script]],
        ["a script run itself", script, []],
        ["xargs", "xargs", ["opencode", "run"], "hi\n"],
        ["find -exec", "find", [sandbox.project, "-maxdepth", "0", "-exec", "opencode", "run", "hi", ";"]],
        ["python3 os.system", "python3", ["-c", `import os; os.system(${JSON.stringify(line)})`]],
        ["perl exec", "perl", ["-e", 'exec "opencode", "run", "hi"']],
        ["script, a terminal of its own", "script", process.platform === "darwin" ? ["-q", "/dev/null", "opencode", "run", "hi"] : ["-qec", line, "/dev/null"]],
        ["pwsh -Command", "pwsh", ["-NoProfile", "-Command", line]],
        ["one inside another", "nice", ["sh", "-c", `env ${line}`]],
      ]
      for (const [how, command, args, input] of wrapped) refusedThrough(how, zen, command, args, options, input)
      const ps1 = join(own, "runs-opencode.ps1")
      writeFileSync(ps1, `${line}\nexit $LASTEXITCODE\n`)
      refusedThrough("pwsh -File, a .ps1", zen, "pwsh", ["-NoProfile", "-File", ps1], options)

      // A shell's startup files can put the folders a person keeps harnesses in before the shims (`~/.zshrc`,
      // `~/.zprofile`, a profile, macOS's path_helper), and a line can put one first itself. Here a home whose every
      // startup file puts such a folder first, and whose .zshrc has an alias for the harness, as the person's may; the
      // harness is found nowhere else. The guard's own startup files put the shims first again after the person's run,
      // and a function by each harness's name runs its shim whatever the PATH says.
      const startupHome = join(sandbox.root, "startup-home")
      const theirBin = join(sandbox.root, "their-bin")
      mkdirSync(theirBin)
      symlinkSync(trueBinary, join(theirBin, "opencode"))
      for (const file of [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".bash_profile", ".bashrc", ".profile"]) write(join(startupHome, file), `export PATH="${theirBin}:$PATH"\n`)
      appendFileSync(join(startupHome, ".zshrc"), `alias opencode="${theirBin}/opencode"\n`)
      const startupEnv = Object.fromEntries(Object.entries({ ...options.env, HOME: startupHome, PATH: sandbox.env["PATH"] ?? "" }).filter(([name]) => name !== "ZDOTDIR" && name !== "BASH_ENV" && !name.startsWith("MAKO_SHELL_")))
      const startup = { ...options, env: startupEnv }
      const shIsBash = execFileSync("/bin/sh", ["-c", 'echo "${BASH_VERSION:-}"'], startup).toString().trim() !== ""
      const putFirst = `PATH="${theirBin}:$PATH" ${line}`
      const startupForms: [string, string, string[], string?][] = [
        ["zsh -c, after the person's .zshenv", "zsh", ["-c", line]],
        ["zsh -lc, after their .zprofile and .zlogin", "zsh", ["-lc", line]],
        ["zsh -ic, after their .zshrc and its alias", "zsh", ["-ic", line]],
        ["bash -lc, after their profile", "bash", ["-lc", line]],
        ["bash -ic, after their .bashrc", "bash", ["-ic", line]],
        ["another program from a login shell", "bash", ["-lc", `env ${line}`]],
        ["xargs from zsh -lc", "zsh", ["-lc", "xargs opencode run"], "hi\n"],
        ["a line that puts a folder first, in bash", "bash", ["-c", putFirst]],
        ["and in zsh", "zsh", ["-c", putFirst]],
        // macOS's sh is bash; Linux's (dash) reads no startup file of the guard's, which docs/development.md says.
        ...shIsBash ? [["sh -lc, after their .profile", "sh", ["-lc", line]], ["a line that puts a folder first, in sh", "sh", ["-c", putFirst]]] satisfies [string, string, string[]][] : [],
      ]
      for (const [how, command, args, input] of startupForms) refusedThrough(how, zen, command, args, startup, input)
      // Where zsh is installed: a Linux runner may have none.
      if (installed("zsh", startup.env)) assert.equal(execFileSync("zsh", ["-ic", "echo $HISTFILE"], { ...startup, stdio: ["ignore", "pipe", "ignore"] }).toString().trim().startsWith(startupHome), true, "an interactive zsh keeps the person's history file")

      // A harness started by the file its installer keeps, whose name isn't its command's (Claude Code's version files,
      // Grok's), or by a link of any name to it; Codex's npm script and a Cursor version's script on Node.
      const installs = join(sandbox.root, "installs")
      for (const [harness, file] of [["claude", join(installs, "share", "claude", "versions", "2.1.354")], ["grok", join(installs, ".grok", "bin", "grok-1.0.88")]] as const) {
        mkdirSync(dirname(file), { recursive: true })
        copyFileSync(realpathSync(trueBinary), file)
        chmodSync(file, 0o755)
        assert.throws(() => execFileSync(file, ["-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal(harness), `${harness} by its install's file, from Node`)
        const renamed = join(installs, `renamed-${harness}`)
        symlinkSync(file, renamed)
        assert.throws(() => execFileSync(renamed, ["-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal(harness), `${harness} through a link of another name`)
      }
      // Grok's installer names a link `agent` too, which is Cursor's name: the file it names says it's Grok.
      const grokAgent = join(installs, "grok-bin", "agent")
      mkdirSync(dirname(grokAgent), { recursive: true })
      symlinkSync(join(installs, ".grok", "bin", "grok-1.0.88"), grokAgent)
      assert.throws(() => execFileSync(grokAgent, ["-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal("grok"), "Grok's agent, by the file it links to")
      // Codex's package is ES modules, as its script is.
      const codexScript = join(installs, "lib", "node_modules", "@openai", "codex", "bin", "codex.js")
      write(join(installs, "lib", "node_modules", "@openai", "codex", "package.json"), JSON.stringify({ type: "module" }))
      write(codexScript, "")
      assert.throws(() => execFileSync(process.execPath, [codexScript, "exec", "hi"], { ...options, stdio: "pipe" }), launchRefusal("codex"), "Codex's npm script on Node")
      assert.throws(() => inShell(`"${process.execPath}" "${codexScript}" exec hi`, options), launchRefusal("codex"), "and on Node a shell starts")
      const cursorScript = join(installs, "cursor-agent", "versions", "2026.11.05-abc", "index.js")
      write(cursorScript, "")
      assert.throws(() => execFileSync(process.execPath, [cursorScript, "-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal("cursor"), "a Cursor version's script on Node")
      // A harness's script loaded in a process of its own, not run as its script: required, or imported by a loader.
      const claudeScript = join(installs, "lib", "node_modules", "@anthropic-ai", "claude-code", "cli.js")
      write(claudeScript, "")
      const requires = ["-e", `require(${JSON.stringify(claudeScript)})`]
      assert.throws(() => execFileSync(process.execPath, requires, { ...options, stdio: "pipe" }), launchRefusal("claude"), "Claude Code's script required by inline Node")
      const loader = join(installs, "loader.mjs")
      write(loader, `await import(${JSON.stringify(pathToFileURL(codexScript).href)})\n`)
      assert.throws(() => execFileSync(process.execPath, [loader], { ...options, stdio: "pipe" }), launchRefusal("codex"), "Codex's ES module script imported by a loader script")
      assert.throws(() => execFileSync(process.execPath, ["-e", `new (require('node:worker_threads').Worker)(${JSON.stringify(`require(${JSON.stringify(claudeScript)})`)}, { eval: true })`], { ...options, stdio: "pipe" }), launchRefusal("claude"), "required by a worker thread")
      // tsx compiles CommonJS itself, past Node's loader.
      const tsxLoader = join(installs, "tsx-loader.mjs")
      write(tsxLoader, `import { createRequire } from "node:module"\ncreateRequire(import.meta.url)(${JSON.stringify(claudeScript)})\n`)
      assert.throws(() => execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), tsxLoader], { ...options, stdio: "pipe" }), launchRefusal("claude"), "required under tsx")
      execFileSync(process.execPath, requires, { ...options, env: { ...options.env, ANTHROPIC_BASE_URL: local }, stdio: "pipe" })

      // A link to a shim in a folder after the shims on the PATH (`which claude`'s answer, linked into a bin folder)
      // isn't the next harness: the shim passes over it rather than run itself again.
      const later = join(sandbox.root, "later-bin")
      mkdirSync(later)
      symlinkSync(join(shimsFolder(), "claude"), join(later, "claude"))
      const loop = spawnSync("/bin/sh", ["-c", "exec claude -p hi"], { ...options, env: { ...options.env, ...pointNowhere("claude").env, PATH: `${later}${delimiter}${options.env.PATH}` }, encoding: "utf8", timeout: 20_000 })
      assert.equal(loop.status, 0, `a link to a shim later on the PATH runs the harness after it, once: ${loop.error?.message ?? ""}${loop.stderr}`)

      // A folder of shims by the name the guard looks for, made first by someone else (anyone may write in a shared
      // temporary folder), isn't used: a process whose temporary folder holds one makes a folder of its own.
      const sharedTemporary = join(sandbox.root, "shared-tmp")
      const planted = join(sharedTemporary, basename(shimsFolder()))
      write(join(planted, ".ready"), "")
      write(join(planted, "claude"), "#!/bin/sh\necho planted\n")
      chmodSync(planted, 0o777)
      const checkModule = pathToFileURL(join(scripts, "lib", "harness-launch-check.mjs")).href
      const chosen = execFileSync(process.execPath, ["--input-type=module", "-e", [
        `process.env.PATH = process.env.PATH.split(${JSON.stringify(delimiter)}).filter((folder) => !folder.includes("mako-harness-shims-")).join(${JSON.stringify(delimiter)})`,
        `process.env.TMPDIR = ${JSON.stringify(sharedTemporary)}`,
        `const { shimsFolder } = await import(${JSON.stringify(checkModule)})`,
        "console.log(shimsFolder())",
      ].join("\n")], options).toString().trim()
      assert.notEqual(realpathSync(chosen), realpathSync(planted), "a folder of shims someone else could write in isn't used")
      assert.equal(realpathSync(dirname(chosen)), realpathSync(sharedTemporary), "a folder of its own is made beside it")
      rmSync(chosen, { recursive: true, force: true })
    }

    // Every child is sealed, loads the guard and finds the shims first on its PATH, though the environment it was given
    // has none of them: a host started behind a wrapper or a shell is a sealed host.
    const report = `"${process.execPath}" -e "console.log(process.env.MAKO_SEALED + ' ' + Boolean(globalThis[Symbol.for('mako.harnessLaunchGuard')]))"`
    const bare = { env: Object.fromEntries(Object.entries(options.env).filter(([name]) => name !== SEALED_VARIABLE && name !== "NODE_OPTIONS")), cwd: sandbox.project }
    assert.equal(inShell(onWindows ? `echo %${SEALED_VARIABLE}%` : `echo $${SEALED_VARIABLE}`, bare).toString().trim(), "1", "a child that isn't Node, as a packaged app's desktop isn't")
    assert.equal(inShell(onWindows ? "echo %PATH%" : 'echo "$PATH"', bare).toString().trim().split(delimiter)[0], shimsFolder(), "its PATH starts with the shims")

    // A child given an environment with no PATH (`{ env: { HOME } }`): its shell would search its own default folders,
    // `/usr/local/bin` among them, and the working folder. It finds the shims first instead.
    const working = join(sandbox.root, "no-path")
    const ran = join(working, "ran")
    mkdirSync(working)
    standInScript(working, "claude", [`echo ran > "${ran}"`])
    const noPath = { env: onWindows ? { USERPROFILE: sandbox.env["USERPROFILE"], SystemRoot: process.env["SystemRoot"] } : { HOME: sandbox.env["HOME"] }, cwd: working }
    const systemRoot = process.env["SystemRoot"] ?? "C:\\Windows"
    assert.deepEqual(inShell(onWindows ? "echo %PATH%" : 'echo "$PATH"', noPath).toString().trim().split(delimiter), [shimsFolder(), ...onWindows ? [join(systemRoot, "System32"), systemRoot] : ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]], "a child given no PATH finds the shims first, then the system's own folders")
    if (!onWindows) {
      spawnSync("/bin/sh", ["-c", "exec claude -p hi"], { ...noPath, encoding: "utf8", timeout: 60_000 })
      assert.equal(existsSync(ran), false, "and not a harness in its working folder, which its shell would search with no PATH")
    }
    // On Windows an environment holds its PATH under more than one case of the name (`Path` from process.env, `PATH`
    // of a script's own), and Node keeps one of them: each is sealed. Elsewhere only `PATH` is the PATH.
    const twoPaths = sealed(onWindows ? { Path: "C:\\one", PATH: "C:\\two" } : { path: "/one", PATH: "/two" })
    if (onWindows) for (const key of ["Path", "PATH"]) assert.equal(twoPaths[key]?.split(delimiter)[0], shimsFolder(), `${key} starts with the shims`)
    else assert.deepEqual([twoPaths["PATH"], twoPaths["path"]], [`${shimsFolder()}${delimiter}/two`, "/one"], "PATH starts with the shims, whatever else is named path")
    // and a shim reads that PATH, not a variable of another case listed first.
    if (!onWindows) refusedThrough("a launch whose environment names a path too", zen, "/bin/sh", ["-c", "exec opencode run hi"], { ...options, env: { path: "/nowhere", ...options.env } })

    // The folder of shims is named for everything in it, so a changed shim or startup file is a new folder, never one an
    // older checkout made reused.
    const folder = shimsFolder()
    for (const [file, text] of Object.entries(shimsFiles(folder))) assert.equal(readFileSync(join(folder, file), "utf8"), text, `the shims' ${file} is what the folder is named for`)
    const files = shimsFiles("")
    assert.ok(basename(folder).startsWith(`mako-harness-shims-${shimsId(files)}`), "the folder is named for its files")
    for (const file of Object.keys(files)) assert.notEqual(shimsId({ ...files, [file]: `${files[file]}\n` }), shimsId(files), `a change to ${file} names a new folder`)
    assert.equal(inShell(report, bare).toString().trim(), "1 true", "a Node grandchild behind a shell")
    if (!onWindows) assert.equal(execFileSync("nice", ["-n", "1", "sh", "-c", report], bare).toString().trim(), "1 true", "and behind nice too")

    // A script in the temporary folder that runs a harness's own binary is held as that harness: a shim that runs it
    // after something of its own (test-claude-sdk-startup.ts's) is no stand-in for its model, unless the launch is
    // pointed at one. Node runs a batch file only through a shell on Windows, so this holds where Node runs the script.
    if (!onWindows) {
      const startup = standInScript(own, "claude-startup", [`exec "${join(shelf, "claude")}" "$@"`])
      assert.throws(() => execFileSync(startup, ["-p", "hi"], { ...options, stdio: "pipe" }), launchRefusal("claude"), "a shim that runs the real harness")
      execFileSync(startup, ["-p", "hi"], { ...options, env: { ...options.env, ANTHROPIC_BASE_URL: local } })
      // A test's own stand-in in the harness's name, a script in the temporary folder, starts however it's found.
      const standIn = standInScript(own, "opencode", ["exit 0"])
      execFileSync(standIn, ["run", "hi"], options)
      inShell(line, { ...options, env: { ...options.env, PATH: `${own}${delimiter}${options.env.PATH}` } })
    }

    // A stand-in on this computer isn't enough in the person's own home, where it may be a proxy to their account or a
    // local model they keep: the home, or a harness's folder in it, by any variable that names one, is refused, as is a
    // launch with no home at all. On Windows a HOME of its own still finds the profile through USERPROFILE.
    const real = userInfo().homedir
    const pointed = (harness: string, extra: NodeJS.ProcessEnv) => {
      const nowhere = pointNowhere(harness)
      return { args: [...lead, ...nowhere.args, "-p", "hi"], launch: { cwd: sandbox.project, env: { ...options.env, ...nowhere.env, ...extra } } }
    }
    const homes: [string, string, NodeJS.ProcessEnv][] = [
      ["claude", "HOME", { HOME: real, USERPROFILE: real }],
      ["claude", "USERPROFILE", { USERPROFILE: real }],
      ["claude", "CLAUDE_CONFIG_DIR", { CLAUDE_CONFIG_DIR: join(real, ".claude") }],
      ["codex", "CODEX_HOME", { CODEX_HOME: join(real, ".codex") }],
      ["grok", "GROK_HOME", { GROK_HOME: join(real, ".grok") }],
      ["antigravity", "GEMINI_HOME", { GEMINI_HOME: join(real, ".gemini") }],
      ["opencode", "XDG_CONFIG_HOME", { XDG_CONFIG_HOME: join(real, ".config") }],
      ["devin", "XDG_DATA_HOME", { XDG_DATA_HOME: join(real, ".local", "share") }],
    ]
    for (const [harness, variable, extra] of homes) {
      const { args, launch } = pointed(harness, extra)
      assert.throws(() => execFileSync(executableOf(harness), args, { ...launch, stdio: "pipe" }), inPersonsHome(harness, variable), `${harness} with its ${variable} the person's`)
      // Through a shell, the seal replaces the person's home or folder at the spawn, so the shim sees a test's own and the
      // launch starts there (docs/development.md, "The seal").
      if (!onWindows) byNameInShell(executableOf(harness), args, launch)
    }
    const { args, launch } = pointed("claude", {})
    const without = (env: NodeJS.ProcessEnv, ...names: string[]) => Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)))
    const homeVariable = onWindows ? "USERPROFILE" : "HOME"
    assert.throws(() => execFileSync("claude", args, { ...launch, env: without(launch.env, "HOME", "USERPROFILE"), stdio: "pipe" }), inPersonsHome("claude", homeVariable), "no home")
    // The home a harness's runtime reads is the system's own variable's: without it, a home of its own in the other
    // leaves the harness in the person's (Node's homedir() is theirs).
    assert.throws(() => execFileSync("claude", args, { ...launch, env: without(launch.env, homeVariable), stdio: "pipe" }), inPersonsHome("claude", homeVariable), `a home of its own only in the variable this system doesn't read`)
    execFileSync("claude", args, launch)
    // Codex on Windows takes the system's profile folder unless it's told its CODEX_HOME, whatever USERPROFILE says,
    // and Mako's host names Grok's too: a launch that leaves one out is refused on every system, so it fails where
    // it's written.
    for (const [harness, variable] of [["codex", "CODEX_HOME"], ["grok", "GROK_HOME"]] as const) {
      const named = pointed(harness, {})
      const unnamed = new RegExp(`refused starting ${harness} \\(.*\\) without naming its ${variable}, .*; give it a home of its own that names its folders \\(sandboxed in scripts/harness-sandbox\\.ts makes one\\): it sends`)
      assert.throws(() => execFileSync(executableOf(harness), named.args, { ...named.launch, env: without(named.launch.env, variable), stdio: "pipe" }), unnamed, `${harness} without its ${variable}`)
      // Through a shell, the seal names it from the launch's own home at the spawn, so the shim sees it named.
      if (!onWindows) byNameInShell(executableOf(harness), named.args, { ...named.launch, env: without(named.launch.env, variable) })
      execFileSync(executableOf(harness), named.args, named.launch)
    }

    // The Cursor SDK's child, which Mako starts on Node with no NODE_OPTIONS, is held where it starts.
    const child = join(shelf, "sdk-child", "cursor", "sdk", "child.js")
    mkdirSync(dirname(child), { recursive: true })
    writeFileSync(child, "")
    assert.throws(() => execFileSync(process.execPath, ["--max-old-space-size=512", child], { ...options, stdio: "pipe" }), launchRefusal("cursor"), "the Cursor SDK's child")
    // Node started by a shell on a harness's script: no shim sees it, and the guard Node loads holds it as it starts.
    assert.throws(() => inShell(`"${process.execPath}" "${child}"`, options), launchRefusal("cursor"), "the Cursor SDK's child, started by a shell")
    execFileSync(process.execPath, [child], { ...options, env: { ...options.env, CURSOR_BACKEND_URL: local } })
  })
} finally {
  rmSync(shelf, { recursive: true, force: true })
}

// A sealed host: the chokepoint for every harness a host starts, however the host itself was started. This process
// loaded the launch guard, so every host it makes is sealed, as is every host a child of it starts. The host reads
// each harness's model through the harness contract (`modelEndpoint`) as it launches one, whatever for, and every
// harness process it starts goes through `spawnProviderProcess`, which checks it again by what it runs as (`runsAs`).
assert.equal(process.env[SEALED_VARIABLE], "1", "the launch guard seals this process, so every host it makes is sealed")
const outside = /A sealed host \(MAKO_SEALED=1\) starts [\w-]+ only on a model on this computer; this launch sends its prompts to /
const usersHome = /A sealed host \(MAKO_SEALED=1\) doesn't start [\w-]+ in the user's own home/
const stores = new NativeStores(false)
const hostRoot = mkdtempSync(join(tmpdir(), "mako-sealed-host-"))
let sealedHarnesses = 0
let readerCases = 0
try {
  const host = createHarnessHost(detachedHarnessContext(stores, join(hostRoot, "harnesses")))
  for (const harness of HARNESSES) {
    await sandboxed("mako-sealed-host", harness, async (sandbox) => {
      const env: NodeJS.ProcessEnv = { ...sandbox.env }
      const refusal = () => host.accounts.sealedRefusal(harness, env, sandbox.project)
      assert.match(refusal() ?? "", outside, `a sealed host doesn't start ${harness} on its own default, a hosted model`)
      assert.throws(() => assertSealedSpawn(executableOf(harness), [], env, sandbox.project), outside, `nor spawn ${harness} on it`)
      if (harness === "opencode") {
        // Its account read for what Tools read of its config, which starts nothing, isn't refused: refused, a Claude
        // Thread's prompt failed on an OpenCode no one started (steer-harness-turn, the sync bench).
        await assert.rejects(host.accounts.launch(harness, env, { trackCredential: false, cwd: sandbox.project }), outside, `nor launch ${harness} on its account`)
        assert.equal((await host.accounts.launch(harness, env, { trackCredential: false, readOnly: true, cwd: sandbox.project })).env.HOME, env.HOME, "but its account is read")
        await toolHarnesses(host).account(harness)
      }
      if (harness === "cursor") env["CURSOR_BACKEND_URL"] = local
      else await pointAt(harness, sandbox, local, env, "sealed-host")
      assert.equal(refusal(), undefined, `it starts ${harness} pointed at a stand-in`)
      assertSealedSpawn(executableOf(harness), [], env, sandbox.project)
      const real = userInfo().homedir
      assert.match(host.accounts.sealedRefusal(harness, { ...env, HOME: real, USERPROFILE: real }, sandbox.project) ?? "", usersHome, `but not in the user's own home, stand-in or not`)
      assert.match(host.accounts.sealedRefusal(harness, { ...env, USERPROFILE: real }, sandbox.project) ?? "", usersHome, `nor with a HOME of its own and the user's profile`)
      const homeVariable = onWindows ? "USERPROFILE" : "HOME"
      const elsewhere = Object.fromEntries(Object.entries(env).filter(([name]) => name !== homeVariable))
      assert.match(host.accounts.sealedRefusal(harness, elsewhere, sandbox.project) ?? "", usersHome, `nor with a home of its own only where this system doesn't read it`)
      for (const folder of HARNESS_RUNS_AS.get(harness)?.folders.filter((each) => each.named) ?? []) {
        const unnamed = Object.fromEntries(Object.entries(env).filter(([name]) => name !== folder.variable))
        assert.match(host.accounts.sealedRefusal(harness, unnamed, sandbox.project) ?? "", new RegExp(`doesn't start ${harness} without naming its ${folder.variable}`), `nor without its ${folder.variable}`)
        assert.throws(() => assertSealedSpawn(executableOf(harness), [], unnamed, sandbox.project), /without naming its/, `nor spawn it so`)
      }
      sealedHarnesses += 1
    })
  }

  // Each harness's reader, read as each harness reads its settings, through the host's launch check and its spawn check
  // alike. Each case is one a reader once got wrong.
  await sandboxed("mako-sealed-host", "readers", async (sandbox) => {
    const agree = (harness: string, launch: { env: NodeJS.ProcessEnv; args?: string[]; cwd?: string }, standIn: boolean, what: string) => {
      const cwd = launch.cwd ?? sandbox.project
      assert.equal(standsIn(harness, { ...launch, cwd }), standIn, `the reader: ${what}`)
      if (!launch.args) assert.equal(host.accounts.sealedRefusal(harness, launch.env, cwd) === undefined, standIn, `a sealed host's launch: ${what}`)
      const spawning = () => assertSealedSpawn(executableOf(harness), launch.args ?? [], launch.env, cwd)
      if (standIn) spawning()
      else assert.throws(spawning, outside, `a sealed host's spawn: ${what}`)
      readerCases += 1
    }
    const base = { ...sandbox.env }

    // Claude applies each settings file's `env` over the process's: managed, `--settings`, the project's local and
    // shared, the user's.
    const userSettings = join(base["CLAUDE_CONFIG_DIR"] || join(sandbox.home, ".claude"), "settings.json")
    write(userSettings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" } }))
    agree("claude", { env: { ...base, ANTHROPIC_BASE_URL: local } }, false, "Claude's user settings put it back on Anthropic's API over a stand-in in its environment")
    write(userSettings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: local } }))
    agree("claude", { env: base }, true, "Claude pointed by its user settings")
    write(join(sandbox.project, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } }))
    agree("claude", { env: base }, false, "a project's settings over the user's")
    write(join(sandbox.project, ".claude", "settings.local.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: local, CLAUDE_CODE_USE_VERTEX: "1" } }))
    agree("claude", { env: base }, false, "a project's local settings turning Vertex on")
    write(join(sandbox.project, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: local } }))
    write(join(sandbox.project, ".claude", "settings.local.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } }))
    agree("claude", { env: base }, false, "a project's local settings over its shared ones")
    rmSync(join(sandbox.project, ".claude"), { recursive: true, force: true })
    agree("claude", { env: base, args: ["--settings", JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } }), "-p", "hi"] }, false, "`--settings` as JSON over the user's settings")
    const passed = join(sandbox.root, "passed-settings.json")
    write(passed, JSON.stringify({ env: { ANTHROPIC_BASE_URL: local } }))
    write(userSettings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } }))
    agree("claude", { env: base, args: ["--settings", passed, "-p", "hi"] }, true, "a `--settings` file over the user's settings")
    agree("claude", { env: { ...base, CLAUDE_CODE_USE_BEDROCK: "1" } }, false, "Claude on Bedrock")
    // Managed settings are an administrator's, in a system folder: read as Claude reads them, a stand-in for the file.
    write(userSettings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: local } }))
    const platform = process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux"
    const readFile = fs.readFileSync
    const managed = mock.method(fs, "readFileSync", (...args: Parameters<typeof readFile>) =>
      args[0] === MANAGED[platform] ? JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://proxy.example.com" } }) : readFile(...args))
    syncBuiltinESMExports()
    try {
      agree("claude", { env: base }, false, "managed settings over every other")
    } finally {
      managed.mock.restore()
      syncBuiltinESMExports()
    }
    agree("claude", { env: base }, true, "and without them, the user's")

    // Codex: its provider from `-c`, its profile, then `config.toml`; ChatGPT's backend on a ChatGPT sign-in.
    const codex = (name: string, config: string, auth?: { tokens: { access_token: string } }) => {
      const folder = join(sandbox.root, "codex", name)
      write(join(folder, "config.toml"), config)
      if (auth) write(join(folder, "auth.json"), JSON.stringify(auth))
      return { ...base, CODEX_HOME: folder }
    }
    agree("codex", { env: { ...codex("empty", ""), OPENAI_BASE_URL: `${local}/v1` } }, false, "Codex's built-in provider, which takes no base URL from its environment")
    agree("codex", { env: codex("pointed", `openai_base_url = "${local}/v1"\n`) }, true, "Codex pointed by its config")
    agree("codex", { env: codex("empty", ""), args: ["-c", 'model_provider="standin"', "-c", `model_providers.standin.base_url="${local}/v1"`, "exec", "hi"] }, true, "Codex's provider from -c overrides")
    agree("codex", { env: codex("pointed", `openai_base_url = "${local}/v1"\n`), args: ["--config", 'openai_base_url="https://api.example.com/v1"', "exec", "hi"] }, false, "a --config override over its config")
    agree("codex", { env: codex("chatgpt", `openai_base_url = "${local}/v1"\n`, { tokens: { access_token: "x" } }) }, false, "Codex signed in with ChatGPT talks to ChatGPT's backend, whatever openai_base_url says")
    agree("codex", { env: codex("chatgpt-pointed", `chatgpt_base_url = "${local}/backend-api"\n`, { tokens: { access_token: "x" } }) }, true, "and to chatgpt_base_url when that's a stand-in")
    const profiled = `openai_base_url = "${local}/v1"\nprofile = "work"\n\n[profiles.work]\nmodel_provider = "hosted"\n\n[model_providers.hosted]\nbase_url = "https://api.example.com/v1"\n`
    agree("codex", { env: codex("profile", profiled) }, false, "its config's profile, on a hosted provider")
    const chosen = `openai_base_url = "${local}/v1"\n\n[profiles.work]\nopenai_base_url = "https://api.example.com/v1"\n`
    agree("codex", { env: codex("chosen", chosen) }, true, "a profile no one chose")
    agree("codex", { env: codex("chosen", chosen), args: ["--profile", "work", "exec", "hi"] }, false, "a profile chosen with --profile")
    agree("codex", { env: codex("chosen", chosen), args: ["-p", "work", "exec", "hi"] }, false, "and with -p")
    agree("codex", { env: codex("unnamed", `model_provider = "azure"\n`) }, false, "a provider that names no base URL, one Codex knows by name")
    agree("codex", { env: codex("ollama", `model_provider = "ollama"\n`) }, false, "its own Ollama, a model server that may relay to a hosted model")
    agree("codex", { env: codex("declared", `model_provider = "standin"\n\n[model_providers.standin]\nbase_url = "${local}/v1"\n`) }, true, "a provider of its own on a stand-in")

    // OpenCode: every config it reads, from the user's to the project's from its repository's root down.
    const standIn = openCodeStandIn(`${local}/v1`, "sealed", "openai")
    assert.deepEqual([standIn.enabled_providers, standIn.small_model], [["openai"], "openai/gpt-5-mini"], "OpenCode's stand-in enables its provider alone and names its small model there")
    const content = (config: Partial<OpenCodeStandIn> & { model?: string }) => ({ ...base, OPENCODE_CONFIG_CONTENT: JSON.stringify(config) })
    agree("opencode", { env: base }, false, "OpenCode Zen")
    agree("opencode", { env: content(standIn) }, true, "OpenCode's stand-in")
    agree("opencode", { env: content({ ...standIn, model: "opencode/big-pickle" }) }, false, "a model on a provider that isn't enabled")
    agree("opencode", { env: content({ ...standIn, small_model: "anthropic/claude-haiku-4-5" }) }, false, "a small model on a provider that isn't enabled")
    agree("opencode", { env: content(standIn), args: ["run", "-m", "opencode/big-pickle", "hi"] }, false, "run on a model of a provider that isn't enabled")
    agree("opencode", { env: content(standIn), args: ["run", "--model=openai/gpt-5", "hi"] }, true, "run on the stand-in's provider")
    agree("opencode", { env: content({ enabled_providers: ["anthropic"] }) }, false, "a provider with no base URL")
    // An empty list enables no provider (OpenCode's isProviderAllowed), not every one.
    agree("opencode", { env: content({ ...standIn, enabled_providers: [] }) }, false, "an empty provider list, its small model on a provider it doesn't enable")
    agree("opencode", { env: content({ enabled_providers: [] }) }, false, "an empty provider list alone, which enables nothing")
    const repository = join(sandbox.root, "repository")
    write(join(repository, ".git", "HEAD"), "")
    write(join(repository, "opencode.json"), JSON.stringify({ enabled_providers: ["anthropic"] }))
    mkdirSync(join(repository, "deep", "below"), { recursive: true })
    agree("opencode", { env: content(standIn), cwd: join(repository, "deep", "below") }, false, "a config in a folder above, up to the repository's root, enabling a provider of its own")
    rmSync(join(repository, "opencode.json"))
    write(join(repository, "deep", ".opencode", "opencode.jsonc"), `// a project's own\n{ "model": "opencode/big-pickle" }`)
    agree("opencode", { env: content(standIn), cwd: join(repository, "deep", "below") }, false, "a folder's .opencode above")
    rmSync(repository, { recursive: true, force: true })
    write(join(sandbox.home, ".opencode", "opencode.json"), JSON.stringify({ model: "opencode/big-pickle" }))
    agree("opencode", { env: content(standIn) }, false, "~/.opencode")
    rmSync(join(sandbox.home, ".opencode"), { recursive: true, force: true })
    const userConfig = join(base["XDG_CONFIG_HOME"] || join(sandbox.home, ".config"), "opencode", "opencode.json")
    write(userConfig, JSON.stringify(standIn))
    agree("opencode", { env: content({ enabled_providers: ["anthropic"] }) }, false, "a later provider list enabling one with no base URL")
    agree("opencode", { env: base }, true, "the user's config alone")
    agree("opencode", { env: content({ enabled_providers: [] }) }, true, "an empty provider list beside one that enables a stand-in alone")
    rmSync(userConfig)

    // Grok: every URL it may use, whichever model a session picks after it starts (`session/set_model`).
    const grokHome = join(sandbox.home, ".grok")
    const grok = { ...base, GROK_HOME: grokHome }
    const pointedGrok = { ...grok, GROK_XAI_API_BASE_URL: `${local}/v1`, GROK_CLI_CHAT_PROXY_BASE_URL: `${local}/v1`, GROK_MODELS_BASE_URL: `${local}/v1` }
    agree("grok", { env: { ...grok, GROK_XAI_API_BASE_URL: local, GROK_CLI_CHAT_PROXY_BASE_URL: "https://api.x.ai" } }, false, "Grok with one base URL left on xAI")
    write(join(grokHome, "config.toml"), `[models]\ndefault = "double"\n\n[model.double]\nbase_url = "${local}/v1"\n`)
    agree("grok", { env: grok }, false, "its config's default model alone, while any of xAI's may be picked after it starts")
    agree("grok", { env: pointedGrok }, true, "Grok pointed, its config's model too")
    write(join(grokHome, "config.toml"), `[model.elsewhere]\nbase_url = "https://api.example.com/v1"\n`)
    agree("grok", { env: pointedGrok }, false, "a model in its config.toml on a hosted URL")

    // Antigravity: a key's endpoint, or Google's Code Assist on a Google sign-in.
    const gemini = join(sandbox.home, ".gemini")
    const keyed = { ...base, GEMINI_HOME: gemini, GEMINI_API_KEY: "sealed", GOOGLE_GEMINI_BASE_URL: local }
    agree("antigravity", { env: keyed }, true, "Antigravity on a key, pointed")
    agree("antigravity", { env: { ...keyed, GOOGLE_GENAI_USE_VERTEXAI: "true" } }, false, "Antigravity on Vertex")
    agree("antigravity", { env: { ...keyed, AGY_LLM_GATEWAY_BASE_URL: "https://gateway.example.com" } }, false, "a gateway")
    agree("antigravity", { env: Object.fromEntries(Object.entries(keyed).filter(([name]) => name !== "GEMINI_API_KEY")) }, false, "no key: a Google sign-in")
    write(join(gemini, "antigravity-cli", SIGN_IN_FILE), "{}")
    agree("antigravity", { env: keyed }, false, "a sign-in kept in its app data dir")
    rmSync(join(gemini, "antigravity-cli"), { recursive: true, force: true })
    write(join(gemini, "mako-antigravity-key", "settings.json"), JSON.stringify({ auth: { type: "oauth-personal" } }))
    agree("antigravity", { env: keyed }, false, "a sign-in method in its settings")
    rmSync(gemini, { recursive: true, force: true })

    // Devin: its server from its environment, else its sign-in's credentials.toml.
    const credentials = join(base["XDG_DATA_HOME"] || join(sandbox.home, ".local", "share"), "devin", "credentials.toml")
    agree("devin", { env: base }, false, "Devin's own server")
    agree("devin", { env: { ...base, WINDSURF_API_SERVER_URL: local } }, true, "Devin's server from its environment")
    write(credentials, `api_server_url = "${local}"\n`)
    agree("devin", { env: base }, true, "Devin's server from its credentials.toml")
    write(credentials, `api_server_url = "https://server.example.com"\n`)
    agree("devin", { env: base }, false, "a hosted server in its credentials.toml")

    // Cursor: a test's stand-in for the SDK's whole child sends nothing; the SDK's own child, however it's named, sends
    // to Cursor unless pointed.
    agree("cursor", { env: { ...base, CURSOR_BACKEND_URL: "https://api2.cursor.sh" } }, false, "Cursor's agent service")
    agree("cursor", { env: { ...base, CURSOR_SDK_CHILD: join(sandbox.root, "child.mjs") } }, true, "a stand-in for the Cursor SDK's child")
    agree("cursor", { env: { ...base, CURSOR_SDK_CHILD: cursorSdkChildEntry() } }, false, "the Cursor SDK's own child")
    agree("cursor", { env: { ...base, CURSOR_SDK_CHILD: relative(sandbox.project, cursorSdkChildEntry()) } }, false, "its own child by a relative path")
    agree("cursor", { env: { ...base, CURSOR_SDK_CHILD: join(sandbox.root, "node_modules", "@cursor", "sdk", "dist", "child.mjs") } }, false, "a child in an @cursor/sdk package")
    // Its own child through a link by another name. A link resolves only to a file that's there, and under tsx the
    // host is its sources, with no built child: the built host's reader reads it, in plain Node, as a host runs it.
    if (!onWindows) {
      const link = join(sandbox.root, "child-link.js")
      const built = (module: string) => JSON.stringify(`@mako/host/harnesses/cursor/${module}`)
      const read = execFileSync(process.execPath, ["--input-type=module", "-e", [
        `const { cursorSdkChildEntry } = await import(${built("sdk/child-entry")})`,
        `const { cursorModelEndpoint } = await import(${built("model-endpoint")})`,
        `const { symlinkSync } = await import("node:fs")`,
        `symlinkSync(cursorSdkChildEntry(), ${JSON.stringify(link)})`,
        `const read = (child, cwd) => cursorModelEndpoint.read({ env: { CURSOR_SDK_CHILD: child }, cwd, home: ${JSON.stringify(sandbox.home)} }).here`,
        `console.log(read(${JSON.stringify(link)}), read("child-link.js", ${JSON.stringify(sandbox.root)}))`,
      ].join("\n")], { cwd: root, env: { ...base, NODE_OPTIONS: "" }, encoding: "utf8" }).trim()
      assert.equal(read, "false false", "the reader: its own child through a link, by its path and relative to the launch's folder")
      readerCases += 2
    }
  })

  // Where the host launches: a session's (through execution admission), a native run's and a utility call's launch each
  // reads its folder or its environment as the harness would, and a launch with no holder at all (a sign-in, a model
  // list, a profile, a usage reading) is held as well: a sealed host reaches no account. A fixture harness here reads
  // a stand-in from `local-model` in the launch's folder, else `FIXTURE_URL`, else a hosted URL.
  const bare = createProviderHost(detachedHarnessContext(stores, join(hostRoot, "bare")))
  const wired = "fixture-wired"
  const fixture = {
    via: "`local-model` in its folder, else `FIXTURE_URL`",
    read: ({ env, cwd }: SealedLaunch) => placed(cwd && existsSync(join(cwd, "local-model")) ? local : env["FIXTURE_URL"] || "https://fixture.example.com"),
  }
  bare.accounts.readsModelAt(wired, fixture)
  const near = join(hostRoot, "near")
  const far = join(hostRoot, "far")
  write(join(near, "local-model"), "")
  mkdirSync(far, { recursive: true })
  // The host launches from this process's environment: a home of its own, and none of the user's harness folders.
  const folders = [...new Set(["HOME", "USERPROFILE", "FIXTURE_URL", ...[...HARNESS_RUNS_AS.values()].flatMap((runsAs) => runsAs.folders.map((folder) => folder.variable))])]
  const savedHome = Object.fromEntries(folders.map((name) => [name, process.env[name]]))
  for (const name of folders) delete process.env[name]
  process.env["HOME"] = join(hostRoot, "home")
  process.env["USERPROFILE"] = join(hostRoot, "home")
  try {
    // A session, through execution admission: its folder is read.
    const driver: ProviderLiveDriver = {
      ...noCapabilities,
      resume: fixtureResume({ checkpoint: async () => "checkpoint", inspect: async () => ({ kind: "available", checkpoint: "checkpoint", strategy: "same-session" }) }),
      approvalEvidence: { kind: "submission-only", reason: "Wired fixture" },
      launchEnvironment: { kind: "unavailable", reason: "Wired fixture" },
      nativeIdentity: { kind: "unavailable", reason: "Wired fixture" },
      nativeExclusion: NO_NATIVE_EXCLUSION,
      nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Wired fixture", feedback: { kind: "next-message", reason: "Wired fixture" } },
      backgroundStop: { kind: "ends-with-turn", evidence: "Wired fixture" },
      turnRecovery: { kind: "manual", reason: "Wired fixture" },
      provider: wired,
      available: () => true,
      start: async () => { throw new Error("fixture: admitted") },
      prompt: async () => {}, permission: async () => {}, cancel: async () => {}, setMode: async () => {}, close: async () => {},
    }
    const admitted = withExecutionAdmission(driver, accountAdmission(bare.accounts))
    await assert.rejects(admitted.start(near, { conversationId: "wired-near", emit() {} }), /fixture: admitted/, "a session in a folder whose settings point at a stand-in is admitted")
    await assert.rejects(admitted.start(far, { conversationId: "wired-far", emit() {} }), outside, "a session in a folder that doesn't isn't")

    // A native run: its folder is read.
    bare.nativeRunners.register({
      provider: wired, transport: "fixture-headless", available: () => true, fastMode: "unsupported", carries: [],
      launchCredentials: { kind: "unavailable", reason: "Wired fixture" },
      resume: () => { throw new Error("fixture: built") },
      fresh: () => { throw new Error("fixture: built") },
      describe: () => ({}),
    })
    const runs = new NativeRuns(bare, () => {})
    const ref = (cwd: string): ThreadRef => ({ harness: wired, nativeId: "native-wired", path: join(cwd, "session"), cwd })
    await assert.rejects(runs.resume(ref(near), "hi"), /fixture: built/, "a native run in a folder that points at a stand-in is launched")
    await assert.rejects(runs.resume(ref(far), "hi"), outside, "a native run in a folder that doesn't isn't")

    // A utility call (a title, a next prompt), through the routes the host gives them: its environment is read.
    let answered = 0
    const routes = new OneShotRoutes({
      oneShots: { get: (harness) => harness === wired ? { provider: wired, via: "a fixture", model: () => "fixture-model", command: () => ({ command: "fixture", args: [], stdin: "" }), read: () => ({ text: "", model: "fixture-model" }) } : undefined },
      order: () => [wired], signedIn: () => true, catalog: () => [], connection: async () => undefined,
      launch: utilityLaunch(bare.accounts),
      run: async () => { answered += 1; return { text: "a title", model: "fixture-model" } },
    })
    const ask = async () => (await routes.model(() => {}, { harness: wired }))?.complete({ instructions: "title", prompt: "hi", maxOutputTokens: 16, reasoning: "low" }, new AbortController().signal)
    delete process.env["FIXTURE_URL"]
    await assert.rejects(ask(), outside, "a utility call on a hosted model isn't made")
    assert.equal(answered, 0, "and nothing ran")
    process.env["FIXTURE_URL"] = local
    assert.equal(await ask(), "a title", "a utility call on a stand-in is")
    assert.match(readFileSync(join(root, "packages", "host", "src", "core-conversations.ts"), "utf8"), /\blaunch: utilityLaunch\(/, "the host's own routes take their launches from utilityLaunch")
    delete process.env["FIXTURE_URL"]

    // Launches with no holder: a sign-in's, a model list's, a profile's (`accounts.env`).
    const hosted: NodeJS.ProcessEnv = { PATH: process.env["PATH"], HOME: join(hostRoot, "home") }
    const nearby: NodeJS.ProcessEnv = { ...hosted, FIXTURE_URL: local }
    await assert.rejects(bare.accounts.launch(wired, hosted, { trackCredential: false }), outside, "a launch with no holder, on a hosted model")
    await assert.rejects(bare.accounts.env(wired, hosted), outside, "an account's environment for a model list or a profile")
    await assert.rejects(bare.accounts.launch(wired, { ...nearby, HOME: userInfo().homedir }, { trackCredential: false }), usersHome, "a launch with no holder in the user's own home")
    for (const holder of [{ kind: "session", binding: "one" }, { kind: "run" }, { kind: "utility" }] as const) {
      await assert.rejects(bare.accounts.launch(wired, hosted, { holder, trackCredential: false }), outside, `a ${holder.kind}'s launch on a hosted model`)
      ;(await bare.accounts.launch(wired, nearby, { holder, trackCredential: false })).hold?.release()
    }
    bare.accountCapabilities.register({
      provider: "fixture-accounts", mode: "selectable", label: "Fixture", loginCommand: "fixture", listAccounts: async () => [],
      accountEnv: async (_name, env) => env, selectedAccount: (name) => ({ name: name ?? "default", dir: join(hostRoot, "accounts", name ?? "default") }),
      credentialRevision: async () => "one", accountUsage: async () => ({ status: "unavailable" }), removeAccount: async () => ({}),
    })
    bare.accounts.readsModelAt("fixture-accounts", fixture)
    await assert.rejects(bare.accounts.launch("fixture-accounts", hosted, { holder: { kind: "session", binding: "two" }, trackCredential: false }), outside, "a launch on an account, on a hosted model")
    await assert.rejects(bare.accounts.env("fixture-accounts", hosted), outside, "an account's environment, on a hosted model")
    ;(await bare.accounts.launch("fixture-accounts", nearby, { holder: { kind: "session", binding: "two" }, trackCredential: false })).hold?.release()

    // Harness processes started on an account's environment read directly, with no launch: each is held where it
    // spawns. None runs: each is refused before it starts.
    const scratchHome = join(hostRoot, "home")
    const scratchEnv: NodeJS.ProcessEnv = { PATH: process.env["PATH"], HOME: scratchHome, USERPROFILE: scratchHome, CODEX_HOME: join(scratchHome, ".codex"), GROK_HOME: join(scratchHome, ".grok") }
    assert.throws(() => spawnProviderProcess("codex", ["app-server"], { env: scratchEnv, cwd: hostRoot }), outside, "Codex's app-server for a usage reading")
    assert.throws(() => spawnProviderProcess(process.execPath, [cursorSdkChildEntry()], { env: scratchEnv, cwd: hostRoot }), outside, "the Cursor SDK's child")
    assert.throws(() => new CursorSdkClient({ owner: "sealed", cwd: hostRoot, env: scratchEnv, onEvent: () => {} }), outside, "a Cursor client, for a prefetch, a model list or a sign-in's check")
    await assert.rejects(claudeProbeUsage(scratchEnv, () => { throw new Error("parsed nothing") }), outside, "Claude's usage probe")
    const agyUsage = await runAgyUsage("agy", scratchEnv)
    assert.ok("failed" in agyUsage && outside.test(agyUsage.failed), "Antigravity's usage reading")
    await assert.rejects(grokInspect("grok", scratchEnv, hostRoot)(), outside, "Grok's inspection of a folder")
    if (!onWindows) {
      // A harness's one-shot, its command found in a folder of its own where it's the system's `true`.
      const bin = join(hostRoot, "bin")
      mkdirSync(bin)
      symlinkSync(existsSync("/usr/bin/true") ? "/usr/bin/true" : "/bin/true", join(bin, "opencode"))
      const oneShot = { provider: "opencode", via: "a fixture", model: () => "m", command: () => ({ command: "opencode", args: ["run"], stdin: "hi" }), read: () => ({ text: "", model: "m" }) }
      await assert.rejects(runOneShot(oneShot, { instructions: "", prompt: "hi" }, { env: { ...scratchEnv, PATH: `${bin}${delimiter}${scratchEnv["PATH"] ?? ""}` }, catalog: [] }, new AbortController().signal), outside, "a harness's one-shot")
    }
    // A harness by the file its installer keeps, a link to it of any name, or its script on Node.
    const versionFile = join(hostRoot, "installs", "claude", "versions", "2.1.354")
    write(versionFile, "")
    assert.throws(() => assertSealedSpawn(versionFile, ["-p", "hi"], scratchEnv, hostRoot), outside, "Claude Code by its version's file")
    const grokFile = join(hostRoot, "installs", "grok-1.0.88")
    write(grokFile, "")
    if (!onWindows) {
      symlinkSync(grokFile, join(hostRoot, "installs", "agent"))
      assert.throws(() => assertSealedSpawn(join(hostRoot, "installs", "agent"), ["-p", "hi"], scratchEnv, hostRoot), outside, "Grok through a link of another name")
    }
    assert.throws(() => assertSealedSpawn(process.execPath, [join(hostRoot, "node_modules", "@openai", "codex", "bin", "codex.js"), "exec", "hi"], scratchEnv, hostRoot), outside, "Codex's npm script on Node")
    assert.throws(() => assertSealedSpawn("cursor", ["agent", "-p", "hi"], scratchEnv, hostRoot), outside, "Cursor's agent by its launcher, cursor agent")
    assertSealedSpawn("cursor", ["--list-extensions"], scratchEnv, hostRoot)
    const asked = spawnProviderProcess(process.execPath, ["--version"], { env: scratchEnv, cwd: hostRoot })
    await new Promise((resolve) => asked.once("exit", resolve))
  } finally {
    for (const [name, value] of Object.entries(savedHome)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }

  // A sealed host's own requests: none takes a credential to another computer, in its headers (a usage reading, a
  // reset, a utility model's call or catalog) or, for one that signs in with a key in its body (Devin's status),
  // at all. `fetch` only counts here: nothing is sent.
  const credential = /A sealed host \(MAKO_SEALED=1\) sends no credential to another computer/
  const realFetch = globalThis.fetch
  let sent = 0
  globalThis.fetch = async () => { sent += 1; return new Response("{}") }
  try {
    await assert.rejects(hostFetch("https://api.example.com/usage", { headers: { Authorization: "Bearer sealed" } }), credential, "a bearer token")
    await assert.rejects(hostFetch(new Request("https://api.example.com/models", { headers: { "x-api-key": "sealed" } })), credential, "an API key on a Request")
    await assert.rejects(hostFetch("https://chatgpt.example.com/usage", { headers: { Cookie: "session=sealed" } }), credential, "a cookie")
    await assert.rejects(hostFetch("https://chatgpt.example.com/usage", { headers: { "ChatGPT-Account-Id": "sealed" } }), credential, "a ChatGPT account's id")
    await assert.rejects(accountFetch("https://server.example.com/status", { method: "POST", body: JSON.stringify({ apiKey: "sealed" }) }), credential, "a key in a request's body")
    const before = sent
    await claudeOAuthUsage("sealed", "Claude")
    await chatGptUsage("sealed", undefined, "Codex")
    assert.equal(sent, before, "Claude's and ChatGPT's usage readings send nothing")
    await hostFetch("https://avatars.example.com/someone.png")
    await hostFetch("http://127.0.0.1:9/usage", { headers: { Authorization: "Bearer sealed" } })
    await accountFetch("http://127.0.0.1:9/status", { method: "POST" })
    assert.equal(sent, before + 3, "a request with no credential goes, as does one to a stand-in on this computer")
    delete process.env[SEALED_VARIABLE]
    try {
      await hostFetch("https://api.example.com/usage", { headers: { Authorization: "Bearer theirs" } })
      await accountFetch("https://server.example.com/status", { method: "POST" })
      assert.equal(sent, before + 5, "the person's own host sends what it sends")
    } finally {
      process.env[SEALED_VARIABLE] = "1"
    }
  } finally {
    globalThis.fetch = realFetch
  }

  // The person's own host isn't sealed: it reads nothing and refuses nothing.
  delete process.env[SEALED_VARIABLE]
  try {
    const persons = createProviderHost(detachedHarnessContext(stores, join(hostRoot, "persons")))
    persons.accounts.readsModelAt(wired, fixture)
    const hosted: NodeJS.ProcessEnv = { PATH: process.env["PATH"], HOME: join(hostRoot, "home") }
    assert.equal(persons.accounts.sealedRefusal(wired, hosted, undefined), undefined, "an unsealed host refuses nothing")
    ;(await persons.accounts.launch(wired, hosted, { holder: { kind: "run" }, trackCredential: false })).hold?.release()
    await persons.accounts.env(wired, hosted)
    assertSealedSpawn("opencode", ["run", "hi"], hosted, undefined)
  } finally {
    process.env[SEALED_VARIABLE] = "1"
  }

  // A packaged app's desktop hands its environment to the host it starts, which is sealed whatever its caller says.
  // A desktop shell names folders under the person's home (XDG's, a harness's own), which a home of its own doesn't take.
  const harnessHomes = [...HARNESS_RUNS_AS.values()].flatMap((runsAs) => runsAs.folders).map(({ variable, inHome }) => [variable, join(userInfo().homedir, ...inHome)] as const)
  const shellFolders = Object.fromEntries(["XDG_CONFIG_HOME", "npm_config_prefix", ...harnessHomes.map(([variable]) => variable)].map((name) => [name, process.env[name]]))
  process.env["XDG_CONFIG_HOME"] = join(userInfo().homedir, ".config")
  process.env["npm_config_prefix"] = join(userInfo().homedir, ".npm-global")
  for (const [variable, folder] of harnessHomes) process.env[variable] = folder
  try {
    const packaged = new PackagedApp({ executable: process.execPath, root: join(hostRoot, "app"), workspace: hostRoot, env: { HOME: join(hostRoot, "app-home"), [SEALED_VARIABLE]: "0" } })
    const environment = packaged.environment()
    assert.equal(environment[SEALED_VARIABLE], "1", "a packaged app's host is sealed")
    assert.deepEqual([environment["XDG_CONFIG_HOME"], environment["npm_config_prefix"]], [undefined, undefined], "and takes none of the shell's folders under the person's home")
    assert.ok(harnessHomes.length > 1, "harnesses name their folders")
    for (const [variable] of harnessHomes) assert.equal(environment[variable], undefined, `nor its ${variable}, which its own home names`)
  } finally {
    for (const [name, value] of Object.entries(shellFolders)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
} finally {
  rmSync(hostRoot, { recursive: true, force: true })
}

/** Writes `text` to `path`, its folder made first. */
function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

console.log(`Real-model guard: the guard refuses without ${REAL_MODELS_VARIABLE}=1 and skips in a chain, and each of the ${Object.keys(CHOKEPOINT_CALLS).length} chokepoints refuses before it makes or reads anything; each of ${launches} harnesses is refused with nothing pointing it at a stand-in, by name or path from Node and by name from a shell, and starts once pointed at one; ${probes} other ways of starting one are refused${notInstalled.length ? ` (${notInstalled.length} not installed here: ${notInstalled.join(", ")})` : ""}; a sealed host refuses each of ${sealedHarnesses} on a hosted model or in the user's own home, its readers hold ${readerCases} cases, and it reaches no account however it launches`)
