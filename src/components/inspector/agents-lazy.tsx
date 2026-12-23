import { CodePiece } from "@/components/ui/code-piece"
import { agentsPanelCode } from "@/desk/pieces"

/**
 * The side panel's Agents tab, read as code of its own (`desk/pieces.ts`): a window's first paint draws a transcript,
 * and this panel only once it's opened.
 */
export function AgentsPanel() {
  return <CodePiece code={agentsPanelCode} what="Agents">{({ AgentsPanel: Panel }) => <Panel />}</CodePiece>
}
