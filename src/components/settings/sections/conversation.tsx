import { MessagesSquareIcon } from "lucide-react"
import { ConversationSection } from "@/components/settings/conversation-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "transcript",
  title: "Conversation",
  group: "Desk",
  icon: MessagesSquareIcon,
  keywords: [
    "transcript",
    "title",
    "titles",
    "name threads",
    "reasoning",
    "thinking",
    "diff",
    "changes",
    "turns",
    "steer",
    "queue",
    "enter",
    "continue",
    "restart",
    "update",
    "interrupted",
    "sleep",
    "awake",
    "lid",
    "battery",
    "power",
  ],
  Component: ConversationSection,
} as const satisfies SettingsSection
