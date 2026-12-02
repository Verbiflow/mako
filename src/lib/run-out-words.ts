import type { RunOut } from "@mako/host/contracts/fin-tuning"

/**
 * When a plan runs out mid-work (`RunOut`): one control under Your models in Settings › Models, on the desk and the
 * web, in the same words. "The next" is the next harness in that list.
 */
export const RUN_OUT_TITLE = "When a model runs out"

export const RUN_OUT_OPTIONS: Array<{ value: RunOut; label: string }> = [
  { value: "continue", label: "Continue with the next" },
  { value: "wait", label: "Wait for the reset" },
  { value: "ask", label: "Ask me" },
]

/** What each choice does, for Threads, Apexes and Fins alike. */
export function runOutWords(choice: RunOut): string {
  if (choice === "wait") return "Work pauses until the plan resets. You can still move a Thread on yourself."
  if (choice === "ask") return "Work pauses and Mako asks you once: move on to the next, or wait for the reset."
  return "Work moves to the next harness in your models, and comes back once the plan resets."
}
