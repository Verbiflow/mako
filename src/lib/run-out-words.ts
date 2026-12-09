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

/**
 * The web's choice as the account holds it: its own `limits.onRunOut`, or an older build's `fins.moveOnLimit`, read as
 * `runOutOf` reads them; with neither held, the Mac's reading, else ask.
 */
export function accountRunOut(values: { "limits.onRunOut"?: RunOut; "fins.moveOnLimit"?: boolean }, held: ReadonlySet<string>, reading?: { onRunOut: RunOut } | null): RunOut {
  if (held.has("limits.onRunOut") || held.has("fins.moveOnLimit")) return runOutOf(values["limits.onRunOut"], values["fins.moveOnLimit"]).choice
  return reading?.onRunOut ?? "ask"
}

/** What the web writes to the account for a choice: it, and beside it the switch builds before the choice read, off, so they hold work too. */
export function runOutPreferences(choice: RunOut): [["limits.onRunOut", "ask" | "wait"], ["fins.moveOnLimit", false]] {
  return [["limits.onRunOut", choice === "wait" ? "wait" : "ask"], ["fins.moveOnLimit", false]]
}
