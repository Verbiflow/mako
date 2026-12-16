import { HarnessIcon } from "@/components/ui/provider-icon"
import { hasThreadToken, threadReferenceId, threadToken, toggleThreadToken } from "@/lib/mentions"
import { prefetchThreadReferences } from "@/lib/thread-references"
import type { ThreadRef } from "@/lib/types"
import { cn } from "@/lib/utils"
import { draftText, rememberDraft, useDrafts } from "@/state/drafts"
import { sessionDraftKey, type SessionDraft } from "@/state/thread-groups"
import { draftWords, stripTabTitle, useThreadIsApex, useThreadTabs } from "@/state/thread-sessions"
import { useThreadTitle } from "@/state/thread-titles"
import { refsByPath } from "@/state/thread-store"
import { threadsStore, useThreads } from "@/state/threads"

/** The draft before its first message: the Thread it starts beside, or the Apex it's a conversation of, and that nothing runs yet. */
export function SessionDraftReceipt({ draft }: { draft: SessionDraft }) {
  const title = useThreadTitle(draft.thread) ?? draft.title
  const words = draftWords(useThreadIsApex(draft.thread))
  return (
    <div className="animate-enter flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
      <p className="max-w-md truncate text-title font-medium text-foreground">{words.heading(title)}</p>
      <p className="text-ui text-muted-foreground">{words.detail}</p>
      <ThreadTranscripts draft={draft} />
    </div>
  )
}

/**
 * The Thread's other Sessions, each a reference the first message can carry.
 * A chip only adds or removes the `@thread` token in the draft, so the
 * composer's chip and this one always agree, and the send reads each
 * transcript as it is then.
 */
function ThreadTranscripts({ draft }: { draft: SessionDraft }) {
  const tabs = useThreadTabs({ thread: draft.thread, draft })
  const refs = useThreads((state) => state.threads)
  const key = sessionDraftKey(draft)
  const text = useDrafts((state) => state.drafts.find((entry) => entry.key === key)?.text ?? "")
  const sessions = tabs.flatMap((tab) => {
    if (tab.kind !== "session") return []
    const path = tab.presence?.threadPath
    const ref = tab.ref ?? (path ? refsByPath(refs).get(path) : undefined)
    return [{ tab, ref, harness: ref?.harness ?? tab.presence?.harness }]
  })
  const title = useThreadTitle(draft.thread, sessions[0]?.ref?.path)
  if (!key || !sessions.length) return null
  const toggle = (ref: ThreadRef) => {
    const id = threadReferenceId(ref)
    const next = toggleThreadToken(draftText(key), ref.harness, id)
    rememberDraft(key, next)
    if (hasThreadToken(next, ref.harness, id)) prefetchThreadReferences(threadToken(ref.harness, id), threadsStore.get().threads)
  }
  return (
    <div className="mt-5 flex max-w-lg flex-col items-center gap-2">
      <p className="text-label text-faint">Include a transcript</p>
      <div className="flex flex-wrap justify-center gap-1.5">
        {sessions.map(({ tab, ref, harness }) => {
          const on = ref ? hasThreadToken(text, ref.harness, threadReferenceId(ref)) : false
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={on}
              disabled={!ref}
              title={ref ? undefined : "No transcript yet"}
              data-draft-transcript={tab.id}
              onClick={() => { if (ref) toggle(ref) }}
              className={cn(
                "pressable inline-flex h-7 max-w-60 items-center gap-1.5 px-2 text-ui transition-colors disabled:opacity-40",
                on ? "bg-fill-selected text-foreground" : "text-muted-foreground hover:bg-fill-hover hover:text-foreground"
              )}
            >
              {harness ? <HarnessIcon harness={harness} className="size-3.5 shrink-0" /> : null}
              <span className="truncate">{stripTabTitle(tab, sessions.length === 1, title)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
