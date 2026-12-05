import type { ChildProcess } from "node:child_process"
import { endChildInput } from "@mako/sessions/child-input"
import { errorMessage } from "../base/error-message.js"
import { findExecutable } from "../base/executable.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { hostCommand, hostSpawn } from "../base/host-command.js"
import { localWords } from "@mako/protocol/computer-words"
import type { GitHubSignInEnd, GitHubSignInStart } from "../contracts/github-sign-in.js"

/**
 * Signing `gh` in from Mako, so "Connect GitHub" finishes where it's pressed: `gh auth login --web` run here, its
 * one-time code read from what it prints and shown to the person, who enters it on GitHub's own page. Mako keeps no
 * token: the sign-in is `gh`'s, in `gh`'s own store, as if the person had run the command, and Git's HTTPS pushes use
 * it through `gh auth setup-git`. One sign-in at a time; a second ask while one waits gets the same code.
 */

/** How long GitHub's device code lasts; past it the sign-in can't finish and is ended. */
const CODE_LIFETIME_MS = 15 * 60_000
const CODE = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/
const URL_LINE = /(https:\/\/github\.com\/login\/device)/

type Running = { child: ChildProcess; started: Promise<GitHubSignInStart>; ended: Promise<GitHubSignInEnd> }

export class GitHubSignIn {
  #running: Running | undefined
  #starting: Promise<GitHubSignInStart> | undefined
  /** How the last sign-in ended, for a caller that asks after it already has. */
  #lastEnd: Promise<GitHubSignInEnd> | undefined
  readonly #executable: () => Promise<string | null>
  readonly #done: () => Promise<void>

  /** `done`: what to do once `gh` holds a sign-in (forget cached readings, so status reads the new login). */
  constructor(options: { executable?: () => Promise<string | null>; done: () => Promise<void> }) {
    this.#executable = options.executable ?? (() => findExecutable(process.env.GH_PATH ?? "gh"))
    this.#done = options.done
  }

  /** Starts the sign-in, or answers the one already waiting: the code to enter and the page to enter it on. */
  start(): Promise<GitHubSignInStart> {
    if (this.#running) return this.#running.started
    // Held before the first await, so two asks at once start one sign-in.
    this.#starting ??= this.#launch().finally(() => {
      this.#starting = undefined
    })
    return this.#starting
  }

  async #launch(): Promise<GitHubSignInStart> {
    const executable = await this.#executable()
    if (!executable) throw new Error(localWords("GitHub CLI isn't installed on this Mac"))
    const child = hostSpawn(executable, ["auth", "login", "--web", "--hostname", "github.com", "--git-protocol", "https", "--skip-ssh-key"], {
      stdio: ["pipe", "pipe", "pipe"],
      // Mako shows the page itself; gh opening its own browser too would open it twice.
      env: { ...process.env, BROWSER: "true", GH_PROMPT_DISABLED: "", NO_COLOR: "1" },
    })
    let said = ""
    let resolveStart: (start: GitHubSignInStart) => void = () => {}
    let rejectStart: (error: Error) => void = () => {}
    const started = new Promise<GitHubSignInStart>((resolve, reject) => {
      resolveStart = resolve
      rejectStart = reject
    })
    const read = (chunk: Buffer) => {
      said = (said + chunk.toString("utf8")).slice(-4_000)
      const code = CODE.exec(said)?.[1]
      const url = URL_LINE.exec(said)?.[1]
      if (code && url) resolveStart({ code, url })
    }
    child.stdout?.on("data", read)
    child.stderr?.on("data", read)
    // It waits for Enter before opening the page; nothing here presses it but this.
    endChildInput(child, "\n")
    const lapse = setTimeout(() => child.kill(), CODE_LIFETIME_MS)
    lapse.unref()
    const ended = new Promise<GitHubSignInEnd>((resolve) => {
      child.once("error", (error) => {
        rejectStart(error)
        resolve({ signedIn: false, reason: error.message })
      })
      child.once("exit", (code, signal) => {
        clearTimeout(lapse)
        if (code === 0) {
          resolve(this.#finish(executable))
          return
        }
        // gh's words never include the code's account; the code itself is cut, as it's no secret but means nothing later.
        const reason = signal ? "The sign-in was stopped before GitHub confirmed it" : (said.replace(CODE, "one-time code").trim().split("\n").pop() ?? "GitHub didn't confirm the sign-in")
        rejectStart(new Error(reason))
        resolve({ signedIn: false, reason })
      })
    })
    const running: Running = { child, started, ended }
    this.#running = running
    this.#lastEnd = ended
    void ended.finally(() => {
      if (this.#running === running) this.#running = undefined
    })
    hostLog("github", "signing gh in from Mako")
    return started
  }

  /**
   * Signs gh in with a token the person's account holds (`gh auth login --with-token`, the token on its input, never an
   * argument or a log), then sets Git to use it, as a sign-in from GitHub's page does. A gh signed in already is kept.
   */
  async withToken(token: string): Promise<GitHubSignInEnd> {
    const executable = await this.#executable()
    if (!executable) throw new Error(localWords("GitHub CLI isn't installed on this Mac"))
    const ended = await new Promise<GitHubSignInEnd>((resolve) => {
      const child = hostSpawn(executable, ["auth", "login", "--with-token", "--hostname", "github.com", "--git-protocol", "https"], { stdio: ["pipe", "ignore", "pipe"], env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } })
      let said = ""
      child.stderr?.on("data", (chunk: Buffer) => void (said = (said + chunk.toString("utf8")).slice(-2_000)))
      endChildInput(child, `${token}\n`)
      child.once("error", (error) => resolve({ signedIn: false, reason: error.message }))
      child.once("exit", (code) => resolve(code === 0 ? { signedIn: true } : { signedIn: false, reason: said.trim().split("\n").pop() || "gh didn't take the account's GitHub token" }))
    })
    return ended.signedIn ? this.#finish(executable) : ended
  }

  /** Resolves when the sign-in started here ends: GitHub confirmed it, or it lapsed, failed or was cancelled. */
  async finished(): Promise<GitHubSignInEnd> {
    return (this.#running?.ended ?? this.#lastEnd) ?? { signedIn: false, reason: "No sign-in is waiting" }
  }

  cancel(): void {
    this.#running?.child.kill()
  }

  /**
   * The token `gh` holds for github.com, as `gh auth token` prints it, for Connect GitHub alone: it goes once to the
   * account, which asks GitHub whose it is and keeps only that. Null when gh isn't installed or isn't signed in.
   */
  async token(): Promise<string | null> {
    const executable = await this.#executable()
    if (!executable) return null
    try {
      const token = (await hostCommand(executable, ["auth", "token", "--hostname", "github.com"], { timeout: 15_000, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } })).stdout.trim()
      return token || null
    } catch {
      // Not signed in (gh exits 1), or gh couldn't say: either way there's nothing to connect with.
      return null
    }
  }

  async #finish(executable: string): Promise<GitHubSignInEnd> {
    // Git's HTTPS pushes and clones use gh's sign-in from now on, as `gh auth login` sets up when run in a terminal.
    try {
      await hostCommand(executable, ["auth", "setup-git", "--hostname", "github.com"], { timeout: 15_000 })
    } catch (error) {
      hostWarn("github", "gh signed in, but Git wasn't set to use it", { error: errorMessage({ error }).slice(0, 200) })
    }
    await this.#done().catch(() => undefined)
    hostLog("github", "gh signed in from Mako")
    return { signedIn: true }
  }
}
