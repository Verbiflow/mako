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
  rows: [
    { title: "Enter steers a running turn", keywords: ["steer", "queue", "enter", "mid-turn"] },
    { title: localWords("Keep this Mac awake while agents work"), anchor: "keep-awake", keywords: ["sleep", "awake", "caffeinate", "battery", "power"] },
    { title: "Try to stay awake with the lid closed", keywords: ["lid", "clamshell", "sleep", "power"] },
    { title: "Title Threads", keywords: ["titles", "name threads", "rename", "api key"] },
    { title: "Suggest the next prompt", keywords: ["suggestion", "next prompt", "ghost", "tab", "autocomplete", "composer"] },
    { title: "Show reasoning", keywords: ["thinking", "reasoning", "chain of thought"] },
    { title: "Compact tool calls", keywords: ["compact", "dense", "tool calls", "tool output", "commands"] },
  ],
  Component: ConversationSection,
} as const satisfies SettingsSection
