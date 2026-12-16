import { useCallback, useSyncExternalStore } from "react"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"
import { useTranscriptSource } from "./source-context"
import { promptVersion, showPromptVersion, watchPromptVersions } from "@/state/prompt-versions"
import { useViewOnly } from "./view-only"

/**
 * "‹ 1/2 ›" beside a prompt that was edited: the version this conversation holds among the conversation it was first
 * sent in and each fork made from just before it, the arrows opening the one before or after. A prompt never edited
 * shows nothing.
 */
export function PromptVersionSwitcher({ conversation, requestId }: { conversation: string; requestId: string }) {
  const viewOnly = useViewOnly()
  const source = useTranscriptSource()
  const owner = viewOnly ? undefined : source.owner
  const subscribe = useCallback((notify: () => void) => watchPromptVersions(conversation, owner, notify), [conversation, owner])
  const read = () => promptVersion(owner, requestId)
  const versions = useSyncExternalStore(subscribe, read, read)
  if (viewOnly || !versions || versions.conversations.length < 2) return null
  const { conversations, at } = versions
  const step = (by: number) => {
    const target = conversations[at + by]
    if (target) void showPromptVersion(target)
  }
  return (
    <span data-prompt-versions={`${at + 1}/${conversations.length}`} className="flex items-center text-faint">
      <button
        type="button"
        aria-label="Earlier version of this message"
        title="Earlier version"
        disabled={at === 0}
        onClick={() => step(-1)}
        className="pressable flex size-6 items-center justify-center hover:bg-fill-hover hover:text-foreground disabled:opacity-30"
      >
        <ChevronLeftIcon className="size-3.5" />
      </button>
      <span className="tabular px-0.5">{at + 1}/{conversations.length}</span>
      <button
        type="button"
        aria-label="Later version of this message"
        title="Later version"
        disabled={at === conversations.length - 1}
        onClick={() => step(1)}
        className="pressable flex size-6 items-center justify-center hover:bg-fill-hover hover:text-foreground disabled:opacity-30"
      >
        <ChevronRightIcon className="size-3.5" />
      </button>
    </span>
  )
}
