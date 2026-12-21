import type { Entry } from "@mako/sessions"
import { identifyTool, toolPhrase } from "@mako/sessions/tool-identity"
import { clipped } from "./agent-tool-compact.js"

/** Calls in a row a line names, the newest: a lead reads what the Fin is on, not every step to it. */
const CALLS_NAMED = 6
const CALL_CHARS = 120

/** One call as the transcript's rows word it: "Ran npm run lint", "Edited src/a.ts (failed)". */
function callWords(entry: Extract<Entry, { type: "tool" }>, harness: string): string {
  const running = entry.status === "pending" || entry.status === "running"
  const said = toolPhrase(identifyTool({ harness, name: entry.name, input: entry.input, acpKind: entry.toolKind, title: entry.title }), running)
  return `${clipped(said.replace(/\s+/g, " ").trim(), CALL_CHARS)}${entry.status === "failed" && !entry.unfinished ? " (failed)" : /cancel/i.test(entry.status ?? "") ? " (stopped)" : ""}`
}

/**
 * A Fin's last entries as its lead reads them: what was said, whole, and between it one line for each run of calls,
 * what each did and whether it failed. A call's name alone ("Bash", forty times) told a lead nothing.
 */
export function finTranscript(entries: readonly Entry[], harness: string): string {
  const lines: string[] = []
  let calls: string[] = []
  const ran = () => {
    if (!calls.length) return
    const earlier = calls.length - CALLS_NAMED
    lines.push(`did: ${earlier > 0 ? `${earlier} earlier call${earlier === 1 ? "" : "s"} · ` : ""}${calls.slice(-CALLS_NAMED).join(" · ")}`)
    calls = []
  }
  for (const entry of entries) {
    if (entry.type === "tool") calls.push(callWords(entry, harness))
    else if ((entry.type === "user" || entry.type === "text") && entry.text.trim()) {
      ran()
      lines.push(`${entry.type === "user" ? "user" : "agent"}: ${entry.text.trim()}`)
    }
  }
  ran()
  return lines.join("\n")
}
