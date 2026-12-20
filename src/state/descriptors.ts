import type { HarnessDescriptor } from "@/lib/types"
import type { HarnessDefaults } from "@mako/host/contracts/harness-defaults"
import type { ThreadsState } from "@/state/thread-state"

type WithDescriptors = Pick<ThreadsState, "descriptors">

/** One provider's description, when the host knows it. */
export function descriptorFor(
  state: WithDescriptors,
  harness: string | null | undefined
): HarnessDescriptor | undefined {
  if (!harness) return undefined
  return state.descriptors.find((item) => item.provider === harness)
}

/** Whether the harness's questions stay in the conversation, answered after the turn and across restarts. */
export function asksInSession(descriptor: HarnessDescriptor | undefined): boolean {
  const questions = descriptor?.capabilities.questions
  return questions?.state === "implemented" && questions.asks === "session"
}

/** Mako's model choices for a harness, as the host declared them. */
export function harnessDefaultsFor(
  state: WithDescriptors,
  harness: string | null | undefined
): HarnessDefaults | undefined {
  return descriptorFor(state, harness)?.defaults
}

/**
 * Cached on the descriptors array so a selector returns the same reference between store changes: a fresh array per
 * call would wake every subscriber on every token.
 */
let derived: { source: HarnessDescriptor[]; targets: string[] } | null = null

/** Providers a conversation can be continued on, by an interactive transport or a headless native run. */
export function continueTargets(state: WithDescriptors): string[] {
  if (derived?.source !== state.descriptors)
    derived = { source: state.descriptors, targets: state.descriptors.filter((item) => item.live || item.resumable).map((item) => item.provider) }
  return derived.targets
}
