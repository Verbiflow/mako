import { childStateOf } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"

/** Pause all's one control (design §21), on the desk's footer menu and the phone's Apexes header alike: what a press does. */
export function pauseAllLabel(paused: boolean): string {
  return paused ? "Resume all work" : "Pause all work"
}

/** Whether a Fin's row offers "Do this first": the person's alone, for an Apex's Fin that waits for room or works now. */
export function offersDoFirst(agent: NativeAgent, conversation: string | undefined): boolean {
  const state = childStateOf(agent)
  return Boolean(conversation && agent.child && (state.kind === "queued" || state.kind === "working"))
}
