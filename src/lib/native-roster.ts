import type { NativeAgent, NativeAgentRoster } from "@/lib/types"
import { sameSerialized } from "@/lib/kept-entries"

/**
 * Keeps each roster entry's identity when a batch resends it unchanged.
 * A compact patch already shares unchanged entries. A whole roster arrives
 * new over the wire. Without reuse, a subagent's tool count wakes
 * every row in the Agents panel. The host stamps `observedAt` on each
 * observation, so a new stamp is a new entry at once; a same stamp is
 * compared whole, because two observations can land in one millisecond and
 * a lost connection rewrites an entry without observing it.
 */
export function reconcileRoster(
  previous: NativeAgentRoster | undefined,
  next: NativeAgentRoster | undefined
): NativeAgentRoster | undefined {
  if (!previous || !next || previous === next) return next
  let held: Map<string, NativeAgent> | undefined
  let agents: NativeAgent[] | undefined
  let same = previous.agents.length === next.agents.length && previous.limited === next.limited
  for (let index = 0; index < next.agents.length; index++) {
    const agent = next.agents[index]!
    const before = previous.agents[index]
    if (before === agent) continue
    let kept: NativeAgent | undefined = before
    if (before?.bindingId !== agent.bindingId || before.nativeId !== agent.nativeId) {
      // A reorder or removal needs the index. A step in place needs neither keys nor a map.
      held ??= new Map(previous.agents.map(entry => [agentKey(entry), entry]))
      kept = held.get(agentKey(agent))
    }
    if (kept && (kept === agent || (kept.observedAt === agent.observedAt && sameSerialized(kept, agent)))) {
      if (kept !== agent) {
        agents ??= next.agents.slice()
        agents[index] = kept
      }
    } else same = false
    if (kept !== before) same = false
  }
  return same ? previous : agents ? { ...next, agents } : next
}

function agentKey(agent: NativeAgent): string {
  return `${agent.bindingId}\0${agent.nativeId}`
}
