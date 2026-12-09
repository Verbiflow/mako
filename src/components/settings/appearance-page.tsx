import { AppearanceSection } from "./appearance-section"
import { ConversationDisplay } from "./conversation-section"

/** Settings › Appearance: the theme, and how much of a turn's working the transcript shows. */
export function AppearancePage() {
  return (
    <div className="flex flex-col gap-8">
      <AppearanceSection />
      <ConversationDisplay />
    </div>
  )
}
