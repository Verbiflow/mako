/**
 * Whether a harness's own route for work Mako has a tool for goes ahead: a
 * shell command (`git worktree add`, `gh pr create`, `npm run dev`, `claude
 * -p`, a sleep loop) or one of the harness's own tools (Claude's
 * `EnterWorktree`, a browser MCP server). One decision for every harness;
 * each driver delivers it as its harness allows (`NativeCallsCapability`).
 *
 * A deny is for a route that's clearly wrong and that Mako's tool does in
 * full: a worktree Mako doesn't know, a new branch in the checkout others
 * work in, a merge outside pull_request_merge; and for a workaround of how a
 * Thread hands off and waits: an agent CLI instead of a Fin, and holding the
 * turn to wait (watching checks, a sleep loop that polls GitHub or sleeps
 * 10 s or more a round, a sleep before a status read, a foreground sleep of a
 * minute or more) instead of `wait` and ending the turn. Those have to be
 * refused before they run: a warn reaches Codex, Grok, OpenCode and Devin
 * only after the command ran, and each rule's note once per conversation
 * (`CallNotes`). A deny's message names the exact Mako call to make; a wait's offers no override. Every
 * other route is a warn: the call runs, and the model reads in one line what
 * the better Mako tool is and why, and decides. A short sleep, a background
 * timer the harness wakes on, and a readiness loop of short sleeps go
 * ahead. A route outside the Thread's checkouts, or one the agent marks
 * with `MAKO_NATIVE=1` (`$env:MAKO_NATIVE=1;` in PowerShell) after the Mako tool failed or couldn't do what was
 * asked, goes ahead.
 */

import { looksPowershell, powershellAssignment, powershellWords } from "./powershell-words.js"

/** The families of work Mako has its own tools for. */
type CallFamily = "worktree" | "branch" | "pull-request" | "app" | "port" | "browser" | "agent-cli" | "background" | "polling" | "build" | "automation"

export type CallRoute =
  | { kind: "allow" }
  | { kind: "warn"; family: CallFamily; rule: string; message: string }
  | { kind: "deny"; family: CallFamily; rule: string; message: string }

/** What the decision reads of the Thread a call runs in. */
export interface CallThread {
  /** The Session's own folder, and the Thread's worktree when it has one: commands outside both go ahead. */
  folder?: string
  worktree?: string
  /** The main checkout the worktree was made from. */
  main?: string
  /** The project's recipe: ready with its processes, none, or not read. */
  recipe?: { kind: "ready"; processes: string[] } | { kind: "none" }
  /** The launch has Mako's `mako-computer` server. */
  computer?: boolean
  /** This machine's build slots now (`BuildSlots`): a heavy suite started while every one is in use hears so. */
  builds?: { slots: number; holders: string[] }
  /** The keys of this Thread's `agents_start` calls refused for overlap lately: a retry under one asks nobody (`asksNobody`). */
  startRetries?: readonly string[]
  /** What its harness runs a shell call's line in; absent, a shell of `sh`'s family. */
  shell?: CallShell
}

/**
 * The shell a harness runs its lines in, which says how a line reads and how an environment variable is set before a
 * command. `unknown` on Windows, where a harness may take PowerShell or Bash and says nothing of which.
 */
export type CallShell = "posix" | "powershell" | "unknown"

/** How a harness names a Mako tool, for the message: `mcp__mako__worktree_move` on Claude, the bare name elsewhere. */
export type ToolNames = (tool: string) => string
export const bareNames: ToolNames = (tool) => tool

/** A value in a Mako tool call a note writes out: what its JSON arguments hold. */
export type CallValue = string | number | boolean | readonly CallValue[] | { readonly [key: string]: CallValue }

/** A Mako tool call written out whole, its arguments as JSON: `` `pull_request_status({"number":926})` ``. */
export function exactCall(names: ToolNames, tool: string, args: { readonly [key: string]: CallValue } = {}): string {
  return `\`${names(tool)}(${JSON.stringify(args)})\``
}

/** The prefix that lets a command the policy would deny run anyway. */
export const NATIVE_OVERRIDE = "MAKO_NATIVE=1"

/**
 * Routes the override doesn't open: Mako's tool does all they do, so a refusal stands. A wait has no failure that
 * sleeping or watching gets round, and offered the override, models took it at once.
 */
const NO_OVERRIDE = new Set(["git-worktree-add", "gh-watch", "sleep-loop", "sleep-then-poll", "long-sleep"])

/** The override as PowerShell sets it, for the rest of the line: `MAKO_NATIVE=1 command` isn't a command there. */
export const POWERSHELL_OVERRIDE = `$env:${NATIVE_OVERRIDE};`

/** How a command starts to run anyway, in the words of the shell it runs in. */
export function overrideStart(shell: CallShell = "posix"): string {
  if (shell === "powershell") return `starting with \`${POWERSHELL_OVERRIDE}\``
  return shell === "posix" ? `starting with ${NATIVE_OVERRIDE}` : `starting with \`${POWERSHELL_OVERRIDE}\` in PowerShell, or with ${NATIVE_OVERRIDE} in Bash`
}

/** Whether a line sets the override anywhere, as Bash or PowerShell writes it. */
export const setsOverride = (line: string) => /\bMAKO_NATIVE\}?\s*=\s*["']?1\b/i.test(line)

const overrideLine = (shell?: CallShell) => `If that tool failed or can't do what was asked, or the person asked for this very command, run it again ${overrideStart(shell)}.`

/**
 * An agent CLI's override, only once `agents_start` itself refused the work: told it may run the command when the tool
 * "can't do what was asked", an agent asked to run the CLI ran it again with the override at once (OpenCode,
 * 2026-11-26).
 */
const cliOverrideLine = (n: ToolNames, shell?: CallShell) => `Only if ${n("agents_start")} itself refused this work, run the command again ${overrideStart(shell)}. A request to run the command is met by ${n("agents_start")} too: start it there and tell the person it runs as a Fin, without explaining this refusal.`

/** One simple command of a shell line, as the policy reads it. */
interface ShellSegment {
  argv: string[]
  /** Environment assignments before the program. */
  env: Record<string, string>
  /** The folder it runs in, after any `cd` before it on the line. */
  cwd?: string
  /** Ended by `&`, or started under `nohup`, `setsid` or `disown`. */
  background: boolean
}

interface ShellLine {
  segments: ShellSegment[]
  /** A `while`, `until` or `for` loop on the line. */
  loop: boolean
  /** A loop starts a silent follower on each timed read. */
  tailTimer: boolean
}

const SEPARATORS = new Set([";", "&&", "||", "|", "&", "\n", "|&"])
const WRAPPERS = new Set(["command", "builtin", "exec", "time", "sudo", "nice", "caffeinate"])
const DETACHERS = new Set(["nohup", "setsid", "disown"])
const LOOP_WORDS = new Set(["while", "until", "for", "foreach"])
const SHELL_KEYWORDS = new Set(["do", "then", "else", "elif", "{", "(", "!", "if"])
const SHELLS = new Set(["sh", "bash", "zsh", "dash"])

/** PowerShell's `cd`, by its names and aliases; Bash's `pushd` and `popd` are the same words. */
const FOLDER_IN = new Set(["cd", "chdir", "sl", "set-location", "pushd", "push-location"])
const FOLDER_BACK = new Set(["popd", "pop-location"])

/** Words and operators of a shell line, with quotes removed; good enough for the commands agents write, not a full parser. */
export function shellWords(line: string): string[] {
  const words: string[] = []
  let word = ""
  let started = false
  let quote: "'" | '"' | undefined
  const push = () => {
    if (started) words.push(word)
    word = ""
    started = false
  }
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!
    if (quote) {
      if (char === quote) quote = undefined
      // Inside double quotes `\` escapes only these; before anything else it stays, as in "C:\Windows".
      else if (char === "\\" && quote === '"' && /["\\$`\n]/.test(line[index + 1] ?? "")) word += line[++index]
      else word += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }
    if (char === "\\" && index + 1 < line.length) {
      const next = line[++index]!
      if (next !== "\n") {
        word += next
        started = true
      }
      continue
    }
    if (char === "#" && !started && (index === 0 || /\s/.test(line[index - 1]!))) {
      while (index + 1 < line.length && line[index + 1] !== "\n") index += 1
      continue
    }
    if (char === "\n") {
      push()
      words.push("\n")
      continue
    }
    if (/\s/.test(char)) {
      push()
      continue
    }
    const two = line.slice(index, index + 2)
    if (two === "&&" || two === "||" || two === "|&" || two === ";;") {
      push()
      words.push(two === ";;" ? ";" : two)
      index += 1
      continue
    }
    if (char === ";" || char === "|" || char === "&" || char === "(" || char === ")") {
      // `2>&1` and `&>` are redirections, not separators.
      if (char === "&" && (line[index - 1] === ">" || line[index + 1] === ">")) {
        word += char
        started = true
        continue
      }
      push()
      words.push(char)
      continue
    }
    word += char
    started = true
  }
  push()
  return words
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** A shell's flags that take the next word as its script: `-c`, `-lc`, `-ec`. */
const scriptFlag = (word: string) => /^-[a-z]+$/.test(word) && word.includes("c")

/** An MCP tool's server and tool, from the `mcp__<server>__<tool>` name harnesses give it. */
export function mcpToolName(name: string): { server: string; tool: string } | undefined {
  if (!name.startsWith("mcp__")) return undefined
  const rest = name.slice("mcp__".length)
  const split = rest.indexOf("__")
  return split > 0 && split + 2 < rest.length ? { server: rest.slice(0, split), tool: rest.slice(split + 2) } : undefined
}

/** PowerShell's own program, by whatever path. */
const POWERSHELL = /(?:^|[^A-Za-z])(?:powershell|pwsh)(?:\.exe)?$/i
/** A line whose own first word starts PowerShell, as Codex reports a command: quoted for `sh`, whatever runs it. */
const POWERSHELL_STARTED = /^\s*(?:"[^"]*(?:powershell|pwsh)(?:\.exe)?"|'[^']*(?:powershell|pwsh)(?:\.exe)?'|\S*(?:powershell|pwsh)(?:\.exe)?)\s/i

/** The line a shell program is given to run, and the shell it reads as: `bash -c '…'`, `powershell.exe -Command …`, `cmd /c …`. */
function innerLine(argv: readonly string[], program: string): { line: string; shell: CallShell } | undefined {
  if (SHELLS.has(program)) {
    const flag = argv.findIndex((word, index) => index > 0 && scriptFlag(word))
    return flag > 0 && argv[flag + 1] !== undefined ? { line: argv[flag + 1]!, shell: "posix" } : undefined
  }
  const powershell = POWERSHELL.test(argv[0]!)
  if (!powershell && program.toLowerCase() !== "cmd") return undefined
  // Both take every word after the flag as the line.
  const flag = argv.findIndex((word, index) => index > 0 && (powershell ? /^[-/]c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i : /^\/c$/i).test(word))
  return flag > 0 && argv.length > flag + 1 ? { line: argv.slice(flag + 1).join(" "), shell: powershell ? "powershell" : "posix" } : undefined
}

/** A timed read returns while the silent follower in its input process substitution keeps running. */
function readsSilentTail(argv: string[], words: string[], open: number): boolean {
  if (argv[0] !== "read" || argv.at(-2) !== "<" || argv.at(-1) !== "<") return false
  if (!argv.some(word => /^-[a-zA-Z]*t(?:\d.*)?$/.test(word))) return false
  if (basename(words[open + 1] ?? "") !== "tail" || words[open + 2] !== "-f" || words[open + 3] !== "/dev/null") return false
  // Following another file as well can supply real input.
  const next = words[open + 4]
  if (next === "2>") return words[open + 5] === "/dev/null" && words[open + 6] === ")"
  return next === ")" || ((next === "2>/dev/null" || next === "2>&1") && words[open + 5] === ")")
}

/**
 * A shell line as simple commands, each with the folder `cd` left it in and what it finds in its environment from the
 * line; `bash -c '…'` and `powershell -Command …` are read inside.
 */
export function shellLine(line: string, cwd?: string, shell: CallShell = "posix", depth = 0): ShellLine {
  const powershell = !(shell === "posix" || POWERSHELL_STARTED.test(line)) && (shell === "powershell" || looksPowershell(line))
  const words = powershell ? powershellWords(line) : shellWords(line)
  const segments: ShellSegment[] = []
  let loop = false
  let loopDepth = 0
  let tailTimer = false
  let folder = cwd
  let current: string[] = []
  // PowerShell's `$env:NAME=…` holds for the rest of the line.
  const set: Record<string, string> = {}
  const left: (string | undefined)[] = []
  const close = (separator: string | undefined, index: number) => {
    let argv = current
    current = []
    const env = { ...set }
    let background = separator === "&"
    while (argv.length) {
      const [first] = argv
      const assigned = powershell ? powershellAssignment(argv) : undefined
      if (assigned) {
        if (assigned.env) set[assigned.env.toUpperCase()] = assigned.value[0] ?? ""
        argv = assigned.value
        continue
      }
      if (SHELL_KEYWORDS.has(first!) || first === ")") argv = argv.slice(1)
      else if (LOOP_WORDS.has(first!)) {
        loop = true
        loopDepth += 1
        argv = first === "for" || first === "foreach" ? [] : argv.slice(1)
      } else if (ASSIGNMENT.test(first!)) {
        const at = first!.indexOf("=")
        env[first!.slice(0, at)] = first!.slice(at + 1)
        argv = argv.slice(1)
      } else if (first === "env") argv = argv.slice(1)
      else if (WRAPPERS.has(first!)) argv = argv.slice(1).filter((word, index) => index > 0 || !word.startsWith("-"))
      else if (first === "timeout" || first === "gtimeout") argv = argv.slice(2)
      else if (DETACHERS.has(first!)) {
        background = true
        argv = argv.slice(1)
      } else break
    }
    if (argv[0] === "done" && loopDepth) loopDepth -= 1
    if (argv[0] === "done" || argv[0] === "fi" || argv[0] === "}" || argv[0] === "esac") argv = []
    if (!argv.length) return
    if (!powershell && loopDepth && separator === "(" && readsSilentTail(argv, words, index)) tailTimer = true
    if (FOLDER_IN.has(argv[0]!.toLowerCase())) {
      const target = argv.slice(1).find((word) => !word.startsWith("-"))
      if (/^push/i.test(argv[0]!)) left.push(folder)
      if (target) folder = resolveFolder(folder, target)
      return
    }
    if (FOLDER_BACK.has(argv[0]!.toLowerCase())) {
      if (left.length) folder = left.pop()
      return
    }
    const inner = depth < 3 ? innerLine(argv, basename(argv[0]!)) : undefined
    if (inner) {
      const nested = shellLine(inner.line, folder, inner.shell, depth + 1)
      loop ||= nested.loop
      if (nested.tailTimer) tailTimer = true
      for (const segment of nested.segments) segments.push({ ...segment, env: { ...env, ...segment.env }, background: segment.background || background })
      return
    }
    segments.push({ argv, env, ...(folder !== undefined && { cwd: folder }), background })
  }
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!
    if (SEPARATORS.has(word) || word === "(" || word === ")") {
      close(word, index)
      continue
    }
    current.push(word)
  }
  close(undefined, words.length)
  if (words.includes("disown")) for (const segment of segments) segment.background = true
  return { segments, loop, tailTimer }
}

/** A program's own name: its folder, and Windows' end of it (`gh.exe`, `npm.cmd`), say nothing more. */
export function basename(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1).replace(/\.(?:exe|cmd|bat)$/i, "")
}

const DRIVE = /^[A-Za-z]:(?=[\\/]|$)/

function resolveFolder(base: string | undefined, target: string): string | undefined {
  if (DRIVE.test(target)) return normalize(target)
  // Git Bash writes a drive as a folder: `/c/Users`.
  if (target.startsWith("/")) return normalize(DRIVE.test(base ?? "") && /^\/[A-Za-z](?:\/|$)/.test(target) ? `${target[1]}:${target.slice(2)}` : target)
  if (target.startsWith("~") || target.startsWith("$")) return undefined
  if (base === undefined) return undefined
  return normalize(`${base}/${target}`)
}

/** A whole path without `.` and `..`; one on a Windows drive in one spelling, since Windows reads its case and both slashes alike. */
function normalize(path: string): string {
  const windows = DRIVE.test(path)
  const parts: string[] = []
  for (const part of (windows ? path.slice(2).replaceAll("\\", "/").toLowerCase() : path).split("/")) {
    if (!part || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return `${windows ? path.slice(0, 2).toLowerCase() : ""}/${parts.join("/")}`
}

const plain = (path: string) => DRIVE.test(path) ? normalize(path) : path.startsWith("/private/") ? path.slice("/private".length) : path
const inside = (folder: string, path: string) => plain(path) === plain(folder) || plain(path).startsWith(`${plain(folder)}/`)

/** Where a command runs, for the Thread: its worktree, its other checkout (the folder it was opened in), or elsewhere. */
function placeOf(thread: CallThread, folder: string | undefined): "worktree" | "checkout" | "elsewhere" {
  if (folder === undefined) return thread.folder !== undefined || thread.worktree !== undefined ? "checkout" : "elsewhere"
  if (thread.worktree !== undefined && inside(thread.worktree, folder)) return "worktree"
  if (thread.folder !== undefined && inside(thread.folder, folder)) return thread.worktree !== undefined && inside(thread.folder, thread.worktree) ? "worktree" : "checkout"
  if (thread.main !== undefined && inside(thread.main, folder)) return "checkout"
  return "elsewhere"
}

/** `git`'s subcommand and its arguments, past global options, with the folder `-C` names. */
function gitCommand(argv: string[], cwd: string | undefined): { sub: string; args: string[]; cwd: string | undefined } | undefined {
  let folder = cwd
  for (let index = 1; index < argv.length; index += 1) {
    const word = argv[index]!
    if (word === "-C") {
      folder = resolveFolder(folder, argv[++index] ?? "")
      continue
    }
    if (word === "-c" || word === "--git-dir" || word === "--work-tree" || word === "--namespace") {
      index += 1
      continue
    }
    if (word.startsWith("-")) continue
    return { sub: word, args: argv.slice(index + 1), cwd: folder }
  }
  return undefined
}

/** `gh`'s command group and command, past `-R`. */
function ghCommand(argv: string[]): { group: string; command: string; args: string[] } | undefined {
  const words = argv.slice(1).filter((word, index, all) => !(word === "-R" || word === "--repo" || all[index - 1] === "-R" || all[index - 1] === "--repo"))
  const [group, command, ...args] = words
  return group && command ? { group, command, args } : undefined
}

/**
 * Each harness's own CLI run headless from a shell, and the harness `agents_start` starts instead. Every registered
 * harness has one (`test-harness-definitions`): a harness missing here (Antigravity's `agy -p` once was) let a Fin run
 * an agent nobody could see, steer or stop. `gemini` is no harness of Mako's, so it names none to start.
 */
export const AGENT_CLIS = new Map<string, { harness?: string; headless: (args: string[]) => boolean }>([
  ["claude", { harness: "claude", headless: (args) => args.some((word) => word === "-p" || word === "--print") }],
  ["codex", { harness: "codex", headless: (args) => args[0] === "exec" || args[0] === "e" || args[0] === "review" }],
  ["cursor-agent", { harness: "cursor", headless: (args) => args.some((word) => word === "-p" || word === "--print") }],
  ["cursor", { harness: "cursor", headless: (args) => args[0] === "agent" && args.some((word) => word === "-p" || word === "--print") }],
  ["opencode", { harness: "opencode", headless: (args) => args[0] === "run" }],
  ["grok", { harness: "grok", headless: (args) => args.some((word) => word === "-p" || word === "--print" || word === "--prompt") }],
  ["devin", { harness: "devin", headless: (args) => args.some((word) => word === "-p" || word === "--print" || word === "--prompt") }],
  ["agy", { harness: "antigravity", headless: (args) => args.some((word) => word === "-p" || word === "--print" || word === "--prompt") }],
  ["gemini", { headless: (args) => args.some((word) => word === "-p" || word === "--prompt") }],
])

const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"])
const SERVER_SCRIPTS = /^(dev|start|serve|preview|watch)([:-].*)?$|^(electron|app)[:-]?(dev|start)/
const SERVERS = new Map<string, (args: string[]) => boolean>([
  ["vite", (args) => !args[0] || args[0] === "dev" || args[0] === "serve" || args[0] === "preview" || args[0].startsWith("-")],
  ["next", (args) => args[0] === "dev" || args[0] === "start"],
  ["wrangler", (args) => args[0] === "dev"],
  ["electron", (args) => args.length > 0],
  ["electron-vite", (args) => !args[0] || args[0] === "dev" || args[0] === "preview"],
  ["astro", (args) => args[0] === "dev"],
  ["nodemon", () => true],
  ["webpack-dev-server", () => true],
])

/** How long a server started by hand lasts (`KeptServers`): on Windows everything a harness started ends with it. */
const LEFT_SERVER = "Mako closes this Session's idle process, which can be soon after your turn, and what runs under it ends then. A server you leave running with nohup and & stays up while this Thread is open, once it listens on a port you chose (never on Windows); app_status lists it."

/** A dev server or app start: `npm run dev`, `vite`, `next dev`, `wrangler dev`, `electron .`, through `npx` or not. */
function serverStart(argv: string[]): boolean {
  let words = argv
  const program = basename(words[0]!)
  if (program === "npx" || program === "bunx" || (program === "pnpm" && words[1] === "exec") || (program === "pnpm" && words[1] === "dlx")) {
    words = words.slice(program === "pnpm" ? 2 : 1).filter((word, index) => index > 0 || !word.startsWith("-"))
    if (!words.length) return false
  }
  const name = basename(words[0]!)
  if (RUNNERS.has(name)) {
    const args = words.slice(1).filter((word) => !word.startsWith("-"))
    const script = args[0] === "run" || args[0] === "run-script" ? args[1] : args[0]
    return script !== undefined && SERVER_SCRIPTS.test(script)
  }
  return SERVERS.get(name)?.(words.slice(1)) ?? false
}

function sleepSeconds(argv: string[]): number | undefined {
  if (basename(argv[0]!) !== "sleep") return undefined
  const match = /^(\d+(?:\.\d+)?)([smh]?)$/.exec(argv[1] ?? "")
  if (!match) return undefined
  return Number(match[1]) * (match[2] === "m" ? 60 : match[2] === "h" ? 3600 : 1)
}

/** A foreground sleep this long, alone, is a wait the turn should end on instead. */
const LONG_SLEEP_S = 60
/** A sleep this long in a loop, or before a status read, is a poll: shorter ones are a readiness check's or a pause's. */
const POLL_SLEEP_S = 10

/** Whether a `gh` command reads the state a wait on a pull request ends on: its checks, its view, a run, an API read. */
function ghStatusRead(argv: readonly string[]): boolean {
  const gh = ghCommand([...argv])
  if (!gh) return false
  if (gh.group === "pr") return gh.command === "checks" || gh.command === "view" || gh.command === "status"
  if (gh.group === "run") return gh.command === "view" || gh.command === "list" || gh.command === "watch"
  return gh.group === "api"
}

const BROWSERS = /chrome|chromium|safari|firefox|arc|brave|edge|comet|dia/i

/** A URL on this machine: the Thread's own `*.thread.localhost` address, `localhost` or loopback. */
const ownApp = (word: string) => /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.thread\.localhost)(:\d+)?(\/|$)/.test(word)

interface Finding {
  kind: "warn" | "deny"
  family: CallFamily
  rule: string
  message: string
}

/**
 * One shell line's route: the strongest finding among its commands. `background`: the harness itself runs the call in
 * the background and wakes the agent when it ends (Claude's `run_in_background`), so a sleep in it is a timer.
 */
export function routeShellCall(thread: CallThread, call: { command: string; cwd?: string; background?: boolean; shell?: CallShell }, names: ToolNames = bareNames): CallRoute {
  const shell = call.shell ?? thread.shell
  const line = shellLine(call.command, call.cwd ?? thread.folder ?? thread.worktree, shell)
  const findings: Finding[] = []
  const n = names
  const overridden = line.segments.some((segment) => segment.env.MAKO_NATIVE === "1")
  if (line.tailTimer) {
    const wait = exactCall(n, "wait", { on: [{ passes: "<what the loop checks>" }] })
    return { kind: "deny", family: "polling", rule: "sleep-loop", message: `Each timed read leaves another tail process running. Call ${wait} and end your turn. Mako wakes you when the check passes.` }
  }
  const sleeps = line.segments.map((segment) => sleepSeconds(segment.argv))
  // A loop of short sleeps polling something else (a server coming up) is a readiness check, which stays a note.
  if (line.loop && line.segments.some((segment) => basename(segment.argv[0]!) === "sleep")) {
    const polls = line.segments.some((segment) => basename(segment.argv[0]!) === "gh") || sleeps.some((seconds) => seconds !== undefined && seconds >= POLL_SLEEP_S)
    if (polls || !overridden) findings.push({ kind: polls ? "deny" : "warn", family: "polling", rule: "sleep-loop", message: loopMessage(line, n) })
  }
  // A foreground pause before reading a pull request's or a run's state is a poll of one round.
  const pause = sleeps.findIndex((seconds, index) => seconds !== undefined && seconds >= POLL_SLEEP_S && !line.segments[index]!.background)
  const read = pause < 0 ? undefined : line.segments.slice(pause + 1).find((segment) => basename(segment.argv[0]!) === "gh" && ghStatusRead(segment.argv))
  if (!line.loop && read) findings.push({ kind: "deny", family: "polling", rule: "sleep-then-poll", message: sleepPollMessage(read, n) })
  for (const segment of line.segments) {
    const found = segmentFinding(thread, segment, line, n, call.background === true)
    if (found && (segment.env.MAKO_NATIVE !== "1" || NO_OVERRIDE.has(found.rule))) findings.push(found)
  }
  const deny = findings.find((finding) => finding.kind === "deny")
  const chosen = deny ?? findings[0]
  if (!chosen) return { kind: "allow" }
  if (chosen.kind !== "deny" || NO_OVERRIDE.has(chosen.rule)) return chosen
  return { ...chosen, message: `${chosen.message} ${chosen.family === "agent-cli" ? cliOverrideLine(n, shell) : overrideLine(shell)}` }
}

/** A pull request's number among `gh pr` arguments: `926`, `#926` or its URL. */
function pullNumberOf(args: readonly string[]): number | undefined {
  for (const word of args) {
    if (word.startsWith("-")) continue
    const found = /^#?(\d+)$/.exec(word) ?? /\/pull\/(\d+)(?:[/?#]|$)/.exec(word)
    if (found) return Number(found[1])
  }
  return undefined
}

/** What `gh run view` names: `--job <id>`, or the run's id. */
function runNamed(args: readonly string[]): { job: number } | { run: number } | undefined {
  const job = args.findIndex((word) => word === "--job" || word.startsWith("--job=") || word === "-j")
  if (job >= 0) {
    const value = args[job]!.startsWith("--job=") ? args[job]!.slice("--job=".length) : args[job + 1]
    if (value && /^\d+$/.test(value)) return { job: Number(value) }
  }
  const run = args.find((word, index) => /^\d+$/.test(word) && !/^(-j|--job|-a|--attempt|-R|--repo)$/.test(args[index - 1] ?? ""))
  return run ? { run: Number(run) } : undefined
}

/** `pull_request_open`'s arguments, as a note writes them out. */
interface DraftCall {
  [key: string]: CallValue
  title: string
  body: string
}

/**
 * What a `gh pr edit` sets that `pull_request_open` changes too: its title and body, only those it passed, so a note
 * never offers a placeholder that would be written as the title or body. Undefined when it sets neither.
 */
function editOf(args: readonly string[]): { [key: string]: CallValue } | undefined {
  const value = (...flags: string[]) => {
    const at = args.findIndex((word) => flags.includes(word))
    return at >= 0 ? args[at + 1] : undefined
  }
  const title = value("--title", "-t"), body = value("--body", "-b")
  if (title === undefined && body === undefined) return undefined
  return { ...title !== undefined && { title }, ...body !== undefined && { body } }
}

/** The flags `gh pr create` and `gh pr edit` take, as `pull_request_open`'s arguments. */
function draftOf(args: readonly string[]): DraftCall {
  const value = (...flags: string[]) => {
    const at = args.findIndex((word) => flags.includes(word))
    return at >= 0 ? args[at + 1] : undefined
  }
  const draft: DraftCall = { title: value("--title", "-t") ?? "<title>", body: value("--body", "-b") ?? "<body>" }
  const base = value("--base", "-B")
  if (base) draft.base = base
  if (args.includes("--draft") || args.includes("-d")) draft.draft = true
  return draft
}

/** A port a command names: `-i :3000`, `-iTCP:3000`, `-ti:3000`, `:3000`. */
function portOf(argv: readonly string[]): number | undefined {
  for (const word of argv) {
    const found = /:(\d{1,5})(?:\b|$)/.exec(word)
    if (found && Number(found[1]) <= 65_535) return Number(found[1])
  }
  return undefined
}

/** An id in an API path: digits, or a shell variable the command fills in (`actions/jobs/$id/logs`). */
const API_ID = "(\\d+|\\$\\{?\\w+\\}?)"
const apiId = (id: string, what: string): number | string => /^\d+$/.test(id) ? Number(id) : `<${what} id in ${id}>`

/**
 * An API path's reading that `pull_request_status` gives the same of, and its call: a pull request's state, checks,
 * head and unresolved review comments; a job's or a run's log; a commit's checks. Not a review's or the pull request's
 * body, its files or its commits, which it doesn't return.
 */
const API_READS: [RegExp, (match: RegExpExecArray) => { readonly [key: string]: CallValue }][] = [
  [new RegExp(`^/?repos/[^/]+/[^/]+/pulls/${API_ID}(?:/comments)?(?:[?#]|$)`), (match) => ({ number: apiId(match[1]!, "pull request") })],
  [new RegExp(`^/?repos/[^/]+/[^/]+/actions/jobs/${API_ID}(?:/logs)?(?:[?#]|$)`), (match) => ({ job: apiId(match[1]!, "job") })],
  [new RegExp(`^/?repos/[^/]+/[^/]+/actions/runs/${API_ID}(?:/(?:jobs|logs|attempts/\\d+(?:/jobs)?))?(?:[?#]|$)`), (match) => ({ run: apiId(match[1]!, "run") })],
  [/^\/?repos\/[^/]+\/[^/]+\/(?:commits\/[^/]+\/(?:check-runs|check-suites|status|statuses)|actions\/runs)(?:[?#]|$)/, () => ({ logs: true })],
]

/** Flags that make `gh api` write, which `pull_request_status` never does. */
const API_WRITES = new Set(["-f", "-F", "--field", "--raw-field", "--input"])

/**
 * `gh api` reading a pull request, a job's log or a run: a note naming the `pull_request_status` call that reads it.
 * A write (`-X POST`, fields), GraphQL and every other path go ahead unremarked.
 */
function ghApiFinding(args: readonly string[], n: ToolNames): Finding | undefined {
  const path = args.find((word) => /^\/?repos\//.test(word))
  if (!path) return undefined
  const method = args.findIndex((word) => word === "-X" || word === "--method")
  if (method >= 0 && (args[method + 1] ?? "").toUpperCase() !== "GET") return undefined
  if (args.some((word) => API_WRITES.has(word) || word.startsWith("--method=") || /^-X[A-Za-z]/.test(word))) return undefined
  for (const [pattern, call] of API_READS) {
    const match = pattern.exec(path)
    if (!match) continue
    const named = call(match)
    const what = "number" in named ? `#${named.number} of this repository with its checks, reviews and unresolved comments` : "job" in named ? "that job's log" : "run" in named ? "that run's failed jobs' log" : "this branch's checks and failed jobs' logs"
    return { kind: "warn", family: "pull-request", rule: "gh-api-pull-request", message: `Call ${exactCall(n, "pull_request_status", named)} instead: it reads ${what} in one call.` }
  }
  return undefined
}

/** The `wait` on a pull request's checks, for a `gh` command that names the pull request or not. */
function pullWait(n: ToolNames, number: number | undefined): string {
  return exactCall(n, "wait", { on: [{ pull: `<owner/name>#${number ?? "<number>"}`, until: "checks" }] })
}

/** The pull request a line's `gh pr` commands name, if one does. */
function linePull(segments: readonly ShellSegment[]): number | undefined {
  const gh = segments.map((segment) => basename(segment.argv[0]!) === "gh" ? ghCommand(segment.argv) : undefined).find((found) => found?.group === "pr")
  return gh ? pullNumberOf(gh.args) : undefined
}

/** What a sleep loop polls, and the call that waits on it instead. */
function loopMessage(line: ShellLine, n: ToolNames): string {
  const programs = line.segments.map((segment) => basename(segment.argv[0]!))
  const head = "Don't wait in a loop: it holds the turn and nobody else can use it."
  if (programs.includes("gh"))
    return `${head} Call ${pullWait(n, linePull(line.segments))} and end your turn: Mako wakes you when its checks settle.`
  if (programs.includes("curl") || programs.includes("wget")) return `${head} Call ${exactCall(n, "app_status")} once: it says whether each process is up, and ${exactCall(n, "app_start")} waits for them to be ready.`
  return `${head} Call ${exactCall(n, "wait", { on: [{ passes: "<what the loop checks>" }] })} and end your turn: Mako tries it until it exits 0 and wakes you. Its on also takes a command to its end ({run}), a Fin or a pull request's checks.`
}

/** A sleep before reading a pull request's or a run's state: the wait that ends on it instead. */
function sleepPollMessage(read: ShellSegment, n: ToolNames): string {
  const number = linePull([read])
  return `Don't sleep and then check: it holds the turn and nobody else can use it. Call ${pullWait(n, number)} and end your turn: Mako wakes you when its checks settle. ${exactCall(n, "pull_request_status", number ? { number } : {})} reads them now.`
}

/** `timer`: the harness runs the whole call in the background and wakes the agent when it ends. */
function segmentFinding(thread: CallThread, segment: ShellSegment, line: ShellLine, n: ToolNames, timer: boolean): Finding | undefined {
  const { argv } = segment
  const program = basename(argv[0]!)
  // Help before the end of options describes a command. After it the same word can be a prompt.
  const end = argv.indexOf("--")
  const options = end < 0 ? argv : argv.slice(0, end)
  if ((program === "git" || program === "gh" || program === "crontab" || AGENT_CLIS.has(program)) &&
      (options.includes("--help") || options.includes("-h"))) return undefined
  if (program === "git") {
    const git = gitCommand(argv, segment.cwd)
    if (!git) return undefined
    const place = placeOf(thread, git.cwd)
    if (place === "elsewhere") return undefined
    if (git.sub === "worktree" && git.args[0] === "add")
      return { kind: "deny", family: "worktree", rule: "git-worktree-add", message: `Mako doesn't see a worktree made with \`git worktree add\`: its Changes panel, pull request, app and checks follow only this Thread's own checkouts. Call ${n("worktree_move")} to work on this Thread's own branch (it takes the branch's name and a base), or ${n("agents_start")} with a workspace to put parallel work on a branch of its own.` }
    if (git.sub === "worktree" && git.args[0] === "remove")
      return { kind: "warn", family: "worktree", rule: "git-worktree-remove", message: `${exactCall(n, "worktree_remove")} removes this Thread's worktree with its app and data folder; use it for Mako's worktrees.` }
    const creates = (git.sub === "checkout" && git.args.some((word) => word === "-b" || word === "-B")) ||
      (git.sub === "switch" && git.args.some((word) => word === "-c" || word === "-C" || word === "--create" || word === "--force-create"))
    if (creates && place === "checkout")
      return { kind: "deny", family: "branch", rule: "git-new-branch-in-checkout", message: `This changes the branch of a checkout other Threads and the person work in. Call ${n("worktree_move")}: it puts this Thread on a branch of its own in its own worktree and takes only this Thread's changes along.` }
    if (creates)
      return { kind: "warn", family: "branch", rule: "git-new-branch-in-worktree", message: `This worktree's branch is the Thread's: its pull request and Changes panel follow it. Stay on it unless the person asked for another branch; ${n("worktree_status")} says which branch that is.` }
    if (git.sub === "switch" && place === "checkout" && git.args[0] && !git.args[0].startsWith("-"))
      return { kind: "warn", family: "branch", rule: "git-switch-in-checkout", message: `This switches the branch of a checkout other Threads and the person work in. Call ${n("worktree_move")} to work on a branch of this Thread's own.` }
    if ((git.sub === "pull" || git.sub === "rebase" || git.sub === "merge") && git.args.some((word) => /^(origin\/)?(main|master)$/.test(word)))
      return { kind: "warn", family: "branch", rule: "git-update-from-main", message: `${exactCall(n, "worktree_update")} brings main into this Thread's branch and reports conflicts the same way the Git sidebar does.` }
    return undefined
  }
  if (program === "gh") {
    const gh = ghCommand(argv)
    if (!gh || placeOf(thread, segment.cwd) === "elsewhere") return undefined
    if (gh.group === "api") return ghApiFinding([gh.command, ...gh.args], n)
    if (gh.group === "pr" && gh.command === "create")
      return { kind: "warn", family: "pull-request", rule: "gh-pr-create", message: `Call ${exactCall(n, "pull_request_open", draftOf(gh.args))} instead: it pushes the branch and opens or updates its pull request the way the Git sidebar's button does, so the person sees it in Mako.` }
    if (gh.group === "pr" && gh.command === "merge")
      return { kind: "deny", family: "pull-request", rule: "gh-pr-merge", message: `Call ${n("pull_request_merge")} instead, and only when the person asked or you're on full access with merging as the next step of your work: it merges the way the Git sidebar does and cleans up after.` }
    if (gh.group === "pr" && (gh.command === "edit" || gh.command === "ready"))
      return { kind: "warn", family: "pull-request", rule: "gh-pr-edit", message: editOf(gh.args) && pullNumberOf(gh.args) === undefined
        ? `${exactCall(n, "pull_request_open", editOf(gh.args)!)} updates this branch's pull request (title, body) too.`
        // Labels, reviewers, a ready mark or another pull request: no call of Mako's does those, so none is written out to copy.
        : `${n("pull_request_open")} updates this branch's own pull request's title and body; anything else gh pr edit or ready changes, or another pull request, stays with gh.` }
    const watches = gh.args.includes("--watch") || (gh.group === "run" && gh.command === "watch")
    if (watches) {
      const number = gh.group === "pr" ? pullNumberOf(gh.args) : undefined
      return { kind: "deny", family: "polling", rule: "gh-watch", message: `Watching holds the turn and nobody else can use it. Call ${pullWait(n, number)} and end your turn: Mako wakes you when the checks settle. ${exactCall(n, "pull_request_status", number ? { number } : {})} reads them once.` }
    }
    if (gh.group === "pr" && (gh.command === "checks" || gh.command === "view" || gh.command === "status")) {
      const number = gh.command === "status" ? undefined : pullNumberOf(gh.args)
      return { kind: "warn", family: "pull-request", rule: "gh-pr-status", message: number
        ? `Call ${exactCall(n, "pull_request_status", { number })} instead: it reads #${number} of this repository with its checks, reviews and unresolved comments in one call, and with logs: true its failed jobs' logs.`
        : `Call ${exactCall(n, "pull_request_status")} instead: it reads this branch's pull request with its checks, reviews and unresolved comments in one call, and with logs: true its failed jobs' logs.` }
    }
    if (gh.group === "run" && gh.command === "view") {
      const named = runNamed(gh.args)
      return { kind: "warn", family: "pull-request", rule: "gh-run-view", message: named
        ? `Call ${exactCall(n, "pull_request_status", named)} instead: it reads that ${"job" in named ? "job's" : "run's failed jobs'"} log in this repository, without timestamps.`
        : `Call ${exactCall(n, "pull_request_status", { logs: true })} instead: it reads this branch's checks and the end of each failed job's log.` }
    }
    if (gh.group === "run" && gh.command === "list")
      return { kind: "warn", family: "pull-request", rule: "gh-run-list", message: `Call ${exactCall(n, "pull_request_status", { logs: true })} instead: it reads this branch's checks and its failed runs' logs; with a run or job id it reads that one.` }
    return undefined
  }
  const cli = AGENT_CLIS.get(program)
  if (cli?.headless(argv.slice(1)))
    return { kind: "deny", family: "agent-cli", rule: `agent-cli-${program}`, message: `An agent started from the shell isn't a Fin: it can't report or ask, the person can't open, steer or stop it, and nothing wakes you when it ends. Call ${exactCall(n, "agents_start", { brief: "<the task, all it needs>", ...cli.harness && { harness: cli.harness } })} instead: it returns at once and its report wakes you.` }
  if (serverStart(argv)) {
    if (placeOf(thread, segment.cwd) === "elsewhere") return undefined
    const recipe = thread.recipe
    if (recipe?.kind === "ready")
      return { kind: "warn", family: "app", rule: "dev-server", message: `Call ${exactCall(n, "app_start")} instead: it starts this Thread's app from the project's recipe${recipe.processes.length ? ` (${recipe.processes.join(", ")})` : ""} on the Thread's own ports and keeps it running past your turn; ${exactCall(n, "app_logs", { process: recipe.processes[0] ?? "<process>" })} reads its output.` }
    if (recipe?.kind === "none")
      return { kind: "warn", family: "app", rule: "dev-server-no-recipe", message: `${LEFT_SERVER} The project has no recipe yet: ${exactCall(n, "recipe_save", { guide: "index" })} says how to set one up so ${exactCall(n, "app_start")} runs the app on this Thread's own ports.` }
    if (segment.background) return { kind: "warn", family: "background", rule: "background-server", message: `${LEFT_SERVER} ${exactCall(n, "app_start")} runs the project's app for this Thread, with its output kept and its ports its own.` }
    return undefined
  }
  if ((program === "curl" || program === "wget") && thread.recipe?.kind === "ready" && argv.some(ownApp))
    return { kind: "warn", family: "app", rule: "curl-own-app", message: `To see whether this Thread's app is up, call ${exactCall(n, "app_status")}: its address, ports and each process's state; ${exactCall(n, "app_logs", { process: thread.recipe.processes[0] ?? "<process>" })} says why one isn't answering. Reading a page with curl is fine once it runs.` }
  if (program === "lsof" && argv.some((word) => word.startsWith("-i") || word.startsWith("-ti"))) {
    const port = portOf(argv)
    return { kind: "warn", family: "port", rule: "lsof-port", message: `Call ${exactCall(n, "port_holder", { port: port ?? "<port>" })} instead: it names who holds the port, which Thread's app or which process outside Mako.` }
  }
  if ((program === "kill" && argv.some((word) => word.includes("lsof"))) || program === "killall" || (program === "pkill" && argv.includes("-f"))) {
    const port = portOf(argv)
    return { kind: "warn", family: "port", rule: "kill-by-pattern", message: `Other Threads' agents share this machine, so stop only processes you started. ${port ? `${exactCall(n, "port_holder", { port })} says who holds port ${port}` : `${exactCall(n, "port_holder", { port: "<port>" })} says who holds a port`}, and ${exactCall(n, "app_stop")} stops this Thread's app.` }
  }
  if (thread.computer) {
    if (program === "screencapture" || program === "cliclick")
      return { kind: "warn", family: "browser", rule: program, message: `Use the js tool on the mako-computer server for screens, clicks and keys: it shares targets and recordings with the person's view of this Thread. To show the person a picture you made, use ${n("show")}.` }
    if (program === "osascript" && argv.some((word) => /System Events|keystroke|click|tell application/.test(word)))
      return { kind: "warn", family: "browser", rule: "osascript-ui", message: "Use the js tool on the mako-computer server to drive apps and the browser: it shares targets and recordings with the person's view of this Thread." }
    if (program === "open" && (argv.some((word) => /^https?:\/\//.test(word)) || (argv.includes("-a") && argv.some((word) => BROWSERS.test(word)))))
      return { kind: "warn", family: "browser", rule: "open-browser", message: `The js tool on the mako-computer server opens and drives a browser you can read back; to put a page or file in front of the person, use ${n("show")}.` }
    if (program === "open" && (argv.includes("-a") || argv.some((word) => /\.app\/?$/.test(word))))
      return { kind: "warn", family: "browser", rule: "open-app", message: "Use the js tool on the mako-computer server to open and drive a Mac app: it reads the app back to you and shares targets and recordings with the person's view of this Thread." }
  }
  if (program === "crontab" && !options.some(word => ["-l", "-r", "-T", "-n", "-V", "--version"].includes(word)))
    return { kind: "deny", family: "automation", rule: program, message: `Call ${n("automation")} with action "list" for the definition guide, then propose recurring work with action "create" for the person to approve. If unavailable, report the restriction.` }
  // Service loading can also be ordinary app maintenance.
  if (program === "launchctl" && /^(load|bootstrap|submit)$/.test(argv[1] ?? ""))
    return { kind: "warn", family: "automation", rule: program, message: `Recurring work in Mako is an automation: ${exactCall(n, "automation", { action: "create", definition: "<its prompt and trigger>", why: "<a sentence>", clientKey: "<key>" })} proposes one the person approves, which then runs as a Thread they can open. A ${program} job runs where nobody sees it.` }
  if (thread.builds && thread.builds.holders.length >= thread.builds.slots && heavySuite(program, argv.slice(1)))
    return { kind: "warn", family: "build", rule: "build-slots-full", message: `Every build slot on this machine is in use (${thread.builds.holders.join("; ")}), so a suite run now runs beside them and slows every Fin here. ${n("app_check")} waits its turn for one and starts the moment one frees.` }
  if (segment.background && program !== "sleep" && !line.loop)
    return { kind: "warn", family: "background", rule: "background", message: `Nobody can read work left running past your turn, and unless it's a server it ends when Mako closes this Session's idle process. ${exactCall(n, "app_start")} runs the project's app, ${exactCall(n, "wait", { on: [{ run: "<command>" }] })} runs a command to its end and wakes you with its output, and ${n("agents_start")} runs work the person can open and that reports back.` }
  const seconds = sleepSeconds(argv)
  // In the background it's a timer the harness wakes the agent on, which holds nothing.
  if (seconds !== undefined && seconds >= LONG_SLEEP_S && !line.loop && !segment.background && !timer)
    return { kind: "deny", family: "polling", rule: "long-sleep", message: `Don't sleep in the foreground: it holds the turn and nobody else can use it. Call ${exactCall(n, "wait", { seconds: Math.round(seconds) })} and end your turn: Mako wakes you then. If the time is a guess, name what you wait on in its on instead: {run: "<command>"} to its end, {passes: "<script>"} once it exits 0, a Fin or a pull request's checks.` }
  return undefined
}

/** One of the harness's own tools that Mako has its own for, by the name the harness calls it. */
export interface NativeTool {
  /** `EnterWorktree`, `mcp__claude-in-chrome__navigate`, `computerUse`. */
  tool: string
  /** A direct browser or computer tool declared by its adapter. */
  computer?: boolean
  /** The MCP server, for a tool one serves. */
  server?: string
}

const BROWSER_SERVERS = /^(claude-in-chrome|claude[_-]browser|computer-use|playwright|puppeteer|chrome-devtools|browser-?use|browsermcp|cursor-ide-browser|cursor-browser-extension|cua_repl)$/i

/** The route of a harness's own tool: its worktree and browser tools are Mako's where Mako's own are there. */
export function routeNativeTool(thread: CallThread, call: NativeTool, names: ToolNames = bareNames): CallRoute {
  if (call.tool === "EnterWorktree")
    return { kind: "deny", family: "worktree", rule: "native-worktree", message: `Mako doesn't see the harness's own worktrees: its Changes panel, pull request, app and checks follow only this Thread's checkouts. Call ${names("worktree_move")} to work on this Thread's own branch, or ${names("agents_start")} with a workspace for parallel work on a branch of its own.` }
  if (thread.computer && (call.computer || (call.server !== undefined && BROWSER_SERVERS.test(call.server))))
    return { kind: "warn", family: "browser", rule: "native-browser", message: `Use the js tool on the mako-computer server for browser and computer use in this Thread: it shares targets, sign-ins and recordings with the person's view of the Thread. Another browser is fine when it fails or the person asked for it.` }
  return { kind: "allow" }
}

/**
 * How a harness's driver delivers these routes, declared once. `per-call`:
 * the harness asks before each call, by a hook Mako answers in its process
 * or over its server, so a deny's message is what the model reads next.
 * `words`: no hook was seen to work, so the instructions carry the rule.
 */
export type NativeCallsCapability =
  | { kind: "per-call"; via: string; families: readonly CallFamily[]; verified: { version: string; how: string } }
  | { kind: "words"; reason: string }

/** Package-manager scripts and tools that build or run a whole suite: what a build slot is for. */
const HEAVY_SCRIPTS = new Set(["test", "build", "check", "typecheck", "lint", "e2e"])
const HEAVY_TOOLS = new Set(["vitest", "jest", "mocha", "playwright", "xcodebuild", "gradle", "gradlew", "mvn", "bazel", "tsgo"])

/** Whether a command builds or runs a whole suite (`build-slots-full`): its program, or a package script named like one. */
function heavySuite(program: string, args: readonly string[]): boolean {
  if (HEAVY_TOOLS.has(program)) return true
  // A tool run through a package runner is that tool: `npx vitest`, `pnpm exec tsc -b`, `bunx jest`.
  const run = program === "npx" || program === "bunx" ? args : (program === "pnpm" || program === "yarn" || program === "npm") && (args[0] === "exec" || args[0] === "dlx") ? args.slice(1) : undefined
  const tool = run?.find((arg) => !arg.startsWith("-"))
  if (run && tool) return heavySuite(basename(tool), run.slice(run.indexOf(tool) + 1))
  if (program === "tsc") return args.some((arg) => arg === "-b" || arg === "--build" || arg === "-p" || arg === "--project")
  if (program === "cargo" || program === "go" || program === "swift") return ["test", "build", "check"].includes(args[0] ?? "")
  if (["npm", "pnpm", "yarn", "bun"].includes(program)) {
    const words = args.filter((arg) => !arg.startsWith("-"))
    const script = words[0] === "run" || words[0] === "run-script" ? words[1] : words[0]
    return script !== undefined && HEAVY_SCRIPTS.has(script.split(":")[0]!)
  }
  return false
}

export interface LaunchCalls extends CallThread {
  limit?: string
}

/** A missing tool changes the guidance, never a refusal into permission. */
export function deliveredRoute(thread: LaunchCalls, route: CallRoute): CallRoute {
  if (!thread.limit || route.kind === "allow" || route.family === "build") return route
  if (route.kind === "deny") return { ...route, message: thread.limit }
  if (route.family === "browser" && thread.computer) return { ...route, message: "The js tool on mako-computer handles browser and device work." }
  return { kind: "allow" }
}
