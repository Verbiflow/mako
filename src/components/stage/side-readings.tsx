import { activeLiveAcp, useAcp } from "@/state/acp"
import { agentsRowReading, agentsRowWords } from "@/state/agents-offered"
import { useControlPreview } from "@/state/control-preview"
import { useSession } from "@/state/session"
import { shallowEqual } from "@/state/store"
import { useWorkspaceFocus } from "@/components/stage/workspace-focus-context"
import { TabReading } from "@/components/stage/side-tab"
import { changesReading, controlReading, type TabReadingWords } from "@/lib/side-tab-words"

/*
 * What the right rail's rows read at their end. Each selects its one fact, so a token streaming or a Fin's step moving
 * repaints no row whose words stay the same.
 */

/** Whether the conversation on screen is driving a browser tab or a window right now: a dot beside its icon. */
export function ControlReading() {
  const live = useAcp((state) => activeLiveAcp(state)?.key)
  const active = useControlPreview((state) => Boolean(live && state.activities[live]))
  return shown(controlReading(active))
}

/** How many files the working tree has changed, quietly; the panel's own header says the lines. */
export function ChangesReading() {
  const focus = useWorkspaceFocus()
  const refused = useAcp(state => activeLiveAcp(state)?.readRefusal)
  const files = useSession(state => state.elsewhere === focus.elsewhere && state.git?.cwd === focus.cwd ? state.git?.files.length ?? 0 : 0)
  if (refused || !focus.ready || (focus.off && focus.peer)) return null
  return shown(changesReading(files))
}

/** Who needs the person, in the attention hue, or how the Fins stand; a Session without any counts what still runs. */
export function AgentsReading({ conversation }: { conversation?: string }) {
  const reading = useAcp((state) => agentsRowReading(state, conversation), shallowEqual)
  return shown(agentsRowWords(reading))
}

/** A reading's words as its tab shows them (`side-tab-words.ts` decides them). */
function shown(reading: TabReadingWords | undefined) {
  return reading ? <TabReading {...reading} /> : null
}
