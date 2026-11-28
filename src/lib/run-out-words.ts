import type { RunOut } from "@mako/host/contracts/fin-tuning"

/** When a plan runs out mid-work (`RunOut`): the one row that changes it, on the desk and the web, in the same words. */
export const RUN_OUT_TITLE = "When a plan runs out"

export const RUN_OUT_OPTIONS: Array<{ value: RunOut; label: string }> = [
  { value: "continue", label: "Continue" },
  { value: "wait", label: "Wait" },
  { value: "ask", label: "Ask" },
]

/** What each choice does, for Threads, Apexes and Fins alike, as the row under the choice says it. */
export function runOutWords(choice: RunOut): string {
  if (choice === "wait") return "Work pauses until the plan resets. Each Thread can still continue on your next tool."
  if (choice === "ask") return "Work pauses and Mako asks you once: continue on your next tool, or wait for the reset."
  return "Work goes on with your next account or tool, and comes back once the plan resets."
}
