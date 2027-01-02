import { TabReading } from "@/components/stage/side-tab"
import { CodePiece } from "@/components/ui/code-piece"
import { setupPageCode } from "@/desk/pieces"
import { activeAcp, useAcp } from "@/state/acp"
import { useWaitingSetup } from "@/components/stage/context-panels"

/** The side panel's Setup tab: what the open Thread's own place has, and its asks. */
export function SetupPanel() {
  const cwd = useAcp((state) => activeAcp(state)?.cwd)
  const thread = useAcp((state) => activeAcp(state)?.threadId)
  const elsewhere = useAcp((state) => activeAcp(state)?.elsewhere)
  return <CodePiece code={setupPageCode} what="Setup">{({ ThreadSetup }) => <ThreadSetup folder={cwd} thread={thread} elsewhere={elsewhere} />}</CodePiece>
}

export function SetupReading() {
  const waiting = useWaitingSetup()
  return waiting ? <TabReading words={`${waiting} need${waiting === 1 ? "s" : ""} you`} count={String(waiting)} attention /> : null
}

