import "@/components/ui/list-page.css"
import { CodePiece } from "@/components/ui/code-piece"
import { automationsCode } from "@/desk/pieces"
import { useInboxView } from "@/state/inbox-view"
import { useWindowRoutes } from "@/state/window-routes"

/**
 * Automations over the conversation, as the Inbox is (`AutomationsPane`), while it's open. Its code, about 80 KB with
 * the editor and trigger fields, loads when it first opens or on idle before then (`desk/pieces.ts`).
 */
export function AutomationsView() {
  const open = useInboxView((state) => state.automations)
  const routed = useWindowRoutes((state) => state.routes !== null)
  if (!open || routed) return null
  return (
    <CodePiece code={automationsCode} what="Automations" fallback={<section data-automations="loading" aria-label="Automations" aria-busy className="absolute inset-0 z-30 bg-surface" />}>
      {({ AutomationsPane }) => <AutomationsPane />}
    </CodePiece>
  )
}
