import { existsSync } from "node:fs"
import { onLinux, onMac } from "./platform.js"

/**
 * A command that yields CPU to the agents already running, at the lowest
 * priority; on Linux also the lowest best-effort I/O class. Children inherit
 * it, so it covers what Git starts. Not Darwin's background band
 * (`taskpolicy -b`) or Linux's idle I/O class, which a busy machine can
 * starve: with every core busy, the band took a 50,000-file checkout from
 * 3.4 s to 127–142 s, and an agent's own `git status` came out no faster
 * than under `nice`.
 *
 * Harness processes themselves stay at normal priority. Lowering them to nice
 * 10 (their builds and tests inherit it) was measured on a 14-core Mac with
 * every core busy (6 and 12 parallel type checks of the host package, CPU
 * 0–2.5% idle), against the desk audit's typing and stream phases and a
 * normal-priority timer as the host's stand-in, four rounds each, alternated:
 * a key's p95 was 3.3–6.0 ms at nice 0 and 3.9–18.8 ms at nice 10 (3.1 ms on
 * an idle machine), frames 9.2–9.3 ms p95 either way, the timer's p99
 * 6.9–12.9 ms against 8.2–14.1 ms, and the builds' own rate moved more with
 * the machine's other work than with their nice.
 * Nothing the person sees got better, so nothing changed (2026-12-09).
 */
export function belowAgents(command: string, args: readonly string[]): [string, string[]] {
  if (onMac()) return ["/usr/bin/nice", ["-n", "19", command, ...args]]
  if (onLinux()) {
    const ionice = ["/usr/bin/ionice", "/bin/ionice"].find((path) => existsSync(path))
    return ionice ? ["nice", ["-n", "19", ionice, "-c", "2", "-n", "7", command, ...args]] : ["nice", ["-n", "19", command, ...args]]
  }
  return [command, [...args]]
}
