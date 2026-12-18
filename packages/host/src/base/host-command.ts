import type { spawn, fork, ChildProcess, ExecFileException, ExecFileOptions, SpawnOptions } from "node:child_process"
import { processRunner } from "@mako/git/process-runner"
import { basename, win32 } from "node:path"
import { resolveExecutable } from "./executable.js"
import { hostStopping, type ProbeOptions } from "./host-stopping.js"
import { onWindows } from "./platform.js"
import { isBatchFile, windowsLaunch } from "./windows-launch.js"
import { windowsHelper } from "./windows-helper.js"
import { makoLocalFolder } from "./kept-pipe.js"
import { preferKilledForMemory } from "./memory-kills.js"

/** Programs that only read the machine, which the host's probe child runs for it (`HostProbes`). */
const PROBES = new Set(["ps", "pgrep", "lsof", "sysctl", "footprint", "vm_stat", "pmset", "notifyutil"])
/**
 * A program that can write, of which one reading command is a probe: `docker context inspect`, which the app sampler
 * asks each time its answer is a minute old, and whose spawn from the host's own process once stalled its loop 140 ms.
 */
const READING_COMMANDS: readonly (readonly [string, readonly string[]])[] = [["docker", ["context", "inspect"]]]

/** Whether `file args` is one of `PROBES`, itself or lowered with `nice -n <n>` (`belowAgents`). */
export function isProbe(file: string, args: readonly string[]): boolean {
  if (basename(file) === "nice" && args[0] === "-n" && args[2] !== undefined) return isProbe(args[2], args.slice(3))
  return PROBES.has(basename(file)) || READING_COMMANDS.some(([program, reads]) => program === basename(file) && reads.every((word, at) => args[at] === word))
}

type CommandResult = { stdout: string; stderr: string }

/**
 * A probe that only reads the machine (`ps`, `lsof`, `sysctl`: `isProbe`), run in the host's probe child when it has
 * one (`HostProbes`), so its spawn never holds the host's loop, and here otherwise. It answers as `hostCommand` does.
 */
export function hostProbe(file: string, args: readonly string[], options: ProbeOptions = {}): Promise<CommandResult> {
  const probes = hostStopping()?.probes
  // Windows has none of these programs: the launcher there answers a missing one, by whole path, without a search.
  if (probes && !onWindows() && isProbe(file, args)) return probes.run(file, args, options)
  return hostCommand(file, args, options)
}

/** A buffered command, with its child handle, whose whole process group belongs to the host. */
export function hostCommand(file: string, args: readonly string[], options: Omit<ExecFileOptions, "encoding"> = {}) {
  let answer!: (error: ExecFileException | null, stdout: string, stderr: string) => void
  const result = new Promise<CommandResult>((resolve, reject) => {
    answer = (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }))
      else resolve({ stdout, stderr })
    }
  })
  const child = hostExecFile(file, args, options, answer)
  return Object.assign(result, { child })
}

/** UTF-8 buffered output, preserving command failures and the original child handle. */
export function hostExecFile(file: string, args: readonly string[], options: Omit<ExecFileOptions, "encoding">, answer: (error: ExecFileException | null, stdout: string, stderr: string) => void): ChildProcess {
  const { timeout, maxBuffer = 1024 * 1024, killSignal = "SIGTERM", ...launch } = options
  const child = hostSpawn(file, args, { ...launch, stdio: ["pipe", "pipe", "pipe"] })
  const stdout: string[] = [], stderr: string[] = []
  let outBytes = 0, errBytes = 0, failure: ExecFileException | null = null, killed = false
  const stop = () => { killed = true; void processRunner.close(child, killSignal).catch((error: Error) => { failure ??= error }) }
  const collect = (stream: "stdout" | "stderr", chunk: string) => {
    const bytes = stream === "stdout" ? outBytes : errBytes
    const length = Buffer.byteLength(chunk)
    // execFile counts UTF-8 bytes but slices the decoded string by UTF-16 units
    // on overflow. Keep that behavior, including a split surrogate at the limit.
    const kept = bytes + length > maxBuffer ? chunk.slice(0, Math.max(0, maxBuffer - bytes)) : chunk
    if (stream === "stdout") { stdout.push(kept); outBytes += length }
    else { stderr.push(kept); errBytes += length }
    if (bytes + length > maxBuffer && !failure) {
      failure = Object.assign(new Error(`${stream} maxBuffer length exceeded`), { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" })
      child.stdout?.destroy()
      child.stderr?.destroy()
      stop()
    }
  }
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => collect("stdout", chunk))
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => collect("stderr", chunk))
  child.on("error", (error: Error) => { failure ??= error })
  const timer = timeout ? setTimeout(stop, timeout) : undefined
  child.once("close", (code, signal) => {
    clearTimeout(timer)
    const out = stdout.join(""), err = stderr.join("")
    if (code !== 0 || signal) failure ??= Object.assign(new Error(`Command failed: ${file} ${args.join(" ")}\n${err}`), { cmd: `${file} ${args.join(" ")}`, code: code ?? undefined, signal: signal ?? undefined, killed: killed || child.killed })
    void processRunner.close(child).then(() => answer(failure, out, err), (error: Error) => answer(error, out, err))
  })
  return child
}

// SAFETY: the underlying runner preserves Node's stdio overloads; this wrapper only registers ownership.
const hostSpawn = ((...args: Parameters<typeof spawn>) => {
  hostStopping()?.signal.throwIfAborted()
  const child = processRunner.spawn(...(onWindows() ? windowsSpawn(args) : args))
  followHostChild(child, args[0])
  return child
}) as typeof spawn

/**
 * A spawn as Windows can run it: a batch file (an npm `.cmd` shim, most agent CLIs) as Node on its script or through
 * ComSpec (`windowsLaunch`), since Node refuses to spawn one itself.
 */
function windowsSpawn(args: Parameters<typeof spawn>): Parameters<typeof spawn> {
  const [named, second, third] = args
  const words = Array.isArray(second) ? second : []
  // SAFETY: spawn's second argument is its words when an array, otherwise its options, as Node reads it.
  const options = (Array.isArray(second) ? third : second) as SpawnOptions | undefined
  const env = options?.env ?? process.env
  // A bare name is looked for by Windows in the working folder before PATH: a project holding a `git.exe` would run
  // it. It's found here instead, in folders only this user or the system can write (`resolveExecutable`), and started
  // by its whole path. One not found, or a path with no drive (`/usr/bin/x` is `C:\usr\bin\x`, which any account may
  // make), fails as a missing program does: it's started as a path in this user's own Mako folder that isn't there.
  const missing = (why: string) => win32.join(makoLocalFolder(env), why, win32.basename(named))
  const file = /^[\\/](?![\\/])/.test(named) ? missing("no-drive")
    : win32.isAbsolute(named) || /[\\/]/.test(named) ? named
    : (resolveExecutable(named, env) ?? missing("not-on-path"))
  if (!isBatchFile(file)) return file === named ? args : [file, words, options ?? {}]
  const launch = windowsLaunch(file, words, env, resolveExecutable("node", env))
  return [launch.file, launch.args, { ...options, env: launch.env ?? options?.env, windowsVerbatimArguments: launch.verbatim || options?.windowsVerbatimArguments }]
}

/**
 * `hostSpawn` for a child whose whole tree is the host's to end: a provider's process. On Windows it runs under
 * `mako-windows run-in-job`, in a job object that ends everything the child started when the helper ends, with the
 * child or with this host, however the host ends; ending the helper ends the tree with no parent pids to follow.
 * Where the helper isn't installed, and elsewhere (a process group does this there), it is `hostSpawn`.
 */
// SAFETY: the wrapped call keeps spawn's own overloads: only the program and its words change.
const hostSpawnTree = ((...args: Parameters<typeof spawn>) => {
  const helper = onWindows() ? windowsHelper() : undefined
  if (!helper) return hostSpawn(...args)
  const [file, words, options] = windowsSpawn(args)
  // SAFETY: `windowsSpawn` answers spawn's three-argument form when it changes anything, and the caller's otherwise.
  const list = (Array.isArray(words) ? words : []) as string[]
  // SAFETY: as above: the third argument is the options when the second is the words.
  const given = ((Array.isArray(words) ? options : words) ?? {}) as SpawnOptions
  // A command line already written for cmd.exe is passed as it is: its program is quoted here, as Node would.
  const program = given.windowsVerbatimArguments ? `"${file}"` : file
  hostStopping()?.signal.throwIfAborted()
  const child = processRunner.spawn(helper, ["run-in-job", String(process.pid), program, ...list], given)
  inJob.add(child)
  followHostChild(child, file)
  return child
}) as typeof spawn

const inJob = new WeakSet<ChildProcess>()

/** Whether `child` is the job helper, whose one child is the program (`isLaunchedProgram`). */
export function ranInJob(child: ChildProcess): boolean {
  return inJob.has(child)
}

// SAFETY: the underlying runner preserves Node's fork overloads; this wrapper only registers ownership.
const hostFork = ((...args: Parameters<typeof fork>) => {
  hostStopping()?.signal.throwIfAborted()
  const child = processRunner.fork(...args)
  followHostChild(child, String(args[0]))
  return child
}) as typeof fork

export { hostSpawn, hostSpawnTree, hostFork }

/** Every child the host starts: stopped with the host, and on Linux the kernel's first choice when memory runs out. */
function followHostChild(child: ChildProcess, name: string): void {
  preferKilledForMemory(child.pid)
  const unregister = hostStopping()?.register(`command ${name} (pid ${child.pid})`, () => processRunner.close(child))
  void processRunner.finished(child).then(unregister, () => {})
}

/** Join cleanup without adopting another owner's process group. */
export const closeHostChild = (child: ChildProcess): Promise<void> => processRunner.close(child)

/** A provider's helpers retire with its leader rather than continuing a normal output stream. */
export const endHostChildWithParent = (child: ChildProcess): void => processRunner.endWithParent(child)
