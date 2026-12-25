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
 *   harness, checks the launch it's given and then runs the next of that name on the PATH. A shell's startup files
 *   can put other folders first, so zsh and bash are given startup files of the guard's own that run the person's and
 *   then put the shims first again, and functions by each harness's name that run its shim whatever the PATH says.
 *
 * A launch neither sees, a path to a harness's binary started by something other than Node, isn't held here; a harness
 * Node runs as a script is held as it starts (`checkThisProcess`), and a host anywhere below is sealed.
 */
import { createHash } from "node:crypto"
import { accessSync, chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { harnessList, harnessModelEndpoint } from "./harness-declarations.mjs"
import { activeSeal, harnessCommands, sealChild, sealRefusal, withoutNpmGuard } from "./harness-seal.mjs"
import { assertRealModels } from "./real-models.mjs"

/** What seals a host: `packages/host/src/harnesses/sealed-launch.ts` reads the same name. */
export const SEALED_VARIABLE = "MAKO_SEALED"
const HARMLESS = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help"])
const onWindows = process.platform === "win32"
const GUARD_FILE = join(import.meta.dirname, "harness-launch-guard.mjs")
/** The guard as a child loads it: the seal alone, and the host's check only as its parent passes it on (`sealed`). */
const GUARD = `${pathToFileURL(GUARD_FILE).href}?seal-only`
const SHIM = join(import.meta.dirname, "harness-shim.mjs")
const SHIMS_PREFIX = "mako-harness-shims-"

/** `path` as one file or folder however it's named: a link resolved, and the case folded where the file system ignores it. */
function sameFolder(path) {
  let real = resolve(path)
  try { real = realpathSync(real) } catch { /* one that isn't there yet is named as given */ }
  return process.platform === "darwin" || onWindows ? real.toLowerCase() : real
}
/** Whether `folder` is a folder of shims, this checkout's or another's. */
const isShims = (folder) => basename(folder).startsWith(SHIMS_PREFIX)
/** Whether `path` is a shim: in a folder of shims, or a link to a file in one. */
function isShim(path) {
  if (isShims(dirname(path))) return true
  try { return isShims(dirname(realpathSync(path))) } catch { return false }
}
/** The shims' folders on a PATH: each is in the temporary folder of the guarded process that made it. */
const shimFoldersOn = (path) => (path ?? "").split(delimiter).filter(isShims)
/**
 * The temporary folders a test's scripts may be in: this process's, and the one the guarded process above it had,
 * where its shims are, as a child given a `TMPDIR` of its own (a sandbox's) still has the test's scripts above it.
 */
const temporaryFolders = () => [...new Set([tmpdir(), ...shimFoldersOn(process.env[pathKey(process.env)]).map(dirname)].map((folder) => sameFolder(folder) + sep))]

/** The name a command goes by: `claude.exe`, `/bin/bash`, `opencode.cmd` as `claude`, `bash`, `opencode`. */
const nameOf = (command) => harnessList().commandName(command)
/** The harness whose command goes by `name`, or undefined. */
const named = (name) => harnessList().harnessNamed(name)
/** The harness a program by another's name starts given these arguments (`cursor agent`), or undefined. */
const launchedBy = (name, args) => harnessList().harnessLaunchedBy(name, args)
/** The same by its file, or the file a link to it names (`cur agent`). */
const launchedByFile = (path, args) => harnessList().harnessLaunchedByFile(path, args)
/** The harness a file is: by its real file's name, install or script, else its own name (`harnessOfFile`). */
const ofFile = (path) => harnessList().harnessOfFile(path)
/**
 * Every name a harness's command goes by, each once (two harnesses' installers may name one alike: `agent`), and each
 * program that starts one given its first argument (`cursor`), whose shim holds only that.
 */
const harnessNames = () => [...harnessCommands()]

/** The harness a script is when Node runs it, by its path, or undefined. */
function scriptOf(path) {
  return harnessList().HARNESSES.find(({ runsAs }) => runsAs.scripts?.test(path))?.provider
}

/** The variable a launch's PATH is under: `PATH`, or on Windows, where case doesn't count, the first of it (`Path`, often). */
const pathKey = (env) => (onWindows ? Object.keys(env).find((name) => name.toUpperCase() === "PATH") : undefined) ?? "PATH"
/**
 * Every variable a launch's PATH may be under: `PATH`, and on Windows each case of it, as an environment built from
 * `process.env` (`Path`) and a `PATH` of its own holds both. Node keeps one of them for the child, so each is sealed.
 */
const pathKeys = (env) => {
  const keys = onWindows ? Object.keys(env).filter((name) => name.toUpperCase() === "PATH") : env.PATH === undefined ? [] : ["PATH"]
  return keys.length ? keys : [pathKey(env)]
}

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
const temporaryScript = (path) => Boolean(path) && !isShim(path) && temporaryFolders().some((folder) => sameFolder(path).startsWith(folder)) && (/\.(cmd|bat|ps1)$/i.test(path) || shebang(path) !== undefined)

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
  const runs = paths.find((each) => isFile(each) && !temporaryScript(each) && ofFile(each))
  return runs ? ofFile(runs) : null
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
    for (const arg of args) if (/[\\/]/.test(arg) && named(nameOf(arg))) return named(nameOf(arg))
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
  const { onUsersFolders, launchHome, inUsersHome } = homes()
  const own = onUsersFolders(harness, env)
  // What a test does about it first: a home of its own, which names the harness's folders.
  if (own) refuse(`starting ${shown} ${own.replace("the user's", "the person's")}${inUsersHome(env) ? ", where a model on this computer may be a proxy to their account" : ""}; give it a home of its own that names its folders (sandboxed in scripts/harness-sandbox.ts makes one)`, "prompts on their own sign-ins and settings")
  // Its home and folders as given, under the seal: a test's own, never another person's (`harness-seal.mjs`).
  const outside = sealRefusal(env)
  if (outside) refuse(`starting ${shown} ${outside}; give it a home of its own in the temporary folder (sandboxed in scripts/harness-sandbox.ts makes one)`, "prompts on sign-ins outside a test's folders")
  const endpoint = harnessModelEndpoint(harness)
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

/** The name a command goes by, as the host's `commandName` reads it, without the host's build. */
const plainName = (command) => basename(command).replace(/\.(?:exe|cmd|bat|ps1|com)$/i, "").toLowerCase()
/** The system's own program folders, where no harness installs. */
const SYSTEM_FOLDERS = onWindows ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32")] : ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
const realOr = (path) => { try { return realpathSync(path) } catch { return path } }
/** This checkout's own scripts, by their real folder. */
const OWN_SCRIPTS = realOr(join(import.meta.dirname, ".."))
/** Node's options that take the next argument as their value. */
const NODE_VALUE_OPTIONS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "-C", "--conditions"])
/** The script Node runs given `args`, or undefined: none, or inline code (`-e`, `-p`, its input). */
function nodeScript(args) {
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]
    if (/^(?:-e|-p|--eval|--print|-)$/.test(arg) || /^--(?:eval|print)=/.test(arg)) return undefined
    if (!arg.startsWith("-")) return arg
    if (NODE_VALUE_OPTIONS.has(arg)) at += 1
  }
  return undefined
}
/**
 * With no host build to read the harnesses from, what can still be told apart from one: a program by its path in the
 * system's own folders, by a name no harness goes by, or Node running one of this checkout's own scripts (as tsx
 * starts a test). Anything else could be a harness's, and the check goes on to refuse it for want of the list.
 */
function plainlyNoHarness(command, args, cwd) {
  const real = realOr(command)
  if (isAbsolute(command) && SYSTEM_FOLDERS.includes(dirname(command)) && SYSTEM_FOLDERS.includes(dirname(real)) && !harnessCommands().has(plainName(real))) return true
  if (command !== process.execPath && plainName(command) !== "node") return false
  const script = nodeScript(args)
  if (!script) return false
  const path = realOr(resolve(cwd ?? process.cwd(), script))
  return path.startsWith(OWN_SCRIPTS + sep) && !path.slice(OWN_SCRIPTS.length).split(/[\\/]/).includes("node_modules")
}
/** Whether the host's build, and so its list of harnesses, is here to read. */
const hostBuilt = () => { try { return Boolean(harnessList()) } catch { return false } }

/** Refuses starting `command` when it's a harness whose model isn't a stand-in, or that runs in the person's home. */
export function check(command, args, env, cwd) {
  if (!command) return
  // A command by a name no harness goes by (git, npm), and not Node, Electron or a path, needs nothing of the host's
  // build: a job that hasn't built it still starts one. The names are the seal's copy of the host's (`commands`).
  const plain = plainName(command)
  if (!harnessCommands().has(plain) && plain !== "node" && plain !== "electron" && !/[\\/]/.test(command)) return
  if (!hostBuilt() && plainlyNoHarness(command, args, cwd)) return
  const name = nameOf(command)
  const byName = named(name) ?? launchedBy(name, args)
  // Only a harness's name, Node, or a path is worth reading the disk for.
  if (!byName && name !== "node" && name !== "electron" && !/[\\/]/.test(command)) return
  const path = located(command, env, cwd)
  // A shim checks the launch it's found for, with what the launch is given.
  if (path && isShim(path)) return
  const script = standIn(path)
  if (script === null) return
  // By the file it runs: a version's file (`claude/versions/2.1.354`), or a link of any name to a harness's.
  const harness = script ?? (path ? ofFile(path) ?? launchedByFile(path, args) : undefined) ?? byName ?? (runsOnNode(path ?? command) ? nodeHarness(args, cwd) : undefined)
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

/**
 * What holds a harness's script this process loads in itself, however it comes to (`node -e 'require(".../cli.js")'`,
 * a loader script that imports it), as it loads: the guard calls it with every module's URL or file
 * (`harness-launch-guard.mjs`).
 * The list is read once, first, so no module it loads is checked against a list half loaded. Undefined when the host
 * isn't built: a launch this process makes says so.
 */
export function loadCheck() {
  let harnesses
  try { harnesses = harnessList().HARNESSES } catch { return undefined }
  return (module) => {
    if (!module.startsWith("file:") && !isAbsolute(module)) return
    const path = module.startsWith("file:") ? fileURLToPath(module) : module
    const harness = harnesses.find(({ runsAs }) => runsAs.scripts?.test(path))?.provider
    if (harness) hold(harness, process.execPath, process.argv.slice(2), process.env, process.cwd())
  }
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

/** zsh's startup files, in the order it reads them; `.zshenv` on every start, the others for a login or interactive one. */
const ZSH_FILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin"]

/**
 * What a zsh startup file of the guard's own runs (`sealed` gives zsh this folder as `ZDOTDIR`): the person's own file
 * of that name, from the folder they keep them in, then the shims first on the PATH again, an alias by a harness's name
 * gone and a function by each name that runs its shim, which a line that puts another folder first (`PATH=dir:$PATH
 * claude`) still finds before the PATH. The next file zsh reads is again the guard's.
 */
function zshText(file, folder, names) {
  return [
    `# Mako's launch guard (scripts/lib/harness-launch-guard.mjs): the person's own ${file}, then the shims first again.`,
    `typeset -g _mako_shims=${quoted(folder)}`,
    // The folder the person's own files are in: theirs before the guard's, or their home; their .zshenv may move it.
    `[[ -n \${_mako_zdotdir+set} ]] || typeset -g _mako_zdotdir="\${MAKO_SHELL_ZDOTDIR:-$HOME}"`,
    // zsh names its history after the folder it read .zshrc from; the person's goes on being theirs.
    ...(file === ".zshrc" ? [`[[ $HISTFILE == $_mako_shims/* ]] && HISTFILE="$_mako_zdotdir/\${HISTFILE:t}"`] : []),
    `ZDOTDIR="$_mako_zdotdir"`,
    `[[ -r "$ZDOTDIR/${file}" ]] && source "$ZDOTDIR/${file}"`,
    `_mako_zdotdir="$ZDOTDIR"`,
    `ZDOTDIR="$_mako_shims/zsh"`,
    `path=("$_mako_shims" \${path:#$_mako_shims})`,
    `for _mako_name in ${names.join(" ")}; do`,
    `  unalias "$_mako_name" 2>/dev/null`,
    `  eval "$_mako_name() { \\"$_mako_shims/$_mako_name\\" \\"\\$@\\"; }"`,
    `done`,
    `unset _mako_name`,
    "",
  ].join("\n")
}

/**
 * What bash runs before a script or a `-c` line (`sealed` gives it as `BASH_ENV`), after a login's profile: the
 * person's own `BASH_ENV`, then the shims first on the PATH again. A function by each harness's name, which bash
 * takes from the environment (`bashFunctions`), runs its shim in every bash and macOS's `sh` whatever the PATH says.
 */
function bashText(folder) {
  return [
    "# Mako's launch guard (scripts/lib/harness-launch-guard.mjs): the person's own BASH_ENV, then the shims first again.",
    `[ -n "\${MAKO_SHELL_BASH_ENV:-}" ] && [ -r "$MAKO_SHELL_BASH_ENV" ] && . "$MAKO_SHELL_BASH_ENV"`,
    `_mako_shims=${quoted(folder)}`,
    `_mako_path=":$PATH:"`,
    // The folder from a variable, so the slashes in it aren't read as the substitution's.
    `_mako_path="\${_mako_path//:"$_mako_shims":/:}"`,
    `_mako_path="\${_mako_path#:}"`,
    `_mako_path="\${_mako_path%:}"`,
    `PATH="$_mako_shims\${_mako_path:+:$_mako_path}"`,
    "unset _mako_path _mako_shims",
    "",
  ].join("\n")
}

/** The functions bash takes from the environment, one by each harness's name, each running its shim. */
const bashFunctions = (folder) => Object.fromEntries(harnessNames().map((name) => [`BASH_FUNC_${name}%%`, `() {  ${quoted(join(folder, name))} "$@"\n}`]))

/**
 * Whether a folder of shims found in the temporary folder can be trusted: this user's, and nobody else's to write in.
 * On a computer whose temporary folder is shared, another user could make one first under the name it's looked for.
 */
function ours(folder) {
  if (onWindows) return true
  try {
    const { uid, mode } = statSync(folder)
    return uid === process.getuid() && (mode & 0o022) === 0
  } catch {
    return false
  }
}

/**
 * Every file in a folder of shims, by its path in the folder, for that folder: a shim per harness's name and, off
 * Windows, the shell startup files that put them first again (`zsh/`, `bash-env`).
 */
export function shimsFiles(folder, names = harnessNames().sort()) {
  const files = Object.fromEntries(names.map((name) => [onWindows ? `${name}.cmd` : name, shimText(name)]))
  if (onWindows) return files
  return { ...files, ...Object.fromEntries(ZSH_FILES.map((file) => [join("zsh", file), zshText(file, folder, names)])), "bash-env": bashText(folder) }
}

/** A folder of shims' name: everything in it, so a change to a shim or a startup file is a new folder, never an older one reused. */
export function shimsId(files) {
  return createHash("sha256").update([SHIM, process.execPath, ...Object.entries(files).flat()].join("\0")).digest("hex").slice(0, 16)
}

let shims
/**
 * The folder of shims (`shimsFiles`), made once for this Node and this checkout's guard and kept in the temporary
 * folder for every process after: made beside it and renamed into place, so a process never finds it half made. A
 * child given a temporary folder of its own (a sandbox's `TMPDIR`) uses the one its PATH already has. One that isn't
 * this user's alone is never used: a folder of its own is made under a name nobody could guess.
 */
function shimFolder() {
  if (shims) return shims
  const id = shimsId(shimsFiles(""))
  const ready = (folder) => existsSync(join(folder, ".ready")) && ours(folder)
  const inherited = shimFoldersOn(process.env[pathKey(process.env)]).find((folder) => basename(folder).startsWith(`${SHIMS_PREFIX}${id}`) && ready(folder))
  const usual = join(tmpdir(), `${SHIMS_PREFIX}${id}`)
  let folder = inherited ?? usual
  if (!ready(folder)) {
    const making = mkdtempSync(`${usual}-`)
    // A private folder when the name is taken by one that can't be used; it keeps the name it was made with.
    const own = existsSync(usual)
    const final = own ? making : usual
    for (const [file, text] of Object.entries(shimsFiles(final))) {
      mkdirSync(dirname(join(making, file)), { recursive: true })
      writeFileSync(join(making, file), text)
      if (!file.includes(sep) && file !== "bash-env") chmodSync(join(making, file), 0o755)
    }
    writeFileSync(join(making, ".ready"), "")
    if (own) folder = making
    else {
      try { renameSync(making, usual) } catch { rmSync(making, { recursive: true, force: true }) }
      folder = usual
    }
    if (!ready(folder)) throw new Error(`The launch guard couldn't make its shims in ${folder}`)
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
      // A link to a shim, wherever it is, would run this shim again.
      if (isShim(path)) continue
      const script = standIn(path)
      // A program that starts a harness only given its first argument (`cursor agent`) runs as it is given another.
      const harness = script === null ? undefined : script ?? ofFile(path) ?? named(name.toLowerCase()) ?? launchedBy(name.toLowerCase(), args)
      if (harness) hold(harness, path, args, env, cwd)
      return path
    }
  }
  process.stderr.write(`${name}: command not found\n`)
  process.exit(127)
}

/**
 * `NODE_OPTIONS` with this guard in it, for a process's main thread; a worker thread loads it by `withWorkerGuard`. By
 * its file, never the `.npmrc`'s package name, which a child in a folder outside this checkout couldn't find.
 */
export function withGuard(given = "") {
  const options = withoutNpmGuard(given)
  return options.includes(GUARD) ? options : `${options} --import=${GUARD.includes(" ") ? JSON.stringify(GUARD) : GUARD}`.trim()
}

/** An argument as Node reads one in `NODE_OPTIONS`: in quotes, with a backslash before a quote or a backslash, when it has a space. */
const nodeOption = (arg) => (/[ "]/.test(arg) ? `"${arg.replace(/[\\"]/g, "\\$&")}"` : arg)
/** The guard as a worker thread loads it, before its own code: `--require`, as `--import` runs on a main thread alone. */
const WORKER_GUARD = nodeOption(`--require=${GUARD_FILE}`)
/** Whether a thread started with these `NODE_OPTIONS` loads the guard in every worker thread it starts. */
export const loadsWorkerGuard = (options = "") => options.includes(WORKER_GUARD)
/** A worker thread's `NODE_OPTIONS`, with the guard in them (`harness-launch-guard.mjs`). */
export const withWorkerGuard = (options = "") => (loadsWorkerGuard(options) ? options : `${options} ${WORKER_GUARD}`.trim())
/** `NODE_OPTIONS` without the guard a worker thread loads: a thread's own keep it once it starts one, a child's don't. */
const withoutWorkerGuard = (options = "") => (options.startsWith(WORKER_GUARD) ? options.slice(WORKER_GUARD.length) : options).split(` ${WORKER_GUARD}`).join("").trim()

/**
 * The folders a child given no PATH searches anyway: a shell's own default (sh's and bash's, zsh's), where npm and
 * Homebrew on Intel put a harness (`/usr/local/bin`), or Windows' own folders. The working folder, which sh and bash
 * search too, isn't one.
 */
const searchedWithoutPath = () => onWindows
  ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32"), process.env.SystemRoot ?? "C:\\Windows"]
  : ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]

/**
 * A child's environment, sealed: held to the seal's home and folders (`sealChild`), `MAKO_SEALED=1`, this guard in its
 * `NODE_OPTIONS` for any Node it starts, and the
 * shims first on its PATH for anything else, with zsh and bash given the guard's startup files and functions, which
 * put the shims first again after the person's own startup files run. An environment with no PATH (`{ HOME }`) gets
 * the shims before the folders its shell would search without one, so a harness there is found through its shim.
 */
export function sealed(given) {
  const seal = activeSeal()
  const env = seal ? sealChild(given, seal) : given
  // The host's check goes on to each child of a process that has it, whatever environment the child is given.
  const next = { ...env, ...process.env[SEALED_VARIABLE] === "1" && { [SEALED_VARIABLE]: "1" }, NODE_OPTIONS: withGuard(withoutWorkerGuard(env.NODE_OPTIONS)) }
  const { folder } = shimFolder()
  // One folder of shims, first: a parent's (or another checkout's) is taken out, so no shim runs another.
  for (const key of pathKeys(env)) {
    const given = env[key]?.split(delimiter) ?? searchedWithoutPath()
    next[key] = [folder, ...given.filter((each) => each && !isShims(each))].join(delimiter)
  }
  if (onWindows) return next
  const zsh = join(folder, "zsh")
  const bash = join(folder, "bash-env")
  // The person's own, read by the guard's: kept from the first sealing, not taken from a parent's guard.
  if (env.ZDOTDIR !== undefined && !isShims(dirname(env.ZDOTDIR))) next.MAKO_SHELL_ZDOTDIR = env.ZDOTDIR
  if (env.BASH_ENV !== undefined && !isShims(dirname(env.BASH_ENV))) next.MAKO_SHELL_BASH_ENV = env.BASH_ENV
  for (const name of Object.keys(next)) if (name.startsWith("BASH_FUNC_") && name.endsWith("%%") && harnessNames().includes(name.slice(10, -2))) delete next[name]
  return { ...next, ZDOTDIR: zsh, BASH_ENV: bash, ...bashFunctions(folder) }
}

/** The shims' folder, for a test. */
export const shimsFolder = () => shimFolder().folder
