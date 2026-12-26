import { personNow } from "@/state/screen-origin"
import type { NativeAgent } from "@/lib/types"
import { threads } from "@/state/threads"

/**
 * A roster entry's own transcript, opened read-only like any session's: a child Thread's Session, or a subagent its
 * harness keeps as a session of its own store (`NativeAgent.transcript`), followed while it runs.
 */
export function openTranscript(agent: NativeAgent): void {
  const child = agent.child
  const by = personNow()
  if (child?.path && child.nativeId) void threads.view(by, { harness: agent.provider, nativeId: child.nativeId, path: child.path, title: agent.title }, "native")
  else if (agent.transcript) void threads.view(by, { harness: agent.provider, nativeId: agent.nativeId, path: agent.transcript.path, title: agent.title }, "native")
}

/** Whether a roster entry's transcript can be opened on its own. */
export function opensTranscript(agent: NativeAgent): boolean {
  return Boolean((agent.child?.path && agent.child.nativeId) || agent.transcript)
}
