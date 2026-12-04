import { execFile } from "node:child_process"
import { realpathSync } from "node:fs"
import { mkdir, symlink } from "node:fs/promises"
import { basename, join, sep } from "node:path"
import { promisify } from "node:util"

const run = promisify(execFile)

/** What a pinned proof saw run: each harness process under this one, by the executable the kernel ran. */
export interface Observed {
  pid: number
  /** The harness it is, by Mako's id (`codex`, `antigravity`). */
  harness: string
  /** The executable file the process runs (its text), as `lsof` reads it; for a script, the script its interpreter was given. */
  executable: string
  pinned: boolean
  /** Its command line and its parent's, cut short, so a process that isn't Mako's copy says what it was and who ran it. */
  args: string
  parent: string
}

const HARNESS_NAMES = /(^|[\\/])(claude|codex|codex-[\w-]+|grok|opencode|devin|agy|antigravity)$/

/** A harness's id from the name it runs as: Codex's helpers (`codex-*`) are Codex's, `agy` is Antigravity's. */
function harnessId(name: string): string {
  if (name.startsWith("codex-")) return "codex"
  return name === "agy" ? "antigravity" : name
}

/**
 * A PATH for a pinned proof that holds nothing of the person's: a scratch folder with a link to the running Node alone,
 * then the system's folders (a sandbox's teardown asks `lsof`, in /usr/sbin). `extra` folders (a `gh` stand-in) go
 * first. Node's own install folder is never on it: nvm's keeps the person's global `codex` and `grok` beside `node`.
 */
export async function pinnedProofPath(root: string, extra: readonly string[] = []): Promise<string> {
  const folder = join(root, "node-only")
  await mkdir(folder, { recursive: true })
  await symlink(process.execPath, join(folder, "node")).catch(() => undefined)
  return [...extra, folder, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":")
}

/**
 * Samples the processes under this one while a run goes, and names each harness process's executable, read from the
 * kernel (`lsof`'s text file), never from its name: a harness launched by name runs whatever PATH found first.
 */
export class HarnessProcesses {
  readonly #pinned: string
  readonly #seen = new Map<number, Observed>()
  #timer: NodeJS.Timeout | undefined
  #sampling: Promise<void> = Promise.resolve()

  constructor(pinnedRoot: string) {
    this.#pinned = realpathSync(pinnedRoot)
  }

  start(): void {
    this.#timer ??= setInterval(() => {
      this.#sampling = this.#sampling.then(() => this.#sample()).catch(() => undefined)
    }, 250)
  }

  /** Stops sampling and answers what it saw, each process once. */
  async stop(): Promise<Observed[]> {
    clearInterval(this.#timer)
    this.#timer = undefined
    await this.#sampling
    return [...this.#seen.values()]
  }

  async #sample(): Promise<void> {
    const { stdout } = await run("ps", ["-axo", "pid=,ppid=,args="], { maxBuffer: 16 * 1024 * 1024 })
    const children = new Map<number, { ppid: number; args: string }>()
    for (const line of stdout.split("\n")) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
      if (match) children.set(Number(match[1]), { ppid: Number(match[2]), args: match[3]! })
    }
    const under = (pid: number) => {
      for (let at = children.get(pid)?.ppid; at !== undefined && at > 1; at = children.get(at)?.ppid) if (at === process.pid) return true
      return false
    }
    for (const [pid, { args }] of children) {
      if (this.#seen.has(pid) || pid === process.pid || !under(pid)) continue
      const words = args.split(/\s+/)
      const named = words.slice(0, 2).find((word) => HARNESS_NAMES.test(word))
      if (!named) continue
      const text = await run("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"]).then(({ stdout: out }) => out.split("\n").find((entry) => entry.startsWith("n"))?.slice(1), () => undefined)
      // A harness that is a script runs its interpreter; then the script it was given is what must be Mako's copy.
      const executable = text && HARNESS_NAMES.test(text) ? text : basename(text ?? "") === "node" ? named : text ?? named
      const real = (() => {
        try {
          return realpathSync(executable)
        } catch {
          return executable
        }
      })()
      const parent = children.get(children.get(pid)?.ppid ?? -1)?.args.slice(0, 200) ?? ""
      this.#seen.set(pid, { pid, harness: harnessId(basename(named)), executable: real, pinned: real.startsWith(this.#pinned + sep), args: args.slice(0, 200), parent })
    }
  }
}
