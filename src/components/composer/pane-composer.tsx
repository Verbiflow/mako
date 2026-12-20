import { usePrefs } from "@/state/prefs"
import { useReferenceLabelKey } from "@/state/reference-names"
import { ComposerActionButton } from "@/components/composer/composer-action-button"
import { ComposerAdditions } from "@/components/composer/composer-additions"
import { ComposerPlace, ComposerRouting } from "@/components/composer/composer-routing"
import { ContextMeter } from "@/components/composer/context-meter"
import { COMPOSER_BOX, COMPOSER_COLUMN, COMPOSER_CONTROLS, COMPOSER_INPUT, COMPOSER_ROUTING, ComposerStatus } from "@/components/composer/composer-frame"
import { cn } from "@/lib/utils"
import { harnessTitle } from "@/components/composer/harness-title"
import { ROUTING_COMPACT_LEVELS, useCompactRow } from "@/components/composer/use-compact-row"
import { useAcp } from "@/state/acp"
import { scopedAcp, scopedLiveAcp, useConversationScope } from "@/state/conversation-scope"
import { attachmentReference } from "@/lib/attachment-references"
import { recordLabel } from "@/lib/context/draft"
import { readAttachmentDrafts } from "@/lib/draft-persistence"
import { chipLabel, draftView } from "@/lib/draft-view"
import { threadLabelMap } from "@/lib/thread-references"
import { useDrafts } from "@/state/drafts"
import { useSession } from "@/state/session"
import { useMemo, useRef } from "react"

const noop = () => {}

/**
 * The composer of a chat pane without focus, drawn from that pane's Session:
 * its draft, harness, model and access, in the same boxes the live composer
 * uses. The pane turns a press anywhere on it (`data-pane-reply`) into
 * focus, and the live composer takes its place without a shift, caret in
 * the draft.
 */
export function PaneComposer() {
  const scope = useConversationScope()
  const ref = scope?.kind === "history" ? scope.ref : undefined
  const liveHarness = useAcp((state) => scopedAcp(state, scope)?.harness)
  const liveDraftKey = useAcp((state) => scopedAcp(state, scope)?.draftKey)
  const running = useAcp((state) => {
    const status = scopedLiveAcp(state, scope)?.session.status
    return status === "running" || status === "starting"
  })
  const meta = useSession((state) => state.meta)
  const routingRow = useRef<HTMLDivElement>(null)
  useCompactRow(routingRow, ROUTING_COMPACT_LEVELS)
  const draftKey = liveDraftKey ?? ref?.path
  const draft = useDrafts((state) =>
    draftKey ? (state.drafts.find((entry) => entry.key === draftKey)?.text ?? "") : ""
  )
  // Conversations read as the live composer shows them, not as their tokens.
  const labelKey = useReferenceLabelKey(draft)
  const records = useMemo(() => (draftKey ? (readAttachmentDrafts()[draftKey] ?? []) : []), [draftKey])
  const shown = useMemo(() => {
    const labels = new Map(threadLabelMap(labelKey))
    for (const record of records) labels.set(attachmentReference(record), chipLabel(recordLabel(record)))
    return draftView(draft, labels).text
  }, [draft, labelKey, records])
  const chatStyle = usePrefs((prefs) => prefs.chatStyle)
  const harness = liveHarness ?? ref?.harness
  const title = harness ? harnessTitle(harness) : "the agent"
  const placeholder = running
    ? `Queue for ${title}`
    : "Ask anything"

  return (
    <div
      data-composer
      data-chat-style={chatStyle === "reader" ? undefined : chatStyle}
      data-pane-reply
      onPointerDown={(event) => event.preventDefault()}
      className="flex max-h-[55dvh] min-h-(--composer-rest) shrink-0 cursor-text flex-col"
    >
      <div className={COMPOSER_COLUMN}>
      <div className={COMPOSER_BOX}>
        <div className="relative min-h-0 max-h-[min(320px,35dvh)] overflow-hidden">
          <textarea
            readOnly
            tabIndex={-1}
            value={shown}
            rows={1}
            placeholder={placeholder}
            spellCheck={false}
            aria-label={`Reply to ${title}`}
            className={cn(COMPOSER_INPUT, "pointer-events-none text-foreground")}
          />
        </div>
        <div className={cn(COMPOSER_CONTROLS, "[&_button]:pointer-events-none")}>
          <ComposerAdditions meta={meta} disabled={false} attachFiles={async () => {}} onAttach={noop} onReference={noop} />
          <div ref={routingRow} className={COMPOSER_ROUTING}>
            <ComposerRouting />
          </div>
          <div title={running ? (draft.trim() ? "Queue" : "Stop") : "Send"} className="ml-2 flex shrink-0 items-center gap-1">
            {liveHarness ? <ContextMeter /> : null}
            <ComposerActionButton
              action={running ? (draft.trim() ? "queue" : "stop") : "send"}
              ready={draft.trim().length > 0}
              onSend={noop}
              onStop={noop}
            />
          </div>
        </div>
      </div>
      <ComposerStatus still>
        <ComposerPlace />
      </ComposerStatus>
      </div>
    </div>
  )
}
