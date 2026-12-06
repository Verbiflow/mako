import type { TerminalSession } from "@mako/host/contracts/terminal"
import { shellInput } from "@/lib/shell-blocks"
import { inWorkspace, terminalActions, terminalRuns, terminalStore } from "@/state/terminal"

/** A new shell's prompt: as soon as it says it takes pastes, or once its output has stopped this long. */
const PROMPT_QUIET_MS = 500
/** The longest Run waits for a new shell's prompt before typing anyway, which the shell reads once it's ready. */
const PROMPT_WAIT_MS = 5_000
/** The longest Run waits for the terminal service, and for a shell another part of the window is opening. */
const RUN_READY_MS = 15_000

/**
 * A shell of the workspace's that can take a command now: running, with nothing in its foreground as its daemon last
 * listed it, the one on screen first, then the newest. Never one running a program, which would read the command as
 * its own input.
 */
export function idleTerminalForWorkspace(
  sessions: readonly TerminalSession[],
  activeId: string | undefined,
  cwd: string,
  conversation?: string
) {
  const idle = sessions.filter(
    (session) => session.status === "running" && !session.foreground && inWorkspace(session, cwd, conversation)
  )
  return idle.find((session) => session.id === activeId) ?? idle[0]
}
/** Resolves true once `ready` holds, checked every 50 ms, or false after `ms`. */
async function until(ready: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (!ready()) {
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return true
}

/**
 * Types `command` into a shell of the workspace at `cwd` (on the machine of the cloud `conversation`, if it's one)
 * and enters it, the person having clicked Run on it: into an idle shell of that workspace, the one on screen first,
 * or a new one there, shown either way. Never into a shell running a program, nor anywhere else than that workspace:
 * when no shell starts there (its machine can't open one, its folder is gone), nothing is typed. True once it's typed.
 */
export async function runInTerminal({ cwd, conversation, command }: { cwd: string; conversation?: string; command: string }): Promise<boolean> {
  const unmount = terminalActions.mount()
  let held = false
  try {
    // Whatever picks a shell for the workspace in front waits until this one is placed, and isn't asked again after:
    // the shell Run typed in is the one shown.
    const free = await until(() => {
      const { phase } = terminalStore.get()
      return phase === "error" || (phase === "ready" && !terminalRuns.busy())
    }, RUN_READY_MS)
    if (!free || terminalStore.get().phase !== "ready") return false
    terminalRuns.hold()
    held = true
    // Listed now, so what each runs is as its daemon sees it this moment.
    await terminalRuns.listNow()
    const state = terminalStore.get()
    const idle: string | undefined = idleTerminalForWorkspace(state.sessions, state.activeId, cwd, conversation)?.id
    if (idle) terminalActions.activate(idle)
    const id: string | undefined = idle ?? (await terminalActions.create(cwd, { conversation }))
    if (!id) return false
    const running = () => terminalStore.get().sessions.find((session) => session.id === id)?.status === "running"
    if (!(await terminalRuns.attached(id))) return false
    if (!idle)
      await until(() => {
        const heard = terminalRuns.heardAt(id)
        return !running() || terminalRuns.pasteMode(id) || (heard !== undefined && Date.now() - heard >= PROMPT_QUIET_MS)
      }, PROMPT_WAIT_MS)
    if (!running()) return false
    terminalActions.write(shellInput(command, terminalRuns.pasteMode(id)), id)
    return true
  } catch (error) {
    terminalStore.set({ fault: terminalRuns.worded("The command wasn't typed into a terminal.", error) })
    return false
  } finally {
    if (held) terminalRuns.release()
    unmount()
  }
}
