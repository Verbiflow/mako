import { userInfo } from "node:os"
import { resolveExecutable } from "../base/executable.js"
import { windowsComSpec } from "../base/system-tools.js"
import { onWindows } from "../base/platform.js"

/** A shell to start: its program and the words it starts with. */
export interface TerminalShell {
  file: string
  args: string[]
}

/**
 * The shell a terminal opens: the person's login shell on macOS and Linux; on Windows PowerShell 7 (`pwsh`) where it
 * is installed, else Windows PowerShell, which every Windows has, else ComSpec's `cmd.exe`.
 */
export function terminalShell(env: NodeJS.ProcessEnv = process.env): TerminalShell {
  if (!onWindows()) return { file: loginShell(env), args: ["-l"] }
  for (const name of ["pwsh", "powershell"]) {
    const found = resolveExecutable(name, env)
    if (found) return { file: found, args: ["-NoLogo"] }
  }
  return { file: windowsComSpec(env), args: [] }
}

/**
 * The user's login shell: `$SHELL`, else the shell the system's user database names for them (a cloud machine's host
 * starts without `$SHELL`, and `/bin/sh` there read bash's profile and printed its errors and a bare `\w $` prompt),
 * else `/bin/sh`.
 */
export function loginShell(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SHELL) return env.SHELL
  try {
    const { shell } = userInfo()
    if (shell) return shell
  } catch {
    // No entry for this user: the system's shell is all there is.
  }
  return "/bin/sh"
}
