import { basename } from "node:path"
import { onWindows } from "../base/platform.js"
import type { ProcessFootprint } from "../base/process-footprint.js"
import { shellLine } from "../contracts/native-calls.js"
import type { ProcessRow } from "../usage/index.js"

/** A Fin at work on this device: the conversation whose provider processes are its own, and its harness. */
export interface FinAtWork {
  conversation: string
  harness: string
}

/** A provider process the host started (`ProviderChildren.processes`): `owner` is the conversation it runs for. */
export interface OwnedProcess {
  pid: number
  owner: string
}

/** One Fin's reading, as `FinCostModel.add` takes it: what its processes used since the last reading, by harness. */
export interface FinCostReading {
  harness: string
  /** CPU seconds per second its processes spent over the window. */
  cores: number
  /** What its processes hold now: their physical footprint, each one's resident size where that can't be read. */
  memoryBytes: number
  /** Their resident sizes summed, which count a shared binary once per process: what readings were before footprint. */
  residentBytes?: number
  /** One of its processes was a build or a test run (`buildProcess`). */
  build?: boolean
}

interface FinCostSamplerDeps {
  /** Every process on the machine now (`readProcessTable`). */
  table(): Promise<ProcessRow[]>
  owned(): readonly OwnedProcess[]
  /** Each process's physical footprint (`physicalFootprints`); without it, or for a process it leaves out, resident size. */
  footprints?(pids: readonly number[]): Promise<ReadonlyMap<number, ProcessFootprint>>
  now?(): number
}

/** A window shorter than this says more about CPU time read to a tenth of a second (`cpuTime`) than about a Fin. */
const LEAST_WINDOW_MS = 1_000

/**
 * What each Fin at work costs, read from the process table: its provider's processes and everything they started
 * (shells, MCP servers, what the agent ran), their physical footprint now and the CPU time they spent since the last
 * reading, per harness, each reading marked when a build or test ran in it. The first reading only sets the window;
 * a Fin whose provider isn't running yet gives none. A process that started and ended between two readings isn't
 * seen, so a build of many short compiler processes reads lower than it ran.
 */
export class FinCostSampler {
  readonly #deps: FinCostSamplerDeps
  #last: { at: number; cpu: Map<number, number> } | undefined

  constructor(deps: FinCostSamplerDeps) {
    this.#deps = deps
  }

  /** Undefined when it measured nothing: its first reading, or a window too short. An empty list means no Fin took anything. */
  async sample(fins: readonly FinAtWork[]): Promise<FinCostReading[] | undefined> {
    const rows = await this.#deps.table()
    const at = this.#deps.now?.() ?? Date.now()
    const last = this.#last
    const elapsed = last ? (at - last.at) / 1000 : 0
    if (last && elapsed < LEAST_WINDOW_MS / 1000) return undefined
    this.#last = { at, cpu: new Map(rows.map((row) => [row.pid, row.cpuSeconds])) }
    if (!last) return undefined
    const byPid = new Map(rows.map((row) => [row.pid, row]))
    const children = childrenOf(rows)
    const roots = new Map<string, number[]>()
    for (const owned of this.#deps.owned()) {
      const pids = roots.get(owned.owner)
      if (pids) pids.push(owned.pid)
      else roots.set(owned.owner, [owned.pid])
    }
    const trees = fins.flatMap((fin) => {
      const tree = subtree((roots.get(fin.conversation) ?? []).flatMap((pid) => byPid.get(pid) ?? []), children)
      return tree.length ? [{ fin, tree }] : []
    })
    // Every Fin's processes in one read.
    const footprints = trees.length && this.#deps.footprints
      ? await this.#deps.footprints(trees.flatMap(({ tree }) => tree.map((row) => row.pid))).catch(() => undefined)
      : undefined
    const readings: FinCostReading[] = []
    for (const { fin, tree } of trees) {
      let spent = 0
      let memoryBytes = 0
      let residentBytes = 0
      let build = false
      for (const row of tree) {
        const before = last.cpu.get(row.pid)
        // A process new since the last reading spent all its time in this window.
        spent += Math.max(0, row.cpuSeconds - (before ?? 0))
        residentBytes += row.rssKb * 1024
        memoryBytes += footprints?.get(row.pid)?.bytes ?? row.rssKb * 1024
        build ||= buildProcess(row.command)
      }
      readings.push({ harness: fin.harness, cores: spent / elapsed, memoryBytes, residentBytes, ...(build && { build: true }) })
    }
    return readings
  }
}

/**
 * What the builds running in each of `conversations`' process trees hold now, from one process table: every build
 * process (`buildProcess`) and all it started, each counted once. A conversation with no build running reads 0.
 */
export function buildBytes(rows: readonly ProcessRow[], owned: readonly OwnedProcess[], conversations: readonly string[]): Map<string, number> {
  const children = childrenOf(rows)
  return new Map([...treesOf(rows, children, owned, conversations)].map(([conversation, tree]) =>
    [conversation, residentBytes(subtree(tree.filter((row) => buildProcess(row.command)), children))]))
}

/** What each conversation's provider and everything it started hold in memory now, by conversation. */
export function treeBytes(rows: readonly ProcessRow[], owned: readonly OwnedProcess[]): Map<string, number> {
  const trees = treesOf(rows, childrenOf(rows), owned, new Set(owned.map((process) => process.owner)))
  return new Map([...trees].map(([conversation, tree]) => [conversation, residentBytes(tree)]))
}

const residentBytes = (rows: readonly ProcessRow[]) => rows.reduce((sum, row) => sum + row.rssKb * 1024, 0)

/** Each of `conversations`' process trees: its providers' processes and all they started. */
function treesOf(rows: readonly ProcessRow[], children: ReadonlyMap<number, readonly ProcessRow[]>, owned: readonly OwnedProcess[], conversations: Iterable<string>): Map<string, ProcessRow[]> {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  return new Map([...conversations].map((conversation) =>
    [conversation, subtree(owned.flatMap((process) => process.owner === conversation ? byPid.get(process.pid) ?? [] : []), children)]))
}

function childrenOf(rows: readonly ProcessRow[]): Map<number, ProcessRow[]> {
  const children = new Map<number, ProcessRow[]>()
  // Each list grows in place: copied at every row, launchd's thousand children were half a million copies a sample.
  for (const row of rows) {
    const siblings = children.get(row.ppid)
    if (siblings) siblings.push(row)
    else children.set(row.ppid, [row])
  }
  return children
}

/** `roots` and every process under them, each once. */
function subtree(roots: readonly ProcessRow[], children: ReadonlyMap<number, readonly ProcessRow[]>): ProcessRow[] {
  const seen = new Set<number>()
  const found: ProcessRow[] = []
  const stack = [...roots]
  while (stack.length) {
    const row = stack.pop()!
    if (seen.has(row.pid)) continue
    seen.add(row.pid)
    found.push(row)
    stack.push(...(children.get(row.pid) ?? []))
  }
  return found
}

/** Compilers, linkers and build drivers, by executable. */
const NATIVE_BUILDS = new Set([
  "cargo", "rustc", "cc1", "cc1plus", "clang", "clang++", "gcc", "g++", "ld", "ld64", "swift-frontend", "swiftc", "swift-build",
  "xcodebuild", "make", "ninja", "cmake", "gradle", "gradlew", "mvn", "dotnet", "msbuild", "tsgo", "esbuild", "pytest",
])
/** JavaScript build and test tools, by the script a runtime runs. */
const SCRIPT_BUILDS = new Set(["tsc", "tsgo", "vite", "vitest", "jest", "webpack", "rollup", "esbuild", "next", "turbo", "mocha", "playwright", "eslint", "nx"])
/** What a package manager or toolchain runs that's a build or a test: `npm run build:electron`, `cargo test`, `go build`. */
const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "cargo", "go", "swift", "deno"])
const BUILD_VERBS = /^(build|test|check|lint|typecheck|compile|bench)(\W|$)/
const RUNTIMES = new Set(["node", "bun", "deno", "tsx", "python", "python3"])

/** Whether a process (its command line, as the process table gives it) is a build or test run. */
export function buildProcess(command: string, windows = onWindows()): boolean {
  return buildWords(windows ? windowsWords(command) : command.trim().split(/\s+/))
}

/** A Windows command line's words, as the rules here read a name: no quotes, `/` between folders. */
function windowsWords(command: string): string[] {
  return [...command.matchAll(/(?:"[^"]*"|[^\s"])+/g)].map(([word]) => word.replaceAll('"', "").replaceAll("\\", "/"))
}

/** A program by its name alone: Windows' own end of it (`cargo.exe`, `npm.cmd`) says nothing more. */
const programName = (word: string | undefined) => basename(word ?? "").replace(/\.(exe|cmd|bat)$/i, "")

function buildWords(words: readonly string[]): boolean {
  const executable = programName(words[0])
  if (NATIVE_BUILDS.has(executable)) return true
  // Whatever the interpreter is called: a virtual environment's, or one a script kept in a variable.
  if (words.some((word, index) => word === "-m" && words[index + 1] === "pytest")) return true
  const args = words.slice(1).filter((word) => !word.startsWith("-"))
  if (RUNNERS.has(executable) && args.slice(0, 2).some((word) => BUILD_VERBS.test(word))) return true
  if (!RUNTIMES.has(executable)) return false
  const script = args[0]
  if (!script) return false
  const name = basename(script).replace(/\.(c|m)?js$/, "")
  return SCRIPT_BUILDS.has(name) || (RUNNERS.has(name) && args.slice(1, 3).some((word) => BUILD_VERBS.test(word)))
}

/** What runs a package's own tool by name: `npx tsc`, `bunx vitest`, `pnpm exec tsgo`, `yarn dlx jest`. */
const TOOL_RUNNERS = new Set(["npx", "bunx", "pnpx"])
const RUNNER_EXEC = new Set(["exec", "dlx", "x"])

/**
 * Whether a shell call an agent is about to run starts a build or a test run: any of its simple commands
 * (`cd app && npm run typecheck | tail`, `bash -lc 'cargo test'`) that `buildProcess` reads as one, or a package's
 * build tool run through its runner (`npx tsc`, `pnpm exec vitest`), which `ps` shows as the tool itself.
 */
export function buildCommand(line: string, windows = onWindows()): boolean {
  return shellLine(windows ? windowsShellLine(line) : line).segments.some(({ argv }) => {
    if (buildWords(argv)) return true
    const program = programName(argv[0])
    const rest = argv.slice(1).filter((word) => !word.startsWith("-"))
    const tool = TOOL_RUNNERS.has(program) ? rest[0] : RUNNERS.has(program) && RUNNER_EXEC.has(rest[0] ?? "") ? rest[1] : undefined
    return tool !== undefined && (SCRIPT_BUILDS.has(basename(tool)) || NATIVE_BUILDS.has(basename(tool)))
  })
}

/** A shell started to run one line, as Codex reports every command on Windows: `powershell.exe -NoProfile -Command …`. */
const WINDOWS_SHELL = /^\s*(?:"[^"]*?(?:powershell|pwsh|cmd)(?:\.exe)?"|\S*?(?:powershell|pwsh|cmd)(?:\.exe)?)\s+(?:[-/]\w+\s+(?:(?:Bypass|Unrestricted|RemoteSigned|Hidden)\s+)?)*?(?:-c|-command|\/c)\s+/i

/**
 * A line an agent runs on Windows, in Bash, PowerShell or cmd.exe, in words `shellLine` can split to say which
 * programs it starts: a shell's own line read inside, a path's `\` as `/` (a Bash escape elsewhere), and PowerShell's
 * blocks (`if (…) { cargo build }`) each a command.
 */
export function windowsShellLine(line: string): string {
  const shell = WINDOWS_SHELL.exec(line)?.[0]
  const inner = shell ? line.slice(shell.length).trim() : line
  const said = shell && /^(["']).*\1$/s.test(inner) ? inner.slice(1, -1) : inner
  return said.replace(/\\(?=[\w.-])/g, "/").replace(/(^|[\s;)])[{(]|[)}](?=\s|;|$)/g, "$1;").replace(/^\s*;/, "")
}
