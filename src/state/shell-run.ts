import { acpStore } from "@/state/acp-state"
import { shellPlace } from "@/state/shell-place"
import { stage } from "@/state/stage"
import { runInTerminal } from "@/state/terminal-run"

/**
 * Run on a shell block of `liveId`'s transcript: the Terminal dock opens and the command is typed into a shell of
 * that Thread's folder, where the Thread's shells run (`shellPlace`), and entered. Its output stays in that terminal.
 */
export async function runInThreadTerminal(liveId: string, command: string): Promise<boolean> {
  const place = shellPlace(acpStore.get().conversations[liveId])
  if (!place) return false
  stage.openDock("terminal")
  return runInTerminal({ ...place, command })
}
