import type { LifecycleWork } from "./app-lifecycle.js"

export type TerminalSessionStatus = "running" | "exited" | "interrupted"

export interface TerminalSession {
  id: string
  title: string
  cwd: string
  createdAt: number
  updatedAt: number
  status: TerminalSessionStatus
  cols: number
  rows: number
  sequence: number
  exitCode?: number
  /** A shell on a cloud Thread's machine: the conversation whose folder it runs in. Absent for this computer's own. */
  conversation?: string
  /** The program in its foreground when that isn't the shell (`npm`), as its daemon last listed it: a running command. */
  foreground?: string
}

export interface TerminalSnapshot {
  session: TerminalSession
  data: string
  sequence: number
}

export type TerminalEvent =
  | { type: "connection"; state: "connecting" | "ready" | "disconnected"; error?: string }
  | { type: "wake" }
  | { type: "snapshot"; snapshot: TerminalSnapshot }
  | { type: "output"; sessionId: string; sequence: number; data: string }
  | { type: "status"; session: TerminalSession }
  | { type: "removed"; sessionId: string }

export interface TerminalCreateOptions {
  cwd: string
  title?: string
  cols: number
  rows: number
  /** Open it on the machine of this cloud conversation, at its folder there, rather than on this computer. */
  conversation?: string
}

/** One output chunk of a shell, numbered as its daemon numbers them. */
export type TerminalChunk = { sequence: number; data: string }

/**
 * A shell's output as another device reads it through the account (`mako:terminal-read`): what came after the
 * sequence it asked from, or, when that is no longer kept (or it asked for none), the screen as it stands. `removed`:
 * the shell is gone.
 */
export type TerminalRead =
  | { kind: "snapshot"; snapshot: TerminalSnapshot }
  | { kind: "output"; session: TerminalSession; output: TerminalChunk[] }
  | { kind: "removed" }

/**
 * A cloud machine's work while its shells are used (`TerminalReads.work`): a command running in one (`running`, by its
 * program's name, whatever it prints), or one typed in or writing in the last minute. The machine doesn't pause under
 * either.
 */
export function terminalWork(running: readonly string[]): LifecycleWork {
  const title = running.length ? `Running ${running.join(", ")} in a shell` : "A shell in use"
  return { id: "terminal:in-use", token: "terminal:in-use", title, provider: "", cwd: "", status: "running", stoppable: false }
}

/** What a shell's running command means for its cloud machine, as its tab says it. */
export function keepsAwakeWords(program: string): string {
  return `Running ${program} keeps its cloud machine awake`
}

/** The longest a read waits on a machine for output before it answers with none. */
export const TERMINAL_READ_HOLD_MS = 8_000

/** A cloud machine on a Mako from before shells there refused one: what the Terminal panel says, beside Bring back. */
export const TERMINAL_NOT_ON_MACHINE = "This Thread's cloud machine runs an older Mako, which can't open a shell there yet."
