import { runOutOf, type RunOut } from "@mako/host/contracts/fin-tuning"

/**
 * When a plan runs out mid-work (`RunOut`): one control under Your models in Settings › Models, on the desk and the
 * web, in the same words. Mako never moves work by itself: either way the work waits, and the person's one click takes
 * it to another account, model or harness (`docs/multiple-accounts.md`).
 */
export const RUN_OUT_TITLE = "When a model runs out"

export const RUN_OUT_OPTIONS: Array<{ value: RunOut; label: string }> = [
  { value: "ask", label: "Ask me" },
  { value: "wait", label: "Wait for the reset" },
]

/** What each choice does, for Threads, Apexes and Fins alike. An older build's `continue` reads as ask. */
export function runOutWords(choice: RunOut): string {
  if (choice === "wait") return "Work waits quietly until the plan resets. One click still moves it to another account or harness."
  return "Work waits, and Mako asks you: one click moves it to another account or harness, or it goes on at the reset."
}

/** The web's choice as the account holds it (`limits.onRunOut`, as `runOutOf` reads it); with none held, the Mac's reading, else ask. */
export function accountRunOut(values: { "limits.onRunOut"?: RunOut }, held: ReadonlySet<string>, reading?: { onRunOut: RunOut } | null): RunOut {
  if (held.has("limits.onRunOut")) return runOutOf(values["limits.onRunOut"]).choice
  return reading?.onRunOut ?? "ask"
}

/** What the web writes to the account for a choice: an older build's `continue` is ask. */
export function runOutPreference(choice: RunOut): "ask" | "wait" {
  return choice === "wait" ? "wait" : "ask"
}
