/**
 * The launch guard's check (`harness-launch-guard.mjs` installs it): whether a launch is a harness's, and if so whether
 * its model is a stand-in on this computer and its home isn't the person's own. What a harness runs as and where it
 * reads its model are the host's own declarations (`harness-declarations.mjs`), read the one way a sealed host reads
 * them. Two places run it:
 *
 * - every launch a guarded Node process makes, by its command: a harness by name or by path, or Node running a
 *   harness's script (Claude Code's `cli.js`, the Cursor SDK's child);
 * - every launch of a harness by name from anything at all (a shell, `xargs`, Python, Perl, `find -exec`, `script`), through
 *   the folder of shims every child of a guarded process finds first on its PATH (`sealed`): each shim, named as a
 *   harness, checks the launch it's given and then runs the next of that name on the PATH.
 *
 * A launch neither sees, a path to a harness's binary started by something other than Node, isn't held here; a harness
 * Node runs as a script is held as it starts (`checkThisProcess`), and a host anywhere below is sealed.
 */
import { createHash } from "node:crypto"
import { accessSync, chmodSync, closeSync, constants, existsSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, join, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { harnessModelEndpoints, harnessRunsAs } from "./harness-declarations.mjs"
import { assertRealModels } from "./real-models.mjs"

/** What seals a host: `packages/host/src/harnesses/sealed-launch.ts` reads the same name. */
export const SEALED_VARIABLE = "MAKO_SEALED"
const HARMLESS = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help"])
const onWindows = process.platform === "win32"
const GUARD = pathToFileURL(join(import.meta.dirname, "harness-launch-guard.mjs")).href
const SHIM = join(import.meta.dirname, "harness-shim.mjs")
/** Raised when the shims change, so no process runs an older folder's. */
const SHIM_VERSION = "3"
const SHIMS_PREFIX = "mako-harness-shims-"

/** `path` as one file or folder however it's named: a link resolved, and the case folded where the file system ignores it. */
function sameFolder(path) {
  let real = resolve(path)
  try { real = realpathSync(real) } catch { /* one that isn't there yet is named as given */ }
  return process.platform === "darwin" || onWindows ? real.toLowerCase() : real
}
/** Whether `folder` is a folder of shims, this checkout's or another's. */
const isShims = (folder) => basename(folder).startsWith(SHIMS_PREFIX)
/** The shims' folders on a PATH: each is in the temporary folder of the guarded process that made it. */
const shimFoldersOn = (path) => (path ?? "").split(delimiter).filter(isShims)
/**
 * The temporary folders a test's scripts may be in: this process's, and the one the guarded process above it had,
 * where its shims are, as a child given a `TMPDIR` of its own (a sandbox's) still has the test's scripts above it.
 */
const temporaryFolders = () => [...new Set([tmpdir(), ...shimFoldersOn(process.env[pathKey(process.env)]).map(dirname)].map((folder) => sameFolder(folder) + sep))]

/** The name a command goes by: `claude.exe`, `/bin/bash`, `opencode.cmd` as `claude`, `bash`, `opencode`. */
const nameOf = (command) => basename(command).replace(/\.(exe|cmd|bat|ps1|com)$/i, "").toLowerCase()

let harnessNames
/** Each harness by the names its command goes by. */
function byName() {
  harnessNames ??= new Map([...harnessRunsAs()].flatMap(([harness, runsAs]) => runsAs.executables.map((name) => [name.toLowerCase(), harness])))
  return harnessNames
}

/** The harness a script is when Node runs it, by its path, or undefined. */
function scriptOf(path) {
  for (const [harness, runsAs] of harnessRunsAs()) if (runsAs.scripts?.test(path)) return harness
  return undefined
}

/** The variable a launch's PATH is under (`Path` on Windows, often). */
const pathKey = (env) => Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH"

/** The file `command` runs, found on the launch's own PATH as Node finds one, or undefined. */
function located(command, env, cwd) {
  if (/[\\/]/.test(command)) return resolve(cwd ?? process.cwd(), command)
  // Node on Windows tries the name, then `.com` and `.exe`, never a batch file: those are a shell's to find.
  const extensions = onWindows ? (/\.[^.]+$/.test(command) ? [""] : [".com", ".exe"]) : [""]
  for (const folder of (env[pathKey(env)] ?? "").split(delimiter).filter(Boolean))
    for (const extension of extensions) {
      const path = resolve(folder, command + extension)
      try { if (statSync(path).isFile()) return path } catch { /* not in this folder */ }
    }
  return undefined
}

/** The first line of a script, or undefined for a binary or a file that can't be read. */
function shebang(path) {
  let handle
  try {
    handle = openSync(path, "r")
    const bytes = Buffer.alloc(256)
    const line = bytes.subarray(0, readSync(handle, bytes, 0, bytes.length, 0)).toString("utf8").split("\n")[0]
    return line.startsWith("#!") ? line : undefined
  } catch {
    return undefined
  } finally {
    if (handle !== undefined) closeSync(handle)
  }
}

/** Whether `path` is a script a test wrote into the temporary folder: a batch file, or one with a `#!` line. */
const temporaryScript = (path) => Boolean(path) && temporaryFolders().some((folder) => sameFolder(path).startsWith(folder)) && (/\.(cmd|bat|ps1)$/i.test(path) || shebang(path) !== undefined)

/**
 * What a script a test wrote into the temporary folder stands for: nothing (`null`), a stand-in that sends nothing; or
 * the harness whose own binary it runs by path (a shim that starts the real Claude after something of its own), held
 * as that harness. Undefined for anything else. Another test's script in the temporary folder isn't a harness's binary.
 */
function standIn(path) {
  if (!temporaryScript(path)) return undefined
  let source = ""
  try { source = readFileSync(path, "utf8") } catch { return null }
  const paths = source.match(/(?:[A-Za-z]:)?[\w.~@+-]*(?:[\\/][\w.~@+-]*)+/g) ?? []
  const runs = paths.find((each) => byName().has(nameOf(each)) && isFile(each) && !temporaryScript(each))
  return runs ? byName().get(nameOf(runs)) : null
}

/** Whether `path` is a file there. */
function isFile(path) {
  try { return statSync(path).isFile() } catch { return false }
}

/** Whether `path` runs on Node: Node, a Node script, or Electron, whose main process runs the host as Node. */
function runsOnNode(path) {
  if (!path) return false
  if (path === process.execPath || /^(node|electron)(\.exe)?$/i.test(basename(path)) || /^Electron( Helper)?$/.test(basename(path))) return true
  let real
  try { real = realpathSync(path) } catch { return false }
  return real === process.execPath || /\bnode\b/.test(shebang(real) ?? "")
}

/**
 * The harness a Node launch runs: a script that is one (by its path, or the file a link to it names), or, for inline code
 * that runs a program it's given (Mako's ConPTY bridge on Windows), a harness's executable among its arguments.
 */
function nodeHarness(args, cwd) {
  for (const arg of args) {
    const script = scriptOf(arg) ?? (/[\\/]/.test(arg) && existsSync(resolve(cwd ?? process.cwd(), arg)) ? scriptOf(realpathSync(resolve(cwd ?? process.cwd(), arg))) : undefined)
    if (script) return script
  }
  if (args.some((arg) => /^(-e|--eval|-p|--print)$/.test(arg)))
    for (const arg of args) if (/[\\/]/.test(arg) && byName().has(nameOf(arg))) return byName().get(nameOf(arg))
  return undefined
}

const require = createRequire(import.meta.url)
/** The host's own check of a launch's home, loaded once a launch is a harness's. */
const homes = () => require("@mako/host/harnesses/sealed-launch")

/** Refuses starting `harness` with these arguments and environment when its model isn't a stand-in, or in the person's own home. */
function hold(harness, command, args, env, cwd) {
  if (args.length && args.every((arg) => HARMLESS.has(arg))) return
  // Each word on one line and short: inline code (Mako's ConPTY bridge) is many lines.
  const word = (each) => { const flat = each.replace(/\s+/g, " ").trim(); return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat }
  const shown = `${harness} (${[basename(command), ...args.slice(0, 2)].map(word).join(" ")}${args.length > 2 ? " …" : ""})`
  const { inUsersHome, launchHome } = homes()
  const home = inUsersHome(env)
  if (home) refuse(`starting ${shown} in the person's own home (its ${home}), where a model on this computer may be a proxy to their account`, "prompts on their own sign-ins and settings")
  const endpoint = harnessModelEndpoints().get(harness)
  const place = endpoint ? endpoint.read({ env, cwd, home: launchHome(env), args }) : { at: `${harness}'s own default`, here: false }
  if (!place.here) refuse(`starting ${shown} with no stand-in for its model (pointNowhere or pointAt in scripts/scripted-harness-env.ts sets one)`, `prompts to ${place.at}, which isn't on this computer`)
}

function refuse(what, sends) {
  try {
    assertRealModels(what, sends)
  } catch (refusal) {
    // Said here too: code that reads a failed start as an answer ("unsure", "not installed") would otherwise hide it.
    process.stderr.write(`${refusal.message}\n`)
    throw refusal
  }
}

/** Refuses starting `command` when it's a harness whose model isn't a stand-in, or that runs in the person's home. */
export function check(command, args, env, cwd) {
  if (!command) return
  const name = nameOf(command)
  const named = byName().get(name)
  // Only a harness's name, Node, or a path is worth reading the disk for.
  if (!named && name !== "node" && name !== "electron" && !/[\\/]/.test(command)) return
  const path = located(command, env, cwd)
  // A shim checks the launch it's found for, with what the launch is given.
  if (path && isShims(dirname(path))) return
  const script = standIn(path)
  if (script === null) return
  const harness = script ?? named ?? (path ? scriptOf(sameFolder(path)) : undefined) ?? (runsOnNode(path ?? command) ? nodeHarness(args, cwd) : undefined)
  if (harness) hold(harness, command, args, env, cwd)
}

/** Holds this process when Node runs it as a harness's script (`node …/claude-code/cli.js`), however it was started. */
export function checkThisProcess() {
  const script = process.argv[1]
  if (!script) return
  let harness
  try { harness = scriptOf(sameFolder(script)) } catch { return /* the host isn't built: a launch this process makes says so */ }
  if (harness) hold(harness, process.execPath, process.argv.slice(2), process.env, process.cwd())
}

/** A value quoted for a POSIX shell. */
const quoted = (value) => `'${value.replace(/'/g, `'\\''`)}'`

/** The shim for `name`: it checks the launch, then runs the next `name` on the PATH that isn't a shim. */
function shimText(name) {
  if (onWindows) {
    return [
      "@echo off",
      "rem Mako's launch guard (scripts/lib/harness-launch-guard.mjs): checks this launch, then runs the next on the PATH.",
      "setlocal",
      `set "MAKO_SHIM_RUN_AS_NODE=%ELECTRON_RUN_AS_NODE%"`,
      "set ELECTRON_RUN_AS_NODE=1",
      `"${process.execPath}" "${SHIM}" ${name} %*`,
      "exit /b %ERRORLEVEL%",
      "",
    ].join("\r\n")
  }
  return [
    "#!/bin/sh",
    "# Mako's launch guard (scripts/lib/harness-launch-guard.mjs): checks this launch, then runs the next on the PATH.",
    `real=$(ELECTRON_RUN_AS_NODE=1 NODE_OPTIONS= ${quoted(process.execPath)} ${quoted(SHIM)} ${quoted(name)} "$@") || exit $?`,
    `exec "$real" "$@"`,
    "",
  ].join("\n")
}

let shims
/**
 * The folder of shims, one per harness's name, made once for this Node and this checkout's guard and kept in the
 * temporary folder for every process after: made beside it and renamed into place, so a process never finds it half made.
 * A child given a temporary folder of its own (a sandbox's `TMPDIR`) uses the one its PATH already has.
 */
function shimFolder() {
  if (shims) return shims
  const names = [...byName().keys()].sort()
  const id = createHash("sha256").update([SHIM_VERSION, SHIM, process.execPath, ...names].join("\0")).digest("hex").slice(0, 16)
  const inherited = shimFoldersOn(process.env[pathKey(process.env)]).find((folder) => basename(folder) === `${SHIMS_PREFIX}${id}` && existsSync(join(folder, ".ready")))
  const folder = inherited ?? join(tmpdir(), `${SHIMS_PREFIX}${id}`)
  if (!existsSync(join(folder, ".ready"))) {
    const making = mkdtempSync(`${folder}-`)
    for (const name of names) {
      const file = join(making, onWindows ? `${name}.cmd` : name)
      writeFileSync(file, shimText(name))
      chmodSync(file, 0o755)
    }
    writeFileSync(join(making, ".ready"), "")
    try { renameSync(making, folder) } catch { rmSync(making, { recursive: true, force: true }) }
    if (!existsSync(join(folder, ".ready"))) throw new Error(`The launch guard couldn't make its shims in ${folder}`)
  }
  shims = { folder }
  return shims
}

/**
 * What a shim does: finds the next `name` on the PATH that isn't a shim (any checkout's), checks the launch as it was
 * given, and returns that file to run. Exits 127 when there's none, as a shell would.
 */
export function shimLaunch(name, args, env = process.env, cwd = process.cwd()) {
  const extensions = onWindows ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""]
  for (const folder of (env[pathKey(env)] ?? "").split(delimiter).filter(Boolean)) {
    if (isShims(folder)) continue
    for (const extension of extensions) {
      const path = resolve(folder, name + extension)
      try {
        if (!statSync(path).isFile()) continue
        if (!onWindows) accessSync(path, constants.X_OK)
      } catch {
        continue
      }
      const script = standIn(path)
      if (script !== null) hold(script ?? byName().get(name.toLowerCase()) ?? name, path, args, env, cwd)
      return path
    }
  }
  process.stderr.write(`${name}: command not found\n`)
  process.exit(127)
}

/** `NODE_OPTIONS` with this guard in it. */
function withGuard(options = "") {
  return options.includes(GUARD) ? options : `${options} --import=${GUARD.includes(" ") ? JSON.stringify(GUARD) : GUARD}`.trim()
}

/**
 * A child's environment, sealed: `MAKO_SEALED=1`, this guard in its `NODE_OPTIONS` for any Node it starts, and the
 * shims first on its PATH for anything else. An environment with no PATH (Node then searches the system's) is left so.
 */
export function sealed(env) {
  const next = { ...env, [SEALED_VARIABLE]: "1", NODE_OPTIONS: withGuard(env.NODE_OPTIONS) }
  const key = pathKey(env)
  if (env[key] === undefined) return next
  const { folder } = shimFolder()
  // One folder of shims, first: a parent's (or another checkout's) is taken out, so no shim runs another.
  next[key] = [folder, ...env[key].split(delimiter).filter((each) => each && !isShims(each))].join(delimiter)
  return next
}

/** The shims' folder, for a test. */
export const shimsFolder = () => shimFolder().folder
