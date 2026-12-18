import { localWords } from "@mako/protocol/computer-words"
import { MessagesSquareIcon } from "lucide-react"
import { ConversationSection } from "@/components/settings/conversation-section"
import type { SettingsSection } from "./manifest"

export const section = {
  id: "transcript",
  title: "Conversation",
  group: "App",
  icon: MessagesSquareIcon,
  keywords: [
    "transcript",
    "title",
    "titles",
    "name threads",
    "suggestion",
    "next prompt",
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
  rows: [
    { title: "Enter steers a running turn", keywords: ["steer", "queue", "enter", "mid-turn"] },
    { title: localWords("This Mac while agents work"), anchor: "keep-awake", keywords: ["sleep", "awake", "keep awake", "caffeinate", "battery", "power", "lid", "clamshell", "lid closed"] },
    { title: "Title Threads", keywords: ["titles", "name threads", "rename", "regenerate", "api key", "subscription"] },
    { title: "Suggest the next prompt", keywords: ["suggestion", "next prompt", "ghost", "tab", "autocomplete", "composer"] },
  ],
  Component: ConversationSection,
} as const satisfies SettingsSection
