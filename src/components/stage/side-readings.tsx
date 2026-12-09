import { activeLiveAcp, useAcp } from "@/state/acp"
import { agentsRowReading, agentsRowWords } from "@/state/agents-offered"
import { useControlPreview } from "@/state/control-preview"
import { useSession } from "@/state/session"
import { shallowEqual } from "@/state/store"
import { TabReading } from "@/components/stage/side-tab"

/*
 * What the right rail's rows read at their end. Each selects its one fact, so a token streaming or a Fin's step moving
 * repaints no row whose words stay the same.
 */

/** Whether the conversation on screen is driving a browser tab or a window right now: a dot beside its icon. */
export function ControlReading() {
  const live = useAcp((state) => activeLiveAcp(state)?.key)
  const active = useControlPreview((state) => Boolean(live && state.activities[live]))
  return active ? <TabReading words="Live" live /> : null
}

/** How many files the working tree has changed, quietly; the panel's own header says the lines. */
export function ChangesReading() {
  const files = useSession((state) => state.git?.files.length ?? 0)
  return files ? <TabReading words={`${files} ${files === 1 ? "file" : "files"} changed`} count={String(files)} /> : null
}

/** Who needs the person, in the attention hue, or how the Fins stand; a Session without any counts what still runs. */
export function AgentsReading({ conversation }: { conversation?: string }) {
  const reading = useAcp((state) => agentsRowReading(state, conversation), shallowEqual)
  const shown = agentsRowWords(reading)
  return shown ? <TabReading words={shown.words} count={shown.count} attention={shown.attention} /> : null
}
