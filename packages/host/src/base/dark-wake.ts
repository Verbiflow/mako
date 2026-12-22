import { hostExecFile } from "./host-command.js"
import { onMac } from "./platform.js"

/**
 * Whether `pmset -g systemstate` says the Mac is in DarkWake: macOS woke it without its display for its own upkeep
 * (mail, backups, the network), for seconds at a time, every quarter hour or so while it sleeps. A full wake lists
 * Graphics among the system's capabilities; DarkWake leaves it out (`Current System Capabilities are: CPU Network
 * Disk`). Output it can't read says awake.
 */
export function parseDarkWake(systemState: string): boolean {
  const capabilities = /Current System Capabilities are:(.*)$/m.exec(systemState)?.[1]
  return capabilities !== undefined && !/\bGraphics\b/.test(capabilities)
}

/** Whether this Mac is in DarkWake (`parseDarkWake`); another machine never is. */
export function readDarkWake(): Promise<boolean> {
  if (!onMac()) return Promise.resolve(false)
  return new Promise((resolve) => {
    hostExecFile("/usr/bin/pmset", ["-g", "systemstate"], { timeout: 5_000, maxBuffer: 64 * 1024 }, (error, stdout) => resolve(!error && parseDarkWake(stdout)))
  })
}
