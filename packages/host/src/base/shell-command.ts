import { onWindows } from "./platform.js"
import { windowsComSpec } from "./system-tools.js"

/** Pass the command to cmd.exe verbatim so Node doesn't escape quotes inside it a second time. */
export function shellCommand(command: string, windows = onWindows()) {
  if (!windows) return { file: "/bin/sh", args: ["-c", command], windowsVerbatimArguments: false }
  return { file: windowsComSpec(), args: ["/d", "/v:off", "/s", "/c", `"${command}"`], windowsVerbatimArguments: true }
}
