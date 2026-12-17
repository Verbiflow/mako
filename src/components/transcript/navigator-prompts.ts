import { useMemo, useState } from "react"
import type { Exchange } from "@/lib/exchanges"
import { personPromptLabel, type PromptAuthors } from "@/state/person-prompts"

export interface NavigatorPrompt {
  id: string
  label: string
}

/** Every row belongs to the most recent question, including the rows that have no tick of their own. */
export function navigatorPrompts(exchanges: readonly Exchange[], authors?: PromptAuthors) {
  const prompts: NavigatorPrompt[] = []
  const positions = new Map<string, number>()
  for (const exchange of exchanges) {
    const label = personPromptLabel(exchange, authors)
    if (label) prompts.push({ id: exchange.id, label })
    positions.set(exchange.id, prompts.length - 1)
  }
  function current(id: string | null) {
    return (id === null ? undefined : positions.get(id)) ?? prompts.length - 1
  }
  return {
    prompts,
    active: (id: string | null) => prompts[current(id)]?.id ?? null,
    adjacent(id: string | null, direction: -1 | 1) {
      const at = current(id)
      // Between questions, Previous lands on the question above and Next on the one below.
      const next = direction === -1 && id && prompts[at]?.id !== id ? at : at + direction
      return prompts[next]?.id
    },
  }
}

/** Streaming rebuilds exchanges around the same prompts. Keep the list, its positions and both virtualizers stable. */
export function useNavigatorPrompts(exchanges: readonly Exchange[], authors?: PromptAuthors) {
  const [held, setHeld] = useState(exchanges)
  const turns = held === exchanges || samePrompts(held, exchanges) ? held : exchanges
  if (turns !== held) setHeld(turns)
  return useMemo(() => navigatorPrompts(turns, authors), [turns, authors])
}

function samePrompts(before: readonly Exchange[], after: readonly Exchange[]): boolean {
  return before.length === after.length && after.every((exchange, index) => {
    const held = before[index]!
    return held === exchange || (held.id === exchange.id && held.prompt === exchange.prompt &&
      held.direct === exchange.direct && held.unloaded === exchange.unloaded && held.unloadedPrompt === exchange.unloadedPrompt)
  })
}
