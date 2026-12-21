import type { ChildProcess } from "node:child_process"
import { Socket } from "node:net"
import { createInterface } from "node:readline"
import { childInput, endChildInput, writeChildInput } from "@mako/sessions/child-input"
import { hostSpawn } from "./host-command.js"
import { hostStopping } from "./host-stopping.js"
import { windowsHelper } from "./windows-helper.js"

/**
 * Windows as the host reads it while it runs: memory, commit and every process, from one `mako-windows machine` that
 * answers a line for a line. Node says physical memory alone, `ps` and `/proc` aren't there, and a PowerShell query
 * takes most of a second and 60 MB, on a machine that may have neither to give.
 */

/** Memory as Windows counts it (`GlobalMemoryStatusEx`), in bytes. */
export interface WindowsMemory {
  /** Physical memory free or reclaimable now. */
  availableBytes: number
  physicalBytes: number
  /**
   * What programs may still ask for: Windows charges every allocation against memory and page files together, and
   * refuses the one that passes the limit however much memory is free.
   */
  commitAvailableBytes: number
  /** The limit now. Windows raises it as it grows a page file, up to the file's own most and the disk's room. */
  commitLimitBytes: number
}

/** A process as the helper lists it: `ppid` is 0 where its parent is gone and no agent's job holds it. */
export interface WindowsProcessRow {
  pid: number
  ppid: number
  workingSetBytes: number
  /** Its own memory, wherever it is now: what it adds to the commit charge. */
  privateBytes: number
  cpuSeconds: number
  startedMs: number
  /** Its program by its whole path; by its name alone where Windows won't say more (a protected process). */
  executable: string
  command: string
}

/** The helper's `memory` line; undefined for anything else. */
export function parseWindowsMemory(lines: readonly string[] | undefined): WindowsMemory | undefined {
  const match = /^memory (\d+) (\d+) (\d+) (\d+)$/.exec(lines?.[0] ?? "")
  if (!match) return undefined
  const [availableBytes, physicalBytes, commitAvailableBytes, commitLimitBytes] = match.slice(1).map(Number)
  return physicalBytes && commitLimitBytes ? { availableBytes: availableBytes!, physicalBytes, commitAvailableBytes: commitAvailableBytes!, commitLimitBytes } : undefined
}

/** 1601 to 1970, which Windows and JavaScript count time from, in milliseconds. */
const FILETIME_EPOCH_MS = 11_644_473_600_000n

/** The helper's `process` lines, ended by `done`; undefined for a list that isn't whole. */
export function parseWindowsProcesses(lines: readonly string[] | undefined): WindowsProcessRow[] | undefined {
  if (lines?.at(-1) !== "done") return undefined
  const rows: WindowsProcessRow[] = []
  for (const line of lines.slice(0, -1)) {
    const match = /^process (\d+) (\d+) (\d+) (\d+) (\d+) (\d+) ([^\t]*)\t(.*)$/.exec(line)
    // Another build's helper: a list without this process would say it ended.
    if (!match) return undefined
    const [pid, ppid, workingSetBytes, privateBytes, cpu] = match.slice(1, 6).map(Number)
    // Whole milliseconds, as a record of a start keeps them: a start's ticks are past what a number holds exactly.
    const startedMs = Number(BigInt(match[6]!) / 10_000n - FILETIME_EPOCH_MS)
    rows.push({ pid: pid!, ppid: ppid!, workingSetBytes: workingSetBytes!, privateBytes: privateBytes!, cpuSeconds: cpu! / 1e7, startedMs, executable: match[7]!, command: match[8]! })
  }
  return rows
}

/** An answer later than this is none: the machine is too short to wait on. */
const ANSWER_MS = 5_000
/** A helper that failed (one from before it could answer, or none) is tried again after this. */
const RETRY_MS = 60_000
/** One list serves the readings a look takes together: its rows, then what each holds. */
const PROCESSES_KEPT_MS = 1_000

/**
 * The helper goes this long after its last answer: an idle host keeps none. Past the half minute between two looks at
 * harnesses with nothing open, which would otherwise start one each.
 */
const IDLE_MS = 45_000

/** The one helper a host keeps while it reads the machine, and its questions in turn (`HostStopping.machine`). */
export class WindowsMachine {
  #child: ChildProcess | undefined
  #idle: NodeJS.Timeout | undefined
  #failedAt: number | undefined
  #turn: Promise<unknown> = Promise.resolve()
  #heard: ((line: string | undefined) => void) | undefined
  #processes: { at: number; rows: Promise<WindowsProcessRow[] | undefined> } | undefined

  async memory(): Promise<WindowsMemory | undefined> {
    return parseWindowsMemory(await this.#ask("memory", () => true))
  }

  /** `fresh`: a list asked for now, for what may have started or ended since the last. */
  processes(fresh = false): Promise<WindowsProcessRow[] | undefined> {
    const now = Date.now()
    if (fresh || !this.#processes || now - this.#processes.at >= PROCESSES_KEPT_MS)
      this.#processes = { at: now, rows: this.#ask("processes", (line) => line === "done" || line.startsWith("failed ")).then(parseWindowsProcesses) }
    return this.#processes.rows
  }

  /** The lines that answer `question`, up to the one that is `last`; undefined where the helper gave none in time. */
  #ask(question: string, last: (line: string) => boolean): Promise<string[] | undefined> {
    const asked = this.#turn.then(() => this.#answer(question, last))
    this.#turn = asked
    return asked
  }

  #answer(question: string, last: (line: string) => boolean): Promise<string[] | undefined> {
    const child = this.#running()
    if (!child) return Promise.resolve(undefined)
    clearTimeout(this.#idle)
    return new Promise((resolve) => {
      const lines: string[] = []
      const finish = (answer: string[] | undefined) => {
        clearTimeout(timer)
        this.#heard = undefined
        if (answer) this.#idle = setTimeout(() => this.close(), IDLE_MS).unref()
        else this.#fail(child)
        resolve(answer)
      }
      const timer = setTimeout(() => finish(undefined), ANSWER_MS)
      this.#heard = (line) => {
        if (line === undefined) return finish(undefined)
        lines.push(line)
        if (last(line)) finish(lines)
      }
      writeChildInput(child, `${question}\n`).catch(() => finish(undefined))
    })
  }

  #running(): ChildProcess | undefined {
    if (this.#child) return this.#child
    if (this.#failedAt !== undefined && Date.now() - this.#failedAt < RETRY_MS) return undefined
    const helper = windowsHelper()
    if (!helper) return undefined
    const child = hostSpawn(helper, ["machine"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true })
    const ended = () => {
      if (this.#child !== child) return
      this.#child = undefined
      this.#heard?.(undefined)
    }
    child.once("error", ended)
    child.once("exit", ended)
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.#child === child) this.#heard?.(line)
    })
    // It answers for as long as something asks, and never keeps a script that read the machine once from ending.
    child.unref()
    for (const stream of [childInput(child), child.stdout]) if (stream instanceof Socket) stream.unref()
    this.#child = child
    return child
  }

  /** Lets the helper go; the next question starts another. */
  close(): void {
    const child = this.#child
    this.#child = undefined
    clearTimeout(this.#idle)
    // It ends once nothing more can be asked.
    if (child) endChildInput(child)
  }

  #fail(child: ChildProcess): void {
    this.#failedAt = Date.now()
    if (this.#child === child) this.#child = undefined
    child.kill()
  }
}

/** Windows' memory and commit now, by this host's helper; undefined where it's missing or can't say, and outside a host. */
export const windowsMemory = async (): Promise<WindowsMemory | undefined> => hostStopping()?.machine?.memory()

/** Every process Windows runs now, as `windowsMemory` reads it. */
export const windowsProcessRows = async (fresh = false): Promise<WindowsProcessRow[] | undefined> => hostStopping()?.machine?.processes(fresh)
