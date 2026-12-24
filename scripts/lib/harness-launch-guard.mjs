/**
 * Loaded into every script that can start a harness (`scripts/test-real-model-guard.ts` holds each to it, directly or
 * through the sealed-run helpers that import it): from then on the process refuses to start a harness CLI whose model
 * isn't a stand-in on this computer, unless the person set `MAKO_REAL_MODELS=1`. A sealed home keeps a harness off the
 * person's accounts, but not off a hosted model that needs no account (OpenCode Zen's free models) or one a fixture
 * key reaches, so the check is on where the harness's model is, read from what it reads (`stand-in-endpoints.mjs`),
 * at the moment it starts. Every launch goes through here, whichever way a script starts it: `spawn`, `execFile`,
 * `exec` and `fork` all start through `ChildProcess.prototype.spawn`, and the synchronous ones are wrapped. A Node
 * child (a host, `npm`, `tsx`) loads this too, through `NODE_OPTIONS`, so a harness it starts is held the same way.
 *
 * Left alone: `--version` and `--help`, which send nothing, and a script a test wrote into the temporary folder in a
 * harness's name, which is that test's stand-in (a Node one runs with this loaded, so what it starts is checked).
 */
import cp from "node:child_process"
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { basename, delimiter, resolve, sep } from "node:path"
import { assertRealModels, realModelsAllowed } from "./real-models.mjs"
import { harnessOf, modelEndpoint } from "./stand-in-endpoints.mjs"
import { z } from "zod"

/** A shell named in a launch's options (`shell: "/bin/zsh"`), rather than `true` for the default. */
const SHELL = z.string()

const INSTALLED = Symbol.for("mako.harnessLaunchGuard")
const SELF = import.meta.url
const HARMLESS = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help"])
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "cmd", "cmd.exe"])
const temporary = (() => {
  const folder = tmpdir()
  try { return [folder, realpathSync(folder)] } catch { return [folder] }
})()

/** The file `command` runs, found on the launch's own PATH, or undefined. */
function located(command, env, cwd) {
  if (command.includes("/") || command.includes("\\")) return resolve(cwd ?? process.cwd(), command)
  const extensions = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""]
  for (const folder of (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean))
    for (const extension of extensions) {
      const path = resolve(folder, command + extension)
      if (existsSync(path) && statSync(path).isFile()) return path
    }
  return undefined
}

/** The first line of a script, or undefined for a binary or a file that can't be read. */
function shebang(path) {
  let handle
  try {
    handle = openSync(path, "r")
    const head = Buffer.alloc(256)
    const read = readSync(handle, head, 0, head.length, 0)
    const line = head.subarray(0, read).toString("utf8").split("\n")[0]
    return line.startsWith("#!") ? line : undefined
  } catch {
    return undefined
  } finally {
    if (handle !== undefined) closeSync(handle)
  }
}

/** Whether `path` is a script a test wrote into the temporary folder. */
function standInScript(path) {
  let real
  try { real = realpathSync(path) } catch { return false }
  return temporary.some((folder) => real.startsWith(folder + sep)) && shebang(real) !== undefined
}

/**
 * Whether `path` runs on Node, so this guard can be loaded into it: Node, a Node script, or Electron, whose main
 * process takes `NODE_OPTIONS` and hands it to the host it starts as Node. A packaged app takes none.
 */
function runsOnNode(path) {
  if (!path) return false
  if (path === process.execPath || /^(node|electron)(\.exe)?$/i.test(basename(path)) || /^Electron( Helper)?$/.test(basename(path))) return true
  let real
  try { real = realpathSync(path) } catch { return false }
  return real === process.execPath || /\bnode\b/.test(shebang(real) ?? "")
}

/** Each command a shell line starts, with the variables set before it: `HOME=x claude -p hi; ls`. */
function shellCommands(line) {
  return line.split(/&&|\|\||[;|&\n()]/).map((part) => part.trim().split(/\s+/).map((word) => word.replace(/^["']|["']$/g, ""))).flatMap((words) => {
    const env = {}
    while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) {
      const [name, ...value] = words.shift().split("=")
      env[name] = value.join("=")
    }
    return words.length && words[0] ? [{ command: words[0], args: words.slice(1), env }] : []
  })
}

/** Refuses starting `command` when it's a harness whose model isn't a stand-in, without the opt-in. */
function check(command, args, env, cwd) {
  const name = basename(command)
  if (SHELLS.has(name.toLowerCase())) {
    const at = args.findIndex((arg) => arg === "-c" || arg === "-lc" || /^\/[cC]$/.test(arg))
    if (at !== -1) for (const each of shellCommands(args.slice(at + 1).join(" "))) check(each.command, each.args, { ...env, ...each.env }, cwd)
    return
  }
  // The Agent SDK's older builds run Claude Code's `cli.js` on Node.
  const script = runsOnNode(command) ? args.find((arg) => !arg.startsWith("-")) : undefined
  const harness = harnessOf(command) ?? (script && /claude-(code|agent-sdk)[\\/]cli\.js$/.test(script) ? "claude" : undefined)
  if (!harness) return
  if (args.length && args.every((arg) => HARMLESS.has(arg))) return
  const path = located(command, env, cwd)
  if (path && standInScript(path)) return
  const { endpoint, standIn } = modelEndpoint(harness, { args, env, cwd })
  if (standIn) return
  try {
    assertRealModels(`starting ${harness} (${[name, ...args.slice(0, 2)].join(" ")}${args.length > 2 ? " …" : ""}) with no stand-in for its model (pointNowhere or pointAt in scripts/scripted-harness-env.ts sets one)`, `prompts to ${endpoint}, which isn't on this computer`)
  } catch (refusal) {
    // Said here too: code that reads a failed start as an answer ("unsure", "not installed") would otherwise hide it.
    process.stderr.write(`${refusal.message}\n`)
    throw refusal
  }
}

/** `NODE_OPTIONS` with this guard in it, for a Node child. */
function withGuard(options = "") {
  return options.includes(SELF) ? options : `${options} --import=${SELF.includes(" ") ? JSON.stringify(SELF) : SELF}`.trim()
}

/** The arguments of a `spawnSync`-like call, whichever were left out. */
function normalized(args, options) {
  return Array.isArray(args) ? { args: args.map(String), options: options ?? {} } : { args: [], options: args ?? {} }
}

if (!globalThis[INSTALLED] && !realModelsAllowed()) {
  globalThis[INSTALLED] = true
  const original = cp.ChildProcess.prototype.spawn
  cp.ChildProcess.prototype.spawn = function guardedSpawn(options) {
    const pairs = options.envPairs ?? []
    const env = Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]))
    check(options.file, (options.args ?? []).slice(1).map(String), env, options.cwd)
    if (runsOnNode(located(options.file, env, options.cwd))) {
      const at = pairs.findIndex((pair) => pair.startsWith("NODE_OPTIONS="))
      const next = `NODE_OPTIONS=${withGuard(at === -1 ? "" : pairs[at].slice(13))}`
      if (at === -1) pairs.push(next)
      else pairs[at] = next
      options.envPairs = pairs
    }
    return original.call(this, options)
  }
  const guarded = (run, shell) => function guardedSync(file, maybeArgs, maybeOptions) {
    const { args, options } = shell ? { args: ["-c", file], options: maybeArgs ?? {} } : normalized(maybeArgs, maybeOptions)
    const env = options.env ?? process.env
    const command = shell || options.shell ? (SHELL.safeParse(options.shell).data ?? "sh") : file
    check(command, shell || options.shell ? ["-c", shell ? file : [file, ...args].join(" ")] : args, env, options.cwd)
    const nodeChild = !shell && !options.shell && runsOnNode(located(file, env, options.cwd ?? undefined))
    const next = nodeChild ? { ...options, env: { ...env, NODE_OPTIONS: withGuard(env.NODE_OPTIONS) } } : options
    return shell ? run(file, next) : Array.isArray(maybeArgs) ? run(file, maybeArgs, next) : run(file, next)
  }
  cp.spawnSync = guarded(cp.spawnSync, false)
  cp.execFileSync = guarded(cp.execFileSync, false)
  cp.execSync = guarded(cp.execSync, true)
  syncBuiltinESMExports()
}
