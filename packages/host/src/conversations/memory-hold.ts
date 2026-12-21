import { basename } from "node:path"
import type { BuildGate, BuildPass, BuildWait } from "../contracts/build-gate.js"
import { BUILD_WAIT_MOST_MS } from "../contracts/build-gate.js"
import { NATIVE_OVERRIDE, shellLine } from "../contracts/native-calls.js"
import { readOnlyCommand } from "../attribution/index.js"

/**
 * Commands held back while this machine is out of memory. The build lane knows a build by its name; what filled a
 * 32 GB PC until it froze was renders, started from Python scripts nothing names. So this judges by the machine and not
 * by the command: while the system reads critically short, and what one Thread's agent runs holds a good part of it,
 * no Thread starts more. A call waits at its gate for memory to come back, and one still waiting at the bound is
 * refused, with what holds the memory: let through instead, as a build is, it would have joined renders that ran for
 * eight minutes. What is running is never stopped or slowed; it is what frees the memory.
 *
 * Everything decided here is driven by the host's clock and readings, so a test world replays it.
 */

/** How often a held call looks again, and how long one reading answers every call. */
export const MEMORY_LOOK_MS = 2_000
/** Held calls go this far apart once memory is back, so each one's own memory shows in the reading the next goes by. */
export const MEMORY_RELEASE_MS = 10_000
/** A Thread's commands holding less than this aren't what the machine is short for: waiting on them would free nothing. */
export const MEMORY_HOLDER_BYTES = 2 * 1024 ** 3

/** One look at the machine. */
export interface MemoryHoldLook {
  /** The system reads critically short of memory (`memoryPressure`). */
  critical: boolean
  /** What each conversation's agent and all it runs hold (`treeBytes`); read only while it's critical. */
  held: ReadonlyMap<string, number>
}

export interface MemoryHoldDeps {
  /** What a call goes to once memory allows it: the build lane. */
  lane: BuildGate
  look(): Promise<MemoryHoldLook>
  /** Each change in who waits in a conversation: its wait, or undefined once it's through. */
  waits?(conversation: string, wait: BuildWait | undefined): void
  log?(message: string, fields: Record<string, string | number>): void
  now?(): number
  sleep?(ms: number, signal?: AbortSignal): Promise<void>
}

/** Programs that never hold much, however they're called: an agent goes on tidying and committing while others wait. */
const LIGHT = new Set(["git", "gh", "mkdir", "rmdir", "rm", "cp", "mv", "ln", "touch", "chmod", "curl", "export", "set", "unset", "kill", "pkill", "killall", "taskkill", "tasklist", "wait", "exit"])
/** PowerShell's own commands by their verb, but for the ones that run something else (`Start-Process`, `Invoke-…`). */
const LIGHT_CMDLET = /^(get|select|where|sort|measure|test|stop|remove|copy|move|rename|new|set|add|clear|out|write|format|convertto|convertfrom|wait|join|split|resolve)-[a-z]+$/i

/** Whether a command starts nothing that could take the memory left: it only reads, tidies, or stops something. */
export function lightCommand(command: string): boolean {
  if (readOnlyCommand(command)) return true
  // What a line runs inside another (`$(…)`, a script block) isn't among its commands here.
  if (/\$\(|`|[{}]/.test(command)) return false
  const { segments } = shellLine(command)
  return segments.length > 0 && segments.every(({ argv }) => {
    const program = basename((argv[0] ?? "").replaceAll("\\", "/")).replace(/\.exe$/i, "")
    return LIGHT.has(program) || LIGHT_CMDLET.test(program) || readOnlyCommand(argv.join(" "))
  })
}

export class MemoryHold implements BuildGate {
  readonly #deps: MemoryHoldDeps
  /** The calls held, first come first; each looks for itself, and only the first may go. */
  readonly #line: { conversation: string; command: string; since: number; until: number }[] = []
  #last: { at: number; look: Promise<MemoryHoldLook> } | undefined
  #released = 0

  constructor(deps: MemoryHoldDeps) {
    this.#deps = deps
  }

  /**
   * Lets a call on to the build lane once memory allows it: at once unless the machine is out of memory, and at once
   * for one that needs none (`lightCommand`) or that says to run it anyway. Else it waits, at most `budgetMs`, and is
   * refused if memory is still short then.
   */
  async enter(conversation: string, command: string, budgetMs: number, signal?: AbortSignal): Promise<BuildPass> {
    const exempt = command.includes(NATIVE_OVERRIDE) || lightCommand(command)
    if (exempt || (!this.#line.length && !short(await this.#look()))) return this.#deps.lane.enter(conversation, command, budgetMs, signal)
    const since = this.#now()
    const budget = Math.max(0, Math.min(budgetMs, BUILD_WAIT_MOST_MS))
    const held = { conversation, command, since, until: since + budget }
    this.#line.push(held)
    this.#deps.waits?.(conversation, this.#wait(held))
    this.#deps.log?.("command held for memory", { conversation, waiting: this.#line.length })
    try {
      for (;;) {
        const look = await this.#look()
        if (signal?.aborted) return { kind: "cancelled", waitedMs: this.#now() - since }
        const now = this.#now()
        const late = now >= held.until
        if (!short(look) && (late || (this.#line[0] === held && now - this.#released >= MEMORY_RELEASE_MS))) {
          this.#released = now
          this.#deps.log?.("command let go, memory back", { conversation, waitedMs: now - since })
          break
        }
        if (late) {
          this.#deps.log?.("command refused, memory still short", { conversation, waitedMs: now - since })
          return { kind: "refused", waitedMs: now - since, reason: refusal(look, conversation, now - since) }
        }
        await this.#sleep(Math.min(MEMORY_LOOK_MS, held.until - now), signal)
      }
    } finally {
      this.#line.splice(this.#line.indexOf(held), 1)
      const next = this.#line.find((other) => other.conversation === conversation)
      this.#deps.waits?.(conversation, next && this.#wait(next))
    }
    // A build still takes its turn among builds, in what's left of the time its hook allows.
    return this.#deps.lane.enter(conversation, command, Math.max(0, held.until - this.#now()), signal)
  }

  ended(conversation: string, command: string): void {
    this.#deps.lane.ended(conversation, command)
  }

  /** One reading for every call that asks within `MEMORY_LOOK_MS`; one that can't be read holds nothing back. */
  #look(): Promise<MemoryHoldLook> {
    const now = this.#now()
    if (!this.#last || now - this.#last.at >= MEMORY_LOOK_MS)
      this.#last = { at: now, look: this.#deps.look().catch(() => ({ critical: false, held: new Map() })) }
    return this.#last.look
  }

  #wait({ conversation, command, since, until }: { conversation: string; command: string; since: number; until: number }): BuildWait {
    return { conversation, command, since, until, running: 0, memory: true }
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  #sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (this.#deps.sleep) return this.#deps.sleep(ms, signal)
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      timer.unref?.()
      signal?.addEventListener("abort", done, { once: true })
    })
  }
}

/** Whether a look holds new commands back: the machine is out of memory, and one Thread's agent holds a good part. */
function short(look: MemoryHoldLook): boolean {
  return look.critical && [...look.held.values()].some((bytes) => bytes >= MEMORY_HOLDER_BYTES)
}

/** What a refused call's agent reads: why it didn't run, what holds the memory, and each way on. */
function refusal(look: MemoryHoldLook, conversation: string, waitedMs: number): string {
  const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`
  const own = look.held.get(conversation) ?? 0
  const others = [...look.held].filter(([other, bytes]) => other !== conversation && bytes >= MEMORY_HOLDER_BYTES)
  const holds = [
    ...own >= MEMORY_HOLDER_BYTES ? [`what this Thread already runs holds ${gb(own)}`] : [],
    ...others.length ? [`${others.length === 1 ? "another Thread's commands hold" : `${others.length} other Threads' commands hold`} ${gb(others.reduce((sum, [, bytes]) => sum + bytes, 0))}`] : [],
  ].join(", and ")
  const waited = waitedMs >= 1_000 ? ` It waited ${Math.round(waitedMs / 1000)} s for some to free.` : ""
  const on = own >= MEMORY_HOLDER_BYTES ? "Let what you started finish, or stop some of it, then run this again." : "Go on with work that needs little memory, and run this again in a few minutes."
  return `Mako didn't run this command: the computer is out of memory, and ${holds}.${waited} ${on} Start heavy work one at a time. If this command needs little memory itself, run it now with ${NATIVE_OVERRIDE} in its environment (${NATIVE_OVERRIDE} before it in Bash, $env:${NATIVE_OVERRIDE}; before it in PowerShell).`
}
