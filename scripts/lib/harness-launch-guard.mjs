/**
 * Loaded into every script that can start a harness (`scripts/test-real-model-guard.ts` holds each to it, directly or
 * through the sealed-run helpers that import it). It does two things, unless the person set `MAKO_REAL_MODELS=1`.
 *
 * It seals every host this process starts, however it starts one: `MAKO_SEALED=1` goes into this process's environment
 * and every child's, and passes through whatever is between (`nice`, a shell, Electron, a packaged app). A sealed host
 * starts a harness only on a model on this computer and outside the person's own home, checked where the host itself
 * launches one, through the harness contract (`packages/host/src/harnesses/sealed-launch.ts`). That is the check that
 * holds for a host, because only the host knows which harness it starts and where that harness's model is.
 *
 * And it holds a harness CLI this process starts directly, with no host between: it refuses one whose model isn't a
 * stand-in on this computer (read from what the harness reads, `stand-in-endpoints.mjs`), or that runs in the
 * person's own home, where a URL on this computer may still be a proxy to their account. `spawn`, `execFile`, `exec`
 * and `fork` all start through `ChildProcess.prototype.spawn`, and the synchronous ones are wrapped. Every child loads
 * this too, through `NODE_OPTIONS`, so a harness a Node grandchild starts (behind a shell, `npx` or a host) is held the
 * same way. A launch is read through the commands that run another (`env`, `nice`, `timeout`, `exec`, `npx` and their
 * kin) and the shells that run a line (`sh -c`, `bash -ec`, `pwsh -Command`, `fish -c`, `cmd /c`).
 *
 * Left alone: `--version` and `--help`, which send nothing, and a script a test wrote into the temporary folder in a
 * harness's name, which is that test's stand-in. A shell or batch stand-in is read line by line, so one that runs the
 * real harness is held as that harness; a Node one runs with this loaded, so what it starts is checked.
 *
 * Most launches start no harness and cost a name lookup: the file system is read only for a harness's name, Node, or
 * a path, which may be a stand-in in the temporary folder.
 */
import cp from "node:child_process"
import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir, userInfo } from "node:os"
import { basename, delimiter, join, resolve, sep } from "node:path"
import { assertRealModels, realModelsAllowed } from "./real-models.mjs"
import { harnessOf, modelEndpoint } from "./stand-in-endpoints.mjs"
import { z } from "zod"

/** A shell named in a launch's options (`shell: "/bin/zsh"`), rather than `true` for the default. */
const SHELL = z.string()

const INSTALLED = Symbol.for("mako.harnessLaunchGuard")
/** What seals a host: `packages/host/src/harnesses/sealed-launch.ts` reads the same name. */
export const SEALED_VARIABLE = "MAKO_SEALED"
const SELF = import.meta.url
const HARMLESS = new Set(["--version", "-v", "-V", "version", "--help", "-h", "help"])
/** How far a launch is followed through wrappers, shells and shell stand-ins, so a script that runs itself ends. */
const DEPTH = 8
const POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"])
const POWERSHELLS = new Set(["pwsh", "powershell"])

/**
 * Commands that run the command after their own options: each option that takes a value, the options whose value is a
 * command line of its own, the options that set a variable, and how many plain arguments come before the command
 * (`timeout 5 claude`).
 */
const WRAPPERS = new Map([
  ["env", { values: ["-u", "--unset", "-C", "--chdir", "-P"], lines: ["-S", "--split-string"] }],
  ["nice", { values: ["-n", "--adjustment"] }],
  ["timeout", { values: ["-s", "--signal", "-k", "--kill-after"], before: 1 }],
  ["gtimeout", { values: ["-s", "--signal", "-k", "--kill-after"], before: 1 }],
  ["exec", { values: ["-a"] }],
  ["command", {}],
  ["nohup", {}],
  ["time", { values: ["-f", "--format", "-o", "--output"] }],
  ["arch", { values: ["-arch", "-d"], assigns: ["-e"] }],
  ["caffeinate", { values: ["-t", "-w"] }],
  ["stdbuf", { values: ["-i", "-o", "-e"] }],
  ["npx", { values: ["-p", "--package"], lines: ["-c", "--call"] }],
  ["xcrun", { values: ["--sdk", "--toolchain"] }],
])

/** The harness each npm package runs, for `npx @openai/codex …`. */
const PACKAGES = new Map([["@anthropic-ai/claude-code", "claude"], ["@openai/codex", "codex"], ["opencode-ai", "opencode"]])

/** `path` as one file or folder however it's named: a link resolved, and the case folded where the file system ignores it. */
function sameFolder(path) {
  let real = resolve(path)
  try { real = realpathSync(real) } catch { /* one that isn't there yet is named as given */ }
  return process.platform === "darwin" || process.platform === "win32" ? real.toLowerCase() : real
}
const temporary = sameFolder(tmpdir()) + sep
const isTemporary = (path) => sameFolder(path).startsWith(temporary)

/**
 * The person's own home and the harness folders in it. A harness started with any of these is on their sign-ins and
 * settings, where a URL on this computer can be a proxy to their account or a local model they keep there.
 */
const realHome = userInfo().homedir
const PERSON = [
  ["HOME", realHome], ["USERPROFILE", realHome], ["CLAUDE_CONFIG_DIR", join(realHome, ".claude")], ["CODEX_HOME", join(realHome, ".codex")],
  ["GROK_HOME", join(realHome, ".grok")], ["XDG_CONFIG_HOME", join(realHome, ".config")], ["XDG_DATA_HOME", join(realHome, ".local", "share")],
  ["OPENCODE_CONFIG_DIR", join(realHome, ".config", "opencode")],
].map(([name, folder]) => [name, sameFolder(folder)])

/** The variable that puts a launch in the person's own home, or undefined. A launch with no home runs in theirs. */
function inPersonsHome(env) {
  if (!env.HOME && !env.USERPROFILE) return "HOME"
  return PERSON.find(([name, folder]) => env[name] && sameFolder(env[name]) === folder)?.[0]
}

/** The file `command` runs, found on the launch's own PATH, or undefined. */
function located(command, env, cwd) {
  if (command.includes("/") || command.includes("\\")) return resolve(cwd ?? process.cwd(), command)
  const extensions = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""]
  for (const folder of (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean))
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

/** A script a test wrote into the temporary folder, as `shell`, `node` or `other`; undefined for anything else. */
function temporaryScript(path) {
  if (!path || !isTemporary(path)) return undefined
  if (/\.(cmd|bat)$/i.test(path)) return "shell"
  const line = shebang(path)
  if (!line) return undefined
  if (/\bnode\b/.test(line)) return "node"
  return /\b(sh|bash|zsh|dash|ksh)\b/.test(line) ? "shell" : "other"
}

/** The name a command goes by: `claude.exe`, `/bin/bash`, `pwsh.exe` as `claude`, `bash`, `pwsh`. */
function nameOf(command) {
  return basename(command).replace(/\.(exe|cmd|bat)$/i, "").toLowerCase()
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
 * A shell line as the commands it runs, each as its words with their quotes taken off: split where the shell would
 * (`;`, `&&`, `|`, a newline, a subshell's or a substitution's parentheses, a backtick), but never inside quotes, so
 * `node -e "f('x')"` is one command.
 */
function segments(line) {
  const all = [[]]
  let word
  let quote
  const end = () => {
    if (word !== undefined) all.at(-1).push(word)
    word = undefined
  }
  for (let at = 0; at < line.length; at++) {
    const char = line[at]
    if (quote) {
      if (char === quote) quote = undefined
      else if (char === "\\" && quote === '"' && at + 1 < line.length) word += line[++at]
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      word ??= ""
    } else if (/[;|&\n()`]/.test(char)) {
      // A substitution's `$(` ends the word before it, without the `$`.
      if (char === "(" && word?.endsWith("$")) word = word.slice(0, -1) || undefined
      end()
      all.push([])
    } else if (/\s/.test(char)) end()
    else word = (word ?? "") + char
  }
  end()
  return all.filter((each) => each.length)
}

/** A line's words, quotes taken off, as `segments` reads them, for a value set in a script. */
function words(line) {
  return segments(line)[0] ?? []
}

/** A command substitution that names a program (`$(which claude)`, `` `command -v claude` ``), as the name. */
const LOOKUP = /\$\(\s*(?:which|command\s+-v|type\s+-p|whence\s+-p)\s+([^\s)]+)\s*\)|`\s*(?:which|command\s+-v|type\s+-p|whence\s+-p)\s+([^\s`]+)\s*`/g

/** Each command a shell line starts, with the variables set before it: `HOME=x claude -p hi; ls`. */
function shellCommands(line) {
  return segments(line.replace(LOOKUP, (_, inParentheses, inBackticks) => inParentheses ?? inBackticks)).flatMap((each) => {
    const env = {}
    while (each.length && /^[A-Za-z_]\w*=/.test(each[0])) {
      const [name, ...value] = each.shift().split("=")
      env[name] = value.join("=")
    }
    return each.length && each[0] ? [{ command: each[0], args: each.slice(1), env }] : []
  })
}

/** The command line a shell runs, from its arguments, or undefined when it runs none (a script file, or nothing). */
function shellLine(name, args) {
  if (POWERSHELLS.has(name)) {
    const at = args.findIndex((arg) => /^[-/](c|command|commandwithargs|cwa)$/i.test(arg))
    if (at !== -1) return args.slice(at + 1).join(" ")
    const encoded = args.findIndex((arg) => /^[-/](e|ec|encodedcommand)$/i.test(arg))
    return encoded === -1 ? undefined : Buffer.from(args[encoded + 1] ?? "", "base64").toString("utf16le")
  }
  if (name === "cmd") {
    const at = args.findIndex((arg) => /^\/[ck]$/i.test(arg))
    return at === -1 ? undefined : args.slice(at + 1).join(" ").replace(/^"|"$/g, "")
  }
  // `-c`, or any run of single-letter flags with c in it (`-lc`, `-ec`, `-xec`); `--command` is fish's.
  const at = args.findIndex((arg) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg) || arg === "--command")
  return at === -1 ? undefined : args[at + 1]
}

/** What a shell or batch stand-in runs, each line with its `"$@"` (`%*`) as the arguments it was started with. */
function scriptCommands(path, args) {
  let source
  try { source = readFileSync(path, "utf8") } catch { return [] }
  const passed = args.map((arg) => (/^[\w./:=@-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "")}'`)).join(" ")
  const env = {}
  const commands = []
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim().replace(/^@/, "").replace(/"\$@"|\$@|\$\*|%\*/g, passed)
    if (!line || line.startsWith("#") || /^rem\b/i.test(line) || /^echo off$/i.test(line)) continue
    const assignment = /^(?:export\s+|set\s+)?"?([A-Za-z_]\w*)=(.*?)"?$/.exec(line)
    if (assignment) {
      env[assignment[1]] = words(assignment[2])[0] ?? ""
      continue
    }
    for (const each of shellCommands(line)) commands.push({ ...each, env: { ...env, ...each.env } })
  }
  return commands
}

/** Holds a wrapper's launch to the command it runs (`nice -n 5 claude …` as `claude …`). */
function unwrapped(spec, args, env, cwd, depth) {
  const inner = { ...env }
  let before = spec.before ?? 0
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--") return check(args[index + 1] ?? "", args.slice(index + 2), inner, cwd, depth + 1)
    if (spec.lines?.includes(arg)) {
      for (const each of shellCommands(args[++index] ?? "")) check(each.command, each.args, { ...inner, ...each.env }, cwd, depth + 1)
      continue
    }
    if (spec.assigns?.includes(arg)) {
      const [name, ...value] = (args[++index] ?? "").split("=")
      if (name) inner[name] = value.join("=")
      continue
    }
    if (spec.values?.includes(arg)) {
      index++
      continue
    }
    if (arg.startsWith("-")) continue
    if (/^[A-Za-z_]\w*=/.test(arg)) {
      const [name, ...value] = arg.split("=")
      inner[name] = value.join("=")
      continue
    }
    if (before-- > 0) continue
    return check(PACKAGES.get(arg.replace(/(.)@[^/]*$/, "$1")) ?? arg, args.slice(index + 1), inner, cwd, depth + 1)
  }
  return undefined
}

/** The harness a Node launch runs as a script: Claude Code's `cli.js`, or the Cursor SDK's child, which takes no `NODE_OPTIONS`. */
function nodeHarness(args) {
  for (const arg of args) {
    if (/claude-(code|agent-sdk)[\\/]cli\.js$/.test(arg)) return "claude"
    if (/[\\/]cursor[\\/]sdk[\\/]child\.[cm]?js$/.test(arg)) return "cursor"
  }
  return undefined
}

/** Refuses starting `command` when it's a harness whose model isn't a stand-in, or that runs in the person's home. */
function check(command, args, env, cwd, depth = 0) {
  if (!command || depth > DEPTH) return
  const name = nameOf(command)
  const wrapper = WRAPPERS.get(name)
  if (wrapper) return unwrapped(wrapper, args, env, cwd, depth)
  if (POSIX_SHELLS.has(name) || POWERSHELLS.has(name) || name === "cmd") {
    const line = shellLine(name, args)
    if (line !== undefined) for (const each of shellCommands(line)) check(each.command, each.args, { ...env, ...each.env }, cwd, depth + 1)
    // `bash shim.sh …` runs a script file, which a test may have written.
    else if (args[0] && !args[0].startsWith("-")) check(resolve(cwd ?? process.cwd(), args[0]), args.slice(1), env, cwd, depth + 1)
    return
  }
  const named = harnessOf(command)
  // Only a harness's name, Node, or a path (which may be a stand-in in the temporary folder) is worth reading the disk for.
  if (!named && name !== "node" && name !== "electron" && !/[\\/]/.test(command)) return
  const path = located(command, env, cwd)
  const script = temporaryScript(path)
  if (script === "shell") {
    for (const each of scriptCommands(path, args)) check(each.command, each.args, { ...env, ...each.env }, cwd, depth + 1)
    return
  }
  if (script) return
  const harness = named ?? (runsOnNode(path ?? command) ? nodeHarness(args) : undefined)
  if (!harness) return
  if (args.length && args.every((arg) => HARMLESS.has(arg))) return
  const shown = `${harness} (${[basename(command), ...args.slice(0, 2)].join(" ")}${args.length > 2 ? " …" : ""})`
  const home = inPersonsHome(env)
  if (home) refuse(`starting ${shown} in the person's own home (its ${home}), where a model on this computer may be a proxy to their account`, "prompts on their own sign-ins and settings")
  const { endpoint, standIn } = modelEndpoint(harness, { args, env, cwd })
  if (!standIn) refuse(`starting ${shown} with no stand-in for its model (pointNowhere or pointAt in scripts/scripted-harness-env.ts sets one)`, `prompts to ${endpoint}, which isn't on this computer`)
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

/** `NODE_OPTIONS` with this guard in it. */
function withGuard(options = "") {
  return options.includes(SELF) ? options : `${options} --import=${SELF.includes(" ") ? JSON.stringify(SELF) : SELF}`.trim()
}

/** A child's environment, sealed: `MAKO_SEALED=1`, and this guard in its `NODE_OPTIONS` for any Node it starts. */
function sealed(env) {
  return { ...env, [SEALED_VARIABLE]: "1", NODE_OPTIONS: withGuard(env.NODE_OPTIONS) }
}

/** The arguments of a `spawnSync`-like call, whichever were left out. */
function normalized(args, options) {
  return Array.isArray(args) ? { args: args.map(String), options: options ?? {} } : { args: [], options: args ?? {} }
}

if (!globalThis[INSTALLED] && !realModelsAllowed()) {
  globalThis[INSTALLED] = true
  // A host this process builds in itself is sealed too: `HarnessAccounts` reads it when it's made.
  process.env[SEALED_VARIABLE] = "1"
  const original = cp.ChildProcess.prototype.spawn
  cp.ChildProcess.prototype.spawn = function guardedSpawn(options) {
    const env = Object.fromEntries((options.envPairs ?? []).map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)]))
    check(options.file, (options.args ?? []).slice(1).map(String), env, options.cwd)
    // Every child, not only a Node one: a shell or a wrapper may start Node, and a host anywhere below stays sealed.
    options.envPairs = Object.entries(sealed(env)).map(([name, value]) => `${name}=${value}`)
    return original.call(this, options)
  }
  const guarded = (run, shell) => function guardedSync(file, maybeArgs, maybeOptions) {
    const { args, options } = shell ? { args: ["-c", file], options: maybeArgs ?? {} } : normalized(maybeArgs, maybeOptions)
    const env = options.env ?? process.env
    const command = shell || options.shell ? (SHELL.safeParse(options.shell).data ?? "sh") : file
    check(command, shell || options.shell ? ["-c", shell ? file : [file, ...args].join(" ")] : args, env, options.cwd ?? undefined)
    const next = { ...options, env: sealed(env) }
    return shell ? run(file, next) : Array.isArray(maybeArgs) ? run(file, maybeArgs, next) : run(file, next)
  }
  cp.spawnSync = guarded(cp.spawnSync, false)
  cp.execFileSync = guarded(cp.execFileSync, false)
  cp.execSync = guarded(cp.execSync, true)
  syncBuiltinESMExports()
}
