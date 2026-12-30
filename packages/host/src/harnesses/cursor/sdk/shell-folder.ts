import type { ChildProcess } from "node:child_process"
import { Writable } from "node:stream"
import { createRequire, syncBuiltinESMExports } from "node:module"
import { homedir } from "node:os"
import { basename } from "node:path"
import { z } from "zod"
import { workingDirectoryExists } from "../../provider-process.js"

const SHELLS = new Set(["sh", "bash", "zsh"])

/**
 * Where the SDK's shell tool puts the command in its arguments, or nothing
 * for any other process. SDK 1.0.31 runs `zsh -c <wrapper> -- <command>` or
 * `bash -O extglob -c <wrapper> -- <command>`, behind `--policy … --` when
 * sandboxed; the wrapper evaluates the command and then records the folder
 * it ended in for the next command.
 */
export function shellCommandIndex(command: string, args: readonly string[]): number | undefined {
  const start = shellStart(command, args)
  if (start === undefined) return undefined
  const shell = args.slice(start)
  if (shell.length < 4 || shell.at(-2) !== "--") return undefined
  if (!shell.slice(0, -2).some((arg) => /^-[a-z]*c$/.test(arg))) return undefined
  return args.length - 1
}

/** Both command transports can be wrapped by the SDK's sandbox helper. */
function shellStart(command: string, args: readonly string[]): number | undefined {
  if (SHELLS.has(basename(command))) return 0
  const separator = args.indexOf("--")
  if (separator < 0 || !SHELLS.has(basename(args[separator + 1] ?? ""))) return undefined
  return separator + 2
}

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`

/** Said on stderr in place of the command, which fails so the wrapper records the new folder. */
export function movedShellCommand(deleted: string, now: string): string {
  const notice = `The shell's folder ${deleted} was deleted, so this command did not run. The shell is now in ${now}. Run the command again, starting with cd if it needs a particular folder.`
  return `builtin printf '%s\\n' ${quote(notice)} >&2; false`
}

/** Said on stderr in place of a command routing denies, which fails; the agent reads it as the command's output. */
function deniedShellCommand(message: string): string {
  return `builtin printf '%s\\n' ${quote(message)} >&2; false`
}

/** A command routing warns of: the note on stderr, then the command as it was. */
function warnedShellCommand(message: string, command: string): string {
  return `builtin printf '%s\\n' ${quote(message)} >&2; ${command}`
}

/** A routed command as the shell runs it: a deny's notice in its place, or a warn's note before it. */
function routedShellCommand(decision: { kind: "warn" | "deny"; message: string }, command: string): string {
  return decision.kind === "deny" ? deniedShellCommand(decision.message) : warnedShellCommand(decision.message, command)
}

/**
 * SDK 1.2.0's shell reads its command from file descriptor 5, up to a NUL,
 * rather than from its arguments; the SDK writes it there in one `end` once
 * the shell has started (`cr` in its bundle).
 */
const PIPED_COMMAND = "__cursor_command <&5"

const Text = z.string()

/** Routes the command a shell started in the piped shape reads from descriptor 5, as the SDK hands it over. */
function routePipedCommand(child: ChildProcess, cwd: string, route: ShellRoute): void {
  const pipe = child.stdio.at(5)
  if (!(pipe instanceof Writable)) return
  const end = pipe.end.bind(pipe)
  const routed = (...parameters: Parameters<typeof end>) => {
    const text = Text.safeParse(parameters[0]).data
    if (text?.endsWith("\0")) {
      const command = text.slice(0, -1)
      const decision = route(command, cwd)
      if (decision && decision.kind !== "allow") parameters[0] = `${routedShellCommand(decision, command)}\0`
    }
    return end(...parameters)
  }
  // SAFETY: `routed` takes every `end` overload's arguments and returns what `end` returns for them.
  pipe.end = routed as typeof pipe.end
}

/** What a shell command's route says to do with it (`routeShellCall`). */
type ShellRoute = (command: string, cwd: string) => { kind: "allow" } | { kind: "warn" | "deny"; message: string; rule?: string } | undefined

/** `spawn(command, args, options)` with a folder; other call shapes are not shells the SDK starts. */
const ShellSpawnSchema = z.lazy(() => z.tuple([z.string(), z.array(z.string()), z.looseObject({ cwd: z.string() })]).rest(z.unknown()))

/** `spawn` as the guard forwards it, whichever overload the caller used. */
type ForwardedSpawn = (...parameters: unknown[]) => ChildProcess

/**
 * The SDK's shell remembers the folder each command ended in and starts the
 * next one there. After `cd /tmp/x` and a later `rm -rf /tmp/x`, every later
 * shell call failed to spawn, `cd` or not; the first failure's orphaned
 * rejection ended the process and the turn with it. A shell whose folder is
 * gone starts in the workspace instead and runs a notice in place of its
 * command, so nothing runs somewhere the agent did not choose and the next
 * command runs in the workspace. Other processes are left to fail as they
 * would.
 */
/**
 * A route whose note is said once: Cursor's guard answers every matching command, so a warning repeated on each became
 * noise (`CallNotes` holds Claude to the same). A refusal is the answer to its call, every time.
 */
export function noteOnce(route: ShellRoute): ShellRoute {
  const said = new Set<string>()
  return (command, cwd) => {
    const decision = route(command, cwd)
    if (decision?.kind !== "warn") return decision
    const key = decision.rule ?? decision.message
    if (said.has(key)) return { kind: "allow" }
    said.add(key)
    return decision
  }
}

export function guardShellFolder(workspace: () => string | undefined, warn: (message: string) => void, routeEach?: ShellRoute): void {
  const route = routeEach && noteOnce(routeEach)
  const require = createRequire(import.meta.url)
  const childProcess: typeof import("node:child_process") = require("node:child_process")
  // SAFETY: every `spawn` overload accepts the arguments its caller passed,
  // and the guard changes only a shell's command string and its `cwd` string.
  const spawn = childProcess.spawn as ForwardedSpawn
  const guarded = (...parameters: unknown[]) => {
    const call = ShellSpawnSchema.safeParse(parameters).data
    if (call && !workingDirectoryExists(call[2].cwd)) {
      const [command, args] = call
      const index = shellCommandIndex(command, args)
      if (index !== undefined) {
        const candidate = workspace()
        const now = candidate !== undefined && workingDirectoryExists(candidate) ? candidate : homedir()
        const moved = [...args]
        moved[index] = movedShellCommand(call[2].cwd, now)
        warn("a shell's folder was deleted; its command was not run and the shell moved to the workspace")
        parameters = [command, moved, Object.assign({}, parameters[2], { cwd: now }), ...parameters.slice(3)]
      }
    } else if (call && route) {
      const [command, args, options] = call
      const index = shellCommandIndex(command, args)
      const decision = index === undefined ? undefined : route(args[index]!, options.cwd)
      if (index !== undefined && decision && decision.kind !== "allow") {
        const routed = [...args]
        routed[index] = routedShellCommand(decision, args[index]!)
        parameters = [command, routed, ...parameters.slice(2)]
      }
      const start = index === undefined ? shellStart(command, args) : undefined
      if (start !== undefined && args.some((arg, i) => i >= start && arg.includes(PIPED_COMMAND))) {
        const child = spawn(...parameters)
        routePipedCommand(child, options.cwd, route)
        return child
      }
    }
    return spawn(...parameters)
  }
  // SAFETY: `guarded` returns what the original `spawn` returns for the same
  // arguments, so it answers every `spawn` overload.
  childProcess.spawn = guarded as typeof childProcess.spawn
  syncBuiltinESMExports()
}
