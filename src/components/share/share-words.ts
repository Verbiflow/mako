import type { ShareAudience } from "@mako/protocol/shares"

/** What a share opens to whoever may watch it, said once wherever a Thread is shared. */
export const SHARE_LINE = "Whoever you share it with can watch this Thread live: its messages, steps and everything it made, with your keys and home folder hidden. Nobody can send to it."

/** The words a Thread's menu offers it by, on the desk, in a laptop's browser and on a phone. */
export const SHARE_ACTION = "Share…"

/** Who may watch, as the panel offers it. A team's isn't offered until Teams opens it. */
export const AUDIENCE_WORDS = { link: "Anyone with the link", emails: "Only people you add" } as const

/** Who may watch a share, in a few words: its list's line and the panel's. */
export function audienceLine(audience: ShareAudience): string {
  if (audience.kind === "link") return AUDIENCE_WORDS.link
  if (audience.kind === "team") return "Your team"
  return audience.emails.length === 1 ? (audience.emails[0] ?? "1 person") : `${audience.emails.length} people`
}
