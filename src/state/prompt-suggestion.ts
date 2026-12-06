import { useEffect, useState } from "react"
import { suggestionTurn, type PromptSuggestion } from "@mako/host/contracts/prompt-suggestions"
import { getMako, hasBridge } from "@/lib/bridge"
import { onWindowShown, windowShown } from "@/lib/window-shown"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { createHook, createStore, shallowEqual } from "@/state/store"

/**
 * The next prompt an empty composer offers (`contracts/prompt-suggestions.ts`), as every composer reads it: the desk's,
 * the browser's and the phone's. The Thread's own host makes it and says it in the conversation's state; a window only
 * asks for one once a turn it shows has settled, while it can be seen, so nothing is made for a Thread nobody looks at.
 */

/** Turns asked about here, by conversation and request: each is asked once, the host keeping the one answer. */
const asked = new Set<string>()
/**
 * Turns whose suggestion the person put aside (typed over, Escape, taken): it stays gone for that turn. And the host's
 * answers to this window's asks, by turn, for a client that hears the conversation's batches late or not at all.
 */
const suggestionsStore = createStore<{ dismissed: ReadonlySet<string>; answered: Readonly<Record<string, PromptSuggestion>> }>({ dismissed: new Set(), answered: {} })
const useSuggestions = createHook(suggestionsStore)

const turnKey = (conversation: string, after: string) => `${conversation}\n${after}`

/** The person put the suggestion after `after` aside. */
export function dismissSuggestion(conversation: string, after: string): void {
  const key = turnKey(conversation, after)
  if (suggestionsStore.get().dismissed.has(key)) return
  suggestionsStore.set((state) => ({ dismissed: new Set([...state.dismissed, key]) }))
}

/** Asks the conversation's host for the turn's suggestion, once, if the window can be seen; an answer comes in its state. */
export function askSuggestion(conversation: string, after: string): void {
  const key = turnKey(conversation, after)
  if (!hasBridge() || asked.has(key) || !windowShown()) return
  asked.add(key)
  // Nothing to say when it can't be made: the composer simply offers none.
  void getMako().liveSuggest(conversation).then(
    (answer) => {
      if (answer?.after === after) suggestionsStore.set((state) => ({ answered: { ...state.answered, [key]: answer } }))
    },
    () => undefined,
  )
}

/**
 * The suggestion the active conversation's empty composer offers, or undefined. Asks for it once the turn settles and
 * the window shows, again when a hidden window comes back; it's gone once the draft has words or the person dismissed it.
 */
export function usePromptSuggestion(draftEmpty: boolean): (PromptSuggestion & { conversation: string }) | undefined {
  // One subscription to each store, its answer equal while nothing it reads changed: a turn's steps redraw nothing here.
  const { conversation, due, held } = useAcp((state) => {
    const live = activeLiveAcp(state)
    return {
      conversation: live?.key,
      // While a turn runs it's answered by the session's status, before any request is read.
      due: live ? suggestionTurn({ session: live.session, requests: live.requests ?? [] }) : undefined,
      held: live?.suggestion,
    }
  }, shallowEqual)
  const key = conversation && due ? turnKey(conversation, due) : undefined
  const { answered, dismissed } = useSuggestions((state) => ({
    answered: key ? state.answered[key] : undefined,
    dismissed: key ? state.dismissed.has(key) : false,
  }), shallowEqual)
  const suggestion = held?.after === due ? held : answered
  const [shown, setShown] = useState(windowShown)
  useEffect(() => onWindowShown(setShown), [])
  useEffect(() => {
    if (conversation && due && shown && !dismissed) askSuggestion(conversation, due)
  }, [conversation, due, shown, dismissed])
  if (!conversation || !due || !suggestion || suggestion.after !== due || dismissed || !draftEmpty) return undefined
  return { ...suggestion, conversation }
}
