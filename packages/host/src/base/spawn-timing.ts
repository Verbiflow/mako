import { win32 } from "node:path"
import { isMainThread } from "node:worker_threads"
import type { HostLogLine } from "./host-log.js"
import { topic } from "./topic.js"

// These are machine timings. Publish without inheriting a request's correlation ID.
const lines = topic<HostLogLine>("mako:host-log")

/** Some runtimes lack a thread clock. Process CPU would include workers unrelated to the launch. */
function threadMicros(): number | undefined {
  try {
    const used = process.threadCpuUsage?.()
    return used && used.user + used.system
  } catch {
    return undefined
  }
}

/** Classify only slow calls. Never put a program name, argument or working directory in the log. */
function labels(file: string, args: readonly string[]) {
  const program = win32.basename(file).toLowerCase()
  if (program === "git" || program === "git.exe") {
    const operation = args[0] === "ls-files" ? "ls-files" : args[0] === "check-ignore" ? "check-ignore" : "other"
    return { family: "git", operation }
  }
  if (program === "powershell.exe" || program === "powershell") {
    const script = args[2] === "-Command" ? args[3] : undefined
    const operation = script === undefined ? "other"
      : script.slice(0, 256).includes("Get-CimInstance Win32_Process") ? "processes"
      : script.startsWith("Get-NetTCPConnection -State Listen") ? "listeners" : "other"
    return { family: "powershell", operation }
  }
  return { family: "other", operation: "other" }
}

/** Start after Windows launch preparation, immediately before the synchronous process runner call. */
export function startSpawnTiming(last: Map<string, number> | undefined) {
  if (!last || !isMainThread || !lines.heard) return undefined
  const cpu = threadMicros()
  return { last, cpu, at: performance.now() }
}

export function finishSpawnTiming(start: NonNullable<ReturnType<typeof startSpawnTiming>>, file: string, args: readonly string[]) {
  const now = performance.now()
  const elapsed = now - start.at
  if (elapsed < 250) return
  const cpu = start.cpu === undefined ? undefined : threadMicros()
  const { family, operation } = labels(file, args)
  const key = family + "/" + operation
  const previous = start.last.get(key)
  if (previous !== undefined && now - previous < 10_000) return
  start.last.set(key, now)
  lines.publish({
    level: "warn", scope: "loop", message: "slow synchronous spawn",
    fields: {
      family, operation, elapsedMs: Math.round(elapsed),
      ...(cpu !== undefined && start.cpu !== undefined && cpu >= start.cpu && { threadCpuMs: Math.round((cpu - start.cpu) / 1000) }),
    },
  })
}
