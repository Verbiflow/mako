import { randomBytes } from "node:crypto"
import { stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, delimiter, isAbsolute, join } from "node:path"
import { z } from "zod"
import { endChildInput } from "@mako/sessions/child-input"
import { childProcessEnv } from "./child-environment.js"
import { hostCommand } from "./host-command.js"
import { hostLog, hostWarn } from "./host-log.js"

/**
 * The person's `PATH` as their login shell sets it, for every harness's launch and so every command its agent runs
 * (`HarnessAccounts.launchOnLoginPath`). An app opened from the Finder or the Dock starts with launchd's `PATH`
 * (`/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`), and a host run as a systemd user service with its unit's: none of
 * what the person's profile adds, such as Homebrew's `/opt/homebrew/bin`, `~/.local/bin`, nvm's node or `~/.bun/bin`.
 * A harness that runs its commands in a shell reading no profile (agy, OpenCode, Grok, Devin) handed its agent that
 * `PATH`, and on 2026-12-08 an Antigravity model, finding no python3 or brew, began each command with its own
 * `export PATH=…` and searched `/` for a CLI. Codex's `zsh -lc` reads `.zprofile` but not `.zshrc`; Claude Code sources
 * a snapshot of the login shell it takes itself.
 *
 * So the host asks the login shell, as VS Code does (`resolveShellEnv`): `$SHELL -i -l -c` with only the system's
 * folders on `PATH`, which prints its `PATH` between two marks. An interactive login shell reads every file a terminal
 * would (`.zprofile` and `.zshrc`, `.bash_profile`, fish's `config.fish`). `MAKO_RESOLVING_ENVIRONMENT=1` lets a
 * profile skip what it needn't do here. Only `PATH` is taken: a profile exports sign-ins too (a harness's API key among
 * them), and one of those reaching a harness would change the account it runs on with nobody choosing it.
 *
 * - The read starts as the host does and never holds its start; a harness's launch waits for it (`fresh`), the first
 *   at most `TIMEOUT_MS`. A shell that fails or runs out of time leaves `PATH` as the host has it, logged with why and
 *   nothing the shell printed, and is tried again only once a profile changes or `STALE_MS` has passed.
 * - A launch reads it again, and waits, once a profile file has changed since (its time and size); past `STALE_MS` it
 *   is read again behind the launch, for what a profile reads from elsewhere (nvm's default version).
 * - The host's own folders that the shell doesn't list come first (a test's stand-in CLI, a dev host's), then the
 *   shell's, in its order. Mako's own (a pinned harness build, Local Control's CLI) are put ahead of all of them later,
 *   by each launch (`environmentForExecutable`, `applyControlEnvironment`); Git's attribution hooks ride in `GIT_CONFIG_*`,
 *   which no profile reorders (`commit-attribution.ts`).
 *
 * A cloud machine's host never reads it: its image sets the agents' `PATH` (`/etc/profile.d/mako.sh`). Nor does
 * Windows, whose apps take the person's `Path` from the registry as a terminal does.
 */

/** How long the shell may take. VS Code allows as long. */
export const TIMEOUT_MS = 10_000
/** A reading this old is made again behind the next launch. */
export const STALE_MS = 5 * 60_000
/**
 * How long the profiles' marks answer for: every launch, sign-in check and MCP server start asks `fresh`, a stat of
 * some twenty files each, several a second while agents work. A profile edited in a terminal is seen within this.
 */
export const MARKS_MS = 1_000
/** What the shell starts with, so what it prints is the profile's doing, not the host's. */
export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

/** The files a login shell reads, in the home and the system's, any of which can change `PATH`. */
const HOME_PROFILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".bash_profile", ".bash_login", ".profile", ".bashrc", ".config/fish/config.fish", ".config/fish/conf.d"]
const SYSTEM_PROFILES = ["/etc/paths", "/etc/paths.d", "/etc/zshenv", "/etc/zprofile", "/etc/zshrc", "/etc/zlogin", "/etc/profile", "/etc/profile.d", "/etc/bashrc", "/etc/bash.bashrc", "/etc/environment"]

export interface LoginPathDependencies {
  /** The person's login shell (`loginShell`). */
  shell(): string
  /** The environment the shell starts with: the host's, less its own variables. */
  env(): NodeJS.ProcessEnv
  home(): string
  /**
   * Runs the shell and answers what it printed, also when it exited other than 0 (`code`). Rejects only when it
   * couldn't start or ran past `timeoutMs`, and was ended.
   */
  run(shell: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs: number }): Promise<{ stdout: string; code: number }>
  /** A file's change mark (its time and size), or undefined when there's none. */
  mark(path: string): Promise<string | undefined>
  /** How long the shell may take: `TIMEOUT_MS` unless a test says. */
  timeoutMs?: number
  log(message: string, fields: Record<string, string | number>): void
  warn(message: string, fields: Record<string, string | number>): void
  now(): number
}

export class LoginPath {
  readonly #deps: LoginPathDependencies
  #folders: readonly string[] | undefined
  /** The profiles' marks the last reading began under. */
  #profiles: string | undefined
  #readAt = -Infinity
  #reading: Promise<void> | undefined
  /** The last look at the profiles, which answers for `MARKS_MS`. */
  #looked: { at: number; marks: Promise<string> } | undefined

  constructor(deps: LoginPathDependencies) {
    this.#deps = deps
  }

  /** The login shell's folders, in its order, once read. */
  get folders(): readonly string[] | undefined {
    return this.#folders
  }

  /**
   * Reads the login shell's `PATH` when it hasn't been, or a profile changed since, and waits for it; joins a reading
   * under way. Never rejects.
   */
  async fresh(): Promise<void> {
    if (this.#reading) return this.#reading
    const profiles = await this.#marks()
    if (this.#reading) return this.#reading
    if (profiles !== this.#profiles) return this.#read(profiles)
    if (this.#deps.now() - this.#readAt > STALE_MS) void this.#read(profiles)
  }

  /** `path` with the login shell's folders: the ones of `path` it doesn't list first, then its own. */
  merge(path: string | undefined): string | undefined {
    const login = this.#folders
    if (!login?.length) return path
    const listed = new Set(login)
    const own = (path ?? "").split(delimiter).filter((folder) => folder && !listed.has(folder))
    return [...new Set([...own, ...login])].join(delimiter)
  }

  #read(profiles: string): Promise<void> {
    this.#profiles = profiles
    const reading = this.#ask().finally(() => {
      this.#readAt = this.#deps.now()
      if (this.#reading === reading) this.#reading = undefined
    })
    this.#reading = reading
    return reading
  }

  async #ask(): Promise<void> {
    const deps = this.#deps
    const shell = deps.shell()
    const began = deps.now()
    const mark = `__mako_path_${randomBytes(6).toString("hex")}__`
    const facts = (more: Record<string, string | number>) => ({ shell: basename(shell), ms: Math.round(deps.now() - began), ...more })
    try {
      const env = { ...deps.env(), PATH: SYSTEM_PATH, MAKO_RESOLVING_ENVIRONMENT: "1" }
      const { stdout, code } = await deps.run(shell, ["-i", "-l", "-c", `echo ${mark}; printenv PATH; echo ${mark}`], { env, cwd: deps.home(), timeoutMs: deps.timeoutMs ?? TIMEOUT_MS })
      const folders = foldersBetween(stdout, mark)
      // What the shell printed is never logged: a profile may print anything, a secret among it.
      if (!folders) return deps.warn("the login shell's PATH wasn't read; agents keep the host's", facts({ why: code === 0 ? "no PATH printed" : `exit ${code}` }))
      const had = new Set((deps.env().PATH ?? "").split(delimiter))
      this.#folders = folders
      deps.log("the login shell's PATH read", facts({ folders: folders.length, added: folders.filter((folder) => !had.has(folder)).length }))
    } catch (error) {
      const why = ErrorCode.safeParse(error).data ?? (error instanceof Error ? error.name : "thrown value")
      deps.warn("the login shell's PATH wasn't read; agents keep the host's", facts({ why }))
    }
  }

  /** Every profile's mark, as one value: the last look's within `MARKS_MS`. */
  #marks(): Promise<string> {
    const now = this.#deps.now()
    if (this.#looked && now - this.#looked.at < MARKS_MS) return this.#looked.marks
    const marks = this.#look()
    this.#looked = { at: now, marks }
    return marks
  }

  async #look(): Promise<string> {
    const home = this.#deps.home()
    const paths = [...HOME_PROFILES.map((name) => join(home, name)), ...SYSTEM_PROFILES]
    const marks = await Promise.all(paths.map((path) => this.#deps.mark(path).catch(() => undefined)))
    return marks.map((mark) => mark ?? "-").join("|")
  }
}

/** The absolute folders printed between the two marks, without repeats, or undefined when there are none. */
function foldersBetween(stdout: string, mark: string): string[] | undefined {
  const start = stdout.indexOf(mark)
  const end = start === -1 ? -1 : stdout.indexOf(mark, start + mark.length)
  if (end === -1) return undefined
  const folders = [...new Set(stdout.slice(start + mark.length, end).trim().split(delimiter).filter((folder) => isAbsolute(folder)))]
  return folders.length ? folders : undefined
}

/** A file's time and size, as `LoginPathDependencies.mark` answers it. */
export async function fileMark(path: string): Promise<string | undefined> {
  const found = await stat(path).catch(() => undefined)
  return found && `${found.mtimeMs}:${found.size}`
}

/** Runs a shell as `LoginPathDependencies.run` does, its whole process group ended past its time. */
export async function runShell(shell: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs: number }): Promise<{ stdout: string; code: number }> {
  const command = hostCommand(shell, args, { env: options.env, cwd: options.cwd, timeout: options.timeoutMs, killSignal: "SIGKILL" })
  // An interactive shell's profile can ask a question (zsh's compinit about insecure folders): it reads no answer.
  endChildInput(command.child)
  try {
    return { stdout: (await command).stdout, code: 0 }
  } catch (error) {
    const failed = ShellFailure.safeParse(error).data
    if (failed?.killed) throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })
    if (failed?.code !== undefined) return { stdout: failed.stdout, code: failed.code }
    throw error
  }
}

/** A system error's code, such as `ETIMEDOUT` or `ENOENT`. */
const ErrorCode = z.lazy(() => z.object({ code: z.string() }).transform((error) => error.code))

/** How `hostCommand` rejects for a shell that ran: its exit code and output, or `killed` past its time. */
const ShellFailure = z.lazy(() => z.object({ stdout: z.string().catch(""), code: z.number().optional().catch(undefined), killed: z.boolean().optional().catch(undefined) }))

/**
 * The host's reading of the person's login shell `shell`, its first begun: what a host on a Mac or its own Linux makes
 * as it starts. A cloud machine's and Windows' make none.
 */
export function readLoginPath(shell: () => string): LoginPath {
  const login = new LoginPath({
    shell,
    env: () => childProcessEnv(process.env),
    home: homedir,
    run: runShell,
    mark: fileMark,
    log: (message, fields) => hostLog("environment", message, fields),
    warn: (message, fields) => hostWarn("environment", message, fields),
    now: () => performance.now(),
  })
  void login.fresh()
  return login
}
