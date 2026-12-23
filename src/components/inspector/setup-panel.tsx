import { TabReading } from "@/components/stage/side-tab"
import { CodePiece } from "@/components/ui/code-piece"
import { setupPageCode } from "@/desk/pieces"
import { activeAcp, useAcp } from "@/state/acp"
import { useSetup } from "@/state/setup"

/** The side panel's Setup tab: what the open Thread's own place has, and its asks. */
export function SetupPanel() {
  const cwd = useAcp((state) => activeAcp(state)?.cwd)
  const thread = useAcp((state) => activeAcp(state)?.threadId)
  const elsewhere = useAcp((state) => activeAcp(state)?.elsewhere)
  return <CodePiece code={setupPageCode} what="Setup">{({ ThreadSetup }) => <ThreadSetup folder={cwd} thread={thread} elsewhere={elsewhere} />}</CodePiece>
}

/** The rail's reading for Setup: how many of the open Thread's asks wait on the person, in the attention hue. */
export function SetupReading() {
  const cwd = useAcp((state) => activeAcp(state)?.cwd)
  const thread = useAcp((state) => activeAcp(state)?.threadId)
  const waiting = useSetup((state) => (cwd && thread ? (state.byFolder[cwd]?.places ?? []).flatMap((place) => place.asks).filter((ask) => ask.by.thread === thread).length : 0))
  return waiting ? <TabReading words={`${waiting} need${waiting === 1 ? "s" : ""} you`} count={String(waiting)} attention /> : null
}

