import { Action } from "@/components/ui/kit"
import { desktop } from "@/state/desktop"
import { ExternalLinkIcon } from "lucide-react"
import { FaGithub } from "react-icons/fa"
import { localWords } from "@mako/protocol/computer-words"

const REPOSITORY = "https://github.com/Verbiflow/mako"

/** The foot of Settings › Maintenance: what Mako is, where its code and issues live, and its licence. */
export function AboutMako() {
  return (
    <section className="flex flex-col gap-3 pt-2" data-about-mako>
      <p className="text-ui leading-relaxed text-muted-foreground">
        {localWords("Mako runs coding agents on your Mac.")} It opens sessions from Claude Code, Codex, Cursor, Grok,
        Devin and OpenCode, and credentials stay in each provider’s own storage. It’s alpha software under daily
        development, so expect changes between releases.
      </p>
      <div className="flex items-center gap-2">
        <Action onClick={() => void desktop.openUrl(REPOSITORY)}>
          <FaGithub />
          GitHub
        </Action>
        <Action tone="tonal" onClick={() => void desktop.openUrl(`${REPOSITORY}/issues`)}>
          Report an issue
          <ExternalLinkIcon />
        </Action>
      </div>
      <p className="text-label leading-relaxed text-faint">
        Source available under the{" "}
        <button
          type="button"
          onClick={() => void desktop.openUrl(`${REPOSITORY}/blob/main/LICENSE`)}
          className="pressable text-muted-foreground underline decoration-foreground/20 underline-offset-2 hover:text-foreground"
        >
          Elastic License 2.0
        </button>
        : free to use, modify and run for yourself or your company; not to offer as a hosted service. © 2026 Verbiflow.
        Provider names and marks belong to their respective owners.
      </p>
    </section>
  )
}
